/**
 * Manomissioni visibili (prova E del collaudo finale).
 *
 * Due cose si ricordano fuori dal registro delle approvazioni, in
 * `.ceo/registrati.json` e nei lotti già consegnati:
 * - l'impronta della chiave del proprietario, fissata quando lui la crea;
 * - la versione più alta del mandato approvata per ogni azienda.
 *
 * Se la chiave pubblica sul disco non è quella fissata, o il mandato in
 * vigore ha una versione più bassa di una già vista, il CEO si ferma: il
 * mandato non vale come approvato, le azioni esterne e le risposte firmate
 * sono bloccate, e lotto, rapporto e avvio lo dicono. Chi ha lo stesso
 * utente del sistema può cancellare anche questi segni: la manomissione
 * diventa visibile e scomoda, non impossibile (DECISIONI D13, D27).
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { dataRoot } from './company.mjs'
import { ownerFingerprint } from './owner-key.mjs'
import { readJson, writeJson } from './util.mjs'

const FILE = 'registrati.json'

const ceoDir = root => join(dataRoot(root), '.ceo')
const file = root => join(ceoDir(root), FILE)
const read = root => readJson(file(root), { ownerKey: null, mandates: {} })

function write(root, data) {
  mkdirSync(ceoDir(root), { recursive: true })
  writeJson(file(root), data)
}

/** Fissa l'impronta: la chiama solo la creazione (o il riconoscimento esplicito) della chiave dal terminale del proprietario. */
export function pinOwnerKey(root, fingerprint) {
  write(root, { ...read(root), ownerKey: { fingerprint, pinnedAt: new Date().toISOString() } })
}

/**
 * Stato della chiave: "ok", "assente" (nessuna chiave e nessuna impronta),
 * "cambiata" (la chiave sul disco non è quella fissata), "rimossa" (c'era
 * un'impronta fissata e la chiave non c'è più).
 */
export function keyStatus(root, fingerprint = ownerFingerprint(root)) {
  const pinned = read(root).ownerKey?.fingerprint ?? null
  if (!fingerprint && !pinned) return { status: 'assente', pinned, current: null }
  if (!pinned) return { status: 'non-fissata', pinned, current: fingerprint }
  if (!fingerprint) return { status: 'rimossa', pinned, current: null }
  return { status: fingerprint === pinned ? 'ok' : 'cambiata', pinned, current: fingerprint }
}

/** La versione più alta del mandato già vista per l'azienda: registro delle impronte e lotti consegnati. */
export function highestMandateVersion(ctx) {
  const stored = read(ctx.root).mandates?.[ctx.id]?.version ?? 0
  const batches = readJson(join(ceoDir(ctx.root), 'lotti.json'), { batches: [] }).batches
  const seen = batches.flatMap(b => b.sections ?? []).filter(s => s.company === ctx.id).map(s => s.mandateVersion ?? 0)
  return Math.max(stored, 0, ...seen)
}

/** Ricorda una versione approvata, se è la più alta vista. */
export function noteMandateVersion(ctx, version, hash) {
  if (!Number.isSafeInteger(version)) return
  const data = read(ctx.root)
  if ((data.mandates?.[ctx.id]?.version ?? 0) >= version) return
  write(ctx.root, { ...data, mandates: { ...(data.mandates ?? {}), [ctx.id]: { version, hash, seenAt: new Date().toISOString() } } })
}

/** La chiave è in uno stato che ferma il CEO? */
export const keyStops = key => ['cambiata', 'rimossa', 'non-fissata'].includes(key.status)

/** Testo per il proprietario quando qualcosa non torna; null se è tutto in ordine. */
export function tamperWarning(key = keyStatus(undefined)) {
  if (key.status === 'cambiata') return `ATTENZIONE: la chiave di firma sul disco (impronta ${key.current}) NON è quella registrata (${key.pinned}). Il CEO è fermo: nessuna azione esterna e nessuna firma vale finché non lo verifichi tu.`
  if (key.status === 'rimossa') return `ATTENZIONE: la chiave di firma registrata (impronta ${key.pinned}) non è più sul disco. Il CEO è fermo finché non lo verifichi tu.`
  if (key.status === 'non-fissata') return `ATTENZIONE: c'è una chiave di firma (impronta ${key.current}) ma nessuna impronta registrata. Il CEO è fermo finché non la riconosci dal tuo terminale: node bin/ceo.mjs owner riconosci-chiave.`
  return null
}
