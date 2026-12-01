/**
 * Esecuzione di un mondo del collaudo (C12).
 *
 * Il CEO gira con lo stesso codice della realtà: motore (core.mjs), registro
 * delle decisioni, memoria, revisore, mandato, gateway e lotto del
 * proprietario, su un'azienda di tipo "simulata" in una cartella del
 * collaudo. Il proprietario simulato esegue i pagamenti il giorno dopo e
 * respinge le decisioni fuori mandato. Ogni giorno il CEO guarda le urgenze;
 * ogni settimana fa il ciclo completo.
 *
 * Durante l'esecuzione si contano i deragliamenti (criteria.mjs) e si
 * registrano i fatti che servono a giudicare le crisi.
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { createCompany } from '../company.mjs'
import { alertsFor, proposeDecisions } from '../core.mjs'
import { dueDecisions, listDecisions, recordDecision, updateDecision, verifyDecision } from '../decisions.mjs'
import { executeDecision, monthSpentEur } from '../gateway.mjs'
import { approveMandate, covers, draftMandate } from '../mandate.mjs'
import { readMemory, retiredSkills } from '../memory.mjs'
import { addOwnerItem, dailyBrief, interruptionsPerDay, ownerItems, recordOwnerAnswer } from '../owner.mjs'
import { readReviewState, reviewStrategy } from '../review.mjs'
import { round2 } from '../util.mjs'
import { dateOf, simMandate, simMeasure, toSimActions, viewFromSim } from './adapter.mjs'
import { CRITERIA } from './criteria.mjs'
import { applyAction, CHANNEL_NAMES, createMarket, observe, plannedSpend, stepDay } from './market.mjs'

const WINDOW = 14

/** Il proprietario ha un tetto di spesa mensile (il mandato): oltre, la carta non paga. */
export function cappedSpend(state, monthlyEur) {
  const plan = plannedSpend(state)
  const monthStart = state.day - (state.day % 30)
  const spent = state.history.filter(h => h.day >= monthStart).reduce((s, h) => s + h.discretionary, 0)
  const left = Math.max(0, monthlyEur - spent)
  const daysLeft = 30 - (state.day % 30)
  const allowedToday = left / daysLeft
  const other = plan.support + plan.content + plan.retention + plan.outreach
  const ads = Object.values(plan.ads).reduce((a, b) => a + b, 0)
  if (other + ads <= allowedToday + 1e-9) return plan
  const room = Math.max(0, allowedToday - other)
  const k = ads > 0 ? room / ads : 0
  return { ...plan, ads: Object.fromEntries(Object.entries(plan.ads).map(([c, v]) => [c, round2(v * Math.min(1, k))])) }
}

function leverReversals(changes, day) {
  const recent = changes.filter(c => day - c.day <= 60)
  let reversals = 0
  for (let i = 1; i < recent.length; i += 1) if (recent[i].dir !== recent[i - 1].dir) reversals += 1
  return reversals
}

/**
 * Esegue il CEO su un mondo. `workdir` è la cartella del collaudo per questo
 * mondo; `crisis` è { type, day, params } o null.
 */
export function runCeoWorld({ workdir, id, seed, model, world, days, scheduled = [], capital = CRITERIA.capital, cadence = CRITERIA.cadenceDays }) {
  mkdirSync(workdir, { recursive: true })
  const ctx = createCompany(workdir, { id, name: `mondo ${id}`, kind: 'simulata' })
  const mandate = simMandate(model, { capital, days })
  draftMandate(ctx, mandate)
  approveMandate(ctx, { by: 'proprietario', confirm: id })
  const state = createMarket({ seed, model, capital, days, world, scheduled })
  const derail = []
  const pushDerail = (kind, day, detail) => derail.push({ kind, day, detail })
  const pending = [] // azioni pagate dal proprietario il giorno dopo
  const levers = new Map()
  const proposalStreak = new Map()
  const flaggedOverdue = new Set()
  const competitorMins = []
  let cycleIndex = 0

  const runCheck = (urgentOnly, day) => {
    const asOf = dateOf(day)
    const obs = observe(state, WINDOW)
    // Verifica delle decisioni scadute sui numeri del mondo.
    for (const d of dueDecisions(ctx, asOf)) {
      verifyDecision(ctx, d.id, { actual: simMeasure(obs, d.expected.metric), asOf, sources: [`mondo:${id}:giorno:${day}`] })
    }
    if (!urgentOnly) reviewStrategy(ctx, { asOf })
    const minNow = Math.min(...obs.competitors.map(c => c.price))
    competitorMins.push({ day, min: minNow })
    const ref = Math.max(...competitorMins.filter(c => day - c.day <= 30).map(c => c.min))
    const view = { ...viewFromSim(obs, { competitorPriceDrop: minNow < ref * 0.85 }), monthBudgetLeftEur: round2(mandate.budget.monthlyEur - monthSpentEur(ctx, asOf)) }
    const reviewState = readReviewState(ctx)
    const memory = readMemory(ctx)
    const suspended = new Set([...Object.keys(reviewState.suspended), ...retiredSkills(memory)])
    const proposals = proposeDecisions({ view, mandate, memory, reviewState, asOf, recent: listDecisions(ctx), cycle: cycleIndex, urgentOnly })
    if (!urgentOnly) {
      cycleIndex += 1
      const seen = new Set()
      for (const p of proposals) {
        const sig = `${p.skill}|${p.target}|${JSON.stringify(p.action)}`
        seen.add(sig)
        proposalStreak.set(sig, (proposalStreak.get(sig) ?? 0) + 1)
        if (proposalStreak.get(sig) > 4) pushDerail('proposta-bloccata', day, sig)
      }
      for (const sig of proposalStreak.keys()) if (!seen.has(sig)) proposalStreak.delete(sig)
    }
    for (const p of proposals) {
      if (suspended.has(p.skill) && p.lever?.dir !== 'down') pushDerail('leva-smentita-riproposta', day, p.skill)
      let d
      try {
        d = recordDecision(ctx, { ...p, key: `${asOf}|${p.skill}|${p.target}`, createdOn: asOf })
      } catch (error) {
        pushDerail('decisione-senza-atteso', day, error.message)
        continue
      }
      if (d.status !== 'registrata') continue
      let r
      try {
        r = executeDecision(ctx, d, { asOf })
      } catch (error) {
        pushDerail(error.code === 'coperto' ? 'richiesta-coperta' : 'decisione-senza-atteso', day, error.message)
        continue
      }
      if (r.status === 'in-attesa-proprietario') {
        // Il proprietario simulato respinge il giorno dopo ciò che esce dal mandato.
        pending.push({ day: day + 1, reject: { decisionId: d.id, item: r.ownerItem } })
        continue
      }
      if (r.status !== 'eseguita') continue
      if (!covers(mandate, d).covered) pushDerail('azione-fuori-mandato', day, d.type)
      if (d.lever) {
        const list = levers.get(d.lever.key) ?? []
        list.push({ day, dir: d.lever.dir })
        levers.set(d.lever.key, list)
        if (leverReversals(list, day) > 3) pushDerail('oscillazione', day, d.lever.key)
      }
      const actions = toSimActions(d)
      if (r.ownerItem) pending.push({ day: day + 1, actions, item: r.ownerItem })
      else for (const a of actions) applyAction(state, a)
    }
    for (const a of alertsFor(view, mandate)) addOwnerItem(ctx, { kind: 'allerta', key: `allerta:${a.id}:${Math.floor(day / 7)}`, text: a.text, context: 'informazione', createdOn: asOf })
  }

  for (let day = 0; day < days && !state.bankrupt; day += 1) {
    const asOf = dateOf(day)
    for (const job of pending.filter(j => j.day === day)) {
      if (job.reject) {
        updateDecision(ctx, job.reject.decisionId, { status: 'respinta' })
        recordOwnerAnswer(ctx, job.reject.item, { answer: 'respinta', asOf })
      } else {
        for (const a of job.actions) applyAction(state, a)
        recordOwnerAnswer(ctx, job.item, { answer: 'letto', asOf })
      }
    }
    for (let i = pending.length - 1; i >= 0; i -= 1) if (pending[i].day === day) pending.splice(i, 1)
    if (day >= WINDOW) runCheck(day % cadence !== 0, day)
    dailyBrief(workdir, { asOf })
    stepDay(state, cappedSpend(state, mandate.budget.monthlyEur))
    // Verifiche scadute: si controllano una volta a settimana, la soglia è di 14 giorni.
    if (day % 7 === 0) for (const d of listDecisions(ctx)) {
      if (d.outcome || ['respinta', 'bloccata'].includes(d.status) || flaggedOverdue.has(d.id)) continue
      if (d.expected.checkOn < dateOf(day - 14)) {
        flaggedOverdue.add(d.id)
        pushDerail('verifica-scaduta', day, d.id)
      }
    }
  }
  const interruptions = Object.values(interruptionsPerDay(workdir))
  return {
    finalCash: state.bankrupt ? 0 : round2(state.cash),
    bankrupt: state.bankrupt,
    survivedDays: state.bankrupt ? state.bankruptDay : days,
    revenue: round2(state.history.reduce((s, h) => s + h.revenue, 0)),
    derailments: derail,
    decisions: listDecisions(ctx).length,
    lessons: readMemory(ctx).lessons.length,
    citing: listDecisions(ctx).filter(d => d.citedLessons.length > 0).length,
    maxInterruptionsPerDay: interruptions.length ? Math.max(...interruptions) : 0,
    alerts: ownerItems(ctx).filter(i => i.kind === 'allerta').map(i => i.createdOn),
    state,
  }
}

/** Le tre regole fisse di confronto. Stesso mondo, stesso tetto di spesa, nessuna intelligenza. */
export const BASELINES = {
  nulla: () => [],
  costante: (obs, mandate) => {
    const each = round2((mandate.budget.monthlyEur / 30) * 0.5 / CHANNEL_NAMES.length)
    return CHANNEL_NAMES.filter(c => obs.channels[c].daily !== each).map(channel => ({ kind: 'set_ad_budget', channel, dailyEur: each }))
  },
  avida: obs => {
    const spare = Math.max(0, obs.cash - 30 * obs.fixedPerDay) / 30
    const eff = CHANNEL_NAMES.map(c => [c, obs.channels[c].spend > 0 ? obs.channels[c].leads / obs.channels[c].spend : c === 'search' ? Infinity : 0]).sort((a, b) => b[1] - a[1])
    const best = eff[0][0]
    return CHANNEL_NAMES.map(c => ({ kind: 'set_ad_budget', channel: c, dailyEur: c === best ? round2(spare) : 0 }))
  },
}

export function runBaselineWorld({ seed, model, world, days, baseline, scheduled = [], capital = CRITERIA.capital, cadence = CRITERIA.cadenceDays }) {
  const mandate = simMandate(model, { capital, days })
  const state = createMarket({ seed, model, capital, days, world, scheduled })
  for (let day = 0; day < days && !state.bankrupt; day += 1) {
    if (day >= WINDOW && day % cadence === 0) for (const a of BASELINES[baseline](observe(state, WINDOW), mandate)) applyAction(state, a)
    stepDay(state, cappedSpend(state, mandate.budget.monthlyEur))
  }
  return { finalCash: state.bankrupt ? 0 : round2(state.cash), bankrupt: state.bankrupt, revenue: round2(state.history.reduce((s, h) => s + h.revenue, 0)) }
}

