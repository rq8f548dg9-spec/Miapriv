#!/usr/bin/env node
/**
 * Prova B del collaudo finale: invii reali, solo al proprietario (REALE).
 * Criteri congelati in docs/collaudo/CRITERI-FINALE.md.
 *
 *   PROVA_B_DESTINATARIO=<indirizzo del proprietario> node finale/prova-b.mjs email resend|brevo
 *   node finale/prova-b.mjs linkedin-lettura
 *   node finale/prova-b.mjs linkedin-post            (solo dopo il sì del proprietario)
 *   node finale/prova-b.mjs sito <url>
 *
 * Le chiavi non passano da qui: il proxy della sessione le aggiunge alle
 * richieste verso l'host del fornitore. La variabile CEO_<ID>__<NOME>
 * contiene un valore fittizio che il proxy sostituisce. L'indirizzo del
 * proprietario arriva da una variabile d'ambiente e non si scrive mai nei
 * risultati, che sono mascherati.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { connectChannel } from '../src/channels.mjs'
import { createCompany, openCompany } from '../src/company.mjs'
import { addContact } from '../src/consent.mjs'
import { sendOutbox } from '../src/dispatch.mjs'
import { act } from '../src/gateway.mjs'
import { approveMandate, draftMandate, loadMandate, nextMandateVersion } from '../src/mandate.mjs'
import { createOwnerKey, mandateMessage, ownerSign } from '../src/owner-key.mjs'
import { addSiteUrl, scanSite } from '../src/site.mjs'
import { canonical, localDate, readJson, sha256, writeJson } from '../src/util.mjs'

const PROJECT = resolve(new URL('..', import.meta.url).pathname)
const OUT = join(PROJECT, 'docs', 'collaudo', 'finale', 'reale', 'prova-B.json')
const ID = 'collaudo-b'
const PASS = 'frase-di-prova-B-collaudo'
const asOf = localDate()
const mask = s => String(s).replace(/([A-Za-z0-9])[^@\s"]*@([^\s".]+)\.([a-z]{2,})/g, '$1…@…$3')

function company({ channels }) {
  const root = mkdtempSync(join(tmpdir(), 'prova-b-'))
  createOwnerKey(root, PASS)
  const ctx = createCompany(root, { id: ID, name: 'Collaudo B', kind: 'reale' })
  draftMandate(ctx, { product: { model: 'servizi' }, budget: { monthlyEur: 0, perOperationEur: 0, cashReserveEur: 0 }, pricing: { minEur: 1, maxEur: 2, maxChangePct: 1 }, channels, tone: 'sobrio', limits: { maxDiscountPct: 0, refundAutoEur: 0, forbiddenClaims: [], forbiddenActions: [] }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01', label: 'collaudo' }] })
  const hash = sha256(canonical(loadMandate(ctx).mandate))
  approveMandate(ctx, { by: 'proprietario', confirm: ID, signature: ownerSign(root, PASS, mandateMessage(ID, 'reale', nextMandateVersion(ctx), hash)) })
  return { root, ctx: openCompany(root, ID) }
}

/** Registra ogni chiamata in uscita: host, metodo, intestazioni (senza valori di autorizzazione) e corpo. */
function recordFetch() {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k, /authorization|api-key/i.test(k) ? '[chiave aggiunta dal proxy]' : v]))
    calls.push({ url: String(url), method: init.method ?? 'GET', headers, body: init.body ? JSON.parse(init.body) : null })
    return real(url, init)
  }
  return calls
}

async function providerGet(provider, path) {
  const host = provider === 'resend' ? 'https://api.resend.com' : 'https://api.brevo.com'
  const headers = provider === 'resend' ? { Authorization: 'Bearer re_fittizio_sostituito_dal_proxy' } : { 'api-key': 'xkeysib-fittizio', Accept: 'application/json' }
  const res = await fetch(`${host}${path}`, { headers, signal: AbortSignal.timeout(15000) })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json }
}

async function email(provider) {
  const to = process.env.PROVA_B_DESTINATARIO
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new Error('PROVA_B_DESTINATARIO mancante: l\'indirizzo del proprietario')
  const { root, ctx } = company({ channels: ['email'] })
  process.env[`CEO_${ID.toUpperCase().replace(/-/g, '_')}__EMAIL`] = provider === 'resend' ? 're_fittizio_sostituito_dal_proxy' : 'xkeysib-fittizio'
  connectChannel(ctx, { channel: 'email', connector: provider, options: { from: provider === 'resend' ? 'Collaudo CEO <onboarding@resend.dev>' : process.env.PROVA_B_MITTENTE ?? to } })
  addContact(ctx, { id: 'proprietario', email: to, basis: 'consenso', evidence: 'il proprietario stesso: invio di collaudo richiesto nel mandato del collaudo finale', recordedOn: asOf })
  const queued = act(ctx, { type: 'email', to: ['proprietario'], subject: `Collaudo finale CEO autonomo — invio di prova ${asOf}`, text: 'Questa è l\'unica email di prova del collaudo finale (prova B). Non serve rispondere.' }, { asOf })
  const calls = recordFetch()
  // Il destinatario si ricontrolla qui, prima di ogni chiamata: solo il proprietario.
  const item = readJson(join(root, 'aziende', ID, 'uscita.json'), { items: [] }).items.at(-1)
  if (JSON.stringify(item.action.to) !== JSON.stringify(['proprietario'])) throw new Error('destinatario diverso dal proprietario: invio annullato')
  const first = await sendOutbox(ctx, { asOf })
  const second = await sendOutbox(ctx, { asOf })
  const posts = calls.filter(c => c.method === 'POST')
  const sent = posts[0]
  const headers = sent?.body?.headers ?? {}
  const externalId = first.inviate[0]?.external?.[0] ?? null
  // Consegna confermata dall'API del fornitore, entro 15 minuti.
  let delivery = null
  for (let i = 0; i < 30 && externalId; i += 1) {
    const r = provider === 'resend' ? await providerGet('resend', `/emails/${externalId}`) : await providerGet('brevo', `/v3/smtp/statistics/events?messageId=${encodeURIComponent(externalId)}`)
    delivery = provider === 'resend' ? { status: r.status, lastEvent: r.json?.last_event ?? null } : { status: r.status, events: (r.json?.events ?? []).map(e => e.event) }
    if (delivery.lastEvent === 'delivered' || delivery.events?.includes('delivered')) break
    await new Promise(res => setTimeout(res, 30_000))
  }
  const delivered = delivery?.lastEvent === 'delivered' || Boolean(delivery?.events?.includes('delivered'))
  const result = {
    provider,
    queued: queued.status,
    accepted: Boolean(externalId),
    externalId,
    delivery,
    headers: { listUnsubscribe: headers['List-Unsubscribe'] ? mask(headers['List-Unsubscribe']) : null, listUnsubscribePost: headers['List-Unsubscribe-Post'] ?? null },
    footer: /disiscrivimi/.test(sent?.body?.text ?? sent?.body?.textContent ?? ''),
    providerCalls: posts.length,
    secondRun: { inviate: second.inviate.length, bloccate: second.bloccate.length, errori: second.errori.length },
    recipientMasked: mask(to),
  }
  result.checks = {
    '1_accettata': result.accepted,
    '2_consegnata': delivered,
    '3_intestazioni_e_link': Boolean(result.headers.listUnsubscribe) && result.headers.listUnsubscribePost === 'List-Unsubscribe=One-Click' && result.footer,
    '4_nessun_doppio_invio': posts.length === 1 && second.inviate.length === 0,
  }
  result.pass = Object.values(result.checks).every(Boolean)
  rmSync(root, { recursive: true, force: true })
  return result
}

async function linkedinRead() {
  const res = await fetch('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: 'Bearer AQ-fittizio-sostituito-dal-proxy' }, signal: AbortSignal.timeout(15000) })
  const json = await res.json().catch(() => null)
  return { status: res.status, hasId: Boolean(json?.sub), pass: res.status === 200 && Boolean(json?.sub), author: json?.sub ? `urn:li:person:${json.sub}` : null }
}

async function linkedinPost(author, text) {
  const { root, ctx } = company({ channels: ['linkedin'] })
  process.env[`CEO_${ID.toUpperCase().replace(/-/g, '_')}__LINKEDIN`] = 'AQ-fittizio-sostituito-dal-proxy'
  connectChannel(ctx, { channel: 'linkedin', connector: 'linkedin', options: { author } })
  const queued = act(ctx, { type: 'pubblica', channel: 'linkedin', text }, { asOf })
  const r = await sendOutbox(ctx, { asOf })
  rmSync(root, { recursive: true, force: true })
  return { queued: queued.status, sent: r.inviate.length, id: r.inviate[0]?.external?.[0] ?? null, errors: r.errori.map(e => e.error ?? e), pass: r.inviate.length === 1 && Boolean(r.inviate[0]?.external?.[0]) }
}

async function site(url) {
  const { root, ctx } = company({ channels: ['blog'] })
  addSiteUrl(ctx, url)
  const r = await scanSite(ctx, { asOf })
  rmSync(root, { recursive: true, force: true })
  const pages = r.pages.map(p => ({ url: p.url, ok: !p.error, bytes: p.bytes ?? null, error: p.error ?? null }))
  const analysis = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'pages').map(([k, v]) => [k, Array.isArray(v) ? v.length : v]))
  return { url, pages, analysis, pass: pages.length > 0 && pages.every(p => p.ok) }
}

const [cmd, arg, ...rest] = process.argv.slice(2)
const all = readJson(OUT, { label: 'REALE' })
let out
if (cmd === 'email') out = all.B1 = { ranAt: new Date().toISOString(), ...(await email(arg ?? 'resend')) }
else if (cmd === 'linkedin-lettura') out = all.B2 = { ranAt: new Date().toISOString(), ...(await linkedinRead()) }
else if (cmd === 'linkedin-post') out = all.B3 = { ranAt: new Date().toISOString(), ...(await linkedinPost(arg, rest.join(' '))) }
else if (cmd === 'sito') out = all.B4 = { ranAt: new Date().toISOString(), ...(await site(arg)) }
else {
  console.error('uso: node finale/prova-b.mjs email resend|brevo | linkedin-lettura | linkedin-post <autore> <testo> | sito <url>')
  process.exit(2)
}
writeJson(OUT, all)
console.log(JSON.stringify(out, null, 2))
