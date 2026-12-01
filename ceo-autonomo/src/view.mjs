/**
 * Vista astratta su cui decide il motore (src/core.mjs).
 *
 * È la stessa nel mondo reale e nel collaudo virtuale: qui nasce dalle
 * metriche con provenienza, nel collaudo da `src/sim/adapter.mjs`. Il
 * motore non sa da dove arriva: per questo ciò che si collauda in virtuale è
 * lo stesso codice che decide sui dati veri. Ciò che non è collegato è N/D.
 */

import { ND } from './util.mjs'

export const EMPTY_VIEW = {
  asOf: null,
  window: 14,
  revenue: ND,
  revenuePrev: ND,
  refunds: ND,
  orders: ND,
  ordersPrev: ND,
  customers: ND,
  newCustomers: ND,
  newCustomersPrev: ND,
  avgOrderValue: ND,
  refundRate: ND,
  costs: ND,
  adSpend: ND,
  cash: ND,
  leads: ND,
  leadsPrev: ND,
  leads7: ND,
  leads7Prev: ND,
  churned: ND,
  churnedPrev: ND,
  price: ND,
  unitCost: ND,
  fixedPerDay: ND,
  discretionaryPerDay: ND,
  committedPerDay: ND,
  monthBudgetLeftEur: ND,
  channels: ND,
  support: ND,
  contentLevel: ND,
  retention: ND,
  referral: ND,
  quality: ND,
  satisfaction: ND,
  reputation: ND,
  projectsInProgress: ND,
  competitors: ND,
  competitorPriceDrop: false,
  pendingRefunds: [],
  discountRequests: [],
  supplierFailureRate: ND,
  crisis: false,
  outage: false,
  events: [],
  missing: [],
  claimsUnverified: 0,
  daysSinceResearch: ND,
}

/** Dalla vista delle metriche (metrics.mjs) alla vista del motore. */
export function viewFromMetrics(mv, extra = {}) {
  const v = name => mv.metrics[name]?.value ?? ND
  const p = name => mv.previous?.[name]?.value ?? ND
  return {
    ...EMPTY_VIEW,
    asOf: mv.asOf,
    window: mv.windowDays,
    revenue: v('revenue'),
    revenuePrev: p('revenue'),
    refunds: v('refunds'),
    orders: v('orders'),
    ordersPrev: p('orders'),
    customers: v('customers'),
    newCustomers: v('newCustomers'),
    newCustomersPrev: p('newCustomers'),
    avgOrderValue: v('avgOrderValue'),
    refundRate: v('refundRate'),
    costs: v('costs'),
    adSpend: v('adSpend'),
    cash: v('cash'),
    leads: v('leads'),
    leadsPrev: p('leads'),
    missing: Object.entries(mv.metrics).filter(([, m]) => m.value === ND && m.missing).map(([name]) => name),
    ...extra,
  }
}
