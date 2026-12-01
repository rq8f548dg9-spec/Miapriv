/**
 * Utilita' condivise del motore Executive: I/O atomico, hash, RNG con seed.
 * Nessuna dipendenza oltre la standard library.
 */

import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

export const ND = 'N/D'

export class Refusal extends Error {
  constructor(message, code = 'refused') {
    super(message)
    this.code = code
  }
}

// Cartelle gia' create da questo processo: mkdir ricorsivo a ogni scrittura
// costava piu' della scrittura stessa sui giri lunghi del simulatore.
const madeDirs = new Set()

/**
 * Esegue un'operazione su un file dopo essersi assicurato che la cartella
 * esista. Se qualcuno l'ha tolta dopo la prima creazione, ENOENT la ricrea
 * e l'operazione si ripete una volta.
 */
function inDir(file, op) {
  const dir = dirname(file)
  if (!madeDirs.has(dir)) {
    mkdirSync(dir, { recursive: true })
    madeDirs.add(dir)
  }
  try {
    return op()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    mkdirSync(dir, { recursive: true })
    return op()
  }
}

/**
 * Cache dei file JSON letti e scritti da questo processo. Una lettura
 * restituisce sempre una copia; il file su disco resta la fonte: se la sua
 * data di modifica o la sua dimensione cambiano (un'altra sessione, una
 * modifica a mano, un'alterazione), si rilegge.
 */
const jsonCache = new Map()

function stamp(file) {
  try {
    const st = statSync(file)
    return `${st.mtimeMs}:${st.size}:${st.ino}`
  } catch {
    return null
  }
}

export function readJson(file, fallback) {
  const s = stamp(file)
  if (s === null) {
    jsonCache.delete(file)
    return fallback
  }
  const hit = jsonCache.get(file)
  if (hit && hit.stamp === s) return structuredClone(hit.value)
  const value = JSON.parse(readFileSync(file, 'utf8'))
  jsonCache.set(file, { stamp: s, value: structuredClone(value) })
  return value
}

/** Scrittura atomica: un lettore vede il file vecchio o il nuovo, mai mezzo. */
export function writeJson(file, value) {
  // I file piccoli (mandato, stato) restano leggibili a mano; i registri che crescono sono compatti.
  const compact = JSON.stringify(value)
  writeText(file, `${compact.length < 20_000 ? JSON.stringify(value, null, 2) : compact}\n`)
  const s = stamp(file)
  if (s) jsonCache.set(file, { stamp: s, value: JSON.parse(compact) })
}

export function writeText(file, text) {
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  inDir(file, () => writeFileSync(temporary, text))
  renameSync(temporary, file)
}

/**
 * Lock su file: un file creato in esclusiva. Uno scaduto (>30 s) si rimuove.
 * Non e' rientrante: chi tiene un lock non riprende lo stesso file, e due
 * lock diversi si prendono sempre nello stesso ordine (azienda, poi audit).
 */
// Su Windows un file in corso di cancellazione da un altro processo risponde
// EPERM o EACCES, non EEXIST: e' lo stesso lock occupato, si riprova.
const LOCK_BUSY = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY'])

const PAUSE = new Int32Array(new SharedArrayBuffer(4))

export function withFileLock(file, fn) {
  let handle
  let lastCode = null
  // Il token dice di chi e' il lock: chi lo rilascia cancella solo il proprio,
  // anche se nel frattempo un altro lo ha dato per scaduto e ripreso.
  const token = randomUUID()
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      handle = inDir(file, () => openSync(file, 'wx'))
      writeSync(handle, token)
      break
    } catch (error) {
      if (!LOCK_BUSY.has(error.code)) throw error
      lastCode = error.code
      try {
        if (Date.now() - statSync(file).mtimeMs > 30_000) rmSync(file, { force: true })
      } catch {
        // gia' rimosso da un altro: si riprova
      }
      // Pausa sincrona senza girare a vuoto: il lock dura millisecondi.
      Atomics.wait(PAUSE, 0, 0, 5)
    }
  }
  if (handle === undefined) throw new Refusal(`lock non ottenuto: ${file} (${lastCode})`, 'lock')
  try {
    return fn()
  } finally {
    closeSync(handle)
    try {
      if (readFileSync(file, 'utf8') === token) rmSync(file, { force: true })
    } catch {
      // gia' rimosso: niente da rilasciare
    }
  }
}

/**
 * Lock di azienda. La coda usa un nome diverso perche' i suoi gestori
 * chiamano `authorize`, che prende il lock principale.
 */
export function withLock(ctx, fn, name = '.lock') {
  return withFileLock(ctx.file(name), fn)
}

export function appendLine(file, value) {
  inDir(file, () => appendFileSync(file, `${JSON.stringify(value)}\n`))
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

/** Serializzazione canonica: stesso oggetto, stesso hash, a prescindere dall'ordine delle chiavi. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter(key => value[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function newId(prefix) {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

/**
 * RNG deterministico (mulberry32). Stesso seed, stessa sequenza: e' cio' che
 * rende le simulazioni riproducibili e verificabili.
 */
export function rng(seed) {
  let state = typeof seed === 'number' ? seed >>> 0 : hashSeed(String(seed))
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    chance: p => next() < p,
    between: (low, high) => low + (high - low) * next(),
    /** Normale approssimata (somma di uniformi), sufficiente per il rumore di mercato. */
    noise: (sd = 1) => (next() + next() + next() + next() - 2) * sd * 1.732,
    poisson: lambda => {
      if (lambda <= 0) return 0
      if (lambda > 50) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * (next() + next() + next() + next() - 2) * 1.732))
      const limit = Math.exp(-lambda)
      let k = 0
      let p = 1
      do {
        k += 1
        p *= next()
      } while (p > limit)
      return k - 1
    },
    binomial: (n, p) => {
      if (n <= 0 || p <= 0) return 0
      if (n > 60) {
        const mean = n * p
        const sd = Math.sqrt(n * p * (1 - p))
        return Math.min(n, Math.max(0, Math.round(mean + sd * (next() + next() + next() + next() - 2) * 1.732)))
      }
      let k = 0
      for (let i = 0; i < n; i += 1) if (next() < p) k += 1
      return k
    },
  }
}

export function hashSeed(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export const round2 = value => Math.round(value * 100) / 100

/** Euro in centesimi interi: il denaro non passa mai dai float nei controlli. */
export const cents = euros => Math.round(Number(euros) * 100)

export function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

/** Orologio iniettabile: i test e il simulatore usano il proprio tempo. */
export function clockFrom(now) {
  if (typeof now === 'function') return now
  if (now) return () => new Date(now)
  return () => new Date()
}

export function day(date) {
  return date.toISOString().slice(0, 10)
}

export function month(date) {
  return date.toISOString().slice(0, 7)
}

/** La data di oggi nel fuso del proprietario (non UTC: fra mezzanotte e le 2 italiane sarebbe ancora ieri). */
export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
