/**
 * Sito pubblico dell'azienda: verifica dello stato reale (passo 3 del mandato).
 *
 * Ciò che l'azienda dichiara in pubblico si confronta con le affermazioni
 * registrate (src/claims.mjs) e con il mandato. Stessa regola delle fonti
 * remote (src/sources.mjs): la pagina si scarica una volta e si salva come
 * istantanea in `fonti/sito/<data>-<hash url>.html`; l'analisi legge il file,
 * mai la rete, ed è sincrona e ripetibile.
 *
 * Tre segnalazioni per frase:
 * - vietata: usa una frase che il mandato vieta (`limits.forbiddenClaims`);
 * - falsa / non-verificata: usa i termini di un'affermazione registrata che
 *   non è verificata sul prodotto;
 * - promessa: sembra promettere una funzionalità (euristica dichiarata in
 *   PROMISE_MARKERS e PROMISE_ACRONYMS) senza un'affermazione registrata che
 *   la copra. È "da verificare", non "falsa": può essere vera, ma finché non
 *   è registrata con la sua prova nessuno lo sa.
 *
 * Sicurezza: si scaricano solo URL http(s) pubblici. Indirizzi locali e
 * privati sono rifiutati alla configurazione, a ogni redirect e al momento
 * della connessione (lookup DNS controllato), così un nome che risolve su
 * 127.0.0.1 o sui metadati del cloud non passa.
 */

import { lookup as systemLookup } from 'node:dns'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import tls from 'node:tls'
import { dirname } from 'node:path'

import { listClaims, matchClaims, normalizeText } from './claims.mjs'
import { loadMandate } from './mandate.mjs'
import { reviewSite } from './review.mjs'
import { addTask, listTasks } from './tasks.mjs'
import { Refusal, sha256 } from './util.mjs'

const CONFIG = 'sito.json'
const SCANS = 'sito-scansioni.jsonl'
const SNAPSHOT_DIR = 'fonti/sito'
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 10000
const MAX_BYTES = 2 * 1024 * 1024
const REDIRECTS = new Set([301, 302, 303, 307, 308])

/**
 * Euristica delle promesse di funzionalità, confrontata con la stessa
 * normalizzazione dei testi del CEO (parole intere, senza accenti).
 */
export const PROMISE_MARKERS = [
  'genera', 'generano', 'generiamo', 'generato', 'generata', 'generati', 'generate',
  'pubblica', 'pubblicano', 'pubblichiamo', 'pubblicato', 'pubblicata', 'pubblicati', 'pubblicate',
  'automaticamente', 'automatico', 'automatica', 'automatici', 'automatiche', 'automatizza', 'automatizzato', 'automatizzata', 'in automatico',
  'intelligenza artificiale', 'machine learning', 'apprendimento automatico', 'algoritmo',
  'garantito', 'garantita', 'garantiti', 'garantite', 'garantiamo', 'garantisce',
  'in tempo reale', 'istantaneamente', 'senza intervento',
]
/** Sigle cercate solo in maiuscolo: "ai" minuscolo in italiano è una preposizione. */
export const PROMISE_ACRONYMS = ['AI', 'IA', 'GPT', 'LLM']

// Reti non pubbliche: locali, private, link-local, condivise, multicast e riservate.
// Due liste separate: BlockList confronta un IPv4 anche con le regole IPv4-mappate
// IPv6, e la regola ::ffff:0:0/96 bloccherebbe ogni IPv4 pubblico.
const PRIVATE_V4 = new BlockList()
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) PRIVATE_V4.addSubnet(net, prefix, 'ipv4')
// IPv6: non specificato e loopback (::/96), IPv4 mappato e NAT64 (contengono un IPv4 qualsiasi), ULA, link-local, multicast.
const PRIVATE_V6 = new BlockList()
for (const [net, prefix] of [['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE_V6.addSubnet(net, prefix, 'ipv6')

/** Vero per ogni indirizzo che non è pubblico; un testo che non è un indirizzo IP conta come non pubblico. */
export function isPrivateAddress(address) {
  const ip = String(address).replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  const version = isIP(ip)
  if (version === 4) return PRIVATE_V4.check(ip, 'ipv4')
  if (version === 6) return PRIVATE_V6.check(ip, 'ipv6')
  return true
}

const isAllowedHost = (url, allowHosts) => allowHosts.includes(url.host)

function assertPublicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost')) throw new Refusal(`indirizzo locale non consentito: ${hostname}`, 'sito')
  if (isIP(host) && isPrivateAddress(host)) throw new Refusal(`indirizzo privato o locale non consentito: ${hostname}`, 'sito')
}

/**
 * Un URL del sito: http(s), senza credenziali, verso un host pubblico.
 * `allowHosts` (host:porta esatti) esiste solo per le prove con un server
 * locale; la riga di comando non lo espone.
 */
function parseSiteUrl(raw, { allowHosts = [] } = {}) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    throw new Refusal(`URL non valido: ${raw}`, 'sito')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Refusal(`solo URL http o https: ${raw}`, 'sito')
  if (url.username || url.password) throw new Refusal('le credenziali non si scrivono nell\'URL del sito', 'sito')
  url.hash = ''
  if (!isAllowedHost(url, allowHosts)) assertPublicHost(url.hostname)
  return url
}

export function listSiteUrls(ctx) {
  return ctx.read(CONFIG, { urls: [] }).urls
}

export function addSiteUrl(ctx, raw, { allowHosts = [] } = {}) {
  const { href } = parseSiteUrl(raw, { allowHosts })
  const data = ctx.read(CONFIG, { urls: [] })
  if (!data.urls.includes(href)) data.urls.push(href)
  ctx.write(CONFIG, data)
  return data.urls
}

export function listScans(ctx) {
  return ctx.lines(SCANS)
}

/** Lookup DNS che rifiuta ogni risposta non pubblica: vale anche per il DNS rebinding. */
function guardedLookup(dnsLookup) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') [callback, options] = [options, {}]
    dnsLookup(hostname, options, (error, address, family) => {
      if (error) return callback(error)
      const list = Array.isArray(address) ? address : [{ address, family }]
      const bad = list.find(a => isPrivateAddress(a.address))
      if (bad) return callback(new Refusal(`${hostname} risolve su un indirizzo privato o locale (${bad.address}): non consentito`, 'sito'))
      return callback(null, address, family)
    })
  }
}

/** Una sola richiesta GET, senza seguire redirect, con tempo e dimensione limitati. */
/**
 * Il proxy HTTPS dell'ambiente (HTTPS_PROXY, NO_PROXY), se c'è: reti aziendali
 * e ambienti cloud escono solo da lì. Con il proxy il nome lo risolve il
 * proxy, quindi il controllo locale degli indirizzi privati non si può fare:
 * vale quello del proxy, e gli indirizzi IP scritti nell'URL restano
 * controllati da parseSiteUrl.
 */
export function proxyFor(url, env = process.env) {
  const raw = env.HTTPS_PROXY ?? env.https_proxy
  if (!raw || url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  const skip = String(env.NO_PROXY ?? env.no_proxy ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)
  if (skip.some(n => n === '*' || host === n.replace(/^\*?\./, '') || (n.startsWith('.') || n.startsWith('*.') ? host.endsWith(n.replace(/^\*/, '')) : false))) return null
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/** Tunnel CONNECT verso l'host, poi TLS verso l'host stesso: il proxy vede solo il nome, non la pagina. */
function tunnel(proxy, url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${url.hostname}:${url.port || 443}`, headers: { host: `${url.hostname}:${url.port || 443}` }, timeout: timeoutMs })
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        return reject(new Refusal(`il proxy ha rifiutato ${url.hostname} (${res.statusCode})`, 'sito'))
      }
      resolve(tls.connect({ socket, servername: url.hostname }))
    })
    req.on('timeout', () => req.destroy(new Refusal(`tempo scaduto verso il proxy per ${url.href}`, 'sito')))
    req.on('error', reject)
    req.end()
  })
}

async function requestOnce(url, opts) {
  const proxy = proxyFor(url)
  const socket = proxy ? await tunnel(proxy, url, opts.timeoutMs) : null
  return requestDirect(url, { ...opts, socket })
}

function requestDirect(url, { timeoutMs, maxBytes, lookup, socket = null }) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    let req
    const fail = error => {
      clearTimeout(timer)
      reject(error)
      req?.destroy()
    }
    const timer = setTimeout(() => fail(new Refusal(`tempo scaduto (${timeoutMs} ms) per ${url.href}`, 'sito')), timeoutMs)
    req = mod.request(url, { method: 'GET', ...(socket ? { createConnection: () => socket, agent: false } : { lookup }), headers: { 'user-agent': 'ceo-autonomo (verifica delle affermazioni pubbliche)', accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5' } }, res => {
      if (REDIRECTS.has(res.statusCode)) {
        res.resume()
        clearTimeout(timer)
        return resolve({ status: res.statusCode, headers: res.headers, body: null })
      }
      if (Number(res.headers['content-length']) > maxBytes) return fail(new Refusal(`pagina troppo grande: oltre il limite di ${maxBytes} byte`, 'sito'))
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        if (size > maxBytes) fail(new Refusal(`pagina troppo grande: oltre il limite di ${maxBytes} byte`, 'sito'))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        clearTimeout(timer)
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
      })
      res.on('error', fail)
      res.on('close', () => { if (!res.complete) fail(new Refusal(`connessione interrotta da ${url.href}`, 'sito')) })
    })
    req.on('error', fail)
    req.end()
  })
}

/** Scarica una pagina seguendo al massimo MAX_REDIRECTS redirect, ognuno ricontrollato. */
async function fetchPage(raw, { allowHosts, dnsLookup, timeoutMs, maxBytes }) {
  let url = parseSiteUrl(raw, { allowHosts })
  const deadline = Date.now() + timeoutMs
  for (let hop = 0; ; hop += 1) {
    const lookup = isAllowedHost(url, allowHosts) ? dnsLookup : guardedLookup(dnsLookup)
    const res = await requestOnce(url, { timeoutMs: Math.max(1, deadline - Date.now()), maxBytes, lookup })
    if (REDIRECTS.has(res.status)) {
      if (hop >= MAX_REDIRECTS) throw new Refusal(`troppi redirect (al massimo ${MAX_REDIRECTS}) da ${raw}`, 'sito')
      if (!res.headers.location) throw new Refusal(`redirect senza destinazione da ${url.href}`, 'sito')
      url = parseSiteUrl(new URL(res.headers.location, url).href, { allowHosts })
      continue
    }
    if (res.status < 200 || res.status >= 300) throw new Refusal(`${url.href} ha risposto ${res.status}`, 'sito')
    const type = String(res.headers['content-type'] ?? '')
    if (type && !/text\/html|application\/xhtml\+xml|text\/plain/i.test(type)) throw new Refusal(`${url.href} non è una pagina HTML (${type})`, 'sito')
    const charset = /charset=["']?([^;"'\s]+)/i.exec(type)?.[1]?.toLowerCase() ?? 'utf-8'
    let html
    try {
      html = new TextDecoder(charset).decode(res.body)
    } catch {
      html = new TextDecoder('utf-8').decode(res.body)
    }
    return { finalUrl: url.href, html }
  }
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  agrave: 'à', aacute: 'á', egrave: 'è', eacute: 'é', igrave: 'ì', iacute: 'í', ograve: 'ò', oacute: 'ó', ugrave: 'ù', uacute: 'ú',
  Agrave: 'À', Egrave: 'È', Eacute: 'É', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', ndash: '–', mdash: '—',
  euro: '€', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', deg: '°',
}

/** Una sola passata: "&amp;lt;" diventa "&lt;", non "<". */
function decodeEntities(text) {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name] ?? whole
    const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�'
  })
}

const BLOCK_TAGS = /<\/?(?:p|div|br|hr|li|ul|ol|dl|dt|dd|h[1-6]|title|section|article|header|footer|nav|aside|main|table|tr|td|th|blockquote|figcaption|button|option|label|form)\b[^>]*>/gi
const DESCRIPTIONS = new Set(['description', 'og:description', 'twitter:description'])

/**
 * Testo visibile della pagina, frase per frase: senza script, stili e
 * commenti; titolo e descrizione (ciò che mostrano i motori di ricerca)
 * inclusi; i blocchi (titoli, paragrafi, voci di elenco) sono frasi separate.
 */
export function extractSentences(html) {
  let s = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<meta\b[^>]*>/gi, tag => {
      const name = /\b(?:name|property)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase()
      const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
      return DESCRIPTIONS.has(name) && content ? `\n${content[1] ?? content[2] ?? content[3]}\n` : ' '
    })
    .replace(BLOCK_TAGS, '\n')
    .replace(/<\/?[a-zA-Z!][^>]*>/g, ' ')
  s = decodeEntities(s)
  const sentences = []
  for (const line of s.split(/\n+/)) {
    const clean = line.replace(/[ \t\r\f\v]+/g, ' ').trim()
    for (const part of clean.split(/(?<=[.!?…])\s+(?=\S)/)) {
      const sentence = part.trim()
      if (/[\p{L}\p{N}]/u.test(sentence) && !sentences.includes(sentence)) sentences.push(sentence)
    }
  }
  return sentences
}

function promiseMarkers(sentence) {
  const normalized = normalizeText(sentence)
  const found = PROMISE_MARKERS.filter(m => normalized.includes(normalizeText(m)))
  for (const a of PROMISE_ACRONYMS) if (new RegExp(`(^|[^\\p{L}\\p{N}])${a}([^\\p{L}\\p{N}]|$)`, 'u').test(sentence)) found.push(a)
  return found
}

/**
 * Analisi pura di una pagina: niente rete, niente file. Restituisce una
 * segnalazione per frase e motivo, con un id stabile (url, motivo, frase).
 */
export function analyzePage(html, { url, claims = [], forbiddenClaims = [], file = null, fileHash = null }) {
  const findings = new Map()
  for (const sentence of extractSentences(html)) {
    const { forbidden, used } = matchClaims(sentence, { claims, forbiddenClaims })
    const here = forbidden.map(phrase => ({ kind: 'vietata', severity: 'falsa', ref: phrase, phrase, reason: `affermazione vietata dal mandato: "${phrase}"` }))
    for (const c of used) {
      if (c.status === 'verificata') continue
      const isFalse = c.status === 'falsa'
      here.push({ kind: isFalse ? 'falsa' : 'non-verificata', severity: isFalse ? 'falsa' : 'da-verificare', ref: c.id, claim: c.id, reason: `affermazione "${c.text}" ${isFalse ? 'falsa: il prodotto non lo fa' : 'non ancora verificata sul prodotto'}` })
    }
    // Una promessa si cerca solo dove nessuna affermazione registrata parla già della frase.
    if (!here.length && !used.length) {
      const markers = promiseMarkers(sentence)
      if (markers.length) here.push({ kind: 'promessa', severity: 'da-verificare', ref: 'promessa', markers, reason: `sembra una promessa di funzionalità (${markers.join(', ')}) senza un'affermazione registrata: verificarla sul prodotto e registrarla con la prova, oppure correggere la frase` })
    }
    const key = normalizeText(sentence).trim()
    for (const { ref, ...h } of here) {
      const id = sha256(`${url}|${h.kind}|${ref}|${key}`).slice(0, 12)
      findings.set(id, { id, url, file, fileHash, sentence, ...h })
    }
  }
  return [...findings.values()]
}

/** Analisi di un'istantanea salvata, con le affermazioni e il mandato di oggi. */
export function analyzeSnapshot(ctx, file, { url, mandate = loadMandate(ctx).mandate, claims = listClaims(ctx) } = {}) {
  const html = readFileSync(ctx.file(file), 'utf8')
  return analyzePage(html, { url, claims, forbiddenClaims: mandate?.limits?.forbiddenClaims ?? [], file, fileHash: sha256(html) })
}

/** L'istantanea più recente di ogni URL configurato. */
function latestSnapshots(ctx) {
  const urls = new Set(listSiteUrls(ctx))
  const latest = new Map()
  for (const s of listScans(ctx)) {
    if (!s.file || !urls.has(s.url)) continue
    if (!latest.has(s.url) || s.asOf >= latest.get(s.url).asOf) latest.set(s.url, s)
  }
  return [...latest.values()]
}

const isOpen = task => task.status === 'aperto' || task.status === 'bloccato'

/**
 * Un compito per segnalazione: legale per ciò che è falso o vietato, prodotto
 * per ciò che è da verificare. Se il compito è stato chiuso e la frase è
 * ancora in un'istantanea successiva alla chiusura, se ne apre uno nuovo.
 */
function taskFor(ctx, f, review) {
  const fn = f.severity === 'falsa' ? 'legale' : 'prodotto'
  const mine = listTasks(ctx).filter(t => t.type === 'sito' && t.payload?.finding === f.id)
  const open = mine.find(isOpen)
  if (open) return open
  const what = f.severity === 'falsa' ? 'Correggere o togliere dal sito' : 'Verificare sul prodotto e registrare l\'affermazione con la prova, oppure correggere'
  const payload = { finding: f.id, url: f.url, sentence: f.sentence, kind: f.kind, severity: f.severity, claim: f.claim ?? null, file: f.file, review }
  if (!mine.length) return addTask(ctx, { id: `sito-${f.id}`, type: 'sito', fn, text: `${what}: "${f.sentence}" (${f.url}) — ${f.reason}`, createdOn: f.seenOn, payload })
  const closedOn = mine.map(t => t.closedOn ?? '').sort().at(-1)
  if (closedOn && f.seenOn <= closedOn) return mine.at(-1)
  return addTask(ctx, { id: `sito-${f.id}-${f.seenOn}`, type: 'sito', fn, text: `Ancora sul sito il ${f.seenOn}, dopo la chiusura del ${closedOn || 'compito precedente'}. ${what}: "${f.sentence}" (${f.url}) — ${f.reason}`, createdOn: f.seenOn, payload })
}

/**
 * Analizza le ultime istantanee (senza rete), registra le segnalazioni nel
 * revisore e ne fa compiti. Ripeterla non duplica nulla.
 */
export function checkSite(ctx, { asOf }) {
  const mandate = loadMandate(ctx).mandate
  const claims = listClaims(ctx)
  const findings = latestSnapshots(ctx).flatMap(s => analyzeSnapshot(ctx, s.file, { url: s.url, mandate, claims }).map(f => ({ ...f, seenOn: s.asOf })))
  const reviews = reviewSite(ctx, findings, { asOf })
  const tasks = findings.map((f, i) => taskFor(ctx, f, reviews[i].review))
  return { findings, reviews, tasks }
}

/**
 * Scarica ogni pagina configurata, salva l'istantanea e poi la analizza.
 * Unica parte asincrona. Una pagina che non si scarica resta registrata con
 * il suo errore e non ferma le altre.
 */
export async function scanSite(ctx, { asOf, allowHosts = [], dnsLookup = systemLookup, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(asOf))) throw new Refusal(`data non valida: ${asOf}`, 'sito')
  const pages = []
  for (const url of listSiteUrls(ctx)) {
    let entry
    try {
      const { finalUrl, html } = await fetchPage(url, { allowHosts, dnsLookup, timeoutMs, maxBytes })
      const file = `${SNAPSHOT_DIR}/${asOf}-${sha256(url).slice(0, 12)}.html`
      const path = ctx.file(file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, html)
      entry = { url, asOf, finalUrl, file, hash: sha256(html), bytes: Buffer.byteLength(html) }
    } catch (error) {
      entry = { url, asOf, error: error.message }
    }
    ctx.append(SCANS, entry)
    pages.push(entry)
  }
  return { pages, ...checkSite(ctx, { asOf }) }
}
