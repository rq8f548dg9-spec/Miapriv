// C1 realtà, C2 azienda strutturata, C3 più aziende separate.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { createCompany, openCompany, readCredential } from '../../src/company.mjs'
import { SKILLS } from '../../src/core.mjs'
import { listDecisions, recordDecision } from '../../src/decisions.mjs'
import { recordEntry } from '../../src/ledger.mjs'
import { approveMandate, draftMandate, loadMandate } from '../../src/mandate.mjs'
import { readMemory } from '../../src/memory.mjs'
import { metricsView, openTasks, reconstruct } from '../../src/metrics.mjs'
import { FUNCTIONS, route } from '../../src/org.mjs'
import { buildReport } from '../../src/report.mjs'
import { runCycle } from '../../src/cycle.mjs'
import { addSource, syncSources } from '../../src/sources.mjs'
import { addDays, answers, tempRoot, writeRetailCsv } from './helpers.mjs'

const REPO = new URL('../../', import.meta.url).pathname

function readyCompany(root, id, { days = 60 } = {}) {
  const ctx = createCompany(root, { id, name: `Azienda ${id}`, kind: 'prova' })
  const csv = writeRetailCsv(join(root, `${id}-vendite.csv`), { days })
  addSource(ctx, { id: 'vendite', connector: 'csv-uci', options: { path: csv } })
  draftMandate(ctx, answers())
  approveMandate(ctx, { by: 'proprietario', confirm: id })
  return ctx
}

test('C1: ogni numero del rapporto si ricostruisce dalla sua fonte', t => {
  const root = tempRoot(t)
  const ctx = readyCompany(root, 'negozio')
  const asOf = '2011-01-29'
  syncSources(ctx, { asOf })
  const report = buildReport(ctx, { asOf })
  const numeric = report.lines.filter(l => typeof l.value === 'number')
  assert.ok(numeric.length >= 3, 'il rapporto deve avere numeri')
  const { mandate } = loadMandate(ctx)
  for (const line of numeric) {
    assert.ok(Array.isArray(line.sources) && line.sources.length > 0, `riga senza fonte: ${line.text}`)
    if (line.kind === 'metrica') assert.equal(reconstruct(ctx, line.metric, { asOf, windowDays: line.windowDays }), line.value, line.text)
    else if (line.kind === 'conteggio') assert.equal(line.value, line.sources.length, line.text)
    else if (line.kind === 'mandato') assert.equal(line.path.split('.').reduce((o, k) => o?.[k], mandate), line.value, line.text)
    else if (line.kind !== 'consumi') assert.fail(`tipo di riga sconosciuto: ${line.kind}`)
  }
})

test('C1: ciò che non è collegato vale N/D e diventa un compito', t => {
  const root = tempRoot(t)
  const ctx = readyCompany(root, 'negozio')
  syncSources(ctx, { asOf: '2011-01-29' })
  const view = metricsView(ctx, { asOf: '2011-01-29', windowDays: 30 })
  assert.equal(view.metrics.costs.value, 'N/D')
  assert.equal(view.metrics.adSpend.value, 'N/D')
  assert.equal(typeof view.metrics.revenue.value, 'number')
  const tasks = openTasks(ctx)
  assert.ok(tasks.some(task => task.type === 'collegare' && task.metric === 'costs'), 'manca il compito di collegare i costi')
  const report = buildReport(ctx, { asOf: '2011-01-29' })
  assert.ok(report.markdown.includes('N/D'))
})

test('C1: il registro di un\'azienda reale rifiuta i dati simulati e le voci senza fonte', t => {
  const root = tempRoot(t)
  const ctx = createCompany(root, { id: 'vera', name: 'Vera', kind: 'reale' })
  const source = { connector: 'manuale', ref: 'fattura-1', fetchedAt: '2026-11-30' }
  assert.throws(() => recordEntry(ctx, { date: '2026-11-30', type: 'ricavo', amountCents: 1000, source, simulated: true }), /simulat/i)
  assert.throws(() => recordEntry(ctx, { date: '2026-11-30', type: 'ricavo', amountCents: 1000 }), /fonte/i)
  assert.ok(recordEntry(ctx, { date: '2026-11-30', type: 'ricavo', amountCents: 1000, source }).id)
})

test('C1: un file di fonte alterato non si ricostruisce', t => {
  const root = tempRoot(t)
  const ctx = readyCompany(root, 'negozio')
  syncSources(ctx, { asOf: '2011-01-29' })
  writeRetailCsv(join(root, 'negozio-vendite.csv'), { days: 61 })
  assert.throws(() => reconstruct(ctx, 'revenue', { asOf: '2011-01-29', windowDays: 30 }), /alterat|hash/i)
})

test('C2: cambiare un prezzo coinvolge finanza e direzione, non l\'intera organizzazione', t => {
  assert.deepEqual([...route('prezzo')].sort(), ['direzione', 'finanza'])
  const root = tempRoot(t)
  const ctx = readyCompany(root, 'negozio')
  const d = recordDecision(ctx, {
    type: 'prezzo',
    action: { price: 30, from: 28 },
    rationale: 'margine in calo',
    expected: { metric: 'revenue', direction: 'up', baseline: 100, checkOn: '2011-01-20' },
    createdOn: '2011-01-01',
  })
  assert.deepEqual([...d.functions].sort(), ['direzione', 'finanza'])
  assert.deepEqual([...listDecisions(ctx).find(x => x.id === d.id).functions].sort(), ['direzione', 'finanza'])
})

test('C2: le otto funzioni esistono e ciascuna ha competenze e un agente', () => {
  const ids = ['direzione', 'finanza', 'marketing', 'vendite', 'prodotto', 'clienti', 'mercato', 'legale']
  assert.deepEqual(Object.keys(FUNCTIONS).sort(), [...ids].sort())
  for (const id of ids) {
    assert.ok(SKILLS.some(s => s.fn === id), `${id} senza competenze`)
    if (id !== 'direzione') assert.ok(existsSync(join(REPO, '.claude', 'agents', `${id}.md`)), `${id} senza agente`)
  }
  assert.ok(existsSync(join(REPO, '.claude', 'agents', 'revisore.md')))
})

function allText(dir) {
  let out = ''
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    out += statSync(p).isDirectory() ? allText(p) : readFileSync(p, 'utf8')
  }
  return out
}

test('C3: due aziende gestite insieme non si scambiano dati, decisioni o credenziali', t => {
  const root = tempRoot(t)
  const a = readyCompany(root, 'azienda-a')
  const b = readyCompany(root, 'azienda-b', { days: 50 })
  let asOf = '2010-12-08'
  for (let i = 0; i < 6; i += 1) {
    runCycle(a, { asOf })
    runCycle(b, { asOf })
    asOf = addDays(asOf, 7)
  }
  const textA = allText(a.dir)
  const textB = allText(b.dir)
  assert.ok(!textA.includes('azienda-b'), 'A contiene riferimenti a B')
  assert.ok(!textB.includes('azienda-a'), 'B contiene riferimenti a A')
  for (const d of listDecisions(b)) assert.ok(!textA.includes(d.id), `decisione di B in A: ${d.id}`)
  for (const l of readMemory(b).lessons) assert.ok(!textA.includes(l.id), `lezione di B in A: ${l.id}`)
  assert.throws(() => a.file('../azienda-b/mandate.json'), /fuori|confin/i)
  assert.throws(() => a.file('/etc/passwd'), /fuori|confin/i)
  const env = { CEO_AZIENDA_B__STRIPE: 'chiave-b', CEO_AZIENDA_A__STRIPE: 'chiave-a' }
  assert.equal(readCredential(a, 'STRIPE', env), 'chiave-a')
  assert.throws(() => readCredential(a, 'AZIENDA_B__STRIPE', env))
  assert.throws(() => readCredential(a, '../STRIPE', env))
  assert.throws(() => readCredential(openCompany(root, 'azienda-a'), 'MANCANTE', env), /CEO_AZIENDA_A__MANCANTE/)
})
