/**
 * Base lecita dei contatti (C5).
 *
 * Nessun contatto commerciale senza una base registrata, con la sua prova:
 * consenso (con data e modulo), cliente esistente per prodotti analoghi
 * (soft opt-in, art. 130 c.4 Codice privacy), interesse legittimo B2B con
 * valutazione scritta, contratto. Un opt-out vale per sempre.
 * La responsabilità legale resta del proprietario: qui si registra e si fa
 * rispettare, non si interpreta la legge.
 */

import { Refusal } from './util.mjs'

const FILE = 'contatti.json'
export const BASES = ['consenso', 'cliente-esistente', 'interesse-legittimo-b2b', 'contratto']

export function listContacts(ctx) {
  return ctx.read(FILE, { contacts: [] }).contacts
}

/** Indirizzo per il confronto: minuscole, senza "+etichetta" (mario+news@ è mario@). */
const normEmail = e => {
  if (!e) return null
  const [local, domain] = String(e).trim().toLowerCase().split('@')
  return domain ? `${local.split('+')[0]}@${domain}` : local
}

export function addContact(ctx, { id, email, basis, evidence, recordedOn = null }) {
  if (!BASES.includes(basis)) throw new Refusal(`base lecita mancante o non valida per ${id}: una fra ${BASES.join(', ')}`, 'consenso')
  if (!evidence || String(evidence).length < 5) throw new Refusal(`base lecita senza prova per ${id}`, 'consenso')
  const data = ctx.read(FILE, { contacts: [] })
  const prev = data.contacts.find(c => c.id === id || (email && normEmail(c.email) === normEmail(email)))
  // L'opt-out vale per la persona: un nuovo id con la stessa email non lo cancella.
  if (prev?.optedOutOn) throw new Refusal(`${prev.id} ha chiesto di non essere contattato il ${prev.optedOutOn}`, 'opt-out')
  data.contacts = data.contacts.filter(c => c.id !== id)
  data.contacts.push({ id, email: normEmail(email), basis, evidence: String(evidence), recordedOn, optedOutOn: null })
  ctx.write(FILE, data)
  return data.contacts.at(-1)
}

export function optOut(ctx, id, { asOf }) {
  const data = ctx.read(FILE, { contacts: [] })
  const c = data.contacts.find(x => x.id === id)
  if (c) c.optedOutOn = asOf
  else data.contacts.push({ id, email: null, basis: null, evidence: null, recordedOn: asOf, optedOutOn: asOf })
  ctx.write(FILE, data)
  return { id, optOut: asOf, nota: 'non verrà più contattato, nemmeno con un altro id e la stessa email' }
}

export function canContact(ctx, id) {
  const all = listContacts(ctx)
  const c = all.find(x => x.id === id)
  if (!c) return { ok: false, reason: `${id}: nessuna base lecita registrata` }
  if (c.optedOutOn) return { ok: false, reason: `${id}: opt-out del ${c.optedOutOn}` }
  const sameEmail = c.email && all.find(x => x.optedOutOn && normEmail(x.email) === c.email)
  if (sameEmail) return { ok: false, reason: `${id}: la stessa email ha fatto opt-out il ${sameEmail.optedOutOn}` }
  if (!BASES.includes(c.basis)) return { ok: false, reason: `${id}: base non valida` }
  return { ok: true, reason: c.basis }
}
