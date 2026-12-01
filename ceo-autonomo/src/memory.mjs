/**
 * Memoria dell'azienda (C6): lezioni nate dal confronto fra atteso e vero, e
 * statistiche delle competenze. Una competenza smentita almeno tre volte, e
 * più spesso che confermata, si ritira: il motore non la propone più.
 *
 * La memoria è per azienda (C3): il file vive nella cartella del contesto.
 */

import { OBLIGATIONS } from './org.mjs'
import { sha256 } from './util.mjs'

const FILE = 'memoria.json'
export const RETIRE_AFTER = 3

export function readMemory(ctx) {
  return ctx.read(FILE, { lessons: [], skills: {} })
}

function writeMemory(ctx, memory) {
  ctx.write(FILE, memory)
}

/** Una decisione registrata usa una competenza: se ne tiene il conto. */
export function noteSkillUse(ctx, skill) {
  if (!skill) return
  const memory = readMemory(ctx)
  const s = (memory.skills[skill] ??= { uses: 0, confirmed: 0, refuted: 0, neutral: 0, status: 'attiva' })
  s.uses += 1
  writeMemory(ctx, memory)
}

/** Registra l'esito verificato di una decisione come lezione e aggiorna la competenza. */
export function learn(ctx, decision) {
  const memory = readMemory(ctx)
  const o = decision.outcome
  const id = `l-${sha256(`${decision.id}|${o.verifiedOn}`).slice(0, 12)}`
  if (memory.lessons.some(l => l.id === id)) return memory.lessons.find(l => l.id === id)
  const pct = o.change === null ? 'n/d' : `${o.change > 0 ? '+' : ''}${Math.round(o.change * 100)}%`
  const lesson = {
    id,
    skill: decision.skill ?? null,
    type: decision.type,
    decisionId: decision.id,
    metric: decision.expected.metric,
    direction: decision.expected.direction,
    baseline: decision.expected.baseline ?? null,
    actual: o.actual,
    verdict: o.verdict,
    createdOn: o.verifiedOn,
    text: `${decision.skill ?? decision.type}: atteso ${decision.expected.metric} ${decision.expected.direction === 'up' ? 'in aumento' : 'in calo'}, da ${decision.expected.baseline ?? 'n/d'} a ${o.actual} (${pct}): ${o.verdict}`,
  }
  memory.lessons.push(lesson)
  if (decision.skill) {
    const s = (memory.skills[decision.skill] ??= { uses: 0, confirmed: 0, refuted: 0, neutral: 0, status: 'attiva' })
    if (o.verdict === 'confermata') s.confirmed += 1
    else if (o.verdict === 'smentita') s.refuted += 1
    else s.neutral += 1
    if (s.status === 'attiva' && !OBLIGATIONS.includes(decision.skill) && s.refuted >= RETIRE_AFTER && s.refuted > s.confirmed) {
      s.status = 'ritirata'
      s.retiredOn = o.verifiedOn
      s.reason = `smentita ${s.refuted} volte, confermata ${s.confirmed}`
    }
  }
  writeMemory(ctx, memory)
  return lesson
}

/** Le lezioni che riguardano una competenza o un tipo di decisione, le più recenti prima. */
export function relevantLessons(memory, { skill, type }, max = 3) {
  return memory.lessons
    .filter(l => (skill && l.skill === skill) || (!skill && l.type === type))
    .sort((a, b) => String(b.createdOn).localeCompare(String(a.createdOn)))
    .slice(0, max)
}

/** Competenze ritirate dalla memoria. */
export function retiredSkills(memory) {
  return Object.entries(memory.skills ?? {}).filter(([, s]) => s.status === 'ritirata').map(([id]) => id)
}
