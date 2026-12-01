/**
 * Compiti dell'azienda: lavoro che la sessione Claude esegue con l'agente
 * della funzione indicata (scrivere un post, aggiornare il prodotto,
 * collegare una fonte). Un compito ha un id stabile: ricrearlo non lo duplica.
 */

import { Refusal, sha256 } from './util.mjs'

const TASKS = 'compiti.json'

export function listTasks(ctx) {
  return ctx.read(TASKS, { tasks: [] }).tasks
}

export function addTask(ctx, { id, type, text, fn, decisionId = null, createdOn = null, payload = null }) {
  if (!type || !text || !fn) throw new Refusal('compito incompleto: tipo, testo e funzione obbligatori')
  const data = ctx.read(TASKS, { tasks: [] })
  const key = id ?? `t-${sha256(`${type}|${decisionId ?? ''}|${text}`).slice(0, 12)}`
  const existing = data.tasks.find(t => t.id === key)
  if (existing) return existing
  const task = { id: key, type, text, fn, decisionId, createdOn, payload, status: 'aperto', result: null }
  data.tasks.push(task)
  ctx.write(TASKS, data)
  return task
}

export function closeTask(ctx, id, { result, asOf = null, status = 'fatto' }) {
  const data = ctx.read(TASKS, { tasks: [] })
  const task = data.tasks.find(t => t.id === id)
  if (!task && /^collegare-/.test(id)) throw new Refusal(`"${id}" si chiude da solo quando la fonte è collegata: node bin/ceo.mjs fonte <azienda> aggiungi ...`)
  if (!task) throw new Refusal(`compito sconosciuto: ${id}`)
  if (!['fatto', 'annullato', 'bloccato'].includes(status)) throw new Refusal(`stato non valido: ${status}`)
  Object.assign(task, { status, result: String(result ?? ''), closedOn: asOf })
  ctx.write(TASKS, data)
  return task
}
