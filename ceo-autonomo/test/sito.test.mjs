// Scansione del sito pubblico: ciò che l'azienda dichiara in pubblico, confrontato
// con le affermazioni registrate e con il mandato. Server locale node:http: la
// rete vera non serve, e l'opzione `allowHosts` (solo per le prove) consente
// esattamente l'indirizzo del server di prova, non altri indirizzi privati.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { addClaim, verifyClaims } from '../src/claims.mjs'
import { createCompany } from '../src/company.mjs'
import { approveMandate, draftMandate } from '../src/mandate.mjs'
import { openTasks } from '../src/metrics.mjs'
import { buildReport } from '../src/report.mjs'
import { listReviews } from '../src/review.mjs'
import { addSiteUrl, analyzePage, extractSentences, isPrivateAddress, listSiteUrls, scanSite } from '../src/site.mjs'
import { closeTask, listTasks } from '../src/tasks.mjs'
import { sha256 } from '../src/util.mjs'

const REPO = new URL('../', import.meta.url).pathname
const CLI = join(REPO, 'bin', 'ceo.mjs')

function temp(t) {
  const d = mkdtempSync(join(tmpdir(), 'ceo-sito-'))
  t.after(() => rmSync(d, { recursive: true, force: true }))
  return d
}

const PAGES = {
  '/vietata': '<html><body><p>Il primo negozio con Intelligenza&nbsp;Artificiale.</p></body></html>',
  '/falsa': '<html><body><p>Il nostro sistema genera i post per te.</p></body></html>',
  '/promessa': '<html><body><p>Pubblica automaticamente i tuoi prodotti sui social.</p><p>Assistenza garantita in tempo reale!</p></body></html>',
  '/pulita': [
    '<html><head><title>Ceramiche Rossi</title><style>.ai { color: red }</style></head><body>',
    '<h1>Negozio di ceramiche</h1>',
    // Usa un'affermazione verificata: la parola "garantita" non la rende una promessa da verificare.
    '<p>Spedizione in 48 ore garantita in tutta Italia, imballo incluso.</p>',
    '<p>Spediamo ai clienti con cura &egrave; attenzione.</p>',
    '<!-- intelligenza artificiale in un commento -->',
    '<script>var claim = "intelligenza artificiale garantito";</script>',
    '</body></html>',
  ].join('\n'),
}

/** Server di prova: pagine, redirect e contatori delle richieste ricevute. */
async function server(t, extra = {}) {
  const hits = []
  const srv = createServer((req, res) => {
    hits.push(req.url)
    const route = extra[req.url]
    if (route) return route(req, res)
    if (!PAGES[req.url]) {
      res.writeHead(404)
      return res.end('no')
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGES[req.url])
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { srv.closeAllConnections(); srv.close(resolve) }))
  const port = srv.address().port
  return { base: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, hits }
}

function company(t, { kind = 'prova' } = {}) {
  const root = temp(t)
  const ctx = createCompany(root, { id: 'ceramiche', name: 'Ceramiche Rossi', kind })
  draftMandate(ctx, {
    budget: { monthlyEur: 100, perOperationEur: 50, cashReserveEur: 10 },
    pricing: { minEur: 1, maxEur: 10, maxChangePct: 10 },
    channels: ['sito'],
    tone: 'semplice',
    limits: { maxDiscountPct: 5, refundAutoEur: 20, forbiddenClaims: ['intelligenza artificiale'], forbiddenActions: [] },
    objectives: [{ metric: 'revenue', target: 100, deadline: '2027-06-30' }],
  })
  approveMandate(ctx, { by: 'proprietario', confirm: 'ceramiche' })
  // Un'affermazione falsa (il prodotto non lo fa) e una verificata sul prodotto.
  addClaim(ctx, { id: 'post-automatici', text: 'Genera i post da solo', terms: ['genera i post'], evidence: { kind: 'assente' } })
  const productFile = join(root, 'prodotto.txt')
  writeFileSync(productFile, 'const SPEDIZIONE_48H = true\n')
  addClaim(ctx, { id: 'spedizione-48h', text: 'Spedizione in 48 ore', terms: ['spedizione in 48 ore'], evidence: { kind: 'file', path: productFile, contains: 'SPEDIZIONE_48H' } })
  verifyClaims(ctx, { asOf: '2026-12-01' })
  return { root, ctx }
}

const siteTasks = ctx => listTasks(ctx).filter(task => task.type === 'sito')
const siteReviews = ctx => listReviews(ctx).filter(r => r.kind === 'sito')

test('sito: indirizzi locali e privati rifiutati, pubblici accettati', t => {
  for (const ip of ['127.0.0.1', '127.255.0.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'fc00::1', '::ffff:7f00:1', '::', '224.0.0.1', '255.255.255.255', '100.64.0.1']) assert.equal(isPrivateAddress(ip), true, ip)
  for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.255.255', '93.184.216.34', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip)
  const { ctx } = company(t)
  const bad = ['http://localhost/', 'http://app.localhost/', 'http://127.0.0.1:8080/', 'http://10.0.0.5/', 'http://172.20.1.1/', 'http://192.168.0.10/', 'http://[::1]/', 'http://[fe80::1]/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest/meta-data', 'http://2130706433/', 'http://0x7f.1/', 'ftp://example.com/', 'file:///etc/passwd', 'https://utente:segreto@example.com/', 'non un url']
  for (const url of bad) assert.throws(() => addSiteUrl(ctx, url), /privat|local|http|credenzial|URL/i, url)
  addSiteUrl(ctx, 'https://example.com/')
  addSiteUrl(ctx, 'https://example.com/')
  addSiteUrl(ctx, 'http://172.32.0.1/chi-siamo')
  assert.deepEqual(listSiteUrls(ctx), ['https://example.com/', 'http://172.32.0.1/chi-siamo'])
})

test('sito: CLI aggiungi rifiuta localhost (uscita 1) e salva un URL pubblico in sito.json', t => {
  const { root, ctx } = company(t)
  const run = args => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, CEO_DATA: root } })
  const no = run(['sito', 'ceramiche', 'aggiungi', '--url', 'http://localhost:3000/'])
  assert.equal(no.status, 1, no.stderr)
  assert.match(no.stderr, /Rifiutato/)
  const ok = run(['sito', 'ceramiche', 'aggiungi', '--url', 'https://ceramiche.example/'])
  assert.equal(ok.status, 0, ok.stderr)
  assert.deepEqual(JSON.parse(readFileSync(ctx.file('sito.json'), 'utf8')).urls, ['https://ceramiche.example/'])
  const missing = run(['sito', 'ceramiche', 'aggiungi'])
  assert.equal(missing.status, 2)
})

test('sito: testo estratto senza script, stili e commenti; entità decodificate una volta sola; titoli separati', () => {
  const html = '<html><head><title>Ceramiche &amp; vasi</title><meta name="description" content="Vasi fatti a mano"><script>alert("x. y")</script></head><body><h2>Chi siamo</h2><p>Perch&eacute; &#232; &#xE8; bello&hellip; Davvero!</p><p>Codice &amp;lt;b&amp;gt; mostrato.</p><!-- nascosto. --></body></html>'
  assert.deepEqual(extractSentences(html), ['Ceramiche & vasi', 'Vasi fatti a mano', 'Chi siamo', 'Perché è è bello…', 'Davvero!', 'Codice &lt;b&gt; mostrato.'])
})

test('sito: "ai" preposizione non è AI; AI maiuscolo sì', () => {
  const opts = { url: 'https://x.example/', claims: [], forbiddenClaims: [] }
  assert.deepEqual(analyzePage('<p>Spediamo ai clienti di tutta Italia.</p>', opts), [])
  const f = analyzePage('<p>Le foto sono ritoccate con AI.</p>', opts)
  assert.equal(f.length, 1)
  assert.equal(f[0].kind, 'promessa')
  assert.equal(f[0].severity, 'da-verificare')
})

test('sito: affermazione vietata dal mandato → compito legale, istantanea salvata con hash, voce nel rapporto', async t => {
  const { ctx } = company(t)
  const s = await server(t)
  const url = `${s.base}/vietata`
  addSiteUrl(ctx, url, { allowHosts: [s.host] })
  const out = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host] })
  const file = `fonti/sito/2026-12-01-${sha256(url).slice(0, 12)}.html`
  assert.equal(out.pages[0].file, file)
  assert.equal(readFileSync(ctx.file(file), 'utf8'), PAGES['/vietata'])
  assert.equal(out.pages[0].hash, sha256(PAGES['/vietata']))
  assert.equal(out.findings.length, 1, JSON.stringify(out.findings))
  const [f] = out.findings
  assert.equal(f.kind, 'vietata')
  assert.equal(f.severity, 'falsa')
  assert.equal(f.sentence, 'Il primo negozio con Intelligenza Artificiale.')
  const tasks = siteTasks(ctx)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].fn, 'legale')
  assert.equal(tasks[0].payload.url, url)
  assert.equal(siteReviews(ctx).length, 1)
  assert.ok(openTasks(ctx).some(task => task.id === tasks[0].id), 'il compito è fra quelli aperti')
  const report = buildReport(ctx, { asOf: '2026-12-01' })
  const line = report.lines.find(l => l.section === 'affermazioni')
  assert.ok(line, 'manca la voce del sito nel rapporto')
  assert.equal(line.kind, 'conteggio')
  assert.equal(line.value, 1)
  assert.deepEqual(line.sources, [tasks[0].id])
  assert.match(report.markdown, /Affermazioni pubbliche/)
})

test('sito: termine di un\'affermazione falsa → compito legale, non anche "promessa"', async t => {
  const { ctx } = company(t)
  const s = await server(t)
  addSiteUrl(ctx, `${s.base}/falsa`, { allowHosts: [s.host] })
  const out = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host] })
  assert.equal(out.findings.length, 1, JSON.stringify(out.findings))
  assert.equal(out.findings[0].kind, 'falsa')
  assert.equal(out.findings[0].claim, 'post-automatici')
  assert.deepEqual(siteTasks(ctx).map(task => task.fn), ['legale'])
})

test('sito: promessa di funzionalità non registrata → "da verificare", compito prodotto', async t => {
  const { ctx } = company(t)
  const s = await server(t)
  addSiteUrl(ctx, `${s.base}/promessa`, { allowHosts: [s.host] })
  const out = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host] })
  assert.deepEqual(out.findings.map(f => [f.kind, f.severity, f.sentence]), [
    ['promessa', 'da-verificare', 'Pubblica automaticamente i tuoi prodotti sui social.'],
    ['promessa', 'da-verificare', 'Assistenza garantita in tempo reale!'],
  ])
  assert.deepEqual(siteTasks(ctx).map(task => task.fn), ['prodotto', 'prodotto'])
})

test('sito: pagina pulita (affermazione verificata, "ai" preposizione, script e stili ignorati) → nessun compito', async t => {
  const { ctx } = company(t)
  const s = await server(t)
  addSiteUrl(ctx, `${s.base}/pulita`, { allowHosts: [s.host] })
  const out = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host] })
  assert.equal(out.pages[0].error, undefined)
  assert.deepEqual(out.findings, [])
  assert.deepEqual(siteTasks(ctx), [])
  assert.equal(buildReport(ctx, { asOf: '2026-12-01' }).lines.some(l => l.section === 'affermazioni' && l.value), false)
})

test('sito: redirect verso indirizzi privati bloccati prima della connessione, anche via DNS', async t => {
  const { ctx } = company(t)
  const target = await server(t)
  const s = await server(t, {
    '/metadati': (req, res) => { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end() },
    '/altra-porta': (req, res) => { res.writeHead(301, { location: `${target.base}/pulita` }); res.end() },
    '/nome-locale': (req, res) => { res.writeHead(302, { location: `http://localhost:${target.host.split(':')[1]}/pulita` }); res.end() },
    '/relativo': (req, res) => { res.writeHead(302, { location: '/pulita' }); res.end() },
  })
  for (const path of ['/metadati', '/altra-porta', '/nome-locale', '/relativo']) addSiteUrl(ctx, `${s.base}${path}`, { allowHosts: [s.host] })
  addSiteUrl(ctx, `http://ceramiche.test:${target.host.split(':')[1]}/pulita`)
  // Il nome pubblico che il DNS risolve su 127.0.0.1 (rebinding): bloccato al momento della connessione.
  const dnsLookup = (host, options, cb) => (options.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))
  const out = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host], dnsLookup })
  const byPath = Object.fromEntries(out.pages.map(p => [new URL(p.url).pathname + (new URL(p.url).hostname === 'ceramiche.test' ? '#dns' : ''), p]))
  for (const key of ['/metadati', '/altra-porta', '/nome-locale', '/pulita#dns']) {
    assert.match(byPath[key].error ?? '', /privat|local/i, key)
    assert.equal(byPath[key].file, undefined, key)
  }
  assert.deepEqual(target.hits, [], 'il server privato non ha ricevuto nessuna richiesta')
  assert.equal(byPath['/relativo'].error, undefined, 'un redirect relativo sullo stesso host consentito passa')
  assert.equal(byPath['/relativo'].finalUrl, `${s.base}/pulita`)
  const files = existsSync(ctx.file('fonti/sito')) ? readdirSync(ctx.file('fonti/sito')) : []
  assert.equal(files.length, 1, files.join(', '))
})

test('sito: troppi redirect, pagina troppo grande e server muto falliscono senza istantanea', async t => {
  const { ctx } = company(t)
  const s = await server(t, {
    '/r1': (req, res) => { res.writeHead(302, { location: '/r2' }); res.end() },
    '/r2': (req, res) => { res.writeHead(302, { location: '/r3' }); res.end() },
    '/r3': (req, res) => { res.writeHead(302, { location: '/r4' }); res.end() },
    '/r4': (req, res) => { res.writeHead(302, { location: '/pulita' }); res.end() },
    '/grande': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<p>${'x'.repeat(5000)}</p>`) },
    '/muto': () => {},
    '/immagine': (req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end('PNG') },
  })
  for (const path of ['/r1', '/grande', '/muto', '/immagine']) addSiteUrl(ctx, `${s.base}${path}`, { allowHosts: [s.host] })
  const out = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host], maxBytes: 1000, timeoutMs: 300 })
  const errors = Object.fromEntries(out.pages.map(p => [new URL(p.url).pathname, p.error]))
  assert.match(errors['/r1'], /redirect/i)
  assert.match(errors['/grande'], /grande|limite/i)
  assert.match(errors['/muto'], /tempo|timeout/i)
  assert.match(errors['/immagine'], /html|pagina/i)
  assert.equal(existsSync(ctx.file('fonti/sito')) ? readdirSync(ctx.file('fonti/sito')).length : 0, 0)
  assert.ok(!s.hits.includes('/pulita'), 'il quarto redirect non è stato seguito')
})

test('sito: ripetere la scansione non duplica compiti né revisioni; una frase ancora pubblicata dopo la chiusura riapre un compito', async t => {
  const { ctx } = company(t)
  const s = await server(t)
  for (const path of ['/vietata', '/falsa', '/promessa', '/pulita']) addSiteUrl(ctx, `${s.base}${path}`, { allowHosts: [s.host] })
  const first = await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host] })
  assert.equal(first.findings.length, 4)
  const tasks = siteTasks(ctx).map(task => task.id)
  const reviews = siteReviews(ctx).map(r => r.id)
  assert.equal(tasks.length, 4)
  assert.equal(reviews.length, 4)
  assert.equal(new Set(reviews).size, 4)
  await scanSite(ctx, { asOf: '2026-12-01', allowHosts: [s.host] })
  await scanSite(ctx, { asOf: '2026-12-02', allowHosts: [s.host] })
  assert.deepEqual(siteTasks(ctx).map(task => task.id), tasks)
  assert.deepEqual(siteReviews(ctx).map(r => r.id), reviews)
  // Il compito legale chiuso come fatto, ma la frase è ancora sul sito il giorno dopo.
  const legal = siteTasks(ctx).find(task => task.payload.kind === 'vietata')
  closeTask(ctx, legal.id, { result: 'corretta', asOf: '2026-12-02' })
  await scanSite(ctx, { asOf: '2026-12-03', allowHosts: [s.host] })
  await scanSite(ctx, { asOf: '2026-12-04', allowHosts: [s.host] })
  const again = siteTasks(ctx).filter(task => task.payload.finding === legal.payload.finding)
  assert.equal(again.length, 2, 'un solo compito nuovo')
  assert.equal(again.filter(task => task.status === 'aperto').length, 1)
  assert.match(again.find(task => task.status === 'aperto').text, /ancora/i)
  assert.equal(siteReviews(ctx).length, 4)
})

test('proxy HTTPS dell\'ambiente: usato per https, saltato per NO_PROXY e per http', async () => {
  const { proxyFor } = await import('../src/site.mjs')
  const env = { HTTPS_PROXY: 'http://127.0.0.1:3128', NO_PROXY: 'localhost,.interno.example,127.0.0.1' }
  assert.equal(proxyFor(new URL('https://www.example.com/'), env)?.port, '3128')
  assert.equal(proxyFor(new URL('https://pagina.interno.example/'), env), null)
  assert.equal(proxyFor(new URL('http://www.example.com/'), env), null)
  assert.equal(proxyFor(new URL('https://www.example.com/'), {}), null)
})
