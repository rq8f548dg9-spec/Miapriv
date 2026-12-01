/**
 * La firma del proprietario.
 *
 * La sessione Claude gira con lo stesso utente del sistema operativo del
 * proprietario: può leggere e scrivere i file dei dati. Un hash ricalcolato o
 * un terminale finto non devono bastare per approvare un mandato o
 * rispondere al posto suo. Per questo approvazioni e risposte sono firmate con
 * una chiave Ed25519 la cui parte privata è cifrata con una frase segreta che
 * solo il proprietario conosce e digita. La verifica usa la sola chiave
 * pubblica: il CEO controlla le firme senza poterle produrre.
 *
 * Limite dichiarato: chi può sostituire anche la chiave pubblica può firmare
 * con una chiave propria. L'impronta della chiave compare in ogni lotto e
 * rapporto, e l'hook guard blocca gli accessi diretti a questi file.
 */

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { dataRoot } from './company.mjs'
import { pinOwnerKey } from './tamper.mjs'
import { Refusal, sha256 } from './util.mjs'

const PUB = 'proprietario.pub.pem'
const KEY = 'proprietario.key.pem'
const MIN_PASSPHRASE = 10

function dir(root) {
  return join(dataRoot(root), '.ceo')
}

export function ownerKeyExists(root) {
  return existsSync(join(dir(root), PUB)) && existsSync(join(dir(root), KEY))
}

export function createOwnerKey(root, passphrase) {
  if (ownerKeyExists(root)) throw new Refusal('la chiave del proprietario esiste già', 'esiste')
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) throw new Refusal(`frase segreta di almeno ${MIN_PASSPHRASE} caratteri`)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
  })
  mkdirSync(dir(root), { recursive: true })
  writeFileSync(join(dir(root), KEY), privateKey, { mode: 0o600 })
  writeFileSync(join(dir(root), PUB), publicKey)
  // L'impronta si fissa qui, una volta: una chiave sostituita dopo non combacia più.
  pinOwnerKey(root, ownerFingerprint(root))
  return ownerFingerprint(root)
}

export function ownerFingerprint(root) {
  if (!ownerKeyExists(root)) return null
  return sha256(readFileSync(join(dir(root), PUB), 'utf8')).slice(0, 16)
}

/** Firma un messaggio: serve la frase segreta, che non è scritta da nessuna parte. */
export function ownerSign(root, passphrase, message) {
  if (!ownerKeyExists(root)) throw new Refusal('nessuna chiave del proprietario: crearla con node bin/ceo.mjs owner chiave', 'chiave')
  let key
  try {
    key = createPrivateKey({ key: readFileSync(join(dir(root), KEY), 'utf8'), passphrase })
  } catch {
    throw new Refusal('frase segreta errata', 'firma')
  }
  return sign(null, Buffer.from(message), key).toString('base64')
}

export function ownerVerify(root, message, signature) {
  if (!ownerKeyExists(root) || typeof signature !== 'string') return false
  try {
    return verify(null, Buffer.from(message), createPublicKey(readFileSync(join(dir(root), PUB), 'utf8')), Buffer.from(signature, 'base64'))
  } catch {
    return false
  }
}

/** Impronta del contenuto firmato: chi cambia importo, azione o destinatario invalida la firma. */
export const contentHash = value => sha256(JSON.stringify(sortKeys(value))).slice(0, 32)
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, sortKeys(v[k])]))
  return v
}

/** Il mandato si firma con tipo d'azienda e versione: un mandato vecchio o un tipo cambiato non valgono. */
export const mandateMessage = (id, kind, version, hash) => `mandato:${id}:${kind}:v${version}:${hash}`
/** La risposta si firma con il contenuto della voce (decisione o pagamento), non solo con il suo id. */
export const answerMessage = (id, itemId, answer, content) => `risposta:${id}:${itemId}:${answer}:${contentHash(content)}`

/** Il contenuto di una voce del proprietario che la firma deve coprire. */
export function itemContent(item) {
  if (item.kind === 'decisione') return { decisionId: item.decisionId ?? null, type: item.decision?.type, action: item.decision?.action }
  if (item.kind === 'pagamento') return { what: item.what, amountCents: item.amountCents, payee: item.payee, currency: item.currency ?? null }
  return { kind: item.kind, text: item.text ?? null, context: item.context ?? null }
}
