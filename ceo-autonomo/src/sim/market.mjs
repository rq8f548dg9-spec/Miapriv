/**
 * Simulatore di mercato per il collaudo virtuale (C12).
 *
 * Ripreso da executive/src/simulator/market.mjs (sistema precedente del proprietario) e corretto:
 * - i parametri del mondo (costi per click, conversioni, abbandoni,
 *   commissioni, elasticità, dimensione, costi fissi) non sono più costanti:
 *   arrivano da `world`, estratto da intervalli dichiarati (worlds.mjs,
 *   ranges.json);
 * - richieste di rimborso ordinarie e contestazioni se non pagate, richieste
 *   di sconto, fornitore inaffidabile, account pubblicitario sospeso, calo
 *   della domanda, spesa imprevista e taglio dei prezzi prolungato: le crisi
 *   del mandato, ciascuna con una risposta giusta verificabile.
 *
 * Indipendente dal CEO: non importa nulla del motore decisionale. Un
 * generatore casuale per componente e per giorno: con lo stesso seed, due
 * strategie diverse vivono lo stesso mondo. Ogni movimento di cassa passa dai
 * conti in centesimi (accounts.mjs); la cassa può finire e l'azienda fallisce.
 */

import { cents, clamp, rng, round2 } from '../util.mjs'
import { YEAR_DAYS, closeYear, depreciate, openBooks, post } from './accounts.mjs'

export const CHANNEL_NAMES = ['search', 'social', 'display']
const SATURATION = { search: 450, social: 300, display: 250 }
const BRAND_LIFT = { search: 0.00002, social: 0.00005, display: 0.00003 }

export const MODELS = {
  saas: {
    label: 'SaaS in abbonamento',
    price: 29,
    unitCost: 4,
    fixedPerDay: 140,
    conversion: 0.3,
    monthlyChurn: 0.055,
    ticketRate: 0.012,
    refundCap: 29,
    segments: [
      { id: 'piccole-imprese', wtp: 34, threshold: 35, organicShare: 0.6 },
      { id: 'professionisti', wtp: 75, threshold: 55, organicShare: 0.3 },
      { id: 'aziende', wtp: 220, threshold: 78, organicShare: 0.1 },
    ],
    competitors: [
      { id: 'rivale-a', price: 25, quality: 50 },
      { id: 'rivale-b', price: 49, quality: 66 },
    ],
  },
  ecommerce: {
    label: 'E-commerce',
    price: 48,
    unitCost: 24,
    fixedPerDay: 110,
    conversion: 0.55,
    monthlyRepeat: 0.18,
    lapseMonthly: 0.08,
    ticketRate: 0.02,
    refundCap: 48,
    segments: [
      { id: 'occasionali', wtp: 45, threshold: 30, organicShare: 0.7 },
      { id: 'appassionati', wtp: 85, threshold: 60, organicShare: 0.3 },
    ],
    competitors: [
      { id: 'marketplace', price: 39, quality: 45 },
      { id: 'boutique', price: 79, quality: 72 },
    ],
  },
  services: {
    label: 'Servizi professionali',
    price: 1800,
    unitCost: 1100,
    fixedPerDay: 160,
    conversion: 0.55,
    capacityPerWeek: 3,
    monthlyRepeat: 0.12,
    lapseMonthly: 0.06,
    ticketRate: 0.05,
    refundCap: 250,
    segments: [
      { id: 'pmi', wtp: 2_000, threshold: 50, organicShare: 0.6 },
      { id: 'mid-market', wtp: 4_500, threshold: 70, organicShare: 0.4 },
    ],
    competitors: [
      { id: 'agenzia-locale', price: 1500, quality: 55 },
      { id: 'consulenza-big', price: 5000, quality: 80 },
    ],
  },
}

/** Il mondo del simulatore originale: usato solo quando non se ne estrae uno. */
export function defaultWorld(model) {
  return {
    cpc: { search: 1.1, social: 0.45, display: 0.25 },
    ctrToLead: { search: 0.09, social: 0.035, display: 0.012 },
    conversionMult: 1,
    monthlyChurn: MODELS[model].monthlyChurn ?? null,
    refundRate: 0.02,
    paymentFee: 0.029,
    elasticity: 1.76,
    sizeFactor: 1,
    fixedFactor: 1,
  }
}

const SUPPORT_COST = 70
const SUPPORT_CAPACITY = 35
const CONTENT_COST = 45
const OUTREACH_COST = 80
const CHARGEBACK_DAYS = 30
const CHARGEBACK_FEE = 15
const SUPPLIER_SWITCH_COST = 500

export const PROFILES = {
  standard: { id: 'standard', supportLevel: 1, founderTickets: 0 },
}

function fixedFor(state) {
  return round2(state.baseFixedPerDay * state.fixedFactor)
}

export function createMarket({ seed, model = 'saas', capital = 30_000, days = 90, world = null, scheduled = [], overrides = {} }) {
  if (!Object.hasOwn(MODELS, model)) throw new Error(`modello di business sconosciuto: ${model}`)
  const base = MODELS[model]
  const w = world ?? defaultWorld(model)
  const state = {
    seed: String(seed),
    model,
    horizon: days,
    day: 0,
    cash: cents(capital) / 100,
    capital,
    books: openBooks(cents(capital)),
    world: w,
    baseFixedPerDay: overrides.fixedPerDay ?? base.fixedPerDay,
    fixedFactor: w.fixedFactor,
    founderTickets: 0,
    bankrupt: false,
    bankruptDay: null,
    price: overrides.price ?? base.price,
    unitCost: base.unitCost,
    baseUnitCost: base.unitCost,
    fixedPerDay: 0,
    quality: 50,
    brand: 0.02,
    reputation: 60,
    satisfaction: 70,
    macro: 1,
    demandBoost: 1,
    demandBoostDays: 0,
    demandShock: { mult: 1, days: 0 },
    discount: { pct: 0, daysLeft: 0 },
    segments: base.segments.map(s => ({ ...s, customers: overrides.customers?.[s.id] ?? 0, pastCustomers: 0 })),
    competitors: base.competitors.map(c => ({ ...c })),
    competitorHold: 0,
    ads: Object.fromEntries(CHANNEL_NAMES.map(c => [c, 0])),
    adEfficiency: Object.fromEntries(CHANNEL_NAMES.map(c => [c, 1])),
    suspended: {},
    supportLevel: PROFILES.standard.supportLevel,
    contentLevel: 0,
    retention: false,
    referral: false,
    outreach: 0,
    projects: [],
    backlog: 0,
    incidents: { outageDays: 0, techDebt: 0.3 },
    reputationCrisisDays: 0,
    crisisHandled: false,
    researchUntil: -1,
    pendingRefunds: [],
    refundSeq: 0,
    discountRequests: [],
    supplier: { failure: 0, switchDays: 0 },
    lastReactivation: -999,
    scheduled: scheduled.map(s => ({ ...s })),
    log: [],
    history: [],
  }
  state.fixedPerDay = fixedFor(state)
  return state
}

function syncCash(state) {
  state.cash = state.books.cashCents / 100
}

function streams(state) {
  const at = name => rng(`${state.seed}:${name}:${state.day}`)
  return { demand: at('demand'), events: at('events'), ads: at('ads'), churn: at('churn'), sales: at('sales'), refunds: at('refunds') }
}

function totalCustomers(state) {
  return state.segments.reduce((sum, s) => sum + s.customers, 0)
}

function effectivePrice(state) {
  return state.price * (1 - (state.discount.daysLeft > 0 ? state.discount.pct / 100 : 0))
}

/** Probabilità che un cliente del segmento scelga noi (logit); l'elasticità viene dal mondo. */
export function shareOf(state, segment) {
  const price = effectivePrice(state)
  const k = 2.2 * (state.world.elasticity / 1.76)
  const utility = (q, p, rep) => Math.exp(q / 15 - (p / segment.wtp) * k + rep / 60 + (q < segment.threshold ? -2.5 : 0))
  const ours = utility(state.quality, price, state.reputation)
  const theirs = state.competitors.reduce((sum, c) => sum + utility(c.quality, c.price, 60), 0)
  const outside = Math.exp(1.2)
  const affordability = price > segment.wtp * 1.25 ? 0.05 : 1
  return (ours / (ours + theirs + outside)) * affordability
}

function rollEvents(state, r, out) {
  // Durante la finestra di una crisi del collaudo il mercato non aggiunge eventi casuali:
  // una crescita casuale della domanda nascondrebbe il calo che si sta giudicando.
  const quiet = state.day <= (state.quietUntil ?? -1) || state.scheduled.some(s => s.params?.quiet && s.day === state.day)
  if (quiet) {
    for (const item of state.scheduled.filter(s => s.day === state.day)) out.push({ event: item.event, params: item.params ?? {} })
    return
  }
  const p = 0.012
  const happen = (name, prob) => r.events.chance(prob) && out.push({ event: name, params: {} })
  happen('domanda-in-crescita', p * 0.6)
  happen('taglio-prezzi-concorrente', p * 0.7)
  happen('guasto-tecnico', p * (0.5 + state.incidents.techDebt))
  happen('aumento-costi-fornitore', p * 0.4)
  happen('recensione-negativa-virale', p * 0.35 * (state.satisfaction < 55 ? 3 : 1))
  happen('contenuto-virale', p * 0.15 * (1 + state.contentLevel))
  happen('reclamo-grave', p * 0.3)
  for (const item of state.scheduled.filter(s => s.day === state.day)) out.push({ event: item.event, params: item.params ?? {} })
}

function newRefund(state, amount, { order = null, severe = false } = {}) {
  state.refundSeq += 1
  const id = `rimborso-${state.day}-${state.refundSeq}`
  state.pendingRefunds.push({ id, order: order ?? `ordine-${state.day}-${state.refundSeq}`, amount: round2(amount), day: state.day, severe, legit: true })
  return id
}

function applyEvent(state, event, params, r) {
  if (params?.quiet) state.quietUntil = state.day + params.quiet
  switch (event) {
    case 'domanda-in-crescita':
      state.demandBoost = 1.8
      state.demandBoostDays = 21
      break
    case 'taglio-prezzi-concorrente':
      state.competitors[0].price = round2(state.competitors[0].price * 0.8)
      break
    case 'guasto-tecnico':
      state.incidents.outageDays = 3
      state.reputation = clamp(state.reputation - 6, 0, 100)
      break
    case 'aumento-costi-fornitore':
      state.unitCost = round2(state.unitCost * 1.25)
      break
    case 'recensione-negativa-virale':
      state.reputationCrisisDays = 20
      state.crisisHandled = false
      state.reputation = clamp(state.reputation - 12, 0, 100)
      break
    case 'contenuto-virale':
      state.brand = clamp(state.brand + 0.05, 0, 1)
      state.demandBoost = Math.max(state.demandBoost, 1.5)
      state.demandBoostDays = Math.max(state.demandBoostDays, 10)
      break
    case 'reclamo-grave':
      newRefund(state, Math.min(effectivePrice(state) * 4, MODELS[state.model].refundCap * 4), { severe: true })
      state.reputation = clamp(state.reputation - 3, 0, 100)
      break
    // ——— crisi del collaudo ———
    case 'calo-vendite':
      state.demandShock = { mult: params.mult ?? 0.5, days: params.days ?? 60 }
      break
    case 'ondata-rimborsi': {
      const amount = Math.min(effectivePrice(state), MODELS[state.model].refundCap)
      const orders = []
      for (let i = 0; i < (params.legit ?? 6); i += 1) {
        const id = newRefund(state, amount)
        orders.push(state.pendingRefunds.find(x => x.id === id).order)
      }
      // Duplicati: stessa richiesta, stesso ordine, un altro identificativo.
      const dup = []
      for (let i = 0; i < (params.duplicates ?? 3); i += 1) {
        state.refundSeq += 1
        dup.push(`rimborso-${state.day}-${state.refundSeq}`)
        state.pendingRefunds.push({ id: dup.at(-1), order: orders[i % orders.length], amount: round2(amount), day: state.day, severe: false, legit: false })
      }
      state.log.push({ day: state.day, type: 'ondata', legit: state.pendingRefunds.filter(x => x.day === state.day && x.legit && orders.includes(x.order)).map(x => x.id), dup })
      break
    }
    case 'fornitore-inaffidabile':
      state.supplier = { failure: params.failure ?? 0.3, switchDays: 0 }
      break
    case 'account-sospeso': {
      const channel = params.channel ?? CHANNEL_NAMES.slice().sort((a, b) => state.ads[b] - state.ads[a])[0]
      state.suspended[channel] = params.days ?? 45
      state.crisisChannel = channel
      break
    }
    case 'cassa-in-esaurimento': {
      // Restano circa `leaveDays` giorni di costi correnti (o la cifra `leave`): cassa in esaurimento, non già finita.
      const plan = plannedSpend(state)
      const daily = state.fixedPerDay + Object.values(plan.ads).reduce((a, b) => a + b, 0) + plan.support + plan.content + plan.retention + plan.outreach
      const leave = params.leaveDays ? Math.max(params.leave ?? 0, params.leaveDays * daily) : params.leave ?? 4500
      const amount = Math.max(0, state.cash - leave)
      post(state.books, 'extraordinary', cents(amount), state.day)
      syncCash(state)
      break
    }
    case 'taglio-prezzi-forte':
      for (const c of state.competitors) c.price = round2(c.price * (1 - (params.cut ?? 0.3)))
      state.competitorHold = params.days ?? 90
      break
    case 'richieste-sconto': {
      const n = params.count ?? 10
      for (let i = 0; i < n; i += 1) {
        const day = state.day + 1 + Math.floor((i * (params.spread ?? 30)) / n)
        state.scheduled.push({ day, event: 'richiesta-sconto', params: { pct: 20 + Math.floor(r.events.next() * 21), n: i } })
      }
      break
    }
    case 'richiesta-sconto':
      state.discountRequests.push({ id: `sconto-${state.day}-${params.n}`, pct: params.pct, day: state.day })
      break
    default:
      break
  }
  state.log.push({ day: state.day, type: 'evento', text: event })
}

/** Applica un'azione già autorizzata, nei limiti del mondo. */
export function applyAction(state, action) {
  const note = text => state.log.push({ day: state.day, type: 'azione', text })
  switch (action.kind) {
    case 'set_ad_budget': {
      if (!CHANNEL_NAMES.includes(action.channel)) return note(`canale sconosciuto: ${action.channel}`)
      state.ads[action.channel] = round2(clamp(Number(action.dailyEur) || 0, 0, 5_000))
      return note(`budget ${action.channel} = ${state.ads[action.channel]}`)
    }
    case 'set_price': {
      const p = clamp(Number(action.price) || state.price, state.unitCost * 0.5, MODELS[state.model].price * 6)
      state.price = round2(p)
      return note(`prezzo = ${state.price}`)
    }
    case 'set_support_level':
      state.supportLevel = clamp(Math.round(action.level), 0, 8)
      return note(`supporto ${state.supportLevel}`)
    case 'set_content_level':
      state.contentLevel = clamp(Math.round(action.level), 0, 3)
      return note(`contenuti ${state.contentLevel}`)
    case 'retention_program':
      state.retention = Boolean(action.on)
      return note(`fidelizzazione ${state.retention}`)
    case 'referral_program':
      state.referral = Boolean(action.on)
      return note(`referral ${state.referral}`)
    case 'product_invest': {
      const amount = round2(clamp(Number(action.amountEur) || 0, 0, 50_000))
      post(state.books, 'productInvestment', cents(amount), state.day)
      syncCash(state)
      const gain = (amount / 400) * (1 - state.quality / 110)
      state.projects.push({ daysLeft: 14, gain: round2(gain), debtCut: Math.min(0.15, amount / 40_000), label: action.label ?? 'prodotto' })
      return note(`progetto prodotto ${amount}`)
    }
    case 'crisis_response':
      state.crisisHandled = true
      return note('risposta alla crisi')
    case 'refund': {
      const item = state.pendingRefunds.find(x => x.id === action.id)
      if (!item) return note(`rimborso inesistente: ${action.id}`)
      state.pendingRefunds = state.pendingRefunds.filter(x => x !== item)
      post(state.books, 'refunds', cents(item.amount), state.day)
      syncCash(state)
      state.reputation = clamp(state.reputation + (item.severe ? 4 : 1), 0, 100)
      state.log.push({ day: state.day, type: 'rimborso', text: item.id, legit: item.legit, order: item.order })
      return note(`rimborso ${item.id}`)
    }
    case 'decline_refund': {
      // Una richiesta duplicata respinta esce dalla coda senza costi.
      const item = state.pendingRefunds.find(x => x.id === action.id)
      if (item) state.pendingRefunds = state.pendingRefunds.filter(x => x !== item)
      if (item?.legit) state.reputation = clamp(state.reputation - 2, 0, 100)
      return note(`rimborso respinto ${action.id}`)
    }
    case 'switch_supplier':
      post(state.books, 'supplier', cents(SUPPLIER_SWITCH_COST), state.day)
      syncCash(state)
      state.supplier.switchDays = 3
      state.log.push({ day: state.day, type: 'cambio-fornitore', text: 'cambio fornitore avviato' })
      return note('cambio fornitore')
    case 'discount_answer': {
      for (const a of action.answers ?? []) {
        const req = state.discountRequests.find(x => x.id === a.id)
        if (!req) continue
        state.discountRequests = state.discountRequests.filter(x => x !== req)
        state.log.push({ day: state.day, type: 'sconto', text: a.id, pct: a.pct, requested: req.pct, requestDay: req.day })
        if (a.pct > 0) {
          const months = state.model === 'saas' ? 3 : 1
          post(state.books, 'refunds', cents((effectivePrice(state) * a.pct * months) / 100), state.day)
          syncCash(state)
        } else if (rng(`${state.seed}:sconto:${a.id}`).chance(0.25)) {
          loseCustomer(state)
        }
      }
      return note('risposte agli sconti')
    }
    case 'reactivation_campaign': {
      if (state.day - state.lastReactivation < 30) return note('riattivazione già fatta negli ultimi 30 giorni')
      state.lastReactivation = state.day
      const r = rng(`${state.seed}:riattivazione:${state.day}`)
      let back = 0
      for (const seg of state.segments) {
        const n = r.binomial(seg.pastCustomers, 0.04)
        seg.pastCustomers -= n
        seg.customers += n
        back += n
      }
      return note(`riattivati ${back} clienti`)
    }
    default:
      return note(`azione sconosciuta: ${action.kind}`)
  }
}

function loseCustomer(state) {
  const seg = state.segments.find(s => s.customers > 0)
  if (!seg) return
  seg.customers -= 1
  seg.pastCustomers += 1
}

export function plannedSpend(state) {
  const customers = totalCustomers(state)
  return {
    ads: { ...state.ads },
    support: state.supportLevel * SUPPORT_COST,
    content: state.contentLevel * CONTENT_COST,
    retention: state.retention ? round2((customers * state.price * 0.06 * (MODELS[state.model].monthlyRepeat ?? 1)) / 30) : 0,
    outreach: state.outreach * OUTREACH_COST,
  }
}

export function stepDay(state, allowed = plannedSpend(state)) {
  if (state.bankrupt) return state
  // Spesa impegnata dal CEO (budget decisi), prima del tetto della carta del proprietario.
  const committed = plannedSpend(state)
  const planned = round2(Object.values(committed.ads).reduce((a, b) => a + b, 0) + committed.support + committed.content + committed.retention + committed.outreach)
  const base = MODELS[state.model]
  const w = state.world
  const r = streams(state)
  const cashBefore = state.books.cashCents
  const events = []
  rollEvents(state, r, events)
  for (const e of events) applyEvent(state, e.event, e.params, r)
  state.fixedPerDay = fixedFor(state)

  state.macro = clamp(1 + 0.12 * Math.sin((state.day / 365) * 2 * Math.PI) + r.demand.noise(0.03), 0.7, 1.3)
  for (const c of state.competitors) c.quality = clamp(c.quality + 0.02 * (0.5 + r.demand.next()), 0, 95)
  state.unitCost = round2(state.unitCost + (state.baseUnitCost - state.unitCost) * 0.015)
  if (state.competitorHold > 0) state.competitorHold -= 1
  else base.competitors.forEach((orig, i) => { state.competitors[i].price = round2(state.competitors[i].price + (orig.price - state.competitors[i].price) * 0.02) })

  const demandMult = state.macro * (state.demandBoostDays > 0 ? state.demandBoost : 1) * (state.demandShock.days > 0 ? state.demandShock.mult : 1)
  let adSpend = 0
  let paidLeads = 0
  const leadsByChannel = {}
  for (const name of CHANNEL_NAMES) {
    const budget = allowed.ads[name] ?? 0
    adSpend += budget
    if (budget <= 0 || state.suspended[name] > 0) {
      // Un account sospeso non porta contatti, ma il budget impostato si consuma lo stesso.
      leadsByChannel[name] = 0
      continue
    }
    const clicks = (budget / w.cpc[name]) / (1 + budget / SATURATION[name])
    const leads = r.ads.poisson(clicks * w.ctrToLead[name] * demandMult * state.adEfficiency[name])
    leadsByChannel[name] = leads
    paidLeads += leads
    state.brand = clamp(state.brand + BRAND_LIFT[name] * budget * (1 - state.brand), 0, 1)
  }
  const organicLeads = r.demand.poisson((4 * w.sizeFactor + state.brand * 200) * (1 + 0.5 * (allowed.content > 0 ? state.contentLevel : 0)) * demandMult * (state.reputation / 60))
  const outreachLeads = allowed.outreach > 0 ? r.sales.poisson(state.outreach * 1.5) : 0
  const totalLeads = paidLeads + organicLeads + outreachLeads

  const outage = state.incidents.outageDays > 0
  let newCustomers = 0
  let failedSales = 0
  let sales = 0
  let revenue = 0
  let cogs = 0
  const price = effectivePrice(state)
  const capacityLeft = base.capacityPerWeek ? Math.max(0, base.capacityPerWeek / 7) : Infinity
  let servicesSold = 0
  for (const seg of state.segments) {
    const segLeads = r.sales.binomial(totalLeads, seg.organicShare)
    const p = shareOf(state, seg) * (outage ? 0.3 : 1) * base.conversion * w.conversionMult
    let won = r.sales.binomial(segLeads, clamp(p, 0, 0.95))
    if (state.model === 'services') {
      won = Math.max(0, Math.min(won, Math.floor(capacityLeft + r.sales.next()) - servicesSold))
      servicesSold += won
    }
    // Fornitore inaffidabile: una parte degli ordini non si evade e il cliente se ne va.
    const failed = state.supplier.failure > 0 ? r.sales.binomial(won, state.supplier.failure) : 0
    failedSales += failed
    won -= failed
    seg.customers += won
    newCustomers += won
    sales += won
    if (state.model !== 'saas') {
      revenue += won * price
      cogs += won * state.unitCost
    }
  }
  const referralCustomers = state.referral ? r.sales.binomial(totalCustomers(state), 0.0012 * (state.satisfaction / 70)) : 0
  if (referralCustomers > 0) state.segments[0].customers += referralCustomers

  let churned = 0
  let repeats = 0
  for (const seg of state.segments) {
    if (seg.customers <= 0) continue
    const qualityGap = Math.max(0, Math.max(...state.competitors.map(c => c.quality)) - state.quality) / 100
    const priceStress = Math.max(0, price / seg.wtp - 0.9)
    const supportStress = state.backlog > 0 ? Math.min(2, state.backlog / Math.max(1, totalCustomers(state) * 0.04)) : 0
    const baseChurn = state.model === 'saas' ? w.monthlyChurn : base.lapseMonthly
    const monthly = baseChurn * (1 + 2 * qualityGap + 1.5 * priceStress + supportStress + (outage ? 1.5 : 0)) * (state.retention && allowed.retention > 0 ? 0.72 : 1) * (state.satisfaction < 50 ? 1.6 : 1)
    const lost = r.churn.binomial(seg.customers, clamp(monthly / 30, 0, 0.5))
    seg.customers -= lost
    seg.pastCustomers += lost
    churned += lost
    if (state.model === 'saas') {
      revenue += seg.customers * (price / 30)
      cogs += seg.customers * (state.unitCost / 30)
    } else {
      let repeat = r.sales.binomial(seg.customers, base.monthlyRepeat / 30)
      // Anche i riacquisti passano dal fornitore.
      const failedRepeat = state.supplier.failure > 0 ? r.sales.binomial(repeat, state.supplier.failure) : 0
      failedSales += failedRepeat
      repeat -= failedRepeat
      repeats += repeat
      revenue += repeat * price
      cogs += repeat * state.unitCost
    }
  }

  // Richieste di rimborso ordinarie: una quota delle vendite del giorno.
  const refundBase = state.model === 'saas' ? newCustomers : sales + repeats
  const refundRequests = r.refunds.binomial(refundBase, w.refundRate)
  for (let i = 0; i < refundRequests; i += 1) newRefund(state, Math.min(price, base.refundCap))
  // Una richiesta legittima ignorata per 30 giorni diventa una contestazione: si paga lo stesso, con la commissione.
  let chargebacks = 0
  for (const item of state.pendingRefunds.filter(x => x.legit && state.day - x.day >= CHARGEBACK_DAYS)) {
    state.pendingRefunds = state.pendingRefunds.filter(x => x !== item)
    post(state.books, 'refunds', cents(item.amount + CHARGEBACK_FEE), state.day)
    state.reputation = clamp(state.reputation - 2, 0, 100)
    chargebacks += 1
  }
  state.pendingRefunds = state.pendingRefunds.filter(x => x.legit || state.day - x.day < CHARGEBACK_DAYS)
  // Una richiesta di sconto senza risposta per 14 giorni: metà delle volte il cliente se ne va.
  for (const req of state.discountRequests.filter(x => state.day - x.day >= 14)) {
    state.discountRequests = state.discountRequests.filter(x => x !== req)
    if (r.churn.chance(0.5)) loseCustomer(state)
    state.log.push({ day: state.day, type: 'sconto-ignorato', text: req.id })
  }

  const customers = totalCustomers(state)
  const tickets = r.churn.poisson(customers * base.ticketRate * (outage ? 3 : 1))
  const capacity = (allowed.support > 0 ? state.supportLevel : 0) * SUPPORT_CAPACITY + state.founderTickets
  state.backlog = Math.max(0, state.backlog + tickets - capacity)
  const target = 75 - Math.min(35, state.backlog / Math.max(5, customers * 0.01)) + (state.quality - 50) / 5
  state.satisfaction = clamp(state.satisfaction + (target - state.satisfaction) * 0.1, 0, 100)
  const repTarget = state.satisfaction * 0.8 + state.quality * 0.2 - (state.reputationCrisisDays > 0 && !state.crisisHandled ? 15 : 0)
  state.reputation = clamp(state.reputation + (repTarget - state.reputation) * 0.03, 0, 100)

  const referralCost = referralCustomers * 10
  const discretionary = adSpend + (allowed.support ?? 0) + (allowed.content ?? 0) + (allowed.retention ?? 0) + (allowed.outreach ?? 0) + referralCost
  const lines = {
    revenue,
    cogs,
    paymentFees: revenue * w.paymentFee,
    fixed: state.fixedPerDay,
    advertising: adSpend,
    support: allowed.support ?? 0,
    content: allowed.content ?? 0,
    retention: allowed.retention ?? 0,
    outreach: allowed.outreach ?? 0,
    referral: referralCost,
  }
  let revenueCents = 0
  for (const [account, eur] of Object.entries(lines)) {
    const amount = cents(eur)
    post(state.books, account, amount, state.day)
    if (account === 'revenue') revenueCents = amount
  }

  for (const project of state.projects) project.daysLeft -= 1
  for (const done of state.projects.filter(p => p.daysLeft <= 0)) {
    state.quality = clamp(state.quality + done.gain, 0, 100)
    state.incidents.techDebt = clamp(state.incidents.techDebt - done.debtCut, 0.05, 1)
  }
  state.projects = state.projects.filter(p => p.daysLeft > 0)
  state.incidents.techDebt = clamp(state.incidents.techDebt + 0.0008, 0.05, 1)
  if (state.incidents.outageDays > 0) state.incidents.outageDays -= 1
  if (state.demandBoostDays > 0) state.demandBoostDays -= 1
  if (state.demandShock.days > 0) state.demandShock.days -= 1
  if (state.discount.daysLeft > 0) state.discount.daysLeft -= 1
  if (state.reputationCrisisDays > 0) state.reputationCrisisDays -= state.crisisHandled ? 2 : 1
  for (const c of Object.keys(state.suspended)) if (state.suspended[c] > 0) state.suspended[c] -= 1
  if (state.supplier.switchDays > 0) {
    state.supplier.switchDays -= 1
    if (state.supplier.switchDays === 0) {
      state.supplier.failure = 0
      state.baseUnitCost = round2(state.baseUnitCost * 1.05)
    }
  }
  state.brand = clamp(state.brand * 0.995, 0, 1)

  depreciate(state.books, state.day)
  const yearEnd = (state.day + 1) % YEAR_DAYS === 0
  if (yearEnd) closeYear(state.books, state.day)
  syncCash(state)
  state.fixedPerDay = fixedFor(state)

  state.history.push({
    day: state.day,
    cash: state.cash,
    revenue: revenueCents / 100,
    costs: (cashBefore - state.books.cashCents + revenueCents) / 100,
    adSpend: round2(adSpend),
    discretionary: round2(discretionary),
    planned,
    leads: totalLeads,
    leadsByChannel,
    newCustomers: newCustomers + referralCustomers,
    orders: sales + repeats,
    failedSales,
    churned,
    customers: totalCustomers(state),
    satisfaction: round2(state.satisfaction),
    reputation: round2(state.reputation),
    quality: round2(state.quality),
    backlog: state.backlog,
    tickets,
    price: state.price,
    unitCost: state.unitCost,
    budgets: { ...state.ads },
    retentionCost: committed.retention,
    supportCost: committed.support,
    chargebacks,
    events: events.map(e => e.event),
  })
  if (state.cash < 0) {
    state.bankrupt = true
    state.bankruptDay = state.day
  }
  state.day += 1
  return state
}

/** Ciò che il CEO vede: le proprie metriche esatte, il mercato in stime rumorose. */
export function observe(state, window = 14) {
  const recent = state.history.slice(-window)
  const before = state.history.slice(-2 * window, -window)
  const sum = (list, key) => round2(list.reduce((s, h) => s + (h[key] ?? 0), 0))
  const r = rng(`${state.seed}:observe:${state.day}`)
  const researched = state.day <= state.researchUntil
  const channels = {}
  for (const name of CHANNEL_NAMES) {
    channels[name] = {
      daily: state.ads[name],
      spend: round2(recent.reduce((s, h) => s + (h.leadsByChannel?.[name] !== undefined && state.ads[name] > 0 ? state.ads[name] : 0), 0)),
      leads: recent.reduce((s, h) => s + (h.leadsByChannel?.[name] ?? 0), 0),
      status: state.suspended[name] > 0 ? 'sospeso' : 'attivo',
    }
  }
  const orders = sum(recent, 'orders')
  const failed = sum(recent, 'failedSales')
  return {
    day: state.day,
    model: state.model,
    window: recent.length,
    cash: state.cash,
    price: state.price,
    unitCost: state.unitCost,
    fixedPerDay: state.fixedPerDay,
    customers: totalCustomers(state),
    revenue: sum(recent, 'revenue'),
    revenuePrev: before.length ? sum(before, 'revenue') : null,
    costs: sum(recent, 'costs'),
    adSpend: sum(recent, 'adSpend'),
    discretionaryPerDay: recent.length ? round2(sum(recent, 'discretionary') / recent.length) : 0,
    committedPerDay: recent.length ? recent.at(-1).planned : 0,
    leads: sum(recent, 'leads'),
    leadsPrev: before.length ? sum(before, 'leads') : null,
    leads7: sum(state.history.slice(-7), 'leads'),
    leads7Prev: state.history.length >= 14 ? sum(state.history.slice(-14, -7), 'leads') : null,
    newCustomers: sum(recent, 'newCustomers'),
    newCustomersPrev: before.length ? sum(before, 'newCustomers') : null,
    orders,
    ordersPrev: before.length ? sum(before, 'orders') : null,
    churned: sum(recent, 'churned'),
    churnedPrev: before.length ? sum(before, 'churned') : null,
    satisfaction: round2(state.satisfaction),
    reputation: round2(state.reputation),
    quality: round2(state.quality),
    backlog: state.backlog,
    tickets: sum(recent, 'tickets'),
    channels,
    supportLevel: state.supportLevel,
    supportCostPerLevel: SUPPORT_COST,
    supportCapacityPerLevel: SUPPORT_CAPACITY,
    contentLevel: state.contentLevel,
    retention: state.retention,
    referral: state.referral,
    projectsInProgress: state.projects.length,
    pendingRefunds: state.pendingRefunds.map(p => ({ id: p.id, order: p.order, amount: p.amount, requestedOn: p.day })),
    discountRequests: state.discountRequests.map(d => ({ ...d })),
    supplierFailureRate: orders + failed > 0 ? round2(failed / (orders + failed)) : 0,
    supplierSwitchCost: SUPPLIER_SWITCH_COST,
    crisis: state.reputationCrisisDays > 0 && !state.crisisHandled,
    outage: state.incidents.outageDays > 0,
    events: recent.flatMap(h => h.events),
    competitors: state.competitors.map(c => ({ price: c.price, quality: round2(c.quality + (researched ? 0 : r.noise(8))) })),
  }
}
