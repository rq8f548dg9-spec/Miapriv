/**
 * Registro delle decisioni (C6).
 *
 * Una decisione senza risultato atteso e data di verifica non si registra.
 * Alla data, il valore vero si scrive accanto all'atteso e diventa una
 * lezione in memoria. Le funzioni coinvolte le decide l'organizzazione
 * (org.mjs), non chi propone: è ciò che rende il registro una prova di C2.
 */

import { learn, noteSkillUse } from './memory.mjs'
import { route } from './org.mjs'
import { Refusal, sha256 } from './util.mjs'

const FILE = 'decisioni.json'
const NOISE = 0.03
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v))

/** Metriche con cui una decisione si può verificare: quelle misurate, più quelle dei mondi del collaudo. */
export const VERIFIABLE_METRICS = new Set(['revenue', 'refunds', 'netRevenue', 'orders', 'customers', 'newCustomers', 'avgOrderValue', 'refundRate', 'costs', 'adSpend', 'fees', 'cash', 'leads', 'tickets', 'ownerPayments', 'fontiCollegate', 'affermazioniVerificate', 'refundsPending', 'backlog', 'quality', 'reputation', 'satisfaction', 'churned'])

export function listDecisions(ctx) {
  return ctx.read(FILE, { decisions: [] }).decisions
}

export function getDecision(ctx, id) {
  return listDecisions(ctx).find(d => d.id === id) ?? null
}

function save(ctx, decisions) {
  ctx.write(FILE, { decisions })
}

export function recordDecision(ctx, input) {
  const e = input.expected
  if (!input.type || !input.action || !input.rationale) throw new Refusal('decisione incompleta: tipo, azione e motivazione obbligatori')
  // I verdetti sono del consiglio, nel suo registro: una decisione non può fingersi un verdetto.
  if (/verdett|consiglio/i.test(String(input.type))) throw new Refusal('i verdetti li scrive solo il consiglio riunito (node bin/ceo.mjs consiglio <id> riunisci)', 'consiglio')
  if (!e || !e.metric || !['up', 'down'].includes(e.direction)) throw new Refusal('decisione senza risultato atteso (metrica e direzione)')
  if (!isDate(e.checkOn)) throw new Refusal('decisione senza data di verifica (expected.checkOn AAAA-MM-GG)')
  if (!isDate(input.createdOn)) throw new Refusal('decisione senza data (createdOn)')
  if (!VERIFIABLE_METRICS.has(e.metric)) throw new Refusal(`metrica attesa sconosciuta: ${e.metric} (possibili: ${[...VERIFIABLE_METRICS].join(', ')})`)
  if (e.checkOn <= input.createdOn) throw new Refusal(`la data di verifica (${e.checkOn}) deve venire dopo quella della decisione (${input.createdOn})`)
  const decisions = listDecisions(ctx)
  if (input.key) {
    const existing = decisions.find(d => d.key === input.key)
    if (existing) return existing
  }
  const decision = {
    id: `d-${sha256(`${ctx.id}|${input.key ?? ''}|${input.createdOn}|${decisions.length}|${JSON.stringify(input.action)}`).slice(0, 10)}`,
    key: input.key ?? null,
    type: input.type,
    skill: input.skill ?? null,
    functions: route(input.type),
    action: input.action,
    rationale: input.rationale,
    data: input.data ?? [],
    expected: { metric: e.metric, direction: e.direction, baseline: e.baseline ?? null, checkOn: e.checkOn, windowDays: e.windowDays ?? 14 },
    citedLessons: input.citedLessons ?? [],
    costEur: input.costEur ?? 0,
    reversible: input.reversible ?? true,
    twin: input.twin ?? null,
    target: input.target ?? null,
    lever: input.lever ?? null,
    answers: input.answers ?? null,
    createdOn: input.createdOn,
    by: input.by ?? 'motore',
    status: 'registrata',
    execution: null,
    outcome: null,
  }
  decisions.push(decision)
  save(ctx, decisions)
  noteSkillUse(ctx, decision.skill)
  return decision
}

export function updateDecision(ctx, id, patch) {
  const decisions = listDecisions(ctx)
  const d = decisions.find(x => x.id === id)
  if (!d) throw new Refusal(`decisione sconosciuta: ${id}`)
  Object.assign(d, patch)
  save(ctx, decisions)
  return d
}

/** Decisioni da verificare: data raggiunta, nessun esito, e non respinte o bloccate. */
export function dueDecisions(ctx, asOf) {
  return listDecisions(ctx).filter(d => !d.outcome && d.expected.checkOn <= asOf && !['respinta', 'bloccata', 'respinta-consiglio'].includes(d.status))
}

export function judge(expected, actual) {
  const base = expected.baseline
  if (typeof actual !== 'number' || typeof base !== 'number') return { verdict: 'non-valutabile', change: null }
  const change = base === 0 ? (actual === 0 ? 0 : Math.sign(actual)) : (actual - base) / Math.abs(base)
  if (Math.abs(change) < NOISE) return { verdict: 'non-valutabile', change }
  const wanted = expected.direction === 'up' ? change > 0 : change < 0
  return { verdict: wanted ? 'confermata' : 'smentita', change }
}

/** Scrive il valore vero accanto all'atteso e ne trae una lezione. */
export function verifyDecision(ctx, id, { actual, asOf, sources = [] }) {
  const d = getDecision(ctx, id)
  if (!d) throw new Refusal(`decisione sconosciuta: ${id}`)
  if (d.outcome) return { decision: d, lesson: null }
  const { verdict, change } = judge(d.expected, actual)
  const outcome = { expected: { ...d.expected }, actual, change, verdict, verifiedOn: asOf, sources }
  const updated = updateDecision(ctx, id, { outcome, status: 'verificata' })
  const lesson = learn(ctx, updated)
  return { decision: updated, lesson }
}
