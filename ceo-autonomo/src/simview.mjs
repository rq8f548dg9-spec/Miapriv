/**
 * Vista di un'azienda simulata (collaudo con Claude nel ciclo).
 *
 * Un'azienda "simulata" non ha fonti: i suoi numeri li scrive il programma
 * di collaudo dal simulatore, con la stessa forma della vista che il motore
 * riceve dai dati reali. Per un'azienda reale o di prova questo modulo non
 * restituisce mai niente: i numeri veri vengono solo dalle fonti.
 */

import { ND } from './util.mjs'

const FILE = 'simulazione.json'
const KEEP_DAYS = 200

function snapshot(ctx) {
  return ctx.kind === 'simulata' ? ctx.read(FILE, null) : null
}

/** La vista completa del giorno (scritta nei giorni di giro), o null. */
export function simView(ctx, asOf) {
  const s = snapshot(ctx)
  return s?.views?.[asOf] ?? null
}

/** Valore di una metrica alla data, dalle misure giornaliere (l'ultima disponibile non successiva). */
export function simMetric(ctx, metric, asOf) {
  const s = snapshot(ctx)
  if (!s) return null
  const days = Object.keys(s.measures ?? {}).filter(d => d <= asOf).sort()
  if (!days.length) return { value: ND, sources: [] }
  const day = days.at(-1)
  const v = s.measures[day][metric]
  return { value: typeof v === 'number' ? v : ND, sources: [`simulazione:${day}`] }
}

/** Solo il programma di collaudo scrive qui. */
export function writeSimSnapshot(ctx, { asOf, measures, view = null }) {
  if (ctx.kind !== 'simulata') throw new Error('vista simulata su un\'azienda non simulata')
  const s = ctx.read(FILE, { measures: {}, views: {} })
  s.measures[asOf] = measures
  const days = Object.keys(s.measures).sort()
  for (const d of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete s.measures[d]
  // Le viste dei giri recenti restano: un ciclo interrotto si riprende con la vista della sua data.
  if (view) {
    s.views = { ...(s.views ?? {}), [asOf]: view }
    for (const d of Object.keys(s.views).sort().slice(0, -4)) delete s.views[d]
  }
  ctx.write(FILE, s)
}

const REPORTED = ['revenue', 'orders', 'customers', 'newCustomers', 'costs', 'adSpend', 'cash']

/** Le metriche del rapporto per un'azienda simulata: finestra del simulatore (14 giorni), etichettate come simulate. */
export function simMetricsView(ctx, asOf, windowDays = 14) {
  const s = snapshot(ctx)
  if (!s) return null
  const prevDay = new Date(Date.parse(`${asOf}T00:00:00Z`) - windowDays * 86400000).toISOString().slice(0, 10)
  const at = (metric, day) => simMetric(ctx, metric, day)
  const metrics = {}
  const previous = {}
  for (const m of ['revenue', 'refunds', 'netRevenue', 'orders', 'customers', 'newCustomers', 'avgOrderValue', 'costs', 'adSpend', 'cash', 'ownerPayments']) {
    if (!REPORTED.includes(m)) {
      metrics[m] = { value: ND, sources: [], missing: 'non simulato' }
      continue
    }
    const now = at(m, asOf)
    metrics[m] = { ...now, missing: now.value === ND ? 'nessun dato simulato' : null }
    previous[m] = at(m, prevDay)
  }
  return { currency: 'EUR', windowDays, simulated: true, metrics, previous }
}
