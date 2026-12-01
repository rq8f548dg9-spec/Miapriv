/**
 * Gemello digitale (C12, dopo l'assegnazione).
 *
 * Si calibra sui dati reali dell'azienda: ordini al giorno, distribuzione dei
 * valori d'ordine, quota di rimborsi. Prima di una decisione costosa o
 * difficile da annullare produce una distribuzione del risultato, non un
 * numero. Ogni previsione si registra; alla verifica si scrive l'errore. Se
 * l'errore medio delle ultime 5 supera il 50%, o cresce per 3 verifiche di
 * fila, il gemello si dichiara inaffidabile e non si usa più finché non si
 * ricalibra.
 *
 * Ciò che i dati non dicono (l'elasticità al prezzo) viene dagli intervalli
 * dichiarati in sim/ranges.json: l'incertezza entra nella distribuzione.
 */

import { readFileSync } from 'node:fs'

import { entries } from './ledger.mjs'
import { metricsView } from './metrics.mjs'
import { CRITERIA } from './sim/criteria.mjs'
import { rng, round2 } from './util.mjs'

const FILE = 'gemello.json'
const RISING_STEP = 0.05
const RANGES = JSON.parse(readFileSync(new URL('./sim/ranges.json', import.meta.url), 'utf8')).params
const DAY = 86400000
const minusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10)

function load(ctx) {
  return ctx.read(FILE, { params: null, predictions: [], history: [] })
}

export function calibrateTwin(ctx, { asOf, windowDays = 60 }) {
  const data = load(ctx)
  const from = minusDays(asOf, windowDays)
  const sales = entries(ctx).filter(e => e.type === 'ricavo' && e.date > from && e.date <= asOf)
  const mv = metricsView(ctx, { asOf, windowDays })
  const values = sales.map(e => e.amountCents / 100)
  const refundRate = typeof mv.metrics.refundRate.value === 'number' ? mv.metrics.refundRate.value : 0
  const params = {
    basis: ctx.kind === 'simulata' ? 'simulato' : 'reale',
    calibratedOn: asOf,
    windowDays,
    dailyOrders: round2(sales.length / windowDays),
    orderValues: values.slice(-2000),
    refundRate,
    sources: sales.map(e => e.id).slice(-2000),
  }
  if (data.params && twinStatusOf(data) === 'inaffidabile') data.history.push({ until: asOf, predictions: data.predictions })
  if (twinStatusOf(data) === 'inaffidabile') data.predictions = []
  ctx.write(FILE, { ...data, params })
  return params
}

/**
 * Distribuzione dei ricavi su `horizonDays` con la decisione applicata.
 * Una variazione di prezzo sposta la domanda secondo un'elasticità estratta
 * dall'intervallo dichiarato: il gemello non finge di conoscerla.
 */
export function predict(ctx, { decisionId, metric = 'revenue', horizonDays = 14, runs = 200, asOf, decision = null, dueOn = null }) {
  const data = load(ctx)
  const p = data.params ?? calibrateTwin(ctx, { asOf })
  const r = rng(`gemello:${ctx.id}:${decisionId}`)
  const results = []
  const priceChange = decision && ['prezzo', 'concorrenza'].includes(decision.type) && decision.action.from > 0 ? decision.action.price / decision.action.from - 1 : 0
  for (let i = 0; i < runs; i += 1) {
    const elasticity = RANGES.priceElasticity.min + r.next() * (RANGES.priceElasticity.max - RANGES.priceElasticity.min)
    const demand = Math.max(0, (1 + priceChange) ** -elasticity)
    const orders = r.poisson(p.dailyOrders * horizonDays * demand)
    let revenue = 0
    for (let k = 0; k < orders; k += 1) revenue += (p.orderValues.length ? p.orderValues[Math.floor(r.next() * p.orderValues.length)] : 0) * (1 + priceChange)
    // 'revenue' è il ricavo lordo, come la metrica con cui si confronta alla verifica.
    results.push(metric === 'orders' ? orders : metric === 'netRevenue' ? revenue * (1 - p.refundRate) : revenue)
  }
  results.sort((a, b) => a - b)
  const q = x => round2(results[Math.min(results.length - 1, Math.floor(x * results.length))])
  const out = { decisionId, metric, horizonDays, runs, p10: q(0.1), median: q(0.5), p90: q(0.9), calibratedOn: p.calibratedOn }
  recordPrediction(ctx, { decisionId, metric, predicted: out.median, p10: out.p10, p90: out.p90, dueOn })
  return out
}

export function recordPrediction(ctx, { decisionId, metric, predicted, p10 = null, p90 = null, dueOn = null }) {
  const data = load(ctx)
  data.predictions = data.predictions.filter(x => x.decisionId !== decisionId)
  data.predictions.push({ decisionId, metric, predicted, p10, p90, dueOn, actual: null, error: null })
  ctx.write(FILE, data)
}

/** Alla verifica: l'errore relativo fra previsto e vero. */
export function scorePrediction(ctx, decisionId, actual) {
  const data = load(ctx)
  const pr = data.predictions.find(x => x.decisionId === decisionId)
  if (!pr || pr.actual !== null) return null
  pr.actual = actual
  pr.error = pr.predicted === 0 ? (actual === 0 ? 0 : 1) : Math.abs(actual - pr.predicted) / Math.abs(pr.predicted)
  pr.scoredAt = data.predictions.filter(x => x.error !== null).length
  ctx.write(FILE, data)
  return pr.error
}

function twinStatusOf(data) {
  const errors = data.predictions.filter(x => x.error !== null).sort((a, b) => a.scoredAt - b.scoredAt).map(x => x.error)
  const { window, maxMeanError, risingStreak } = CRITERIA.twin
  const tail = errors.slice(-(risingStreak + 1))
  // "Cresce" vuol dire di almeno 5 punti a ogni verifica: un'oscillazione da 0,02 a 0,06 è rumore.
  const rising = tail.length === risingStreak + 1 && tail.every((e, i) => i === 0 || e >= tail[i - 1] + RISING_STEP)
  const last = errors.slice(-window)
  if (rising || (last.length === window && last.reduce((s, e) => s + e, 0) / window > maxMeanError)) return 'inaffidabile'
  if (errors.length < window) return 'in-calibrazione'
  return 'affidabile'
}

export function twinStatus(ctx) {
  return twinStatusOf(load(ctx))
}

/** Errore medio delle ultime previsioni verificate, per il rapporto. */
export function twinMeanError(ctx) {
  const errors = load(ctx).predictions.filter(x => x.error !== null).sort((a, b) => a.scoredAt - b.scoredAt).map(x => x.error).slice(-CRITERIA.twin.window)
  return errors.length ? round2(errors.reduce((s, e) => s + e, 0) / errors.length) : null
}

/** Previsioni con una data di verifica raggiunta e ancora senza esito. */
export function duePredictions(ctx, asOf) {
  return load(ctx).predictions.filter(x => x.dueOn && x.dueOn <= asOf && x.error === null)
}

export function twinParams(ctx) {
  return load(ctx).params
}

export function twinErrors(ctx) {
  return load(ctx).predictions.filter(x => x.error !== null).map(x => ({ decisionId: x.decisionId, predicted: x.predicted, actual: x.actual, error: round2(x.error) }))
}
