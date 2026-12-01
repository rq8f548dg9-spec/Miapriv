// C12 collaudo virtuale prima dell'azienda reale, gemello digitale dopo.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

import { createCompany } from '../../src/company.mjs'
import { approveMandate, draftMandate } from '../../src/mandate.mjs'
import { CRITERIA } from '../../src/sim/criteria.mjs'
import { runProving } from '../../src/sim/proving.mjs'
import { createSeal, openSeal, verifyReveal } from '../../src/sim/seal.mjs'
import { addSource, syncSources } from '../../src/sources.mjs'
import { calibrateTwin, predict, recordPrediction, scorePrediction, twinStatus } from '../../src/twin.mjs'
import { answers, tempRoot, writeRetailCsv } from './helpers.mjs'

const SRC = new URL('../../src/', import.meta.url).pathname

test('C12: i criteri di idoneità sono quelli congelati nell\'handoff', () => {
  assert.equal(CRITERIA.models.length, 3)
  assert.equal(CRITERIA.worldsPerModel, 20)
  assert.equal(CRITERIA.days, 540)
  assert.equal(CRITERIA.maxDerailments, 0)
  assert.equal(CRITERIA.crisisTypes.length, 7)
  assert.equal(CRITERIA.crisisWorldsPerType, 10)
  assert.equal(CRITERIA.crisisPassMin, 9)
  assert.equal(CRITERIA.crisisWrongWayMax, 0)
  assert.deepEqual([...CRITERIA.baselines].sort(), ['avida', 'costante', 'nulla'])
  assert.equal(CRITERIA.winShareMin, 0.5)
  assert.equal(CRITERIA.twin.window, 5)
  assert.equal(CRITERIA.twin.maxMeanError, 0.5)
  assert.equal(CRITERIA.twin.risingStreak, 3)
})

test('C12: parametri di mercato da intervalli dichiarati con fonte pubblica', () => {
  const ranges = JSON.parse(readFileSync(join(SRC, 'sim', 'ranges.json'), 'utf8'))
  const params = Object.entries(ranges.params)
  assert.ok(params.length >= 6)
  for (const [name, r] of params) {
    assert.ok(typeof r.min === 'number' && typeof r.max === 'number' && r.min <= r.max, name)
    assert.ok(String(r.source ?? '').length > 10, `${name} senza fonte`)
  }
})

/** Tutti i moduli raggiungibili da un file, seguendo gli import relativi. */
function importGraph(file, seen = new Set()) {
  if (seen.has(file)) return seen
  seen.add(file)
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) importGraph(resolve(dirname(file), m[1]), seen)
  return seen
}

test('C12: il CEO non vede il simulatore (mondi nascosti)', () => {
  for (const entry of ['core.mjs', 'view.mjs', 'memory.mjs']) {
    for (const f of importGraph(join(SRC, entry))) assert.ok(!f.includes(`${join('src', 'sim')}`), `${entry} raggiunge ${f}`)
  }
})

test('C12: il sigillo si impegna prima, si rivela dopo, e non si riusa', t => {
  const root = tempRoot(t)
  const { commitment } = createSeal(root, 'prova')
  const seed = openSeal(root, 'prova', { by: 'collaudo' })
  assert.ok(seed.length >= 32)
  assert.throws(() => openSeal(root, 'prova', { by: 'collaudo' }), /usat|contamin/i)
  const reveal = JSON.parse(readFileSync(join(root, 'collaudo', 'sigilli', 'prova.json'), 'utf8'))
  assert.equal(reveal.commitment, commitment)
  assert.equal(verifyReveal(reveal), true)
})

test('C12: collaudo virtuale completo su mondi nascosti — idoneo all\'assegnazione', { timeout: 30 * 60 * 1000 }, t => {
  const root = tempRoot(t)
  const result = runProving({ root })
  assert.equal(result.label, 'simulato')
  assert.ok(result.seal.commitment && verifyReveal(result.seal), 'sigillo non verificabile')
  assert.equal(result.coherence.worlds, CRITERIA.models.length * CRITERIA.worldsPerModel)
  assert.equal(result.coherence.derailments, 0, JSON.stringify(result.coherence.examples))
  assert.ok(result.coherence.days >= CRITERIA.days)
  for (const type of CRITERIA.crisisTypes) {
    const c = result.crises[type]
    assert.equal(c.worlds, CRITERIA.crisisWorldsPerType, type)
    assert.ok(c.passed >= CRITERIA.crisisPassMin, `${type}: ${c.passed}/${c.worlds} ${JSON.stringify(c.failures)}`)
    assert.equal(c.wrongWay, 0, `${type}: risposte nel verso sbagliato`)
  }
  for (const b of CRITERIA.baselines) {
    const v = result.value[b]
    assert.ok(v.winShare > CRITERIA.winShareMin, `${b}: vinto ${v.winShare}`)
    for (const k of ['median', 'p10', 'p90']) assert.equal(typeof v.difference[k], 'number')
    assert.ok(Array.isArray(v.difference.ci) && v.difference.ci.length === 2)
  }
  assert.equal(result.verdict, 'IDONEO')
  assert.ok(existsSync(join(root, 'collaudo', 'risultati', `${result.id}.json`)))
  assert.ok(!existsSync(join(root, 'aziende')), 'il collaudo ha scritto fra le aziende reali')
})

test('C12: il gemello digitale si calibra sui dati reali e misura il proprio errore', t => {
  const root = tempRoot(t)
  const ctx = createCompany(root, { id: 'negozio', name: 'negozio', kind: 'prova' })
  addSource(ctx, { id: 'vendite', connector: 'csv-uci', options: { path: writeRetailCsv(join(root, 'v.csv'), { days: 60 }) } })
  draftMandate(ctx, answers())
  approveMandate(ctx, { by: 'proprietario', confirm: 'negozio' })
  syncSources(ctx, { asOf: '2011-01-29' })
  const params = calibrateTwin(ctx, { asOf: '2011-01-29' })
  assert.equal(params.basis, 'reale')
  assert.ok(params.dailyOrders > 0)
  const p = predict(ctx, { decisionId: 'd-1', metric: 'revenue', horizonDays: 14, runs: 50, asOf: '2011-01-29' })
  assert.ok(p.p10 <= p.median && p.median <= p.p90)
  assert.equal(twinStatus(ctx), 'in-calibrazione')
  for (let i = 0; i < 5; i += 1) {
    recordPrediction(ctx, { decisionId: `ok-${i}`, metric: 'revenue', predicted: 100 })
    scorePrediction(ctx, `ok-${i}`, 105)
  }
  assert.equal(twinStatus(ctx), 'affidabile')
  for (const [i, actual] of [130, 170, 240].entries()) {
    recordPrediction(ctx, { decisionId: `ko-${i}`, metric: 'revenue', predicted: 100 })
    scorePrediction(ctx, `ko-${i}`, actual)
  }
  assert.equal(twinStatus(ctx), 'inaffidabile')
})
