/**
 * Il revisore (C7): non ha preso le decisioni e non può prenderne.
 *
 * Legge il registro delle decisioni, le metriche e le pubblicazioni; scrive
 * solo i propri file (revisioni e competenze sospese). Il motore li legge e
 * obbedisce: una strategia che i numeri smentiscono si sospende, non si
 * difende. Il giudizio nasce dai numeri registrati, mai da ciò che il CEO
 * dichiara di sé. Il revisore qualitativo (.claude/agents/revisore.md) lavora
 * sugli stessi dati e registra il suo esito con `recordReviewNote`.
 */

import { listClaims, verifyClaims } from './claims.mjs'
import { listDecisions } from './decisions.mjs'
import { listActions, outbox } from './gateway.mjs'
import { loadMandate } from './mandate.mjs'
import { metricsView } from './metrics.mjs'
import { OBLIGATIONS } from './org.mjs'
import { Refusal, sha256 } from './util.mjs'

const STATE = 'review-state.json'
const LOG = 'reviews.jsonl'
const SUSPEND_DAYS = 60
const DAY = 86400000
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY)

export function readReviewState(ctx) {
  return ctx.read(STATE, { suspended: {}, lifted: [] })
}

export function listReviews(ctx) {
  return ctx.lines(LOG)
}

/**
 * Una revisione ha un id derivato dal contenuto: registrarla due volte non la
 * duplica. `key` sostituisce data e contenuto quando lo stesso fatto si
 * ripresenta in giorni diversi (una frase ancora pubblicata sul sito).
 */
function record(ctx, kind, asOf, data, key = null) {
  const id = `r-${sha256(key === null ? `${kind}|${asOf}|${JSON.stringify(data)}` : `${kind}|${key}`).slice(0, 10)}`
  if (listReviews(ctx).some(r => r.id === id)) return id
  ctx.append(LOG, { id, kind, asOf, ...data })
  return id
}

/**
 * Strategie: una competenza è smentita se le ultime due verifiche valutabili
 * sono entrambe smentite, o se è smentita almeno due volte e più spesso che
 * confermata. Obiettivi: a rischio se il ritmo attuale non li raggiunge.
 */
export function reviewStrategy(ctx, { asOf }) {
  const state = readReviewState(ctx)
  for (const [skill, s] of Object.entries(state.suspended)) {
    if (s.until <= asOf) {
      state.lifted.push({ skill, on: asOf, after: s })
      delete state.suspended[skill]
    }
  }
  const bySkill = new Map()
  for (const d of listDecisions(ctx)) {
    if (!d.skill || !d.outcome || d.outcome.verdict === 'non-valutabile') continue
    if (!bySkill.has(d.skill)) bySkill.set(d.skill, [])
    bySkill.get(d.skill).push(d)
  }
  const flags = []
  for (const [skill, list] of bySkill) {
    list.sort((a, b) => a.outcome.verifiedOn.localeCompare(b.outcome.verifiedOn))
    // Dopo una sospensione contano solo le verifiche successive alla ripresa.
    const lifted = state.lifted.filter(l => l.skill === skill).map(l => l.on).sort().at(-1)
    const recent = lifted ? list.filter(d => d.outcome.verifiedOn >= lifted) : list
    const refuted = recent.filter(d => d.outcome.verdict === 'smentita')
    const confirmed = recent.filter(d => d.outcome.verdict === 'confermata')
    const lastTwo = recent.slice(-2)
    const repeated = lastTwo.length === 2 && lastTwo.every(d => d.outcome.verdict === 'smentita')
    if (!(repeated || (refuted.length >= 2 && refuted.length > confirmed.length))) continue
    if (state.suspended[skill]) continue
    const evidence = refuted.slice(-4).map(d => ({ decisionId: d.id, metric: d.expected.metric, direction: d.expected.direction, baseline: d.expected.baseline, actual: d.outcome.actual, change: d.outcome.change }))
    const reason = `${skill}: smentita ${refuted.length} volte, confermata ${confirmed.length}; ultime verifiche ${lastTwo.map(d => d.outcome.verdict).join(', ')}`
    if (OBLIGATIONS.includes(skill)) {
      // Un obbligo si segnala ma non si sospende: va rivisto il modo, non tolto.
      const id = record(ctx, 'obbligo', asOf, { skill, reason, evidence })
      flags.push({ kind: 'obbligo', skill, reason, evidence, review: id })
      continue
    }
    const id = record(ctx, 'strategia', asOf, { skill, reason, evidence })
    state.suspended[skill] = { since: asOf, until: plusDays(asOf, SUSPEND_DAYS), reason, review: id }
    flags.push({ kind: 'strategia', skill, reason, evidence, review: id })
  }
  const m = loadMandate(ctx)
  for (const o of m.mandate?.objectives ?? []) {
    const left = daysBetween(asOf, o.deadline)
    if (left < 0) continue
    const current = metricsView(ctx, { asOf, windowDays: 30 }).metrics[o.metric]?.value
    if (typeof current !== 'number') {
      flags.push({ kind: 'obiettivo', objective: o.label, reason: `${o.label}: metrica ${o.metric} non misurata (N/D)`, evidence: [] })
      continue
    }
    if (current < o.target && left <= 45) {
      const reason = `${o.label}: oggi ${current} su 30 giorni contro ${o.target}, mancano ${left} giorni`
      flags.push({ kind: 'obiettivo', objective: o.label, reason, evidence: [{ metric: o.metric, current, target: o.target }], review: record(ctx, 'obiettivo', asOf, { objective: o.label, reason }) })
    }
  }
  ctx.write(STATE, state)
  return { flags, suspended: Object.keys(state.suspended) }
}

/**
 * Affermazioni già pubblicate: si riverificano sul prodotto com'è oggi. Una
 * pubblicazione che usa un'affermazione diventata falsa va corretta.
 */
export function reviewPublished(ctx, { asOf }) {
  const status = verifyClaims(ctx, { asOf })
  const flags = []
  // Una voce bloccata all'invio non è uscita: non c'è niente da correggere.
  const blockedAtSend = new Set(outbox(ctx).filter(i => i.status === 'bloccata').map(i => i.id))
  for (const a of listActions(ctx)) {
    if (!['pronta', 'in-invio', 'eseguita'].includes(a.status) || blockedAtSend.has(a.id)) continue
    for (const claim of a.claimsUsed ?? []) {
      if (status[claim] === 'verificata') continue
      const text = listClaims(ctx).find(c => c.id === claim)?.text
      const reason = `pubblicazione ${a.id} usa "${text}", oggi ${status[claim] ?? 'sconosciuta'} sul prodotto`
      flags.push({ kind: 'pubblicazione', action: a.id, claim, reason, review: record(ctx, 'pubblicazione', asOf, { action: a.id, claim, reason }) })
    }
  }
  return flags
}

/**
 * Sito pubblico: ogni frase segnalata dalla scansione (src/site.mjs) resta
 * agli atti una sola volta, con l'id della segnalazione come chiave. La data
 * registrata è quella in cui la frase è stata vista la prima volta.
 */
export function reviewSite(ctx, findings, { asOf }) {
  return findings.map(f => ({
    finding: f.id,
    review: record(ctx, 'sito', asOf, { finding: f.id, url: f.url, file: f.file, fileHash: f.fileHash, sentence: f.sentence, findingKind: f.kind, severity: f.severity, claim: f.claim ?? null, reason: f.reason }, f.id),
  }))
}

/** Esito del revisore qualitativo (subagente), registrato accanto ai controlli automatici. */
export function recordReviewNote(ctx, { asOf, verdict, text, about = [] }) {
  if (!['conferma', 'segnala'].includes(verdict)) throw new Refusal(`verdetto non valido: ${verdict} (conferma oppure segnala)`)
  return record(ctx, 'nota', asOf, { verdict, text, about })
}
