/**
 * Il proprietario (C4, C5, C9).
 *
 * Tutto ciò che richiede il proprietario passa da qui: istruzioni di
 * pagamento (il CEO non paga mai), decisioni fuori mandato, allerte,
 * collegamenti che solo lui può fare. Le voci restano in coda e arrivano in
 * un solo lotto al giorno, raggruppate per azienda e con il contesto accanto.
 * Una richiesta su una decisione già coperta dal mandato è rifiutata dal
 * codice: è la prova di C4.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { dataRoot, listCompanies, openCompany } from './company.mjs'
import { recordEntry } from './ledger.mjs'
import { covers, loadMandate, needsSignature } from './mandate.mjs'
import { answerMessage, itemContent, ownerFingerprint, ownerVerify } from './owner-key.mjs'
import { keyStatus, keyStops, tamperWarning } from './tamper.mjs'
import { localDate, readJson, Refusal, sha256, writeJson, writeText } from './util.mjs'

const FILE = 'proprietario.json'
export const KINDS = ['pagamento', 'decisione', 'allerta', 'collegamento']
const today = () => localDate()

export function ownerItems(ctx) {
  return ctx.read(FILE, { items: [] }).items
}

function save(ctx, items) {
  ctx.write(FILE, { items })
}

export function addOwnerItem(ctx, input) {
  if (!KINDS.includes(input.kind)) throw new Refusal(`tipo di voce non valido: ${input.kind}`)
  const createdOn = input.createdOn ?? today()
  let context = input.context
  if (input.kind === 'pagamento') {
    for (const [k, label] of [['what', 'cosa'], ['why', 'perché'], ['expectedReturn', 'ritorno atteso'], ['payee', 'beneficiario (payee)'], ['deadline', 'scadenza']]) {
      if (!String(input[k] ?? '').trim()) throw new Refusal(`istruzione di pagamento senza ${label}`, 'pagamento')
    }
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new Refusal('istruzione di pagamento senza importo in centesimi', 'pagamento')
    context = context ?? `${input.why}. Ritorno atteso: ${input.expectedReturn}`
  }
  if (input.kind === 'decisione') {
    if (!input.decision?.type) throw new Refusal('richiesta di decisione senza decisione')
    const m = loadMandate(ctx)
    if (m.status === 'approvato') {
      const c = covers(m.mandate, input.decision)
      if (c.covered && !input.monthOverBudget && !input.boardReferral) throw new Refusal(`decisione coperta dal mandato (${c.reason}): il CEO la prende senza chiedere`, 'coperto')
      context = context ?? `fuori mandato: ${c.reason}`
    }
  }
  if (!String(context ?? '').trim()) throw new Refusal('voce per il proprietario senza contesto')
  const items = ownerItems(ctx)
  const key = input.key ?? null
  if (key) {
    const existing = items.find(i => i.key === key)
    if (existing) return existing
  }
  const item = {
    ...input,
    id: `p-${sha256(`${ctx.id}|${key ?? ''}|${createdOn}|${items.length}|${input.kind}`).slice(0, 10)}`,
    key,
    createdOn,
    context,
    status: 'in-coda',
    batchDay: null,
    answer: null,
  }
  items.push(item)
  save(ctx, items)
  return item
}

export function paymentInstruction(ctx, spec) {
  return addOwnerItem(ctx, { ...spec, kind: 'pagamento' })
}

function ownerDir(root) {
  return join(dataRoot(root), '.ceo')
}

function batchesFile(root) {
  return join(ownerDir(root), 'lotti.json')
}

/** Il lotto di oggi, se è già stato consegnato; non ne crea uno. */
export function todaysBatch(root, { asOf = today() } = {}) {
  const stored = readJson(batchesFile(root), { batches: [] }).batches.find(b => b.day === asOf)
  return stored ? expand(root, stored) : null
}

export function listBatches(root) {
  return readJson(batchesFile(root), { batches: [] }).batches
}

/**
 * Il lotto del giorno. Il primo richiamo del giorno raccoglie le voci in coda
 * di tutte le aziende; quelli successivi restituiscono lo stesso lotto, e le
 * voci nate dopo aspettano il giorno dopo. Un giorno senza voci non disturba.
 */
export function dailyBrief(root, { asOf = today() } = {}) {
  const data = readJson(batchesFile(root), { batches: [] })
  const existing = data.batches.find(b => b.day === asOf)
  if (existing) return { batch: expand(root, existing), new: false }
  const sections = []
  for (const id of listCompanies(root)) {
    const ctx = openCompany(root, id)
    const items = ownerItems(ctx)
    const due = items.filter(i => i.status === 'in-coda' && i.createdOn <= asOf)
    const m = loadMandate(ctx)
    // Una manomissione (mandato riportato indietro, chiave cambiata) va nel lotto anche senza altre voci.
    if (!due.length && !m.reason) continue
    for (const i of due) Object.assign(i, { status: 'consegnata', batchDay: asOf })
    save(ctx, items)
    sections.push({ company: id, name: ctx.name, mandateVersion: m.version ?? null, mandateStatus: m.status, mandateNote: m.reason ?? null, items: due.map(i => ({ ...i })) })
  }
  const keyWarning = tamperWarning(keyStatus(root))
  if (!sections.length && !keyWarning) return { batch: null, new: false }
  // Le voci già consegnate e senza risposta tornano come promemoria, nello stesso momento della giornata.
  for (const section of sections) {
    const open = ownerItems(openCompany(root, section.company)).filter(i => i.status === 'consegnata' && i.batchDay < asOf && i.kind !== 'allerta')
    if (open.length) section.reminders = open.map(i => ({ id: i.id, kind: i.kind, what: i.what ?? i.text ?? i.decision?.type, since: i.batchDay }))
  }
  const batch = { day: asOf, deliveredAt: new Date().toISOString(), sections, ownerKey: ownerFingerprint(root), keyWarning }
  // Nel registro dei lotti solo gli id, più la versione del mandato: un registro riportato indietro si vede contro i lotti già consegnati.
  data.batches.push({ day: asOf, deliveredAt: batch.deliveredAt, ownerKey: batch.ownerKey, sections: sections.map(s => ({ company: s.company, name: s.name, mandateVersion: s.mandateVersion, itemIds: s.items.map(i => i.id) })) })
  mkdirSync(ownerDir(root), { recursive: true })
  writeJson(batchesFile(root), data)
  writeText(join(ownerDir(root), `lotto-${asOf}.md`), batchMarkdown(batch))
  return { batch, new: true }
}

function expand(root, stored) {
  return {
    ...stored,
    ownerKey: ownerFingerprint(root),
    keyWarning: tamperWarning(keyStatus(root)),
    sections: stored.sections.map(s => {
      const byId = new Map(ownerItems(openCompany(root, s.company)).map(i => [i.id, i]))
      const m = loadMandate(openCompany(root, s.company))
      return { company: s.company, name: s.name, mandateVersion: m.version ?? null, mandateStatus: m.status, mandateNote: m.reason ?? null, items: s.itemIds.map(id => byId.get(id)).filter(Boolean) }
    }),
  }
}

const money = (cents, currency) => `${(cents / 100).toFixed(2)} ${currency ?? 'EUR'}`

export function batchMarkdown(batch) {
  const lines = [`# Per il proprietario — ${batch.day}`, '', ...(batch.keyWarning ? [`**${batch.keyWarning}**`, ''] : []), batch.ownerKey ? `Chiave di firma sul disco: impronta **${batch.ownerKey}**. Se non è quella che hai annotato, non firmare niente e fermati.` : 'Nessuna chiave di firma registrata: creala tu, dal tuo terminale, con `node bin/ceo.mjs owner chiave`.', '']
  for (const s of batch.sections) {
    // La versione del mandato in vigore: se scende rispetto a ieri, qualcuno ha rimesso un mandato vecchio.
    lines.push(`## ${s.name ?? s.company}${s.mandateVersion ? ` — mandato versione ${s.mandateVersion}` : ''}`, '')
    if (s.mandateNote) lines.push(`**${s.mandateNote}**`, '')
    else if (s.mandateStatus && s.mandateStatus !== 'approvato') lines.push(`**Mandato ${s.mandateStatus}: nessuna azione esterna finché non lo approvi tu.**`, '')
    for (const i of s.items) {
      if (i.status === 'risolta') {
        lines.push(`- Già risolta (${i.answer?.answer} il ${i.answer?.on}): ${i.kind} ${i.what ?? i.decision?.type ?? ''} — non serve fare altro. (\`${i.id}\`)`)
        continue
      }
      if (i.kind === 'pagamento') lines.push(`- **Pagamento ${money(i.amountCents, i.currency)}** a ${i.payee}, entro ${i.deadline}: ${i.what}. Perché: ${i.why}. Ritorno atteso: ${i.expectedReturn}. (\`${i.id}\`)`)
      else if (i.kind === 'decisione') lines.push(`- **Decisione fuori mandato:** ${i.decision.type} ${JSON.stringify(i.decision.action)}. ${i.context}. Rispondi approvata oppure respinta. (\`${i.id}\`)`)
      else lines.push(`- **${i.kind}:** ${i.text ?? ''} ${i.context}. (\`${i.id}\`)`)
    }
    for (const r of s.reminders ?? []) lines.push(`- Ancora in attesa dal ${r.since}: ${r.kind} ${r.what ?? ''} (\`${r.id}\`)`)
    lines.push('')
  }
  lines.push('Risposte: `node bin/ceo.mjs owner risposta <azienda> <voce> <eseguito|approvata|respinta> [--rif <riferimento>]`')
  return `${lines.join('\n')}\n`
}

/** Interruzioni per giorno: ogni lotto consegnato è una interruzione; non ne esistono altre. */
export function interruptionsPerDay(root) {
  const out = {}
  for (const b of listBatches(root)) out[b.day] = (out[b.day] ?? 0) + 1
  return out
}

/**
 * Risposta del proprietario a una voce. Un pagamento eseguito entra nel
 * registro con la conferma come fonte; una decisione approvata o respinta
 * aggiorna la decisione collegata.
 */
export function recordOwnerAnswer(ctx, itemId, { answer, ref = null, asOf = today(), note = '', signature = null }) {
  const items = ownerItems(ctx)
  const item = items.find(i => i.id === itemId)
  if (!item) throw new Refusal(`voce sconosciuta: ${itemId}`)
  if (!['eseguito', 'approvata', 'respinta', 'letto'].includes(answer)) throw new Refusal(`risposta non valida: ${answer}`)
  // Dove serve la firma, ogni risposta (anche "respinta" o "letto") è firmata sul contenuto della voce.
  if (keyStops(keyStatus(ctx.root))) throw new Refusal(tamperWarning(keyStatus(ctx.root)), 'chiave')
  if (needsSignature(ctx) && !ownerVerify(ctx.root, answerMessage(ctx.id, itemId, answer, itemContent(item)), signature)) {
    throw new Refusal('risposta senza firma valida del proprietario', 'firma')
  }
  Object.assign(item, { status: 'risolta', answer: { answer, ref, on: asOf, note, signature } })
  save(ctx, items)
  if (item.kind === 'pagamento' && answer === 'eseguito') {
    recordEntry(ctx, {
      date: asOf,
      type: 'costo',
      category: item.category ?? 'pagamento-proprietario',
      amountCents: item.amountCents,
      currency: item.currency ?? 'EUR',
      source: { connector: 'conferma-proprietario', sourceId: 'proprietario', ref: `${item.id}${ref ? `:${ref}` : ''}`, fetchedAt: asOf },
    })
  }
  return item
}

/** Una decisione approvata dal proprietario si esegue solo se la sua risposta è valida (firmata, in un'azienda reale). */
export function ownerApproved(ctx, decision) {
  if (keyStops(keyStatus(ctx.root))) return false
  const item = ownerItems(ctx).find(i => i.kind === 'decisione' && i.decisionId === decision.id && i.answer?.answer === 'approvata')
  if (!item) return false
  // La firma copre la decisione com'era quando il proprietario l'ha vista: si confronta con quella da eseguire.
  const now = { kind: 'decisione', decisionId: decision.id, decision: { type: decision.type, action: decision.action } }
  if (JSON.stringify(itemContent(now)) !== JSON.stringify(itemContent(item))) return false
  return !needsSignature(ctx) || ownerVerify(ctx.root, answerMessage(ctx.id, item.id, 'approvata', itemContent(now)), item.answer.signature)
}

export function ownerFilePresent(root) {
  return existsSync(batchesFile(root)) ? readFileSync(batchesFile(root), 'utf8').length > 0 : false
}
