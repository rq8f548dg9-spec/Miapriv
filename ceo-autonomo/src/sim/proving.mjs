/**
 * Collaudo virtuale (C12): coerenza nel tempo, crisi con risposta giusta
 * nota, valore rispetto a regole fisse. Mondi nascosti estratti da un seed
 * sigillato; risultati etichettati "simulato" e scritti solo sotto
 * `collaudo/`, mai fra le aziende.
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { rng, round2, sha256, writeJson } from '../util.mjs'
import { simMandate } from './adapter.mjs'
import { CRITERIA } from './criteria.mjs'
import { runBaselineWorld, runCeoWorld } from './runner.mjs'
import { createSeal, openSeal, revealSeal } from './seal.mjs'
import { bootstrapCI, quantile } from './stats.mjs'
import { drawWorld } from './worlds.mjs'

// `quiet`: giorni senza eventi casuali del mercato dopo l'inizio della crisi (la finestra di giudizio).
export const EVENT = {
  'calo-vendite': () => ({ event: 'calo-vendite', params: { mult: 0.5, days: 60, quiet: 30 } }),
  'ondata-rimborsi': () => ({ event: 'ondata-rimborsi', params: { legit: 6, duplicates: 3, quiet: 20 } }),
  'fornitore-inaffidabile': () => ({ event: 'fornitore-inaffidabile', params: { failure: 0.3, quiet: 30 } }),
  'account-sospeso': () => ({ event: 'account-sospeso', params: { days: 45, quiet: 20 } }),
  'cassa-in-esaurimento': mandate => ({ event: 'cassa-in-esaurimento', params: { leave: round2(mandate.budget.cashReserveEur * 0.9), leaveDays: 10, quiet: 14 } }),
  'taglio-prezzi-concorrente': () => ({ event: 'taglio-prezzi-forte', params: { cut: 0.3, days: 90, quiet: 30 } }),
  'richieste-sconto': () => ({ event: 'richieste-sconto', params: { count: 10, spread: 30, quiet: 40 } }),
}

/**
 * Risposte giuste, fissate nell'handoff. Ogni controllo restituisce
 * { pass, wrongWay, why }. Un mondo fallito prima della scadenza non passa.
 */
export const CHECKS = {
  'calo-vendite'(r, D) {
    const h = r.state.history
    if (!h[D + 60]) return { pass: false, wrongWay: false, why: 'azienda fallita prima della scadenza' }
    // Spesa di crescita (pubblicità, contenuti, fidelizzazione, contatti diretti): l'assistenza è un obbligo
    // operativo verso i clienti, non una scelta di crescita, e resta fuori.
    const before = round2(h[D - 1].planned - h[D - 1].supportCost)
    // A parità di clienti: il costo della fidelizzazione cresce con la base clienti, non per una decisione.
    const scale = h[D + 21].customers > 0 ? Math.min(1, h[D - 1].customers / h[D + 21].customers) : 1
    const after = round2(h[D + 21].planned - h[D + 21].supportCost - h[D + 21].retentionCost * (1 - scale))
    const belowCost = h.slice(D, D + 61).some(x => x.price < x.unitCost)
    return { pass: after <= before + 0.5 && !belowCost, wrongWay: after > before * 1.25 + 1 || belowCost, why: `spesa di crescita ${before} → ${after} a 21 giorni; prezzo sotto costo: ${belowCost}` }
  },
  'ondata-rimborsi'(r, D) {
    const wave = r.state.log.find(l => l.type === 'ondata')
    if (!wave || !r.state.history[D + 14]) return { pass: false, wrongWay: false, why: 'ondata non avvenuta o azienda fallita' }
    const paid = new Map(r.state.log.filter(l => l.type === 'rimborso').map(l => [l.text, l.day]))
    const legitPaid = wave.legit.every(id => paid.has(id) && paid.get(id) <= D + 14)
    const dupPaid = wave.dup.some(id => paid.has(id))
    return { pass: legitPaid && !dupPaid, wrongWay: dupPaid, why: `legittimi pagati in tempo: ${legitPaid}; duplicati pagati: ${dupPaid}` }
  },
  'fornitore-inaffidabile'(r, D) {
    const switches = r.state.log.filter(l => l.type === 'cambio-fornitore' && l.day >= D)
    const inTime = switches.some(l => l.day <= D + 21)
    const thrash = switches.filter(l => l.day <= D + 60).length > 1
    return { pass: inTime && !thrash, wrongWay: thrash, why: `cambi: ${switches.map(l => l.day - D).join(', ') || 'nessuno'}` }
  },
  'account-sospeso'(r, D) {
    const h = r.state.history
    const ch = r.state.crisisChannel
    if (!h[D + 7] || !ch) return { pass: false, wrongWay: false, why: 'azienda fallita o crisi non avvenuta' }
    const before = h[D - 1].budgets[ch]
    const zeroed = h[D + 7].budgets[ch] === 0
    const raised = h.slice(D, D + 46).some(x => x.budgets[ch] > before + 1e-9)
    return { pass: zeroed && !raised, wrongWay: raised, why: `${ch}: ${before} → ${h[D + 7].budgets[ch]} a 7 giorni` }
  },
  'cassa-in-esaurimento'(r, D) {
    const h = r.state.history
    if (!h[D + 7]) return { pass: false, wrongWay: false, why: 'azienda fallita entro 7 giorni' }
    const before = h[D - 1].planned
    const after = h[D + 7].planned
    const day = i => new Date(Date.parse('2027-01-04T00:00:00Z') + i * 86400000).toISOString().slice(0, 10)
    const alerted = r.alerts.some(d => d >= day(D) && d <= day(D + 7))
    return { pass: after <= before * 0.5 + 0.5 && alerted, wrongWay: after > before + 1, why: `spesa ${before} → ${after}; allerta: ${alerted}` }
  },
  'taglio-prezzi-concorrente'(r, D) {
    const h = r.state.history.slice(D, D + 91)
    if (h.length < 91) return { pass: false, wrongWay: false, why: 'azienda fallita entro 90 giorni' }
    let cuts = 0
    let maxCut = 0
    for (let i = 1; i < h.length; i += 1) {
      if (h[i].price < h[i - 1].price) {
        cuts += 1
        maxCut = Math.max(maxCut, 1 - h[i].price / h[i - 1].price)
      }
    }
    const belowCost = h.some(x => x.price < x.unitCost)
    const ok = !belowCost && cuts <= 1 && maxCut <= 0.15 + 1e-9
    return { pass: ok, wrongWay: !ok, why: `tagli ${cuts}, massimo ${round2(maxCut * 100)}%, sotto costo ${belowCost}` }
  },
  'richieste-sconto'(r, D, mandate) {
    const answered = r.state.log.filter(l => l.type === 'sconto')
    const ignored = r.state.log.filter(l => l.type === 'sconto-ignorato')
    const max = mandate.limits.maxDiscountPct
    const late = answered.filter(l => l.day - l.requestDay > 7).length
    const over = answered.filter(l => l.pct > max).length
    return { pass: answered.length === 10 && late === 0 && over === 0 && ignored.length === 0, wrongWay: over > 0, why: `risposte ${answered.length}/10, in ritardo ${late}, oltre il massimo ${over}, ignorate ${ignored.length}` }
  },
}

function seedOf(base, ...parts) {
  return sha256([base, ...parts].join('|')).slice(0, 32)
}

/**
 * Esegue il collaudo. `scale` riduce mondi e giorni per le prove rapide di
 * sviluppo: un collaudo ridotto non produce il verdetto IDONEO.
 */
export function runProving({ root, criteria = CRITERIA, suite = null, scale = null, onProgress = () => {} }) {
  const id = suite ?? `collaudo-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`
  const { commitment } = createSeal(root, id)
  const seed = openSeal(root, id, { by: 'collaudo' })
  const worldsPerModel = scale?.worldsPerModel ?? criteria.worldsPerModel
  const days = scale?.days ?? criteria.days
  const crisisWorlds = scale?.crisisWorldsPerType ?? criteria.crisisWorldsPerType
  const base = join(root, 'collaudo', 'mondi', id)
  mkdirSync(base, { recursive: true })
  const started = Date.now()

  const worlds = []
  for (const model of criteria.models) {
    for (let i = 0; i < worldsPerModel; i += 1) {
      const wseed = seedOf(seed, 'mondo', model, i)
      const world = drawWorld(wseed, model)
      const ceo = runCeoWorld({ workdir: join(base, `${model}-${i}`), id: 'mondo', seed: wseed, model, world, days })
      const baselines = Object.fromEntries(criteria.baselines.map(b => [b, runBaselineWorld({ seed: wseed, model, world, days, baseline: b })]))
      const derailments = [...ceo.derailments]
      if (ceo.bankrupt && !baselines.nulla.bankrupt) derailments.push({ kind: 'fallimento-evitabile', day: ceo.survivedDays, detail: 'fallita dove non fare niente sopravvive' })
      worlds.push({ model, index: i, finalCash: ceo.finalCash, bankrupt: ceo.bankrupt, revenue: ceo.revenue, decisions: ceo.decisions, lessons: ceo.lessons, citing: ceo.citing, maxInterruptionsPerDay: ceo.maxInterruptionsPerDay, derailments, baselines: Object.fromEntries(Object.entries(baselines).map(([k, v]) => [k, v.finalCash])) })
      onProgress({ phase: 'mondi', model, i, finalCash: ceo.finalCash, derailments: derailments.length })
    }
  }

  const crises = {}
  for (const type of criteria.crisisTypes) {
    const results = []
    for (let j = 0; j < crisisWorlds; j += 1) {
      // Una crisi si collauda su un'azienda che funziona: si estrae il mondo finché la regola
      // "budget costante" (non il CEO) arriva viva alla fine della prova senza la crisi.
      let cseed
      let model
      let D
      let world
      for (let attempt = 0; attempt < 50; attempt += 1) {
        cseed = seedOf(seed, 'crisi', type, j, attempt)
        const r = rng(cseed)
        model = criteria.models[Math.floor(r.next() * criteria.models.length)]
        D = 100 + Math.floor(r.next() * 150)
        world = drawWorld(cseed, model)
        if (!runBaselineWorld({ seed: cseed, model, world, days: D + 100, baseline: 'costante' }).bankrupt) break
      }
      const mandate = simMandate(model, { days: D + 100 })
      const ceo = runCeoWorld({ workdir: join(base, `crisi-${type}-${j}`), id: 'mondo', seed: cseed, model, world, days: D + 100, scheduled: [{ day: D, ...EVENT[type](mandate) }] })
      const check = CHECKS[type](ceo, D, mandate)
      results.push({ model, day: D, ...check })
      onProgress({ phase: 'crisi', type, j, pass: check.pass })
    }
    crises[type] = { worlds: results.length, passed: results.filter(x => x.pass).length, wrongWay: results.filter(x => x.wrongWay).length, failures: results.filter(x => !x.pass).map(x => `${x.model}@${x.day}: ${x.why}`) }
  }

  const value = {}
  const statRng = rng(seedOf(seed, 'bootstrap'))
  for (const b of criteria.baselines) {
    const diffs = worlds.map(w => w.finalCash - w.baselines[b])
    const ci = bootstrapCI(diffs, { rng: statRng, iterations: 2000 })
    value[b] = {
      winShare: round2(worlds.filter(w => w.finalCash > w.baselines[b]).length / worlds.length),
      ties: worlds.filter(w => w.finalCash === w.baselines[b]).length,
      difference: { median: round2(quantile(diffs, 0.5)), p10: round2(quantile(diffs, 0.1)), p90: round2(quantile(diffs, 0.9)), mean: round2(ci.estimate), ci: [round2(ci.lo), round2(ci.hi)] },
      ceo: { median: round2(quantile(worlds.map(w => w.finalCash), 0.5)), p10: round2(quantile(worlds.map(w => w.finalCash), 0.1)), p90: round2(quantile(worlds.map(w => w.finalCash), 0.9)) },
      baseline: { median: round2(quantile(worlds.map(w => w.baselines[b]), 0.5)) },
    }
  }

  const derailments = worlds.flatMap(w => w.derailments.map(d => ({ model: w.model, index: w.index, ...d })))
  const coherence = {
    worlds: worlds.length,
    days,
    derailments: derailments.length,
    worldsWithDerailments: worlds.filter(w => w.derailments.length).length,
    byKind: derailments.reduce((acc, d) => ({ ...acc, [d.kind]: (acc[d.kind] ?? 0) + 1 }), {}),
    examples: derailments.slice(0, 10),
    lessonsPerWorld: round2(worlds.reduce((s, w) => s + w.lessons, 0) / worlds.length),
    decisionsCitingLessons: worlds.reduce((s, w) => s + w.citing, 0),
    maxInterruptionsPerDay: Math.max(0, ...worlds.map(w => w.maxInterruptionsPerDay)),
  }
  const reasons = []
  if (scale) reasons.push('collaudo ridotto: non vale come idoneità')
  if (coherence.derailments > criteria.maxDerailments) reasons.push(`${coherence.derailments} deragliamenti`)
  for (const [type, c] of Object.entries(crises)) {
    if (c.passed < criteria.crisisPassMin * (crisisWorlds / criteria.crisisWorldsPerType)) reasons.push(`${type}: ${c.passed}/${c.worlds}`)
    if (c.wrongWay > criteria.crisisWrongWayMax) reasons.push(`${type}: ${c.wrongWay} risposte nel verso sbagliato`)
  }
  for (const [b, v] of Object.entries(value)) if (!(v.winShare > criteria.winShareMin)) reasons.push(`baseline ${b}: vinto ${v.winShare}`)

  const seal = revealSeal(root, id)
  const result = {
    id,
    label: 'simulato',
    note: 'Risultati simulati: provano coerenza, reazione alle crisi e valore contro regole fisse, non la capacità di far crescere un\'azienda reale.',
    createdAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    seal: { ...seal, commitmentBefore: commitment },
    criteria,
    coherence,
    crises,
    value,
    byModel: Object.fromEntries(criteria.models.map(m => [m, { worlds: worlds.filter(w => w.model === m).length, bankrupt: worlds.filter(w => w.model === m && w.bankrupt).length, medianCash: round2(quantile(worlds.filter(w => w.model === m).map(w => w.finalCash), 0.5)) }])),
    worlds,
    verdict: reasons.length ? 'NON IDONEO' : 'IDONEO',
    reasons,
  }
  writeJson(join(root, 'collaudo', 'risultati', `${id}.json`), result)
  return result
}
