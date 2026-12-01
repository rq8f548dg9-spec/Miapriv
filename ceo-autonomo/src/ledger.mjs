/**
 * Registro contabile dell'azienda (C1).
 *
 * Ogni voce ha una fonte: connettore, riferimento, file e hash del file da
 * cui è stata letta. Senza fonte non entra. Le voci simulate non entrano mai
 * nel registro di un'azienda reale o di prova: i risultati simulati vivono
 * nel collaudo, separati.
 *
 * Le voci si aggiungono e non si riscrivono; l'id deriva dalla fonte, quindi
 * rileggere la stessa fonte non duplica nulla. Ogni voce porta l'hash della
 * precedente: una modifica a mano del file rompe la catena.
 */

import { canonical, Refusal, sha256 } from './util.mjs'

export const ENTRY_TYPES = ['ricavo', 'rimborso', 'costo', 'cassa']
const LEDGER = 'registro.jsonl'

export function entryId(source) {
  return `v-${sha256(`${source.connector}|${source.sourceId ?? ''}|${source.ref}`).slice(0, 16)}`
}

export function entries(ctx) {
  return ctx.lines(LEDGER)
}

/** Verifica la catena di hash del registro. */
export function verifyLedger(ctx) {
  let prev = null
  for (const e of entries(ctx)) {
    const { hash, ...body } = e
    if (body.prev !== prev || sha256(canonical(body)) !== hash) return { ok: false, at: e.id }
    prev = hash
  }
  return { ok: true }
}

/**
 * Aggiunge voci in blocco (una lettura della catena per tutte). Le voci con
 * un id già presente sono ignorate: la sincronizzazione è idempotente.
 */
export function recordEntries(ctx, list) {
  const existing = entries(ctx)
  const seen = new Set(existing.map(e => e.id))
  let prev = existing.length ? existing[existing.length - 1].hash : null
  const added = []
  for (const input of list) {
    const entry = validate(ctx, input)
    if (seen.has(entry.id)) continue
    const body = { ...entry, prev }
    const hash = sha256(canonical(body))
    ctx.append(LEDGER, { ...body, hash })
    seen.add(entry.id)
    prev = hash
    added.push({ ...body, hash })
  }
  return added
}

export function recordEntry(ctx, input) {
  const [added] = recordEntries(ctx, [input])
  return added ?? entries(ctx).find(e => e.id === entryId(input.source))
}

function validate(ctx, input) {
  if (input.simulated) throw new Refusal(`dati simulati rifiutati: il registro di ${ctx.id} accetta solo dati reali`, 'simulato')
  const s = input.source
  if (!s || !s.connector || !s.ref) throw new Refusal('voce senza fonte (connettore e riferimento obbligatori)', 'fonte')
  if (!ENTRY_TYPES.includes(input.type)) throw new Refusal(`tipo di voce non valido: ${input.type}`)
  if (!Number.isSafeInteger(input.amountCents)) throw new Refusal('importo in centesimi interi obbligatorio')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date))) throw new Refusal(`data non valida: ${input.date}`)
  return {
    id: entryId(s),
    date: input.date,
    type: input.type,
    amountCents: input.amountCents,
    currency: input.currency ?? 'EUR',
    category: input.category ?? null,
    customer: input.customer ?? null,
    source: { connector: s.connector, sourceId: s.sourceId ?? null, ref: String(s.ref), file: s.file ?? null, fileHash: s.fileHash ?? null, fetchedAt: s.fetchedAt ?? null },
  }
}
