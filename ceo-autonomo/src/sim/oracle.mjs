/**
 * "Strategia che conosce il futuro" della prova C del collaudo finale
 * (docs/collaudo/CRITERI-FINALE.md): una griglia di politiche fisse applicate
 * dal giorno 14 entro lo stesso mandato e lo stesso tetto di spesa, e la
 * migliore scelta a posteriori su ciascun mondo.
 *
 * Non è una strategia eseguibile nella realtà: sceglie guardando l'esito.
 * Serve solo a dire se un fallimento del CEO era evitabile con le leve che
 * il mandato gli concede. Le funzioni di costruzione e scelta sono pure;
 * `runPolicyWorld` esegue il mondo come `runBaselineWorld`, con lo stesso
 * tetto (`cappedSpend`) e la stessa cadenza.
 */

import { round2 } from '../util.mjs'
import { CRITERIA } from './criteria.mjs'
import { applyAction, CHANNEL_NAMES, createMarket, MODELS, stepDay } from './market.mjs'
import { simMandate } from './adapter.mjs'
import { cappedSpend } from './runner.mjs'

// Valori della griglia, copiati dai criteri congelati.
export const AD_PCTS = Object.freeze([0, 5, 10, 20, 35, 50, 75, 100])
export const ALLOCATIONS = Object.freeze(['uniforme', ...CHANNEL_NAMES])
export const PRICE_LEVELS = Object.freeze(['min', '0.8x', '1x', '1.2x', 'max'])
export const SUPPORT_LEVELS = Object.freeze([0, 1, 2])

const WINDOW = 14

/** Prezzo di un livello della griglia, sempre fra minimo e massimo del mandato. */
export function priceFor(level, model, mandate) {
  const base = MODELS[model].price
  const { minEur, maxEur } = mandate.pricing
  const raw = { min: minEur, '0.8x': base * 0.8, '1x': base, '1.2x': base * 1.2, max: maxEur }[level]
  if (raw === undefined) throw new Error(`livello di prezzo sconosciuto: ${level}`)
  return round2(Math.min(maxEur, Math.max(minEur, raw)))
}

/** Tutte le combinazioni della griglia, nell'ordine budget → allocazione → prezzo → assistenza. */
export function oracleGrid(model, mandate) {
  const out = []
  for (const adPct of AD_PCTS) {
    for (const allocation of ALLOCATIONS) {
      for (const priceLevel of PRICE_LEVELS) {
        for (const support of SUPPORT_LEVELS) {
          out.push({ adPct, allocation, priceLevel, price: priceFor(priceLevel, model, mandate), support })
        }
      }
    }
  }
  return out
}

/** Budget pubblicitario giornaliero per canale di una combinazione. */
export function adBudgets(combo, mandate) {
  const total = (combo.adPct / 100) * (mandate.budget.monthlyEur / 30)
  if (combo.allocation === 'uniforme') return Object.fromEntries(CHANNEL_NAMES.map(c => [c, round2(total / CHANNEL_NAMES.length)]))
  if (!CHANNEL_NAMES.includes(combo.allocation)) throw new Error(`allocazione sconosciuta: ${combo.allocation}`)
  return Object.fromEntries(CHANNEL_NAMES.map(c => [c, c === combo.allocation ? round2(total) : 0]))
}

/** Le azioni del mondo che fissano la politica: si rimettono uguali a ogni giro. */
export function policyActions(combo, mandate) {
  return [
    ...Object.entries(adBudgets(combo, mandate)).map(([channel, dailyEur]) => ({ kind: 'set_ad_budget', channel, dailyEur })),
    { kind: 'set_price', price: combo.price },
    { kind: 'set_support_level', level: combo.support },
  ]
}

export const comboLabel = c => `pubblicità ${c.adPct}% ${c.allocation}, prezzo ${c.priceLevel} (${c.price}), assistenza ${c.support}`

/**
 * Ordine dei risultati: chi sopravvive prima, poi la cassa finale più alta,
 * poi (fra le fallite, tutte a cassa 0) chi resiste più giorni.
 */
export function compareOutcomes(a, b) {
  if (a.bankrupt !== b.bankrupt) return a.bankrupt ? 1 : -1
  if (a.finalCash !== b.finalCash) return b.finalCash - a.finalCash
  return b.survivedDays - a.survivedDays
}

/** La migliore combinazione a posteriori; a parità vale la prima della griglia. */
export function bestOutcome(results) {
  let best = null
  for (const r of results) if (!best || compareOutcomes(r, best) < 0) best = r
  return best
}

/** Esegue una politica fissa su un mondo, come le regole semplici: dal giorno 14, ogni `cadence` giorni. */
export function runPolicyWorld({ seed, model, world, days, combo, capital = CRITERIA.capital, cadence = CRITERIA.cadenceDays, scheduled = [] }) {
  const mandate = simMandate(model, { capital, days })
  const state = createMarket({ seed, model, capital, days, world, scheduled })
  const actions = policyActions(combo, mandate)
  for (let day = 0; day < days && !state.bankrupt; day += 1) {
    if (day >= WINDOW && day % cadence === 0) for (const a of actions) applyAction(state, a)
    stepDay(state, cappedSpend(state, mandate.budget.monthlyEur))
  }
  return {
    finalCash: state.bankrupt ? 0 : round2(state.cash),
    bankrupt: state.bankrupt,
    survivedDays: state.bankrupt ? state.bankruptDay : days,
    revenue: round2(state.history.reduce((s, h) => s + h.revenue, 0)),
    state,
  }
}
