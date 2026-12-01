/**
 * Fonti di dati e connettori (C1).
 *
 * Due famiglie, una sola regola di provenienza:
 * - file (CSV del proprietario, export): letti dal percorso dichiarato; ogni
 *   importazione registra l'hash del file. Se il file cambia senza essere
 *   risincronizzato, la ricostruzione rifiuta i numeri.
 * - istantanee remote (Stripe, Supabase): `fetchSnapshot` (asincrono, dal CLI)
 *   salva la risposta grezza in `fonti/<id>/<data>.json`; l'importazione la
 *   legge come un file immutabile. La sessione non deve fidarsi di una
 *   chiamata: si fida del file salvato e del suo hash.
 *
 * Ogni connettore dichiara le metriche che fornisce. Una metrica che nessuna
 * fonte fornisce vale N/D.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

import { readCredential } from './company.mjs'
import { recordEntries } from './ledger.mjs'
import { Refusal, sha256 } from './util.mjs'

const SOURCES = 'fonti.json'
const OBSERVATIONS = 'osservazioni.jsonl'

export function fileHash(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** CSV secondo RFC 4180: virgolette, virgole e a capo dentro i campi. */
export function parseCsv(input, { separator = null } = {}) {
  const text = String(input).replace(/^\uFEFF/, '')
  // Separatore: virgola, oppure punto e virgola se l'intestazione lo usa (export italiani).
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'))
  const sepChar = separator ?? (firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1 }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === sepChar) { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1
      row.push(field); field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  if (!rows.length) return []
  const [header, ...body] = rows
  return body.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ''])))
}

/** Intestazioni italiane degli export: data, tipo, categoria, importo, riferimento, cliente. */
const HEADER_ALIASES = { data: 'date', tipo: 'type', categoria: 'category', importo: 'amount', rif: 'ref', riferimento: 'ref', cliente: 'customer' }
function italianHeaders(row) {
  const out = {}
  for (const [k, v] of Object.entries(row)) out[HEADER_ALIASES[k.trim().toLowerCase()] ?? k.trim().toLowerCase()] = v
  return out
}

/** Tipi di voce accettati, anche nelle forme che un estratto conto usa. */
export const TYPE_ALIASES = { ricavo: 'ricavo', entrata: 'ricavo', vendita: 'ricavo', rimborso: 'rimborso', costo: 'costo', spesa: 'costo', uscita: 'costo', cassa: 'cassa', saldo: 'cassa' }

/** "€ 1.234,50" o "12,00 €": via simboli e spazi; la virgola decimale si riconosce anche senza opzione. */
function cleanAmount(text, opts) {
  let t = String(text ?? '').replace(/[€$£\s\u00a0]/g, '').replace(/^EUR|EUR$|^GBP|GBP$/i, '')
  if (!opts.decimalComma && /^-?\d+,\d{1,2}$/.test(t)) {
    opts.decimalComma = true
    return t
  }
  return t
}

/** AAAA-MM-GG oppure GG/MM/AAAA (export italiani) → AAAA-MM-GG. */
function isoDate(text) {
  const t = String(text ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t)
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null
}

/** "12/1/2010 8:26" (mese/giorno/anno, export UCI) → "2010-12-01". */
function usDate(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(text).trim())
  if (!m) return null
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
}

/** Importo in decimillesimi senza passare dai float: "3.39" → 33900. */
function money4(text, { decimalComma = false } = {}) {
  let t = String(text ?? '').trim()
  if (decimalComma) t = t.replace(/\./g, '').replace(',', '.')
  const m = /^(-?)(\d+)(?:\.(\d{1,}))?$/.exec(t)
  if (!m) return null
  const frac = (m[3] ?? '').padEnd(4, '0').slice(0, 4)
  const tenThousandths = Number(m[2]) * 10000 + Number(frac)
  return (m[1] ? -1 : 1) * tenThousandths
}

/**
 * Connettori. `read(source, ctx)` restituisce voci di registro e osservazioni
 * con la loro provenienza; deve essere deterministico sullo stesso file.
 */
export const CONNECTORS = {
  // Export transazionale nel formato UCI Online Retail: una riga per articolo.
  'csv-uci': {
    kind: 'file',
    provides: ['revenue', 'refunds', 'orders', 'customers'],
    read(source) {
      const path = source.options.path
      const hash = fileHash(path)
      const invoices = new Map()
      let skipped = 0
      for (const row of parseCsv(readFileSync(path, 'utf8'))) {
        const ref = row.InvoiceNo
        const date = usDate(row.InvoiceDate)
        const qty = Number.parseInt(row.Quantity, 10)
        const price = money4(row.UnitPrice)
        // Righe di totale o incomplete: si scartano e si contano, non fanno fallire la fonte.
        if (!ref || !date || !Number.isFinite(qty) || price === null) {
          skipped += 1
          continue
        }
        const inv = invoices.get(ref) ?? { ref, date, customer: row.CustomerID || null, units: 0 }
        // quantità × prezzo in decimillesimi, arrotondato al centesimo per fattura
        inv.units += qty * price
        invoices.set(ref, inv)
      }
      const entries = []
      for (const inv of invoices.values()) {
        const cents = Math.round(inv.units / 100)
        if (cents === 0) continue
        entries.push({
          date: inv.date,
          type: cents > 0 && !inv.ref.startsWith('C') ? 'ricavo' : 'rimborso',
          amountCents: Math.abs(cents),
          currency: source.options.currency ?? 'EUR',
          customer: inv.customer ? `cliente-${inv.customer}` : null,
          source: { connector: 'csv-uci', sourceId: source.id, ref: inv.ref, file: path, fileHash: hash },
        })
      }
      return { entries, observations: [], hash, skipped }
    },
  },
  // Voci generiche: date,type,category,amount,ref[,customer]. Per costi, cassa, pubblicità.
  'csv-voci': {
    kind: 'file',
    providesFrom: source => source.options.provides ?? [],
    read(source) {
      const path = source.options.path
      const hash = fileHash(path)
      const opts = { decimalComma: Boolean(source.options.decimalComma) }
      const entries = []
      const refs = new Set()
      let skipped = 0
      for (const raw of parseCsv(readFileSync(path, 'utf8'), { separator: source.options.separator ?? null })) {
        const row = italianHeaders(raw)
        const amount = money4(cleanAmount(row.amount, opts), opts)
        const date = isoDate(row.date)
        const type = TYPE_ALIASES[String(row.type ?? '').trim().toLowerCase()] ?? null
        if (amount === null || !date || !row.ref || !type) {
          skipped += 1
          continue
        }
        // Un riferimento ripetuto renderebbe la riga invisibile al registro: la fonte va corretta.
        if (refs.has(row.ref)) throw new Refusal(`riferimento duplicato nella fonte ${source.id}: ${row.ref}`)
        refs.add(row.ref)
        entries.push({
          date,
          type,
          amountCents: Math.round(amount / 100),
          currency: source.options.currency ?? 'EUR',
          category: row.category || null,
          customer: row.customer || null,
          source: { connector: 'csv-voci', sourceId: source.id, ref: row.ref, file: path, fileHash: hash },
        })
      }
      return { entries, observations: [], hash, skipped }
    },
  },
  // Metriche non monetarie: date,metric,value,ref (contatti, follower, ticket...).
  'csv-metriche': {
    kind: 'file',
    providesFrom: source => source.options.provides ?? [],
    read(source) {
      const path = source.options.path
      const hash = fileHash(path)
      const observations = parseCsv(readFileSync(path, 'utf8')).map(row => ({
        id: `o-${sha256(`${source.id}|${row.ref}`).slice(0, 16)}`,
        date: row.date,
        metric: row.metric,
        value: Number(row.value),
        source: { connector: 'csv-metriche', sourceId: source.id, ref: row.ref, file: path, fileHash: hash },
      }))
      return { entries: [], observations, hash }
    },
  },
  // Istantanee di /v1/balance_transactions salvate da fetchSnapshot.
  stripe: {
    kind: 'snapshot',
    provides: ['revenue', 'refunds', 'fees'],
    read(source, ctx) {
      const entries = []
      for (const { path, hash, data } of snapshots(ctx, source.id)) {
        for (const tx of data.data ?? []) {
          const date = new Date(tx.created * 1000).toISOString().slice(0, 10)
          const base = { date, currency: String(tx.currency ?? 'eur').toUpperCase(), source: { connector: 'stripe', sourceId: source.id, ref: tx.id, file: path, fileHash: hash } }
          if (tx.type === 'charge' || tx.type === 'payment') entries.push({ ...base, type: 'ricavo', amountCents: tx.amount, customer: tx.source ?? null })
          else if (tx.type === 'refund' || tx.type === 'payment_refund') entries.push({ ...base, type: 'rimborso', amountCents: Math.abs(tx.amount) })
          if (tx.fee) entries.push({ ...base, type: 'costo', category: 'commissioni', amountCents: tx.fee, source: { ...base.source, ref: `${tx.id}:fee` } })
        }
      }
      return { entries, observations: [], hash: null }
    },
    async fetch(source, ctx) {
      const key = readCredential(ctx, source.options.credential ?? 'STRIPE')
      // Solo chiavi "restricted" in sola lettura: con una chiave segreta completa il CEO potrebbe muovere denaro.
      if (!key.startsWith('rk_')) throw new Refusal('serve una chiave Stripe restricted (rk_...) con permessi di sola lettura; le chiavi sk_ sono rifiutate', 'credenziale')
      const data = []
      let after = null
      for (let page = 0; page < 50; page += 1) {
        const url = `https://api.stripe.com/v1/balance_transactions?limit=100${after ? `&starting_after=${after}` : ''}`
        const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } })
        if (!res.ok) throw new Refusal(`Stripe ha risposto ${res.status}`)
        const body = await res.json()
        data.push(...body.data)
        if (!body.has_more || !body.data.length) break
        after = body.data.at(-1).id
      }
      return { data }
    },
  },
  // Righe di una tabella Supabase (REST in sola lettura), mappate su voci.
  supabase: {
    kind: 'snapshot',
    providesFrom: source => source.options.provides ?? [],
    read(source, ctx) {
      const m = source.options.mapping
      const entries = []
      for (const { path, hash, data } of snapshots(ctx, source.id)) {
        for (const row of data) {
          entries.push({
            date: String(row[m.date]).slice(0, 10),
            type: m.type ?? 'ricavo',
            amountCents: Math.round(Number(row[m.amount]) * (m.amountInCents ? 1 : 100)),
            currency: m.currency ?? 'EUR',
            customer: m.customer ? row[m.customer] : null,
            source: { connector: 'supabase', sourceId: source.id, ref: String(row[m.ref]), file: path, fileHash: hash },
          })
        }
      }
      return { entries, observations: [], hash: null }
    },
    async fetch(source, ctx) {
      const key = readCredential(ctx, source.options.credential ?? 'SUPABASE')
      const url = `${source.options.url}/rest/v1/${source.options.table}?select=*`
      const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
      if (!res.ok) throw new Refusal(`Supabase ha risposto ${res.status}`)
      return res.json()
    },
  },
}

function snapshots(ctx, sourceId) {
  const dir = ctx.file(`fonti/${sourceId}`)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => {
    const path = join(dir, f)
    return { path, hash: fileHash(path), data: JSON.parse(readFileSync(path, 'utf8')) }
  })
}

export function listSources(ctx) {
  return ctx.read(SOURCES, { sources: [] }).sources
}

export function provides(source) {
  const c = CONNECTORS[source.connector]
  return c.provides ?? c.providesFrom(source)
}

/** Fonti utilizzabili: configurate e non in errore all'ultima lettura. */
export function healthySources(ctx) {
  return listSources(ctx).filter(s => !s.lastError)
}

/** Metriche fornite da almeno una fonte funzionante; i pagamenti confermati dal proprietario ci sono sempre. */
export function providedMetrics(ctx) {
  return new Set([...healthySources(ctx).flatMap(provides), 'ownerPayments'])
}

/**
 * Un file di fonte non può stare nella cartella di un'altra azienda: si
 * confronta il percorso reale, così un collegamento simbolico non aggira.
 */
function assertOwnPath(ctx, path) {
  if (!path) return
  let real
  try {
    real = realpathSync(path)
  } catch {
    real = resolve(path)
  }
  const companies = join(realpathSync(ctx.root), 'aziende') + sep
  let own
  try {
    own = realpathSync(ctx.dir) + sep
  } catch {
    own = ctx.dir + sep
  }
  if (real.startsWith(companies) && !real.startsWith(own)) throw new Refusal(`file di fonte nella cartella di un'altra azienda: ${path}`, 'isolamento')
  // Un collegamento fisico (hard link) non si distingue dall'originale: un file di fonte deve avere un solo nome.
  try {
    if (statSync(real).nlink > 1) throw new Refusal(`file di fonte con più nomi (hard link): copiarlo invece di collegarlo: ${path}`, 'isolamento')
  } catch (error) {
    if (error instanceof Refusal) throw error
  }
}

export function addSource(ctx, { id, connector, options: input = {} }) {
  const options = { ...input }
  if (!CONNECTORS[connector]) throw new Refusal(`connettore sconosciuto: ${connector} (${Object.keys(CONNECTORS).join(', ')})`)
  if (!/^[a-z0-9-]{2,40}$/.test(String(id))) throw new Refusal(`id fonte non valido: ${id} (2-40 caratteri: lettere minuscole, cifre, trattini)`)
  if (CONNECTORS[connector].kind === 'file') {
    if (!options.path) throw new Refusal('manca il percorso del file (--percorso)')
    // Percorso assoluto: un percorso relativo cambierebbe significato lanciando il comando da un'altra cartella.
    options.path = resolve(options.path)
    if (!existsSync(options.path)) throw new Refusal(`file inesistente: ${options.path}`)
  }
  if (CONNECTORS[connector].providesFrom && !(Array.isArray(options.provides) && options.provides.length)) {
    throw new Refusal(`indicare quali metriche fornisce la fonte, per esempio "provides": ["costs"] (possibili: revenue, refunds, orders, customers, costs, adSpend, cash, leads, tickets)`)
  }
  // Valuta: quella dichiarata, altrimenti quella del mandato.
  options.currency ??= ctx.read('mandate.json', null)?.mandate?.currency ?? 'EUR'
  assertOwnPath(ctx, options.path)
  if (JSON.stringify(options).match(/sk_live|sk_test|eyJ[a-zA-Z0-9_-]{20,}/)) throw new Refusal('le credenziali non si scrivono nella configurazione: usare una variabile d\'ambiente')
  const data = ctx.read(SOURCES, { sources: [] })
  data.sources = data.sources.filter(s => s.id !== id)
  data.sources.push({ id, connector, options, imports: [] })
  ctx.write(SOURCES, data)
  return data.sources.at(-1)
}

export function removeSource(ctx, id) {
  const data = ctx.read(SOURCES, { sources: [] })
  if (!data.sources.some(s => s.id === id)) throw new Refusal(`fonte sconosciuta: ${id}`)
  data.sources = data.sources.filter(s => s.id !== id)
  ctx.write(SOURCES, data)
  return { rimossa: id, nota: 'le voci già importate restano nel registro, ma non contano più nelle metriche' }
}

/** Scarica un'istantanea remota e la salva con data: unica parte asincrona. */
export async function fetchSnapshot(ctx, sourceId, { now = new Date() } = {}) {
  const source = listSources(ctx).find(s => s.id === sourceId)
  if (!source) throw new Refusal(`fonte sconosciuta: ${sourceId}`)
  const c = CONNECTORS[source.connector]
  if (c.kind !== 'snapshot') throw new Refusal(`${sourceId} è un file: niente da scaricare`)
  const data = await c.fetch(source, ctx)
  const dir = ctx.file(`fonti/${sourceId}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${now.toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify(data))
  return file
}

/** Legge tutte le fonti fino ad `asOf` e importa voci e osservazioni nuove. */
export function syncSources(ctx, { asOf }) {
  const data = ctx.read(SOURCES, { sources: [] })
  const imported = []
  const failed = []
  const knownObs = new Set(ctx.lines(OBSERVATIONS).map(o => o.id))
  for (const source of data.sources) {
    try {
      assertOwnPath(ctx, source.options.path)
      const { entries, observations, hash, skipped = 0 } = CONNECTORS[source.connector].read(source, ctx)
      const added = recordEntries(ctx, entries.filter(e => e.date <= asOf))
      for (const o of observations.filter(o => o.date <= asOf && !knownObs.has(o.id))) {
        ctx.append(OBSERVATIONS, o)
        knownObs.add(o.id)
      }
      if (hash && source.imports.at(-1)?.hash !== hash) source.imports.push({ hash, asOf })
      source.lastError = null
      imported.push({ source: source.id, added: added.length, skipped })
    } catch (error) {
      // Una fonte illeggibile è un fatto da riportare, non un motivo per fermare il ciclo;
      // finché resta in errore le sue metriche valgono N/D, non 0.
      source.lastError = { message: error.message, asOf }
      failed.push({ source: source.id, error: error.message })
    }
  }
  ctx.write(SOURCES, data)
  return { imported, failed }
}

export function observations(ctx) {
  return ctx.lines(OBSERVATIONS)
}

/**
 * Rilegge una fonte dal suo file, indipendentemente dal registro. Per un file
 * mutabile l'hash attuale deve coincidere con l'ultima importazione.
 */
export function rereadSource(ctx, source) {
  const c = CONNECTORS[source.connector]
  assertOwnPath(ctx, source.options.path)
  if (c.kind === 'file') {
    const current = fileHash(source.options.path)
    const last = source.imports.at(-1)?.hash
    if (current !== last) throw new Refusal(`file di fonte alterato o non risincronizzato: ${source.id} (hash ${current.slice(0, 12)} ≠ ${String(last).slice(0, 12)})`, 'alterato')
  }
  return c.read(source, ctx)
}
