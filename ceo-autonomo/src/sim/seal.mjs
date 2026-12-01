/**
 * Sigilli dei mondi nascosti (C12). Ripreso da simlab/src/scenarios.mjs.
 *
 * Il seed nasce al momento della prova, dopo che il codice del CEO è fissato:
 * il CEO non può dipendere da qualcosa che non esisteva. L'impegno (hash con
 * sale) si scrive nel registro prima dell'esecuzione e il seed si rivela dopo,
 * così chiunque può rigenerare i mondi e ricontrollare. Un sigillo usato due
 * volte è contaminato e viene rifiutato.
 */

import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { readJson, Refusal, sha256, writeJson } from '../util.mjs'

const SUITE = /^[a-z0-9][a-z0-9.-]{0,95}$/

function dir(root) {
  const d = join(root, 'collaudo', 'sigilli')
  mkdirSync(d, { recursive: true })
  return d
}

function file(root, suite) {
  if (!SUITE.test(suite)) throw new Refusal(`nome di sigillo non valido: ${suite}`)
  return join(dir(root), `${suite}.json`)
}

function register(root, record) {
  appendFileSync(join(root, 'collaudo', 'registro.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`)
}

export function commitmentOf(suite, seed, salt) {
  return sha256(`${suite}\n${seed}\n${salt}`)
}

export function createSeal(root, suite) {
  const f = file(root, suite)
  if (existsSync(f)) throw new Refusal(`sigillo già esistente: ${suite}`)
  const seed = randomBytes(32).toString('hex')
  const salt = randomBytes(16).toString('hex')
  const commitment = commitmentOf(suite, seed, salt)
  writeJson(f, { suite, seed, salt, commitment, createdAt: new Date().toISOString(), usedBy: null })
  register(root, { kind: 'sigillo.impegno', suite, commitment })
  return { suite, commitment }
}

export function openSeal(root, suite, { by }) {
  const sealed = readJson(file(root, suite), null)
  if (!sealed) throw new Refusal(`sigillo assente: ${suite}`)
  if (commitmentOf(sealed.suite, sealed.seed, sealed.salt) !== sealed.commitment) throw new Refusal(`sigillo ${suite} alterato`)
  if (sealed.usedBy) throw new Refusal(`sigillo ${suite} già usato da ${sealed.usedBy}: mondi contaminati`)
  writeJson(file(root, suite), { ...sealed, usedBy: String(by) })
  return sealed.seed
}

export function revealSeal(root, suite) {
  const sealed = readJson(file(root, suite), null)
  if (!sealed) throw new Refusal(`sigillo assente: ${suite}`)
  const data = { suite, seed: sealed.seed, salt: sealed.salt, commitment: sealed.commitment }
  register(root, { kind: 'sigillo.rivelazione', ...data })
  return data
}

export function verifyReveal({ suite, seed, salt, commitment }) {
  return commitmentOf(suite, seed, salt) === commitment
}
