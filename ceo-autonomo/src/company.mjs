/**
 * Aziende e contesto d'azienda (C3).
 *
 * Ogni lettura e scrittura passa da un contesto legato a UN id, che risolve
 * solo percorsi sotto la propria cartella. Le credenziali sono variabili
 * d'ambiente col prefisso dell'azienda: il contesto di A non può leggere
 * quelle di B nemmeno se le conosce per nome.
 *
 * Ripreso da executive/src/registry.mjs (sistema precedente del proprietario), con tre correzioni:
 * il tipo d'azienda distingue reale, prova e simulata; il prefisso è CEO_;
 * nessuna modalità SIMULATION predefinita.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readJson, Refusal, writeJson, writeText } from './util.mjs'

export const COMPANY_ID = /^(?=.{1,41}$)[a-z0-9]+(?:-[a-z0-9]+)*$/
export const KINDS = ['reale', 'prova', 'simulata']
const CREDENTIAL_NAME = /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/

/** Cartella dei dati: CEO_DATA, altrimenti `dati/` accanto al codice (non versionata). */
export function dataRoot(root) {
  return resolve(root ?? process.env.CEO_DATA ?? fileURLToPath(new URL('../dati/', import.meta.url)))
}

function companiesDir(root) {
  return join(root, 'aziende')
}

function companyDir(root, id) {
  if (typeof id !== 'string' || !COMPANY_ID.test(id)) throw new Refusal(`id azienda non valido: ${JSON.stringify(id)} (fino a 41 caratteri: lettere minuscole e cifre, separate da un trattino singolo, es. "negozio-roma")`, 'isolamento')
  return join(resolve(companiesDir(root)), id)
}

export function credentialVariable(id, name) {
  return `CEO_${id.toUpperCase().replace(/-/g, '_')}__${name}`
}

class CompanyContext {
  constructor(root, id) {
    this.root = resolve(root)
    this.id = id
    this.dir = companyDir(this.root, id)
    const meta = readJson(join(this.dir, 'company.json'), null)
    if (!meta) throw new Refusal(`azienda non registrata: ${id}`, 'non-trovata')
    this.name = meta.name
    this.kind = meta.kind
  }

  /** Percorso dentro la cartella dell'azienda; tutto il resto è rifiutato. */
  file(relative) {
    if (typeof relative !== 'string' || isAbsolute(relative)) throw new Refusal(`percorso fuori dall'azienda ${this.id}: ${relative}`, 'isolamento')
    const target = resolve(this.dir, relative)
    if (!target.startsWith(this.dir + sep)) throw new Refusal(`percorso fuori dall'azienda ${this.id}: ${relative}`, 'isolamento')
    return target
  }

  read(name, fallback) {
    return readJson(this.file(name), fallback)
  }

  write(name, value) {
    writeJson(this.file(name), value)
  }

  writeText(name, text) {
    writeText(this.file(name), text)
  }

  /** Righe JSON in coda: registri che crescono e non si riscrivono. */
  append(name, value) {
    const f = this.file(name)
    mkdirSync(resolve(f, '..'), { recursive: true })
    appendFileSync(f, `${JSON.stringify(value)}\n`)
  }

  lines(name) {
    const f = this.file(name)
    if (!existsSync(f)) return []
    return readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  }
}

export function createCompany(root, { id, name, kind = 'reale' }) {
  if (!KINDS.includes(kind)) throw new Refusal(`tipo d'azienda non valido: ${kind} (${KINDS.join(', ')})`)
  const base = dataRoot(root)
  const dir = companyDir(base, id)
  if (existsSync(join(dir, 'company.json'))) throw new Refusal(`azienda già registrata: ${id}`, 'esiste')
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, 'company.json'), { id, name: String(name ?? id), kind, createdAt: new Date().toISOString() })
  return new CompanyContext(base, id)
}

export function openCompany(root, id) {
  return new CompanyContext(dataRoot(root), id)
}

export function listCompanies(root) {
  const dir = companiesDir(dataRoot(root))
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(id => COMPANY_ID.test(id) && existsSync(join(dir, id, 'company.json'))).sort()
}

/**
 * Legge una credenziale dell'azienda. Il nome è la sola parte dopo il
 * prefisso, senza separatori: `AZIENDA_B__STRIPE` non passa, così un'azienda
 * non costruisce il nome della variabile di un'altra.
 */
export function readCredential(ctx, name, env = process.env) {
  if (typeof name !== 'string' || !CREDENTIAL_NAME.test(name) || name.includes('__')) throw new Refusal(`nome di credenziale non valido: ${name}`, 'isolamento')
  const variable = credentialVariable(ctx.id, name)
  const value = env[variable]
  if (!value) throw new Refusal(`credenziale assente: impostare ${variable} nell'ambiente (mai nei file)`, 'credenziale')
  return value
}
