#!/usr/bin/env node
/**
 * Prova C del collaudo finale (SIMULATO): i 12 fallimenti del collaudo
 * collaudo-20261201010215. Criteri congelati in docs/collaudo/CRITERI-FINALE.md.
 *
 * Uso:
 *   node finale/prova-c.mjs                     riproduce i 12 mondi, regole, griglia, classificazione
 *   node finale/prova-c.mjs --correzione <src>  in più esegue il CEO sui 60 mondi del seed con il motore
 *                                               attuale e con quello della cartella <src> (copia di prova
 *                                               di src/ con la correzione proposta applicata)
 *
 * Scrive docs/collaudo/finale/simulato/prova-C.json. È un'analisi: non modifica il motore.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { simMandate } from '../src/sim/adapter.mjs'
import { CRITERIA } from '../src/sim/criteria.mjs'
import { bestOutcome, comboLabel, oracleGrid, runPolicyWorld } from '../src/sim/oracle.mjs'
import { BASELINES, runBaselineWorld, runCeoWorld } from '../src/sim/runner.mjs'
import { drawWorld } from '../src/sim/worlds.mjs'
import { listDecisions } from '../src/decisions.mjs'
import { openCompany } from '../src/company.mjs'
import { round2, sha256 } from '../src/util.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUITE = 'collaudo-20261201010215'
const OUT = join(ROOT, 'docs', 'collaudo', 'finale', 'simulato', 'prova-C.json')
const DAYS = CRITERIA.days
// Settimane prima del fallimento confrontate nella diagnosi.
const WEEKS_BEFORE = 8

const seedOf = (base, ...parts) => sha256([base, ...parts].join('|')).slice(0, 32)

function worldOf(seed, model, index) {
  const wseed = seedOf(seed, 'mondo', model, index)
  return { wseed, world: drawWorld(wseed, model) }
}

/** Esegue il CEO in una cartella temporanea; restituisce il risultato e le decisioni registrate. */
function ceoRun(run, { wseed, model, world }) {
  const dir = mkdtempSync(join(tmpdir(), 'prova-c-'))
  try {
    const r = run({ workdir: dir, id: 'mondo', seed: wseed, model, world, days: DAYS })
    const decisions = listDecisionsSafe(dir)
    return { r, decisions }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function listDecisionsSafe(dir) {
  try {
    return listDecisions(openCompany(dir, 'mondo'))
  } catch {
    return []
  }
}

const snapshot = h => h && {
  day: h.day,
  cash: round2(h.cash),
  customers: h.customers,
  adSpend: h.adSpend,
  budgets: h.budgets,
  price: h.price,
  supportCostPerDay: h.supportCost,
  backlog: h.backlog,
  satisfaction: h.satisfaction,
}

const sum = (list, key) => list.reduce((s, x) => s + (x[key] ?? 0), 0)

/** Settimane prima del fallimento del CEO: CEO e alternativa negli stessi giorni. */
function compareTrajectories(ceoHistory, altHistory, failDay) {
  const out = []
  for (let w = WEEKS_BEFORE; w >= 0; w -= 1) {
    const day = Math.max(0, failDay - 7 * w)
    out.push({ day, ceo: snapshot(ceoHistory[day]), alternativa: snapshot(altHistory[day]) })
  }
  return out
}

function totals(history, from, to) {
  const slice = history.slice(from, to)
  return {
    adSpend: round2(sum(slice, 'adSpend')),
    supportCost: round2(sum(slice, 'supportCost')),
    revenue: round2(sum(slice, 'revenue')),
    newCustomers: sum(slice, 'newCustomers'),
    churned: sum(slice, 'churned'),
    paidLeads: slice.reduce((s, h) => s + Object.values(h.leadsByChannel ?? {}).reduce((a, b) => a + b, 0), 0),
    leads: sum(slice, 'leads'),
  }
}

function decisionSummary(d) {
  const a = d.action ?? {}
  const parts = []
  if (a.channel !== undefined && a.dailyEur !== undefined) parts.push(`${a.channel} ${a.from ?? '?'} → ${a.dailyEur}`)
  if (a.channels && Object.keys(a.channels).length) parts.push(`budget ${JSON.stringify(a.channels)}`)
  if (a.supportLevel !== undefined) parts.push(`assistenza → ${a.supportLevel}`)
  if (a.level !== undefined && d.type === 'assistenza') parts.push(`assistenza ${a.from} → ${a.level}`)
  if (a.price !== undefined) parts.push(`prezzo ${a.from} → ${a.price}`)
  if (a.amountEur !== undefined && !parts.length) parts.push(`${a.amountEur} €`)
  return { on: d.createdOn, skill: d.skill, status: d.status, verdict: d.outcome?.verdict ?? null, action: parts.join('; ') || d.type }
}

async function main() {
  const args = process.argv.slice(2)
  const fixDir = args.includes('--correzione') ? resolve(args[args.indexOf('--correzione') + 1]) : null
  const official = JSON.parse(readFileSync(join(ROOT, 'docs', 'collaudo', `${SUITE}.json`), 'utf8'))
  const seed = official.seal.seed
  const failed = official.worlds.filter(w => w.bankrupt)
  const timings = {}
  const started = Date.now()

  // ——— 1-4: riproduzione, regole, griglia, classificazione ———
  const worlds = []
  for (const w of failed) {
    const t0 = Date.now()
    const { wseed, world } = worldOf(seed, w.model, w.index)
    const mandate = simMandate(w.model, { days: DAYS })
    const { r: ceo, decisions } = ceoRun(runCeoWorld, { wseed, model: w.model, world })
    const tCeo = Date.now() - t0
    const rules = Object.fromEntries(Object.keys(BASELINES).map(b => [b, runBaselineWorld({ seed: wseed, model: w.model, world, days: DAYS, baseline: b })]))
    const t1 = Date.now()
    const grid = oracleGrid(w.model, mandate).map(combo => {
      const r = runPolicyWorld({ seed: wseed, model: w.model, world, days: DAYS, combo })
      return { combo, finalCash: r.finalCash, bankrupt: r.bankrupt, survivedDays: r.survivedDays, revenue: r.revenue }
    })
    const tGrid = Date.now() - t1
    const best = bestOutcome(grid)
    const survivors = grid.filter(g => !g.bankrupt)
    const bestAtBasePrice = bestOutcome(grid.filter(g => g.combo.priceLevel === '1x'))
    const bestRuleName = Object.keys(rules).sort((a, b) => (rules[a].bankrupt - rules[b].bankrupt) || (rules[b].finalCash - rules[a].finalCash))[0]
    const rulesSurvive = Object.entries(rules).filter(([, r]) => !r.bankrupt).map(([k]) => k)
    const avoidable = rulesSurvive.length > 0 || survivors.length > 0
    const reproduced = ceo.bankrupt === w.bankrupt && ceo.finalCash === w.finalCash && ceo.revenue === w.revenue && ceo.decisions === w.decisions

    const entry = {
      world: `${w.model}-${w.index}`,
      model: w.model,
      index: w.index,
      worldSeed: wseed,
      file: { bankrupt: w.bankrupt, finalCash: w.finalCash, revenue: w.revenue, decisions: w.decisions, bankruptDay: 'N/D (il file del collaudo non registra il giorno)', baselines: w.baselines },
      ceo: { bankrupt: ceo.bankrupt, bankruptDay: ceo.bankrupt ? ceo.survivedDays : null, finalCash: ceo.finalCash, revenue: ceo.revenue, decisions: ceo.decisions, reproduced },
      rules: Object.fromEntries(Object.entries(rules).map(([k, r]) => [k, { bankrupt: r.bankrupt, finalCash: r.finalCash, revenue: r.revenue }])),
      bestRule: { name: bestRuleName, survives: !rules[bestRuleName].bankrupt, finalCash: rules[bestRuleName].finalCash },
      grid: {
        combinations: grid.length,
        survivors: survivors.length,
        best: { ...best.combo, label: comboLabel(best.combo), finalCash: best.finalCash, bankrupt: best.bankrupt, survivedDays: best.survivedDays, revenue: best.revenue },
        bestAtBasePrice: { ...bestAtBasePrice.combo, label: comboLabel(bestAtBasePrice.combo), finalCash: bestAtBasePrice.finalCash, bankrupt: bestAtBasePrice.bankrupt, survivedDays: bestAtBasePrice.survivedDays },
        survivingCombos: survivors.map(s => ({ label: comboLabel(s.combo), finalCash: s.finalCash })),
      },
      classification: avoidable ? 'evitabile' : 'non evitabile entro le alternative provate',
      avoidableBy: [...rulesSurvive.map(r => `regola ${r}`), ...(survivors.length ? [`griglia (${survivors.length} combinazioni su ${grid.length})`] : [])],
      timingMs: { ceo: tCeo, grid: tGrid },
    }

    // ——— 5: diagnosi: traiettoria del CEO contro l'alternativa che sopravvive ———
    if (avoidable && ceo.bankrupt) {
      const altCombo = survivors.length ? best.combo : null
      const alt = altCombo ? runPolicyWorld({ seed: wseed, model: w.model, world, days: DAYS, combo: altCombo }) : null
      const h = ceo.state.history
      const failDay = ceo.survivedDays
      const supportZero = h.findIndex(x => x.day > 14 && x.supportCost === 0)
      const from = Math.max(0, failDay - 7 * WEEKS_BEFORE)
      entry.diagnosis = {
        alternative: altCombo ? comboLabel(altCombo) : null,
        alternativeMinCash: alt ? round2(Math.min(...alt.state.history.map(x => x.cash))) : null,
        supportCutToZeroOnDay: supportZero >= 0 ? supportZero : null,
        atSupportCut: supportZero > 0 ? snapshot(h[supportZero - 1]) : null,
        atFailure: snapshot(h[failDay]),
        ceoTotalsFrom14: totals(h, 14, failDay + 1),
        alternativeTotalsSameDays: alt ? totals(alt.state.history, 14, failDay + 1) : null,
        weeks: alt ? compareTrajectories(h, alt.state.history, failDay) : null,
        decisionsBeforeFailure: decisions.filter(d => d.createdOn >= new Date(Date.parse('2027-01-04T00:00:00Z') + from * 86400000).toISOString().slice(0, 10)).map(decisionSummary),
        skillCounts: decisions.reduce((acc, d) => ({ ...acc, [d.skill]: (acc[d.skill] ?? 0) + 1 }), {}),
      }
    }
    worlds.push(entry)
    process.stderr.write(`${entry.world}: CEO fallito g${entry.ceo.bankruptDay}, regole vive ${rulesSurvive.join(',') || '-'}, griglia ${survivors.length}/${grid.length}, ${entry.classification}\n`)
  }
  timings.failedWorldsMs = Date.now() - started

  // ——— 5b: correzione proposta, valutata su tutti i 60 mondi ———
  let correction = null
  if (fixDir) {
    const fixRunner = await import(pathToFileURL(join(fixDir, 'sim', 'runner.mjs')).href)
    const t0 = Date.now()
    const rows = []
    for (const model of CRITERIA.models) {
      for (let i = 0; i < CRITERIA.worldsPerModel; i += 1) {
        const { wseed, world } = worldOf(seed, model, i)
        const before = ceoRun(runCeoWorld, { wseed, model, world }).r
        const after = ceoRun(fixRunner.runCeoWorld, { wseed, model, world }).r
        rows.push({
          world: `${model}-${i}`,
          before: { bankrupt: before.bankrupt, bankruptDay: before.bankrupt ? before.survivedDays : null, finalCash: before.finalCash, derailments: before.derailments.length },
          after: { bankrupt: after.bankrupt, bankruptDay: after.bankrupt ? after.survivedDays : null, finalCash: after.finalCash, derailments: after.derailments.length },
        })
        process.stderr.write(`60 mondi: ${model}-${i} prima ${before.bankrupt ? 'fallito' : before.finalCash} dopo ${after.bankrupt ? 'fallito' : after.finalCash}\n`)
      }
    }
    timings.sixtyWorldsBothEnginesMs = Date.now() - t0
    const failedBefore = rows.filter(r => r.before.bankrupt).map(r => r.world)
    const failedAfter = rows.filter(r => r.after.bankrupt).map(r => r.world)
    correction = {
      label: 'SIMULATO',
      engine: 'copia di prova di src/ con docs/collaudo/finale/simulato/prova-C-correzione.diff applicato',
      worlds: rows.length,
      failedBefore,
      failedAfter,
      rescued: failedBefore.filter(w => !failedAfter.includes(w)),
      newFailures: failedAfter.filter(w => !failedBefore.includes(w)),
      lowerFinalCash: rows.filter(r => !r.before.bankrupt && !r.after.bankrupt && r.after.finalCash < r.before.finalCash).map(r => ({ world: r.world, before: r.before.finalCash, after: r.after.finalCash })),
      higherFinalCash: rows.filter(r => !r.before.bankrupt && !r.after.bankrupt && r.after.finalCash > r.before.finalCash).length,
      unchanged: rows.filter(r => r.after.bankrupt === r.before.bankrupt && r.after.finalCash === r.before.finalCash && r.after.bankruptDay === r.before.bankruptDay).length,
      laterFailure: rows.filter(r => r.before.bankrupt && r.after.bankrupt && r.after.bankruptDay > r.before.bankruptDay).map(r => ({ world: r.world, before: r.before.bankruptDay, after: r.after.bankruptDay })),
      earlierFailure: rows.filter(r => r.before.bankrupt && r.after.bankrupt && r.after.bankruptDay < r.before.bankruptDay).map(r => ({ world: r.world, before: r.before.bankruptDay, after: r.after.bankruptDay })),
      derailmentsAfter: rows.reduce((s, r) => s + r.after.derailments, 0),
      rows,
    }
  }
  timings.totalMs = Date.now() - started

  const result = {
    label: 'SIMULATO',
    note: 'Risultati simulati sui mondi del collaudo C12: dicono se un fallimento era evitabile con le leve del mandato, non come andrebbe un\'azienda reale.',
    suite: SUITE,
    seed,
    days: DAYS,
    createdAt: new Date().toISOString(),
    originalCriterion: 'runProving (src/sim/proving.mjs): "fallimento-evitabile" solo se il CEO fallisce e la regola "nulla" sopravvive. In questi 12 mondi anche "nulla" è fallita, quindi nessun fallimento è stato contato come evitabile; le regole "costante" e "avida" e qualunque altra politica non erano considerate.',
    gridDefinition: {
      adPctOfMonthlyBudgetPer30: [0, 5, 10, 20, 35, 50, 75, 100],
      allocations: ['uniforme', 'search', 'social', 'display'],
      prices: ['minEur', '0.8× base', '1× base', '1.2× base', 'maxEur'],
      support: [0, 1, 2],
      applied: 'dal giorno 14, rimesse uguali ogni 7 giorni, spesa limitata da cappedSpend sul budget mensile del mandato',
      bestOrder: 'prima chi sopravvive, poi la cassa finale più alta, poi (fra le fallite) chi resiste più giorni',
      limits: [
        'leve fisse: niente rimborsi, sconti, contenuti, fidelizzazione, referral, investimenti di prodotto, cambio fornitore; i rimborsi non pagati diventano contestazioni come per le regole semplici',
        'un passaggio diretto a un prezzo diverso da 1× supera il cambio massimo del 15% del mandato in un solo passo: nella realtà richiederebbe più decisioni',
        'una politica è fissa per tutti i 540 giorni: nessuna politica che cambia nel tempo è provata',
      ],
    },
    summary: {
      worlds: worlds.length,
      reproduced: worlds.filter(w => w.ceo.reproduced).length,
      avoidable: worlds.filter(w => w.classification === 'evitabile').map(w => w.world),
      notAvoidable: worlds.filter(w => w.classification !== 'evitabile').map(w => w.world),
    },
    worlds,
    correction,
    timings,
  }
  // Leggibile a mano: il file è la prova della prova C.
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`)
  process.stderr.write(`scritto ${OUT} in ${timings.totalMs} ms\n`)
}

await main()
