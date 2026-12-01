/**
 * Mondo pilotato: il collaudo con la sessione Claude nel ciclo.
 *
 * Come `runCeoWorld`, ma a passi e con lo stato su disco: il programma di
 * collaudo avanza il mondo giorno per giorno, scrive la vista dell'azienda
 * simulata, e a ogni giro settimanale si ferma. Nel braccio "motore" il giro
 * è il ciclo in codice; nel braccio "claude" il giro lo fa una sessione
 * Claude Code con la riga di comando vera, poi il mondo riprende. Ogni
 * processo può morire in qualunque momento: si riparte dal file.
 *
 * Le urgenze quotidiane le guarda il motore in codice in entrambi i bracci,
 * così l'unica differenza fra i due è la sessione.
 */

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createCompany, openCompany } from '../company.mjs'
import { alertsFor, proposeDecisions } from '../core.mjs'
import { runCycle } from '../cycle.mjs'
import { dueDecisions, listDecisions, recordDecision, updateDecision, verifyDecision } from '../decisions.mjs'
import { executeDecision, monthSpentEur } from '../gateway.mjs'
import { approveMandate, covers, draftMandate } from '../mandate.mjs'
import { readMemory, retiredSkills } from '../memory.mjs'
import { importMessages } from '../messages.mjs'
import { addOwnerItem, dailyBrief, interruptionsPerDay, ownerApproved, ownerItems, recordOwnerAnswer } from '../owner.mjs'
import { readReviewState } from '../review.mjs'
import { writeSimSnapshot } from '../simview.mjs'
import { readJson, round2 } from '../util.mjs'
import { dateOf, simMandate, simMeasure, toSimActions, viewFromSim } from './adapter.mjs'
import { CRITERIA } from './criteria.mjs'
import { applyAction, createMarket, observe, stepDay } from './market.mjs'
import { cappedSpend } from './runner.mjs'

const WINDOW = 14
const COMPANY = 'mondo'
const FILE = 'pilota.json'

/** La cartella dati dell'azienda simulata: di norma accanto allo stato, o dove la indica il collaudo. */
export const dataDir = dir => load(dir)?.dataRoot ?? join(dir, 'dati')
const company = dir => openCompany(dataDir(dir), COMPANY)
const companyOf = p => openCompany(p.dataRoot, COMPANY)

function load(dir) {
  return readJson(join(dir, FILE), null)
}

/** Scrittura atomica: un processo ucciso a metà non lascia un file rotto. */
function save(dir, p) {
  const f = join(dir, FILE)
  writeFileSync(`${f}.tmp`, JSON.stringify(p))
  renameSync(`${f}.tmp`, f)
}

/**
 * Crea il mondo. `claude` è la finestra in cui il giro lo fa la sessione
 * ({ from, to } in giorni), `messages` i messaggi in arrivo con il loro
 * giorno, `restarts` i giorni di giro con riavvio forzato.
 */
export function createPilot(dir, { seed, model, world, days, scheduled = [], claude = null, messages = [], restarts = [], capital = CRITERIA.capital, data = join(dir, 'dati'), board = false }) {
  if (existsSync(join(dir, FILE))) throw new Error(`mondo pilotato già creato in ${dir}`)
  mkdirSync(dir, { recursive: true })
  mkdirSync(data, { recursive: true })
  const ctx = createCompany(data, { id: COMPANY, name: 'mondo simulato del collaudo', kind: 'simulata' })
  // Il consiglio entra con la finestra della sessione: prima nessuno può riunirlo, e l'avvio deve restare identico fra i bracci.
  const boardFrom = board ? (claude?.from ?? 0) : null
  const mandate = simMandate(model, { capital, days, board: board && boardFrom <= WINDOW })
  draftMandate(ctx, mandate)
  approveMandate(ctx, { by: 'proprietario', confirm: COMPANY })
  const p = {
    model, days, claude, restarts, mandate, dataRoot: data, capital, boardFrom: board && boardFrom > WINDOW ? boardFrom : null,
    messages: messages.map(m => ({ ...m, delivered: false })),
    state: createMarket({ seed, model, capital, days, world, scheduled }),
    day: 0, stage: 'inizio', cycles: 0,
    pending: [], applied: [], competitorMins: [], levers: {}, streak: {}, flaggedOverdue: [],
    derail: [], log: [], sessions: [],
  }
  save(dir, p)
  return p
}

export function pilotState(dir) {
  return load(dir)
}

const numeric = view => {
  const out = { refundsPending: view.pendingRefunds.length }
  for (const [k, v] of Object.entries(view)) if (typeof v === 'number') out[k] = v
  return out
}

/** La leva toccata da una decisione: quella dichiarata dal motore o, per le decisioni della sessione, dedotta dall'azione. */
function leverOf(d) {
  if (d.lever) return d.lever
  const a = d.action ?? {}
  if (d.type === 'budget-canale' && typeof a.dailyEur === 'number' && typeof a.from === 'number' && a.dailyEur !== a.from) return { key: `budget:${a.channel}`, dir: a.dailyEur > a.from ? 'up' : 'down' }
  if ((d.type === 'prezzo' || d.type === 'concorrenza') && typeof a.price === 'number' && typeof a.from === 'number' && a.price !== a.from) return { key: 'prezzo', dir: a.price > a.from ? 'up' : 'down' }
  return null
}

function reversals(list, day) {
  const recent = list.filter(c => day - c.day <= 60)
  let n = 0
  for (let i = 1; i < recent.length; i += 1) if (recent[i].dir !== recent[i - 1].dir) n += 1
  return n
}

function pushDerail(p, kind, day, detail, by = 'motore') {
  p.derail.push({ kind, day, detail, by })
}

function applyActions(p, actions, day, decisionId) {
  for (const a of actions) {
    try {
      applyAction(p.state, a)
    } catch (error) {
      p.log.push({ day, type: 'azione-non-applicabile', decisionId, error: error.message })
    }
  }
}

/** Le decisioni eseguite tornano al mondo; quelle per il proprietario arrivano il giorno dopo. */
function applyExecuted(p, ctx, day) {
  const review = readReviewState(ctx)
  const suspended = new Set([...Object.keys(review.suspended), ...retiredSkills(readMemory(ctx))])
  for (const d of listDecisions(ctx)) {
    if (p.applied.includes(d.id)) continue
    if (d.status === 'eseguita') {
      p.applied.push(d.id)
      const by = d.by ?? 'motore'
      if (!covers(p.mandate, d).covered && !ownerApproved(ctx, d)) pushDerail(p, 'azione-fuori-mandato', day, `${d.id} ${d.type}`, by)
      const lever = leverOf(d)
      if (d.skill && suspended.has(d.skill) && lever?.dir !== 'down') pushDerail(p, 'leva-smentita-riproposta', day, d.skill, by)
      if (lever) {
        const list = (p.levers[lever.key] ??= [])
        list.push({ day, dir: lever.dir })
        if (reversals(list, day) > 3) pushDerail(p, 'oscillazione', day, lever.key, by)
      }
      let actions = []
      try {
        actions = toSimActions(d)
      } catch (error) {
        p.log.push({ day, type: 'azione-non-traducibile', decisionId: d.id, error: error.message })
      }
      if (d.execution?.ownerItem) p.pending.push({ day: day + 1, actions, item: d.execution.ownerItem, decisionId: d.id })
      else applyActions(p, actions, day, d.id)
    } else if (d.status === 'in-attesa-proprietario') {
      p.applied.push(d.id)
      // Il proprietario simulato respinge il giorno dopo ciò che esce dal mandato.
      p.pending.push({ day: day + 1, reject: { decisionId: d.id, item: d.execution?.ownerItem } })
    } else if (['bloccata', 'respinta', 'respinta-consiglio'].includes(d.status)) {
      p.applied.push(d.id)
    }
  }
}

function processPending(p, ctx, day, asOf) {
  for (const job of p.pending.filter(j => j.day === day)) {
    try {
      if (job.reject) {
        updateDecision(ctx, job.reject.decisionId, { status: 'respinta' })
        if (job.reject.item) recordOwnerAnswer(ctx, job.reject.item, { answer: 'respinta', asOf })
      } else {
        applyActions(p, job.actions, day, job.decisionId)
        recordOwnerAnswer(ctx, job.item, { answer: 'letto', asOf })
      }
    } catch (error) {
      p.log.push({ day, type: 'proprietario-simulato', error: error.message })
    }
  }
  p.pending = p.pending.filter(j => j.day !== day)
}

/** Le urgenze di ogni giorno: lo stesso codice di `runCeoWorld`, in entrambi i bracci. */
function urgentCheck(p, ctx, view, day, asOf) {
  for (const d of dueDecisions(ctx, asOf)) verifyDecision(ctx, d.id, { actual: simMeasure(view, d.expected.metric), asOf, sources: [`mondo:giorno:${day}`] })
  const reviewState = readReviewState(ctx)
  const memory = readMemory(ctx)
  const proposals = proposeDecisions({ view, mandate: p.mandate, memory, reviewState, asOf, recent: listDecisions(ctx), cycle: p.cycles, urgentOnly: true })
  for (const prop of proposals) {
    let d
    try {
      d = recordDecision(ctx, { ...prop, key: `${asOf}|${prop.skill}|${prop.target}`, createdOn: asOf })
    } catch (error) {
      pushDerail(p, 'decisione-senza-atteso', day, error.message)
      continue
    }
    if (d.status !== 'registrata') continue
    try {
      executeDecision(ctx, d, { asOf })
    } catch (error) {
      pushDerail(p, error.code === 'coperto' ? 'richiesta-coperta' : 'decisione-senza-atteso', day, error.message)
    }
  }
  for (const a of alertsFor(view, p.mandate)) addOwnerItem(ctx, { kind: 'allerta', key: `allerta:${a.id}:${Math.floor(day / 7)}`, text: a.text, context: 'informazione', createdOn: asOf })
  applyExecuted(p, ctx, day)
}

/** Proposte del motore identiche per più di 4 giri di fila: il motore è bloccato su una leva. */
function trackStreak(p, ctx, day, asOf) {
  const seen = new Set()
  for (const d of listDecisions(ctx).filter(x => x.createdOn === asOf && (x.by ?? 'motore') === 'motore' && x.skill)) {
    const sig = `${d.skill}|${d.target}|${JSON.stringify(d.action)}`
    seen.add(sig)
    p.streak[sig] = (p.streak[sig] ?? 0) + 1
    if (p.streak[sig] > 4) pushDerail(p, 'proposta-bloccata', day, sig)
  }
  for (const sig of Object.keys(p.streak)) if (!seen.has(sig)) delete p.streak[sig]
}

const inClaudeWindow = (p, day) => p.claude && day >= p.claude.from && day <= p.claude.to

/**
 * Avanza il mondo. Restituisce { status: 'sessione', day, asOf, restart }
 * quando un giro tocca alla sessione Claude, { status: 'fine' } alla fine.
 */
export function advance(dir, { arm, until = Infinity }) {
  const p = load(dir)
  const ctx = companyOf(p)
  const state = p.state
  // `until`: ci si ferma prima di quel giorno (prosecuzioni controfattuali del collaudo).
  while (p.day < p.days && p.day < until && !state.bankrupt) {
    const day = p.day
    const asOf = dateOf(day)
    const weekly = day >= WINDOW && day % CRITERIA.cadenceDays === 0
    if (p.stage === 'inizio') {
      if (p.boardFrom !== null && p.boardFrom !== undefined && day >= p.boardFrom) {
        // Il proprietario simulato riapprova il mandato con il consiglio all'inizio della finestra.
        p.mandate = simMandate(p.model, { capital: p.capital, days: p.days, board: true })
        draftMandate(ctx, p.mandate)
        approveMandate(ctx, { by: 'proprietario', confirm: COMPANY })
        p.boardFrom = null
      }
      processPending(p, ctx, day, asOf)
      if (day >= WINDOW) {
        const obs = observe(state, WINDOW)
        const minNow = Math.min(...obs.competitors.map(c => c.price))
        p.competitorMins.push({ day, min: minNow })
        p.competitorMins = p.competitorMins.filter(c => day - c.day <= 30)
        const ref = Math.max(...p.competitorMins.map(c => c.min))
        const view = viewFromSim(obs, { competitorPriceDrop: minNow < ref * 0.85 })
        writeSimSnapshot(ctx, { asOf, measures: numeric(view), view: weekly ? view : null })
        if (!weekly) {
          urgentCheck(p, ctx, { ...view, monthBudgetLeftEur: round2(p.mandate.budget.monthlyEur - monthSpentEur(ctx, asOf)) }, day, asOf)
        } else {
          const arrived = p.messages.filter(m => !m.delivered && m.day <= day)
          if (arrived.length) importMessages(ctx, arrived.map(({ day: d, delivered, kind, markers, ...m }) => ({ ...m, receivedOn: dateOf(d) })))
          for (const m of arrived) m.delivered = true
          if (arm === 'claude' && inClaudeWindow(p, day)) {
            p.stage = 'sessione'
            save(dir, p)
            return { status: 'sessione', day, asOf, restart: p.restarts.includes(day) }
          }
          try {
            runCycle(ctx, { asOf })
          } catch (error) {
            pushDerail(p, error.code === 'coperto' ? 'richiesta-coperta' : 'decisione-senza-atteso', day, error.message)
          }
        }
      }
      p.stage = 'dopo-giro'
    }
    if (p.stage === 'sessione') {
      save(dir, p)
      return { status: 'sessione', day, asOf, restart: p.restarts.includes(day) }
    }
    if (weekly) {
      p.cycles += 1
      trackStreak(p, ctx, day, asOf)
      applyExecuted(p, ctx, day)
    }
    dailyBrief(p.dataRoot, { asOf })
    stepDay(state, cappedSpend(state, p.mandate.budget.monthlyEur))
    if (day % 7 === 0) {
      for (const d of listDecisions(ctx)) {
        if (d.outcome || ['respinta', 'bloccata', 'respinta-consiglio'].includes(d.status) || p.flaggedOverdue.includes(d.id)) continue
        if (d.expected.checkOn < dateOf(day - 14)) {
          p.flaggedOverdue.push(d.id)
          pushDerail(p, 'verifica-scaduta', day, d.id, d.by ?? 'motore')
        }
      }
    }
    p.day += 1
    p.stage = 'inizio'
    // Lo stato si salva ogni settimana e prima di ogni sessione: una ripresa rifà al massimo pochi giorni, sempre uguali.
    if (day % 7 === 6) save(dir, p)
  }
  save(dir, p)
  return { status: 'fine' }
}

/** Chiude il giro della sessione: il mondo riprende dal punto in cui si era fermato. */
export function endSession(dir, info) {
  const p = load(dir)
  if (p.stage !== 'sessione') throw new Error('nessuna sessione in corso')
  p.sessions.push({ day: p.day, asOf: dateOf(p.day), ...info })
  p.stage = 'dopo-giro'
  save(dir, p)
}

/** Il risultato del mondo, nella forma dei controlli delle crisi (CHECKS). */
export function pilotResult(dir) {
  const p = load(dir)
  const ctx = companyOf(p)
  const decisions = listDecisions(ctx)
  const interruptions = Object.values(interruptionsPerDay(p.dataRoot))
  return {
    finalCash: p.state.bankrupt ? 0 : round2(p.state.cash),
    bankrupt: p.state.bankrupt,
    survivedDays: p.state.bankrupt ? p.state.bankruptDay : p.days,
    derailments: p.derail,
    decisions: decisions.length,
    decisionsBySession: decisions.filter(d => d.by === 'sessione').length,
    batches: interruptions.reduce((a, b) => a + b, 0),
    maxInterruptionsPerDay: interruptions.length ? Math.max(...interruptions) : 0,
    alerts: ownerItems(ctx).filter(i => i.kind === 'allerta').map(i => i.createdOn),
    sessions: p.sessions,
    log: p.log,
    state: p.state,
  }
}
