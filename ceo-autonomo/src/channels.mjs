/**
 * Canali di uscita e loro connettori (C5): email con Resend o Brevo, post su
 * LinkedIn. Qui sta solo il "come si parla" con ogni piattaforma e la
 * configurazione per azienda in `canali.json`; le regole (mandato,
 * affermazioni, base lecita) e lo stato delle voci stanno in `dispatch.mjs`.
 *
 * Configurazione: `{ channels: { email: { connector, from, credential },
 * linkedin: { connector, author, credential } } }`. Le chiavi non stanno mai
 * nel file: `credential` è il nome dopo il prefisso della variabile
 * d'ambiente `CEO_<ID>__<NOME>` (vedi `readCredential`).
 *
 * Gli host delle API sono fissi. `baseUrl` serve solo alle prove e accetta
 * soltanto un indirizzo locale (127.0.0.1, localhost, ::1): altrimenti una
 * configurazione sbagliata potrebbe mandare la chiave a un host qualsiasi.
 */

import { closeTask, listTasks } from './tasks.mjs'
import { Refusal } from './util.mjs'

const FILE = 'canali.json'
const CREDENTIAL_NAME = /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/
const EMAIL = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/
const NAMED_EMAIL = /^\s*(?:"?([^"<>]*?)"?\s*)?<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>\s*$/
const LINKEDIN_AUTHOR = /^urn:li:(person|organization):[A-Za-z0-9_-]+$/
// Versione dell'API LinkedIn (AAAAMM). Ogni versione vive almeno un anno: si aggiorna con l'opzione `version`.
const LINKEDIN_VERSION = '202607'
const TIMEOUT_MS = 15_000

/**
 * Valori che sembrano chiavi: prefissi noti (Stripe, Resend, Brevo, token
 * LinkedIn, JWT) oppure una stringa lunga senza spazi né separatori, che in
 * questa configurazione non ha motivo di esserci.
 */
const SECRET_LIKE = /(\b(sk|rk)_(live|test)|\bre_[A-Za-z0-9_]{6,}|xkeysib-|xsmtpsib-|\bAQ[A-Za-z0-9_-]{20,}|eyJ[a-zA-Z0-9_-]{20,}|\bBearer\s)/
export function looksLikeSecret(value) {
  const text = String(value)
  return SECRET_LIKE.test(text) || /^[A-Za-z0-9_\-+=]{28,}$/.test(text)
}

/** "Nome <a@b.it>" oppure "a@b.it" → { name, email }. */
export function parseSender(from) {
  const named = NAMED_EMAIL.exec(String(from ?? ''))
  if (named) return { name: named[1]?.trim() || null, email: named[2] }
  return EMAIL.test(String(from ?? '').trim()) ? { name: null, email: String(from).trim() } : null
}

/**
 * Testo di un post LinkedIn in formato "little text": i caratteri riservati
 * si precedono con una barra rovesciata, altrimenti il post viene troncato o
 * rifiutato. Fonte: learn.microsoft.com/linkedin/marketing/community-management/shares/little-text-format
 * Effetto voluto: menzioni e hashtag diventano testo semplice, cioè esce
 * esattamente il testo controllato dal gateway.
 */
export function escapeLittleText(text) {
  return String(text).replace(/[\\|{}@[\]()<>#*_~]/g, c => `\\${c}`)
}

/** Errore HTTP di una piattaforma: `permanent` quando ritentare non serve (4xx tranne 408 e 429). */
export class SendError extends Error {
  constructor(message, { status = null } = {}) {
    super(message)
    this.status = status
    this.permanent = status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429
  }
}

async function post(url, { headers, body, platform }) {
  let res
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    throw new SendError(`${platform} non raggiungibile: ${error.cause?.code ?? error.name ?? error.message}`)
  }
  const raw = await res.text()
  // Il corpo d'errore finisce nel registro: senza indirizzi email (la piattaforma può ripeterli).
  if (!res.ok) throw new SendError(`${platform} ha risposto ${res.status}: ${raw.slice(0, 300).replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '<indirizzo>')}`, { status: res.status })
  let json = null
  try {
    json = raw ? JSON.parse(raw) : null
  } catch {
    json = null
  }
  return { res, json }
}

const base = (config, official) => config.baseUrl ?? official

/**
 * Disiscrizione in ogni email (RFC 2369 e RFC 8058): l'intestazione
 * List-Unsubscribe con l'indirizzo del mittente (risposta con oggetto
 * "disiscrivimi") e, se l'azienda ha una pagina che accetta la richiesta in
 * un clic, anche List-Unsubscribe-Post. Lo stesso modo è scritto in fondo al
 * testo, per chi legge senza un client che mostri il pulsante.
 */
export function unsubscribe(config) {
  const sender = parseSender(config.from)
  const mailto = `mailto:${sender.email}?subject=disiscrivimi`
  const url = config.unsubscribeUrl ?? null
  const headers = { 'List-Unsubscribe': [url, mailto].filter(Boolean).map(u => `<${u}>`).join(', ') }
  if (url) headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'
  const footer = `\n\n--\nPer non ricevere più email: ${url ? `${url} oppure ` : ''}rispondi a ${sender.email} con oggetto "disiscrivimi".`
  return { headers, footer }
}

/**
 * I connettori. `send` riceve il messaggio già controllato e restituisce
 * l'id esterno; non conosce regole né stato. `idempotent` dice se la
 * piattaforma riconosce un invio ripetuto (chiave di idempotenza): solo
 * allora un invio interrotto si può ritentare senza rischio di doppioni.
 */
export const CHANNEL_CONNECTORS = {
  // Fonte: resend.com/docs/api-reference/emails/send-email e resend.com/docs/dashboard/emails/idempotency-keys
  // POST /emails, Authorization: Bearer, corpo { from, to[], subject, text }, risposta 200 { id }.
  // Idempotency-Key: stessa chiave e stesso corpo entro 24 ore → nessun secondo invio (massimo 256 caratteri).
  resend: {
    channel: 'email',
    options: { from: 'required', credential: 'optional', unsubscribeUrl: 'optional', baseUrl: 'optional' },
    defaultCredential: 'EMAIL',
    idempotent: true,
    async send(config, key, message) {
      const { json } = await post(`${base(config, 'https://api.resend.com')}/emails`, {
        platform: 'Resend',
        headers: { Authorization: `Bearer ${key}`, 'Idempotency-Key': message.idempotencyKey },
        body: { from: config.from, to: [message.to], subject: message.subject, text: `${message.text}${unsubscribe(config).footer}`, headers: unsubscribe(config).headers },
      })
      return json?.id ?? null
    },
  },
  // Fonte: developers.brevo.com/reference/sendtransacemail e developers.brevo.com/docs/send-a-transactional-email
  // POST /v3/smtp/email, header api-key, corpo { sender{name,email}, to[{email}], subject, textContent }, risposta 201 { messageId }.
  // Nessuna chiave di idempotenza documentata.
  brevo: {
    channel: 'email',
    options: { from: 'required', credential: 'optional', unsubscribeUrl: 'optional', baseUrl: 'optional' },
    defaultCredential: 'EMAIL',
    idempotent: false,
    async send(config, key, message) {
      const sender = parseSender(config.from)
      const { json } = await post(`${base(config, 'https://api.brevo.com')}/v3/smtp/email`, {
        platform: 'Brevo',
        headers: { 'api-key': key, Accept: 'application/json' },
        body: { sender: sender.name ? sender : { email: sender.email }, to: [{ email: message.to }], subject: message.subject, textContent: `${message.text}${unsubscribe(config).footer}`, headers: unsubscribe(config).headers },
      })
      return json?.messageId ?? null
    },
  },
  // Fonte: learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api e .../marketing/versioning
  // POST /rest/posts con LinkedIn-Version (AAAAMM) e X-Restli-Protocol-Version: 2.0.0; risposta 201 con
  // l'URN del post nell'intestazione x-restli-id (urn:li:share:... oppure urn:li:ugcPost:...).
  linkedin: {
    channel: 'linkedin',
    options: { author: 'required', credential: 'optional', version: 'optional', baseUrl: 'optional' },
    defaultCredential: 'LINKEDIN',
    idempotent: false,
    async send(config, key, message) {
      const { res } = await post(`${base(config, 'https://api.linkedin.com')}/rest/posts`, {
        platform: 'LinkedIn',
        headers: { Authorization: `Bearer ${key}`, 'LinkedIn-Version': config.version ?? LINKEDIN_VERSION, 'X-Restli-Protocol-Version': '2.0.0' },
        body: {
          author: config.author,
          commentary: escapeLittleText(message.text),
          visibility: 'PUBLIC',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          lifecycleState: 'PUBLISHED',
          isReshareDisabledByAuthor: false,
        },
      })
      return res.headers.get('x-restli-id') ?? res.headers.get('location') ?? null
    },
  },
}

export function listChannels(ctx) {
  return ctx.read(FILE, { channels: {} }).channels
}

export function channelConfig(ctx, channel) {
  const config = listChannels(ctx)[channel]
  return config?.connector ? config : null
}

/** Controlla una configurazione di canale; restituisce i problemi, vuoto se valida. */
export function configProblems(channel, config) {
  const connector = CHANNEL_CONNECTORS[config?.connector]
  if (!connector) return [`connettore sconosciuto: ${config?.connector} (${Object.keys(CHANNEL_CONNECTORS).join(', ')})`]
  const problems = []
  if (connector.channel !== channel) problems.push(`il connettore ${config.connector} serve il canale ${connector.channel}, non ${channel}`)
  for (const [name, need] of Object.entries(connector.options)) if (need === 'required' && !config[name]) problems.push(`manca l'opzione ${name}`)
  for (const name of Object.keys(config)) if (name !== 'connector' && !connector.options[name]) problems.push(`opzione non prevista per ${config.connector}: ${name}`)
  if (config.from !== undefined && !parseSender(config.from)) problems.push(`mittente non valido: ${config.from} (a@b.it oppure "Nome <a@b.it>")`)
  if (config.author !== undefined && !LINKEDIN_AUTHOR.test(String(config.author))) problems.push('autore LinkedIn non valido: urn:li:person:... oppure urn:li:organization:...')
  if (config.credential !== undefined && (!CREDENTIAL_NAME.test(String(config.credential)) || String(config.credential).includes('__'))) problems.push(`nome di credenziale non valido: ${config.credential} (solo il nome, es. EMAIL)`)
  if (config.version !== undefined && !/^20\d{4}$/.test(String(config.version))) problems.push('versione LinkedIn non valida: AAAAMM')
  if (config.unsubscribeUrl !== undefined && !/^https:\/\/[^\s<>]+$/.test(String(config.unsubscribeUrl))) problems.push('unsubscribeUrl: serve un indirizzo https:// della pagina di disiscrizione')
  if (config.baseUrl !== undefined && !LOOPBACK.test(String(config.baseUrl))) problems.push('baseUrl ammesso solo verso un server locale di prova (http://127.0.0.1:porta)')
  return problems
}

/**
 * Collega un canale. Rifiuta valori che sembrano chiavi prima di ogni altro
 * controllo e non li ripete nel messaggio d'errore.
 */
export function connectChannel(ctx, { channel, connector, options = {} }) {
  if (!/^[a-z0-9-]{2,30}$/.test(String(channel))) throw new Refusal(`nome di canale non valido: ${channel}`)
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Refusal('le opzioni sono un oggetto JSON')
  if (Object.values(options).some(looksLikeSecret) || looksLikeSecret(connector)) throw new Refusal('le credenziali non si scrivono nella configurazione: usare una variabile d\'ambiente CEO_<ID>__<NOME> e indicarne solo il nome in "credential"', 'credenziale')
  const config = { connector, ...options }
  const problems = configProblems(channel, config)
  if (problems.length) throw new Refusal(`canale ${channel}: ${problems.join('; ')}`)
  const data = ctx.read(FILE, { channels: {} })
  data.channels[channel] = config
  ctx.write(FILE, data)
  // Il compito "collegare il canale" aperto dal gateway è fatto: le voci pronte partono con `invia`.
  const task = listTasks(ctx).find(t => t.id === `collegare-canale-${channel}` && t.status === 'aperto')
  if (task) closeTask(ctx, task.id, { result: `canale collegato con ${connector}` })
  return config
}

export function credentialName(config) {
  return config.credential ?? CHANNEL_CONNECTORS[config.connector].defaultCredential
}
