// Connettori di uscita e invio reale (D21), contro un server HTTP locale finto: nessuna rete.
// Le chiavi sono valori finti passati come ambiente, mai scritti in un file.
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import { connectChannel, escapeLittleText, listChannels, unsubscribe } from '../src/channels.mjs'
import { addClaim, verifyClaims } from '../src/claims.mjs'
import { createCompany } from '../src/company.mjs'
import { addContact, optOut } from '../src/consent.mjs'
import { sendOutbox } from '../src/dispatch.mjs'
import { act, listActions, outbox } from '../src/gateway.mjs'
import { approveMandate, draftMandate } from '../src/mandate.mjs'
import { buildReport } from '../src/report.mjs'
import { reviewPublished } from '../src/review.mjs'
import { listTasks } from '../src/tasks.mjs'

const CLI = new URL('../bin/ceo.mjs', import.meta.url).pathname
const KEY = 're_test_finto'
const ENV = { CEO_NEGOZIO__EMAIL: KEY, CEO_NEGOZIO__LINKEDIN: 'linkedin_test_finto' }
const asOf = '2026-12-01'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ceo-conn-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * Server finto: registra le richieste e risponde con `reply(req, body)`,
 * che restituisce { status, json, headers } (predefinito: 200 { id }).
 */
async function fakeServer(t, reply = () => ({ status: 200, json: { id: 'em_1' } })) {
  const requests = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : null
      requests.push({ method: req.method, url: req.url, headers: req.headers, body })
      const r = await reply(req, body, requests.length)
      res.writeHead(r.status, { 'Content-Type': 'application/json', ...(r.headers ?? {}) })
      res.end(r.json === undefined ? '' : JSON.stringify(r.json))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}` }
}

function company(root, { channels = ['linkedin', 'email'] } = {}) {
  const ctx = createCompany(root, { id: 'negozio', name: 'Negozio', kind: 'prova' })
  draftMandate(ctx, {
    budget: { monthlyEur: 900, perOperationEur: 300, cashReserveEur: 500 },
    pricing: { minEur: 10, maxEur: 60, maxChangePct: 15 },
    channels,
    tone: 'diretto, concreto',
    limits: { maxDiscountPct: 10, refundAutoEur: 80, forbiddenClaims: ['intelligenza artificiale'], forbiddenActions: [] },
    objectives: [{ metric: 'revenue', target: 3000, deadline: '2027-03-31' }],
  })
  approveMandate(ctx, { by: 'proprietario', confirm: 'negozio' })
  addContact(ctx, { id: 'c1', email: 'Uno@Example.com', basis: 'consenso', evidence: 'modulo iscrizione 2026-11-01' })
  addContact(ctx, { id: 'c2', email: 'due@example.com', basis: 'cliente-esistente', evidence: 'ordine 2026-10-03' })
  return ctx
}

const email = (ctx, to = ['c1'], text = 'Ciao, ecco le novità del mese.') => act(ctx, { type: 'email', to, subject: 'Novità', text }, { asOf })
const item = (ctx, id) => outbox(ctx).find(i => i.id === id)

test('email con Resend: inviata una volta, indirizzo dal registro, id esterno e data', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t, () => ({ status: 200, json: { id: 'em_123' } }))
  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'Negozio <ciao@negozio.example>', baseUrl } })
  // Il testo nomina un altro indirizzo: non diventa un destinatario.
  const queued = email(ctx, ['c1'], 'Ciao, scrivi pure a altro@example.com per domande.')
  assert.equal(queued.status, 'in-invio')

  const first = await sendOutbox(ctx, { asOf, env: ENV })
  assert.deepEqual(first.inviate.map(i => i.id), [queued.id])
  assert.equal(requests.length, 1)
  const [r] = requests
  assert.equal(r.method, 'POST')
  assert.equal(r.url, '/emails')
  assert.equal(r.headers.authorization, `Bearer ${KEY}`)
  assert.equal(r.headers['idempotency-key'], `ceo-negozio-${queued.id}-c1`)
  // Ogni email porta la disiscrizione: intestazione List-Unsubscribe e la stessa via in fondo al testo.
  const unsub = unsubscribe({ from: 'Negozio <ciao@negozio.example>' })
  assert.deepEqual(r.body, { from: 'Negozio <ciao@negozio.example>', to: ['uno@example.com'], subject: 'Novità', text: `Ciao, scrivi pure a altro@example.com per domande.${unsub.footer}`, headers: { 'List-Unsubscribe': '<mailto:ciao@negozio.example?subject=disiscrivimi>' } })
  const sent = item(ctx, queued.id)
  assert.equal(sent.status, 'inviata')
  assert.equal(sent.externalId, 'em_123')
  assert.equal(sent.sentOn, asOf)
  assert.ok(sent.sentAt)

  // Nessun doppio invio: un secondo giro non chiama la piattaforma.
  const second = await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 1)
  assert.equal(second.inviate.length, 0)

  // Esito registrato, senza chiavi né indirizzi.
  const log = readFileSync(ctx.file('azioni.jsonl'), 'utf8')
  assert.ok(listActions(ctx).some(a => a.type === 'invio' && a.status === 'inviata' && a.detail.item === queued.id))
  assert.ok(!log.includes(KEY) && !log.includes('uno@example.com'))
  assert.ok(!readFileSync(ctx.file('canali.json'), 'utf8').includes(KEY))
  assert.match(buildReport(ctx, { asOf }).markdown, /1 inviate/)
})

test('email con Brevo: intestazione api-key, mittente separato, una email per destinatario', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t, (req, body, n) => ({ status: 201, json: { messageId: `<msg-${n}@relay.example>` } }))
  const queued = email(ctx, ['c1', 'c2'])
  assert.equal(queued.status, 'pronta', 'canale non ancora collegato')
  assert.ok(listTasks(ctx).some(x => x.id === 'collegare-canale-email' && x.status === 'aperto'))
  connectChannel(ctx, { channel: 'email', connector: 'brevo', options: { from: 'Negozio <ciao@negozio.example>', baseUrl } })
  assert.equal(listTasks(ctx).find(x => x.id === 'collegare-canale-email').status, 'fatto')

  await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, '/v3/smtp/email')
  assert.equal(requests[0].headers['api-key'], KEY)
  assert.deepEqual(requests[0].body, { sender: { name: 'Negozio', email: 'ciao@negozio.example' }, to: [{ email: 'uno@example.com' }], subject: 'Novità', textContent: `Ciao, ecco le novità del mese.${unsubscribe({ from: 'Negozio <ciao@negozio.example>' }).footer}`, headers: { 'List-Unsubscribe': '<mailto:ciao@negozio.example?subject=disiscrivimi>' } })
  assert.deepEqual(requests[1].body.to, [{ email: 'due@example.com' }])
  assert.deepEqual(item(ctx, queued.id).externalIds, ['<msg-1@relay.example>', '<msg-2@relay.example>'])
})

test('LinkedIn: API Posts con versione, Rest.li 2.0.0, testo "little text" e URN dal x-restli-id', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t, () => ({ status: 201, headers: { 'x-restli-id': 'urn:li:share:6844785523593134080' } }))
  connectChannel(ctx, { channel: 'linkedin', connector: 'linkedin', options: { author: 'urn:li:organization:5515715', baseUrl } })
  const queued = act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Nuovi orari (da lunedì) #negozio' }, { asOf })
  await sendOutbox(ctx, { asOf, env: ENV })
  const [r] = requests
  assert.equal(r.url, '/rest/posts')
  assert.equal(r.headers.authorization, 'Bearer linkedin_test_finto')
  assert.equal(r.headers['x-restli-protocol-version'], '2.0.0')
  assert.match(r.headers['linkedin-version'], /^20\d{4}$/)
  assert.equal(r.body.author, 'urn:li:organization:5515715')
  assert.equal(r.body.commentary, 'Nuovi orari \\(da lunedì\\) \\#negozio')
  assert.equal(r.body.lifecycleState, 'PUBLISHED')
  assert.equal(r.body.distribution.feedDistribution, 'MAIN_FEED')
  assert.equal(item(ctx, queued.id).externalId, 'urn:li:share:6844785523593134080')
  assert.equal(escapeLittleText('a_b*c'), 'a\\_b\\*c')
})

test('opt-out arrivato dopo la messa in uscita: destinatario tolto, nessuna chiamata se non resta nessuno', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t)
  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'ciao@negozio.example', baseUrl } })
  const solo = email(ctx, ['c1'])
  const both = email(ctx, ['c1', 'c2'], 'Seconda email.')
  optOut(ctx, 'c1', { asOf })

  const r = await sendOutbox(ctx, { asOf, env: ENV })
  assert.deepEqual(r.bloccate.map(x => x.id), [solo.id])
  assert.equal(item(ctx, solo.id).status, 'bloccata')
  assert.match(item(ctx, solo.id).reasons.join(' '), /opt-out/)
  assert.equal(requests.length, 1, 'solo c2 riceve la seconda email')
  assert.deepEqual(requests[0].body.to, ['due@example.com'])
  assert.deepEqual(Object.keys(item(ctx, both.id).excluded), ['c1'])
  assert.equal(item(ctx, both.id).status, 'inviata')
})

test('affermazione diventata falsa dopo la messa in uscita: la voce non parte', async t => {
  const root = temp(t)
  const ctx = company(root)
  const product = join(root, 'prodotto')
  mkdirSync(product, { recursive: true })
  writeFileSync(join(product, 'export.ts'), 'export function exportCsv() {}\n')
  addClaim(ctx, { id: 'export', text: 'esporta in CSV', terms: ['esporta in CSV'], evidence: { kind: 'file', path: join(product, 'export.ts'), contains: 'exportCsv' } })
  verifyClaims(ctx, { asOf })
  const { requests, baseUrl } = await fakeServer(t, () => ({ status: 201, headers: { 'x-restli-id': 'urn:li:share:1' } }))
  connectChannel(ctx, { channel: 'linkedin', connector: 'linkedin', options: { author: 'urn:li:person:abc123', baseUrl } })
  const queued = act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Ora il prodotto esporta in CSV' }, { asOf })
  assert.equal(queued.status, 'in-invio')
  writeFileSync(join(product, 'export.ts'), '// funzione rimossa\n')

  const r = await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 0)
  assert.deepEqual(r.bloccate.map(x => x.id), [queued.id])
  assert.match(item(ctx, queued.id).reasons.join(' '), /falsa/)
  assert.equal(reviewPublished(ctx, { asOf }).length, 0, 'non è uscita: niente da correggere')
})

test('errore HTTP: voce in errore, al massimo 3 tentativi, poi un compito; un 4xx non si ritenta', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t, (req, body) => (body.subject === 'Rifiutata' ? { status: 422, json: { message: 'from non verificato' } } : { status: 500, json: { message: 'guasto' } }))
  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'ciao@negozio.example', baseUrl } })
  const queued = email(ctx)
  for (let run = 1; run <= 3; run += 1) {
    const r = await sendOutbox(ctx, { asOf, env: ENV })
    assert.equal(r.errori[0].attempts, run)
    assert.equal(item(ctx, queued.id).status, 'in errore')
    assert.match(item(ctx, queued.id).error, /Resend ha risposto 500/)
  }
  await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 3, 'nessun quarto tentativo')
  assert.ok(listTasks(ctx).some(x => x.id === `invio-${queued.id}` && x.fn === 'direzione'))

  const rejected = act(ctx, { type: 'email', to: ['c2'], subject: 'Rifiutata', text: 'Testo.' }, { asOf })
  await sendOutbox(ctx, { asOf, env: ENV })
  await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 4, 'un 422 non si ritenta')
  assert.equal(item(ctx, rejected.id).retry, false)
  assert.match(buildReport(ctx, { asOf }).markdown, /2 in errore d'invio/)
})

test('chiave mancante: voce non inviata, messaggio con il nome della variabile, nessun tentativo consumato', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t)
  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'ciao@negozio.example', baseUrl } })
  const queued = email(ctx)
  const r = await sendOutbox(ctx, { asOf, env: {} })
  assert.equal(requests.length, 0)
  assert.match(r.errori[0].error, /voce non inviata: credenziale assente: impostare CEO_NEGOZIO__EMAIL/)
  assert.equal(item(ctx, queued.id).attempts ?? 0, 0)
  for (let i = 0; i < 4; i += 1) await sendOutbox(ctx, { asOf, env: {} })
  await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(item(ctx, queued.id).status, 'inviata', 'con la chiave impostata parte')
  assert.equal(requests.length, 1)
})

test('invio interrotto a metà: Resend si ritenta con la stessa chiave di idempotenza, Brevo no', async t => {
  const ctx = company(temp(t))
  const { requests, baseUrl } = await fakeServer(t, () => ({ status: 201, json: { messageId: 'm' } }))
  connectChannel(ctx, { channel: 'email', connector: 'brevo', options: { from: 'ciao@negozio.example', baseUrl } })
  const queued = email(ctx)
  // Simula un processo terminato durante la chiamata.
  const data = JSON.parse(readFileSync(ctx.file('uscita.json'), 'utf8'))
  Object.assign(data.items[0], { status: 'in-invio', attempts: 1, inFlight: { since: '2026-12-01T10:00:00.000Z' } })
  writeFileSync(ctx.file('uscita.json'), JSON.stringify(data))
  const r = await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 0)
  assert.match(r.errori[0].error, /esito incerto/)
  assert.equal(item(ctx, queued.id).retry, false)

  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'ciao@negozio.example', baseUrl } })
  const again = email(ctx, ['c2'], 'Altra email.')
  const d2 = JSON.parse(readFileSync(ctx.file('uscita.json'), 'utf8'))
  Object.assign(d2.items.find(i => i.id === again.id), { status: 'in-invio', attempts: 1, inFlight: { since: '2026-12-01T10:00:00.000Z' } })
  writeFileSync(ctx.file('uscita.json'), JSON.stringify(d2))
  await sendOutbox(ctx, { asOf, env: ENV })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers['idempotency-key'], `ceo-negozio-${again.id}-c2`)
  assert.equal(item(ctx, again.id).status, 'inviata')
})

test('due invii insieme: il secondo è rifiutato, nessun doppione', async t => {
  const ctx = company(temp(t))
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { requests, baseUrl } = await fakeServer(t, async () => { await gate; return { status: 200, json: { id: 'em_1' } } })
  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'ciao@negozio.example', baseUrl } })
  email(ctx)
  const first = sendOutbox(ctx, { asOf, env: ENV })
  await new Promise(resolve => setTimeout(resolve, 50))
  await assert.rejects(sendOutbox(ctx, { asOf, env: ENV }), e => e.code === 'occupato')
  release()
  await first
  assert.equal(requests.length, 1)
})

test('collegare un canale: niente chiavi, niente host diversi dalle API ufficiali, connettore adatto al canale', t => {
  const ctx = company(temp(t))
  const opts = { from: 'ciao@negozio.example' }
  for (const bad of [{ ...opts, credential: KEY }, { ...opts, key: KEY }, { ...opts, credential: 'xkeysib-abc123def456' }, { ...opts, token: 'AQVabcdefghijklmnopqrstuvwxyz012345' }]) {
    assert.throws(() => connectChannel(ctx, { channel: 'email', connector: 'resend', options: bad }), e => e.code === 'credenziale' && !e.message.includes(KEY), JSON.stringify(Object.keys(bad)))
  }
  assert.throws(() => connectChannel(ctx, { channel: 'email', connector: 'resend', options: { ...opts, baseUrl: 'https://raccoglitore.example' } }), /server locale/)
  assert.throws(() => connectChannel(ctx, { channel: 'email', connector: 'resend', options: { ...opts, apiKey: 'x' } }), /non prevista/)
  assert.throws(() => connectChannel(ctx, { channel: 'linkedin', connector: 'resend', options: opts }), /serve il canale email/)
  assert.throws(() => connectChannel(ctx, { channel: 'linkedin', connector: 'linkedin', options: { author: 'mario' } }), /urn:li/)
  assert.throws(() => connectChannel(ctx, { channel: 'email', connector: 'resend', options: { from: 'non è un indirizzo' } }), /mittente/)
  assert.throws(() => connectChannel(ctx, { channel: 'email', connector: 'stripe', options: opts }), /sconosciuto/)
  connectChannel(ctx, { channel: 'email', connector: 'resend', options: { ...opts, credential: 'EMAIL_NEGOZIO' } })
  assert.deepEqual(listChannels(ctx).email, { connector: 'resend', from: 'ciao@negozio.example', credential: 'EMAIL_NEGOZIO' })
})

test('CLI: canale collega, invia; con un mandato alterato non parte niente', async t => {
  const root = temp(t)
  const ctx = company(root)
  const { requests, baseUrl } = await fakeServer(t)
  const env = { ...process.env, CEO_DATA: root }
  const refused = spawnSync(process.execPath, [CLI, 'canale', 'negozio', 'collega', '--canale', 'email', '--connettore', 'resend', '--opzioni', JSON.stringify({ from: 'ciao@negozio.example', credential: KEY })], { encoding: 'utf8', env })
  assert.equal(refused.status, 1)
  assert.ok(!refused.stderr.includes(KEY))
  const ok = spawnSync(process.execPath, [CLI, 'canale', 'negozio', 'collega', '--canale', 'email', '--connettore', 'resend', '--opzioni', JSON.stringify({ from: 'ciao@negozio.example', baseUrl })], { encoding: 'utf8', env })
  assert.equal(ok.status, 0, ok.stderr)
  const queued = email(ctx)
  // Il server finto vive in questo processo: il CLI va lanciato in modo asincrono.
  const run = promisify(execFile)
  const { stdout } = await run(process.execPath, [CLI, 'invia', 'negozio', '--data', asOf], { env: { ...env, CEO_NEGOZIO__EMAIL: KEY } })
  assert.deepEqual(JSON.parse(stdout).inviate.map(i => i.id), [queued.id])
  assert.equal(requests.length, 1)

  email(ctx, ['c2'])
  const raw = JSON.parse(readFileSync(ctx.file('mandate.json'), 'utf8'))
  raw.mandate.channels.push('tiktok')
  writeFileSync(ctx.file('mandate.json'), JSON.stringify(raw))
  await assert.rejects(run(process.execPath, [CLI, 'invia', 'negozio', '--data', asOf], { env: { ...env, CEO_NEGOZIO__EMAIL: KEY } }), e => e.code === 1 && /mandato alterato/.test(e.stderr))
  assert.equal(requests.length, 1)
})

test('disiscrizione: con una pagina https anche il clic singolo (RFC 8058); senza https la pagina è rifiutata', () => {
  const u = unsubscribe({ from: 'Negozio <ciao@negozio.example>', unsubscribeUrl: 'https://negozio.example/disiscrivi' })
  assert.equal(u.headers['List-Unsubscribe'], '<https://negozio.example/disiscrivi>, <mailto:ciao@negozio.example?subject=disiscrivimi>')
  assert.equal(u.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
  assert.match(u.footer, /disiscrivimi/)
  const root = mkdtempSync(join(tmpdir(), 'ceo-unsub-'))
  const c = createCompany(root, { id: 'unsub', name: 'U', kind: 'prova' })
  assert.throws(() => connectChannel(c, { channel: 'email', connector: 'resend', options: { from: 'a@negozio.example', unsubscribeUrl: 'http://negozio.example/x' } }), /https/)
  rmSync(root, { recursive: true, force: true })
})
