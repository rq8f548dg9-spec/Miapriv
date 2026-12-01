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

export const mandateMessage = (id, hash) => `mandato:${id}:${hash}`
export const answerMessage = (id, itemId, answer) => `risposta:${id}:${itemId}:${answer}`
