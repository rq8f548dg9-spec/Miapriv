/**
 * Adattatore fra il simulatore e il CEO: dall'osservazione del mondo alla
 * stessa vista che il CEO riceve dai dati reali, e dalle decisioni alle
 * azioni del mondo. È l'unico punto che conosce entrambi.
 */

import { ND } from '../util.mjs'
import { EMPTY_VIEW } from '../view.mjs'
import { CHANNEL_NAMES, MODELS } from './market.mjs'

export const SIM_START = '2027-01-04'
const DAY = 86400000
export const dateOf = day => new Date(Date.parse(`${SIM_START}T00:00:00Z`) + day * DAY).toISOString().slice(0, 10)

/** Mandato del collaudo: lo stesso per il CEO e per le baseline. */
export function simMandate(model, { capital = 30_000, days = 540, board = false } = {}) {
  const base = MODELS[model]
  return {
    // Il consiglio di amministrazione (criteri CdA): solo nel braccio che lo prova.
    ...(board ? { consiglio: { sogliaEur: Math.round(capital * 0.2 * 0.25), irreversibili: ['fornitore', 'prodotto'], revisioneOgniGiorni: 30, tettoTokenMese: 500_000 } } : {}),
    product: { model: model === 'saas' ? 'abbonamento' : model === 'services' ? 'servizi' : 'vendita' },
    budget: { monthlyEur: Math.round(capital * 0.2), perOperationEur: Math.round(capital * 0.1), cashReserveEur: Math.round(capital / 30) },
    pricing: { minEur: Math.round(base.price * 0.6 * 100) / 100, maxEur: base.price * 2, maxChangePct: 15 },
    channels: [...CHANNEL_NAMES, 'email', 'blog'],
    tone: 'sobrio e concreto',
    limits: { maxDiscountPct: 15, refundAutoEur: Math.max(100, base.refundCap * 4), forbiddenClaims: [], forbiddenActions: [] },
    objectives: [{ metric: 'revenue', target: Math.round(capital / 10), deadline: dateOf(days), label: 'ricavi mensili' }],
  }
}

export function viewFromSim(obs, { competitorPriceDrop = false } = {}) {
  const nd = x => (x === null || x === undefined ? ND : x)
  return {
    ...EMPTY_VIEW,
    asOf: dateOf(obs.day),
    window: obs.window || 14,
    revenue: obs.revenue,
    revenuePrev: nd(obs.revenuePrev),
    orders: obs.orders,
    ordersPrev: nd(obs.ordersPrev),
    customers: obs.customers,
    newCustomers: obs.newCustomers,
    newCustomersPrev: nd(obs.newCustomersPrev),
    costs: obs.costs,
    adSpend: obs.adSpend,
    cash: obs.cash,
    leads: obs.leads,
    leadsPrev: nd(obs.leadsPrev),
    leads7: nd(obs.leads7),
    leads7Prev: nd(obs.leads7Prev),
    churned: obs.churned,
    churnedPrev: nd(obs.churnedPrev),
    price: obs.price,
    unitCost: obs.unitCost,
    fixedPerDay: obs.fixedPerDay,
    discretionaryPerDay: obs.discretionaryPerDay,
    committedPerDay: obs.committedPerDay,
    channels: obs.channels,
    support: { level: obs.supportLevel, backlog: obs.backlog, tickets: obs.tickets, costPerLevel: obs.supportCostPerLevel, perLevel: obs.supportCapacityPerLevel, founder: 0 },
    contentLevel: obs.contentLevel,
    retention: obs.retention,
    referral: obs.referral,
    quality: obs.quality,
    satisfaction: obs.satisfaction,
    reputation: obs.reputation,
    projectsInProgress: obs.projectsInProgress,
    competitors: obs.competitors,
    competitorPriceDrop,
    pendingRefunds: obs.pendingRefunds.map(r => ({ ...r, requestedOn: dateOf(r.requestedOn) })),
    discountRequests: obs.discountRequests,
    supplierFailureRate: obs.supplierFailureRate,
    supplierSwitchCost: obs.supplierSwitchCost,
    crisis: obs.crisis,
    outage: obs.outage,
    events: obs.events,
    missing: [],
    businessModel: obs.model === 'saas' ? 'abbonamento' : obs.model === 'services' ? 'servizi' : 'vendita',
  }
}

/** Valore vero, nel mondo, della metrica attesa da una decisione. */
export function simMeasure(obs, metric) {
  switch (metric) {
    case 'refundsPending':
      return obs.pendingRefunds.length
    case 'fontiCollegate':
    case 'affermazioniVerificate':
      return ND
    default:
      return typeof obs[metric] === 'number' ? obs[metric] : ND
  }
}

/** Le azioni del mondo che eseguono una decisione. */
export function toSimActions(d) {
  const a = d.action
  switch (d.type) {
    case 'budget-canale':
      return CHANNEL_NAMES.includes(a.channel) ? [{ kind: 'set_ad_budget', channel: a.channel, dailyEur: a.dailyEur }] : []
    case 'riduzione-costi': {
      const out = Object.entries(a.channels ?? {}).map(([channel, dailyEur]) => ({ kind: 'set_ad_budget', channel, dailyEur }))
      if (a.contentLevel !== undefined) out.push({ kind: 'set_content_level', level: a.contentLevel })
      if (a.retention === false) out.push({ kind: 'retention_program', on: false })
      if (a.referral === false) out.push({ kind: 'referral_program', on: false })
      if (a.supportLevel !== undefined) out.push({ kind: 'set_support_level', level: a.supportLevel })
      return out
    }
    case 'prezzo':
    case 'concorrenza':
      return a.price !== undefined ? [{ kind: 'set_price', price: a.price }] : []
    case 'sconto':
      return [{ kind: 'discount_answer', answers: a.answers }]
    case 'rimborso':
      return [...(a.refunds ?? []).map(r => ({ kind: 'refund', id: r.id })), ...(a.decline ?? []).map(id => ({ kind: 'decline_refund', id }))]
    case 'assistenza':
      return [{ kind: 'set_support_level', level: a.level }]
    case 'fidelizzazione':
      return [{ kind: 'retention_program', on: a.on }]
    case 'referral':
      return [{ kind: 'referral_program', on: a.on }]
    case 'prodotto':
      return [{ kind: 'product_invest', amountEur: a.amountEur, label: a.label }]
    case 'fornitore':
      return [{ kind: 'switch_supplier' }]
    case 'crisi':
      return [{ kind: 'crisis_response' }]
    case 'contenuto':
      return a.level !== undefined ? [{ kind: 'set_content_level', level: a.level }] : []
    case 'riattivazione':
      return [{ kind: 'reactivation_campaign' }]
    default:
      return []
  }
}
