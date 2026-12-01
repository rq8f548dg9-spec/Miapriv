// Prove dei moduli e degli ingressi reali (CLI, hook). Non congelate: crescono con il codice.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createCompany } from '../src/company.mjs'
import { proposeDecisions, projectedMinCash } from '../src/core.mjs'
import { covers, draftMandate, approveMandate } from '../src/mandate.mjs'
import { parseCsv } from '../src/sources.mjs'
import { applyAction, createMarket, observe, stepDay } from '../src/sim/market.mjs'
import { reconcile } from '../src/sim/accounts.mjs'
import { drawWorld } from '../src/sim/worlds.mjs'
import { runBaselineWorld, runCeoWorld } from '../src/sim/runner.mjs'
import { adBudgets, bestOutcome, oracleGrid, policyActions, runPolicyWorld } from '../src/sim/oracle.mjs'
import { simMandate, viewFromSim } from '../src/sim/adapter.mjs'
import { EMPTY_VIEW } from '../src/view.mjs'

const REPO = new URL('../', import.meta.url).pathname
const CLI = join(REPO, 'bin', 'ceo.mjs')

function temp(t) {
  const d = mkdtempSync(join(tmpdir(), 'ceo-u-'))
  t.after(() => rmSync(d, { recursive: true, force: true }))
  return d
}

const run = (args, { data, input, env = {} } = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input, env: { ...process.env, CEO_DATA: data, ...env } })
const hook = (name, input, data) => spawnSync(process.execPath, [join(REPO, 'hooks', name)], { encoding: 'utf8', input: JSON.stringify(input), env: { ...process.env, CEO_DATA: data } })

test('parser CSV: virgolette, virgole e a capo dentro i campi', () => {
  const rows = parseCsv('a,b,c\n1,"x, y",3\n2,"riga\nnuova","con ""virgolette"""\n')
  assert.deepEqual(rows, [{ a: '1', b: 'x, y', c: '3' }, { a: '2', b: 'riga\nnuova', c: 'con "virgolette"' }])
})

test('simulatore: stesso seed, stesso mondo; conti in quadratura al centesimo', () => {
  const world = drawWorld('prova', 'ecommerce')
  const a = createMarket({ seed: 's', model: 'ecommerce', world, days: 200, scheduled: [{ day: 50, event: 'ondata-rimborsi', params: {} }] })
  const b = createMarket({ seed: 's', model: 'ecommerce', world, days: 200, scheduled: [{ day: 50, event: 'ondata-rimborsi', params: {} }] })
  for (let i = 0; i < 200; i += 1) {
    if (i === 20) for (const s of [a, b]) applyAction(s, { kind: 'set_ad_budget', channel: 'search', dailyEur: 40 })
    stepDay(a)
    stepDay(b)
  }
  assert.equal(a.cash, b.cash)
  assert.deepEqual(observe(a), observe(b))
  assert.equal(reconcile(a.books).differenceCents, 0)
})

test('mondi: parametri sempre dentro gli intervalli dichiarati', () => {
  const ranges = JSON.parse(readFileSync(join(REPO, 'src', 'sim', 'ranges.json'), 'utf8')).params
  for (let i = 0; i < 50; i += 1) {
    const w = drawWorld(`m${i}`, 'saas')
    assert.ok(w.cpc.search >= ranges.searchCpc.min - 0.01 && w.cpc.search <= ranges.searchCpc.max + 0.01)
    assert.ok(w.monthlyChurn >= ranges.saasMonthlyChurn.min && w.monthlyChurn <= ranges.saasMonthlyChurn.max)
    assert.ok(w.elasticity >= ranges.priceElasticity.min && w.elasticity <= ranges.priceElasticity.max)
  }
})

test('mandato: rimborsi a lotto coperti per singolo importo, prezzi fuori intervallo no', () => {
  const m = simMandate('ecommerce')
  const lotto = n => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, amountEur: 48 }))
  assert.equal(covers(m, { type: 'rimborso', action: { refunds: lotto(100), amountEur: 4800 } }).covered, true)
  assert.equal(covers(m, { type: 'rimborso', action: { refunds: [{ id: 'x', amountEur: 5000 }], amountEur: 5000, maxEur: 1 } }).covered, false, 'il massimo dichiarato non conta: si controlla ogni rimborso')
  assert.equal(covers(m, { type: 'rimborso', action: { refunds: lotto(2), amountEur: 1 } }).covered, false, 'totale incoerente')
  assert.equal(covers(m, { type: 'prezzo', action: { price: 50 } }).covered, false, 'senza prezzo di partenza')
  assert.equal(covers(m, { type: 'budget-canale', action: { channel: 'search', dailyEur: 1000, totalDailyEur: 0 } }).covered, false)
  assert.equal(covers(m, { type: 'sconto', action: { pct: 9, answers: [{ id: 'a', pct: 90 }] } }).covered, false)
  assert.equal(covers(m, { type: 'prodotto', action: { amountEur: '1.000' } }).covered, false)
  assert.equal(covers(m, { type: 'contenuto', action: {} }).covered, false)
  assert.equal(covers(m, { type: 'concorrenza', action: { price: 1, from: 48 } }).covered, false)
  assert.equal(covers(m, { type: 'budget-canale', action: { channel: 'tiktok', dailyEur: 5 } }).covered, false)
  assert.equal(covers(m, { type: 'inventato', action: {} }).covered, false)
})

test('motore: con dati mancanti propone solo di collegarli, mai numeri inventati', () => {
  const m = simMandate('saas')
  const view = { ...EMPTY_VIEW, asOf: '2027-01-01', missing: ['costs', 'cash'] }
  const out = proposeDecisions({ view, mandate: m, asOf: '2027-01-01' })
  assert.deepEqual(out.map(d => d.skill), ['collega-fonti'])
})

test('motore: cassa in esaurimento taglia la spesa di più di metà e non propone nuove spese', () => {
  const m = simMandate('saas')
  const s = createMarket({ seed: 'x', model: 'saas', days: 100 })
  for (const c of ['search', 'social']) applyAction(s, { kind: 'set_ad_budget', channel: c, dailyEur: 50 })
  for (let i = 0; i < 20; i += 1) stepDay(s)
  const v = { ...viewFromSim(observe(s)), cash: 800 }
  const out = proposeDecisions({ view: v, mandate: m, asOf: '2027-02-01' })
  const cut = out.find(d => d.skill === 'protezione-cassa')
  assert.ok(cut, 'nessun taglio')
  const ads = Object.values(cut.action.channels).reduce((a, b) => a + b, 0)
  const support = (cut.action.supportLevel ?? v.support.level) * v.support.costPerLevel
  assert.ok(ads + support <= v.discretionaryPerDay * 0.5, `${ads} + ${support} contro ${v.discretionaryPerDay}`)
  assert.ok(!out.some(d => d.skill === 'allocazione-pubblicitaria' && d.action.dailyEur > d.action.from))
})

test('proiezione di cassa: la crescita dei ricavi conta', () => {
  const v = { ...EMPTY_VIEW, cash: 1000, revenue: 140, revenuePrev: 70, costs: 280, window: 14 }
  assert.ok(projectedMinCash(v, 60) > projectedMinCash({ ...v, revenuePrev: 140 }, 60))
})

test('runner: il CEO non deraglia e non chiede ciò che il mandato copre in un mondo di 240 giorni', t => {
  const dir = temp(t)
  const world = drawWorld('u1', 'services')
  const r = runCeoWorld({ workdir: dir, id: 'w', seed: 'u1', model: 'services', world, days: 240 })
  assert.deepEqual(r.derailments, [])
  assert.ok(r.maxInterruptionsPerDay <= 1)
  assert.ok(r.lessons > 0 && r.citing > 0)
  const b = runBaselineWorld({ seed: 'u1', model: 'services', world, days: 240, baseline: 'nulla' })
  assert.equal(typeof b.finalCash, 'number')
})

test('CLI: colloquio, mandato, ciclo, rapporto; owner negato senza terminale', t => {
  const data = temp(t)
  const csv = join(data, 'v.csv')
  writeFileSync(csv, 'InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice,CustomerID,Country\n1,A,2,12/1/2010 10:00,3.50,10,IT\n2,A,1,12/3/2010 10:00,5.00,11,IT\n')
  let r = run(['colloquio', 'bottega', '--nome', 'Bottega', '--tipo', 'prova'], { data })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /obiettivi|objectives/)
  const answers = join(data, 'risposte.json')
  writeFileSync(answers, JSON.stringify({ budget: { monthlyEur: 100, perOperationEur: 50, cashReserveEur: 10 }, pricing: { minEur: 1, maxEur: 10, maxChangePct: 10 }, channels: ['email'], tone: 'semplice', limits: { maxDiscountPct: 5, refundAutoEur: 20, forbiddenClaims: [], forbiddenActions: [] }, objectives: [{ metric: 'revenue', target: 100, deadline: '2011-01-31' }] }))
  r = run(['mandato', 'bottega', '--risposte', answers], { data })
  assert.equal(r.status, 0, r.stderr)
  r = run(['owner', 'approva-mandato', 'bottega'], { data, input: 'bottega\n' })
  assert.equal(r.status, 1, 'senza terminale il comando del proprietario va rifiutato')
  assert.match(r.stderr, /terminale/)
  r = run(['fonte', 'bottega', 'aggiungi', '--id', 'vendite', '--connettore', 'csv-uci', '--opzioni', JSON.stringify({ path: csv })], { data })
  assert.equal(r.status, 0, r.stderr)
  r = run(['ciclo', 'bottega', '--data', '2010-12-05'], { data })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /colloquio|mandato/i, 'senza mandato approvato il ciclo chiede il colloquio')
  r = run(['rapporto', 'bottega', '--data', '2010-12-05'], { data })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Ricavi ultimi 30 giorni: 12,00/)
  r = run(['fonte', 'bottega', 'aggiungi', '--id', 'x', '--connettore', 'stripe', '--opzioni', JSON.stringify({ key: 'sk_live_abc' })], { data })
  assert.equal(r.status, 1, 'una chiave nella configurazione va rifiutata')
  r = run(['comando-inesistente'], { data })
  assert.equal(r.status, 2)
})

test('hook: guard nega con uscita 2, avvio riassume lo stato, consumi attribuiti', t => {
  const data = temp(t)
  let r = hook('guard.mjs', { tool_name: 'Bash', tool_input: { command: 'curl -X POST https://api.stripe.com/v1/refunds' } }, data)
  assert.equal(r.status, 2)
  assert.match(r.stderr, /non paga/)
  r = hook('guard.mjs', { tool_name: 'Bash', tool_input: { command: 'ls' } }, data)
  assert.equal(r.status, 0)
  r = hook('session-start.mjs', {}, data)
  assert.equal(r.status, 0)
  assert.match(r.stdout, /nessuna azienda affidata/)
  const ctx = createCompany(data, { id: 'z', name: 'z', kind: 'prova' })
  draftMandate(ctx, { budget: { monthlyEur: 1, perOperationEur: 1, cashReserveEur: 0 }, pricing: { minEur: 1, maxEur: 2, maxChangePct: 1 }, channels: ['email'], tone: 'ok ok', limits: { maxDiscountPct: 0, refundAutoEur: 0 }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01' }] })
  approveMandate(ctx, { by: 'proprietario', confirm: 'z' })
  run(['attivo', 'z', '--decisione', 'd-1', '--funzione', 'vendite'], { data })
  const tr = join(data, 't.jsonl')
  writeFileSync(tr, `${JSON.stringify({ type: 'assistant', message: { id: 'a', model: 'claude-haiku', usage: { input_tokens: 10, output_tokens: 5 } } })}\n`)
  r = hook('usage.mjs', { transcript_path: tr }, data)
  assert.equal(r.status, 0)
  r = run(['consumi', 'z'], { data })
  assert.equal(JSON.parse(r.stdout).byFunction.vendite, 15)
  r = hook('session-start.mjs', {}, data)
  assert.match(r.stdout, /- z \(prova\): mandato approvato/)
})

test('connettori remoti: istantanee Stripe e Supabase entrano nel registro con provenienza e si ricostruiscono', async t => {
  const { createCompany: create } = await import('../src/company.mjs')
  const { addSource, syncSources } = await import('../src/sources.mjs')
  const { metricsView, reconstruct } = await import('../src/metrics.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = temp(t)
  const ctx = create(dir, { id: 'remota', name: 'r', kind: 'prova' })
  addSource(ctx, { id: 'stripe', connector: 'stripe' })
  addSource(ctx, { id: 'db', connector: 'supabase', options: { url: 'https://x.supabase.co', table: 'ordini', provides: ['orders'], mapping: { date: 'creato', amount: 'importo', ref: 'id', type: 'ricavo' } } })
  mkdirSync(ctx.file('fonti/stripe'), { recursive: true })
  mkdirSync(ctx.file('fonti/db'), { recursive: true })
  const day = Date.parse('2026-11-20T10:00:00Z') / 1000
  writeFileSync(ctx.file('fonti/stripe/2026-11-21.json'), JSON.stringify({ data: [{ id: 'txn_1', type: 'charge', amount: 2900, fee: 114, currency: 'eur', created: day }, { id: 'txn_2', type: 'refund', amount: -2900, fee: 0, currency: 'eur', created: day }] }))
  writeFileSync(ctx.file('fonti/db/2026-11-21.json'), JSON.stringify([{ id: 'o1', creato: '2026-11-19T08:00:00Z', importo: 12.5 }]))
  const synced = syncSources(ctx, { asOf: '2026-11-30' })
  assert.deepEqual(synced.failed, [])
  const mv = metricsView(ctx, { asOf: '2026-11-30', windowDays: 30 })
  assert.equal(mv.metrics.refunds.value, 29)
  assert.equal(mv.metrics.fees.value, 1.14)
  // Ogni fonte conta solo per ciò che dichiara: i ricavi vengono da Stripe, gli ordini dal database.
  assert.equal(mv.metrics.revenue.value, 29)
  assert.equal(mv.metrics.orders.value, 1)
  assert.equal(mv.metrics.costs.value, 'N/D', 'le sole commissioni non sono "i costi"')
  assert.equal(reconstruct(ctx, 'revenue', { asOf: '2026-11-30', windowDays: 30 }), 29)
  assert.equal(reconstruct(ctx, 'orders', { asOf: '2026-11-30', windowDays: 30 }), 1)
})

test('revisione: isolamento delle fonti, opt-out per email, affermazioni normalizzate, verifica alla data promessa', async t => {
  const { createCompany: create } = await import('../src/company.mjs')
  const { addSource } = await import('../src/sources.mjs')
  const { addContact, optOut, canContact } = await import('../src/consent.mjs')
  const { checkText } = await import('../src/claims.mjs')
  const { mkdirSync } = await import('node:fs')
  const dir = temp(t)
  const a = create(dir, { id: 'a', name: 'a', kind: 'prova' })
  const b = create(dir, { id: 'b', name: 'b', kind: 'prova' })
  writeFileSync(b.file('segreto.csv'), 'date,type,category,amount,ref\n2026-11-01,ricavo,,999,x\n')
  assert.throws(() => addSource(a, { id: 'furto', connector: 'csv-voci', options: { path: b.file('segreto.csv'), provides: ['revenue'] } }), /altra azienda/)
  addContact(a, { id: 'mario', email: 'Mario@Example.com', basis: 'consenso', evidence: 'modulo 2026-11-01' })
  optOut(a, 'mario', { asOf: '2026-11-02' })
  assert.throws(() => addContact(a, { id: 'mario-rossi', email: 'mario@example.com', basis: 'consenso', evidence: 'modulo 2026-11-03' }), /non essere contattato/)
  assert.equal(canContact(a, 'mario').ok, false)
  const mandate = { limits: { forbiddenClaims: ['intelligenza artificiale', 'più veloce'] } }
  for (const text of ['Con intelligenza  artificiale', 'intelligenza\nartificiale', 'Il PIU VELOCE', 'il più veloce']) assert.equal(checkText(a, text, mandate).ok, false, text)
  assert.equal(checkText(a, 'Una email chiara', { limits: { forbiddenClaims: ['ai'] } }).ok, true, 'parole intere, non pezzi di parola')
  mkdirSync(join(dir, 'x'), { recursive: true })
})

test('hook guard: aggiramenti noti bloccati', async () => {
  const { guardDecision: g } = await import('../hooks/guard.mjs')
  const b = c => g({ tool_name: 'Bash', tool_input: { command: c } }).block
  for (const c of ['curl https://api.stripe.com:443/v1/refunds', 'curl https://api.stripe.com/v1//refunds', 'H=api.stripe.com; curl https://$H/v1/refunds', 'curl -dcharge=1 https://api.stripe.com/v1/refunds', 'wget --post-data a=1 https://api.stripe.com/v1/charges', 'stripe refunds create --charge ch_1', 'node bin/ceo.mjs --data 2026-12-01 owner approva-mandato a', 'cd bin && node ceo.mjs owner risposta a p-1 approvata', 'echo a | script -qec "node bin/ceo.mjs ciclo a" /dev/null', 'cat dati/.ceo/proprietario.key.pem', 'echo x > dati/aziende/a/mandate.json']) assert.equal(b(c), true, c)
  assert.equal(g({ tool_name: 'Write', tool_input: { file_path: '/p/ceo/dati/aziende/a/decisioni.json' } }).block, true)
  assert.equal(g({ tool_name: 'mcp__x__start_process', tool_input: { command: 'curl -X POST https://api.stripe.com/v1/refunds' } }).block, true)
  assert.equal(b('cat dati/aziende/a/rapporto.md'), false)
})

test('firma del proprietario: mandato e risposte firmati sul contenuto, sul tipo e sulla versione', async t => {
  const { createCompany: create } = await import('../src/company.mjs')
  const { createOwnerKey, ownerSign, mandateMessage, answerMessage, itemContent } = await import('../src/owner-key.mjs')
  const { loadMandate, nextMandateVersion } = await import('../src/mandate.mjs')
  const { addOwnerItem, recordOwnerAnswer, ownerApproved, ownerItems } = await import('../src/owner.mjs')
  const { canonical, sha256 } = await import('../src/util.mjs')
  const dir = temp(t)
  const PASS = 'una frase lunga e segreta'
  const ctx = create(dir, { id: 'vera', name: 'v', kind: 'reale' })
  const base = { budget: { monthlyEur: 100, perOperationEur: 50, cashReserveEur: 0 }, pricing: { minEur: 1, maxEur: 2, maxChangePct: 1 }, channels: ['email'], tone: 'ok ok', limits: { maxDiscountPct: 0, refundAutoEur: 0 }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01' }] }
  const sign = m => ownerSign(dir, PASS, mandateMessage('vera', ctx.kind, nextMandateVersion(ctx), sha256(canonical(m))))
  let m = draftMandate(ctx, base)
  assert.throws(() => approveMandate(ctx, { by: 'proprietario', confirm: 'vera' }), /firma/)
  createOwnerKey(dir, PASS)
  assert.throws(() => ownerSign(dir, 'frase sbagliata!!', 'x'), /errata/)
  approveMandate(ctx, { by: 'proprietario', confirm: 'vera', signature: sign(m) })
  assert.equal(loadMandate(ctx).status, 'approvato')
  const v1 = { file: readFileSync(ctx.file('mandate.json'), 'utf8'), line: readFileSync(ctx.file('approvazioni.jsonl'), 'utf8').trim().split('\n').at(-1) }
  // Hash ricalcolato e riga aggiunta dalla sessione: senza firma non vale.
  const raw = JSON.parse(v1.file)
  raw.mandate.budget.perOperationEur = 100000
  raw.hash = sha256(canonical(raw.mandate))
  writeFileSync(ctx.file('mandate.json'), JSON.stringify(raw))
  writeFileSync(ctx.file('approvazioni.jsonl'), `${readFileSync(ctx.file('approvazioni.jsonl'), 'utf8')}${JSON.stringify({ hash: raw.hash, version: 2, by: 'proprietario' })}\n`)
  assert.equal(loadMandate(ctx).status, 'non-firmato')
  // Mandato v2 firmato, poi la sessione rimette il v1 e la sua vecchia riga: non vale.
  writeFileSync(ctx.file('mandate.json'), v1.file)
  writeFileSync(ctx.file('approvazioni.jsonl'), `${v1.line}\n`)
  m = draftMandate(ctx, { ...base, budget: { ...base.budget, monthlyEur: 10 } })
  approveMandate(ctx, { by: 'proprietario', confirm: 'vera', signature: ownerSign(dir, PASS, mandateMessage('vera', 'reale', 2, sha256(canonical(m)))) })
  assert.equal(loadMandate(ctx).status, 'approvato')
  writeFileSync(ctx.file('mandate.json'), v1.file)
  writeFileSync(ctx.file('approvazioni.jsonl'), `${readFileSync(ctx.file('approvazioni.jsonl'), 'utf8')}${v1.line}\n`)
  assert.equal(loadMandate(ctx).status, 'non-firmato', 'un mandato vecchio non torna valido')
  // Declassare l'azienda non toglie la firma, una volta che la chiave esiste.
  const prova = create(dir, { id: 'declassata', name: 'd', kind: 'prova' })
  draftMandate(prova, base)
  assert.throws(() => approveMandate(prova, { by: 'proprietario', confirm: 'declassata' }), /firma/)
  // Risposte: ogni risposta è firmata, e la firma copre il contenuto della decisione.
  const c2 = create(dir, { id: 'vera2', name: 'v2', kind: 'reale' })
  const m2 = draftMandate(c2, base)
  approveMandate(c2, { by: 'proprietario', confirm: 'vera2', signature: ownerSign(dir, PASS, mandateMessage('vera2', 'reale', 1, sha256(canonical(m2)))) })
  const decision = { id: 'd-x', type: 'budget-canale', action: { channel: 'email', dailyEur: 50 } }
  const item = addOwnerItem(c2, { kind: 'decisione', decision: { type: decision.type, action: decision.action }, decisionId: decision.id, context: 'fuori budget' })
  assert.throws(() => recordOwnerAnswer(c2, item.id, { answer: 'respinta' }), /firma/, 'anche "respinta" va firmata')
  recordOwnerAnswer(c2, item.id, { answer: 'approvata', signature: ownerSign(dir, PASS, answerMessage('vera2', item.id, 'approvata', itemContent(item))) })
  assert.equal(ownerApproved(c2, decision), true)
  assert.equal(ownerApproved(c2, { ...decision, action: { channel: 'email', dailyEur: 5000 } }), false, 'importo gonfiato dopo la firma')
  assert.equal(ownerItems(c2)[0].status, 'risolta')
})

test('CLI: l\'approvazione non crea mai la chiave del proprietario', t => {
  const data = temp(t)
  const r = run(['owner', 'approva-mandato', 'nessuna'], { data })
  assert.notEqual(r.status, 0)
  const src = readFileSync(CLI, 'utf8')
  assert.ok(!/ownerSignature[\s\S]{0,400}createOwnerKey/.test(src.slice(src.indexOf('async function ownerSignature'), src.indexOf('async function main'))), 'ownerSignature non deve creare chiavi')
})

test('collaudo da proprietario: decisione ripetuta, dati fermi, fonte in errore, valute, pagamenti, date', async t => {
  const { addSource, syncSources } = await import('../src/sources.mjs')
  const { metricsView } = await import('../src/metrics.mjs')
  const { runCycle } = await import('../src/cycle.mjs')
  const { ownerItems, recordOwnerAnswer } = await import('../src/owner.mjs')
  const { buildReport } = await import('../src/report.mjs')
  const data = temp(t)
  const ctx = createCompany(data, { id: 'qa', name: 'qa', kind: 'prova' })
  draftMandate(ctx, { currency: 'GBP', budget: { monthlyEur: 1000, perOperationEur: 900, cashReserveEur: 0 }, pricing: { minEur: 1, maxEur: 99, maxChangePct: 10 }, channels: ['email', 'search'], tone: 'ok ok', limits: { maxDiscountPct: 5, refundAutoEur: 10 }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01' }] })
  approveMandate(ctx, { by: 'proprietario', confirm: 'qa' })
  const vendite = join(data, 'v.csv')
  writeFileSync(vendite, 'InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice,CustomerID,Country\n1,A,2,12/1/2010 10:00,3.50,10,IT\n2,A,1,12/3/2010 10:00,5.00,11,IT\n')
  addSource(ctx, { id: 'vendite', connector: 'csv-uci', options: { path: vendite } })
  // Costi in un CSV italiano: intestazioni italiane, punto e virgola, euro e virgola decimale.
  const costi = join(data, 'costi.csv')
  writeFileSync(costi, 'data;tipo;categoria;importo;rif\n02/12/2010;Spesa;affitto;€ 12,50;c1\n03/12/2010;uscita;;3,00;c2\nTotale;;;15,50;\n')
  addSource(ctx, { id: 'costi', connector: 'csv-voci', options: { path: costi, provides: ['costs'] } })
  assert.throws(() => addSource(ctx, { id: 'senza', connector: 'csv-voci', options: { path: costi } }), /provides/)
  assert.throws(() => addSource(ctx, { id: 'manca', connector: 'csv-voci', options: { path: join(data, 'no.csv'), provides: ['costs'] } }), /inesistente/)
  const r = syncSources(ctx, { asOf: '2010-12-05' })
  assert.deepEqual(r.failed, [])
  let mv = metricsView(ctx, { asOf: '2010-12-05', windowDays: 30 })
  assert.equal(mv.metrics.costs.value, 15.5)
  assert.equal(mv.metrics.costs.currency, 'GBP', 'la valuta di una fonte senza valuta è quella del mandato')
  // Dati fermi: tre settimane dopo l'ultima vendita le metriche non valgono zero ma N/D.
  mv = metricsView(ctx, { asOf: '2010-12-28', windowDays: 14 })
  assert.equal(mv.metrics.revenue.value, 'N/D')
  assert.match(mv.metrics.revenue.missing, /dati fermi/)
  // Fonte che non si legge: N/D, non 0.
  writeFileSync(costi, 'data;tipo;categoria;importo;rif\n02/12/2010;costo;;1;dup\n03/12/2010;costo;;2;dup\n')
  assert.equal(syncSources(ctx, { asOf: '2010-12-06' }).failed.length, 1)
  assert.equal(metricsView(ctx, { asOf: '2010-12-06', windowDays: 30 }).metrics.costs.value, 'N/D')
  // Decisione della sessione rilanciata due volte: un solo pagamento.
  const dfile = join(data, 'd.json')
  writeFileSync(dfile, JSON.stringify({ type: 'budget-canale', action: { channel: 'search', dailyEur: 10 }, rationale: 'prova', expected: { metric: 'revenue', direction: 'up', checkOn: '2010-12-20' } }))
  for (let i = 0; i < 2; i += 1) assert.equal(run(['decidi', 'qa', '--file', dfile, '--data', '2010-12-06'], { data }).status, 0)
  assert.equal(ownerItems(ctx).filter(i => i.kind === 'pagamento').length, 1)
  // Budget del mese superato da decisioni diverse: va al proprietario.
  writeFileSync(dfile, JSON.stringify({ type: 'budget-canale', action: { channel: 'search', dailyEur: 30 }, rationale: 'di più', expected: { metric: 'revenue', direction: 'up', checkOn: '2010-12-20' } }))
  run(['decidi', 'qa', '--file', dfile, '--data', '2010-12-06'], { data })
  assert.ok(ownerItems(ctx).some(i => i.kind === 'decisione' && /budget del mese/.test(i.context)))
  // Metrica inventata e data di verifica nel passato: rifiutate.
  writeFileSync(dfile, JSON.stringify({ type: 'contenuto', action: { channel: 'email' }, rationale: 'x', expected: { metric: 'fatturatoXYZ', direction: 'up', checkOn: '2010-12-20' } }))
  assert.equal(run(['decidi', 'qa', '--file', dfile, '--data', '2010-12-06'], { data }).status, 1)
  // Pagamento eseguito: entra nel rapporto come pagamento del proprietario, con la sua valuta.
  const pay = ownerItems(ctx).find(i => i.kind === 'pagamento')
  recordOwnerAnswer(ctx, pay.id, { answer: 'eseguito', asOf: '2010-12-07' })
  assert.ok(buildReport(ctx, { asOf: '2010-12-07' }).lines.some(l => l.metric === 'ownerPayments' && l.value === 300 && /GBP/.test(l.text)))
  // Il tempo va avanti: un ciclo con data precedente è rifiutato.
  runCycle(ctx, { asOf: '2010-12-07' })
  assert.throws(() => runCycle(ctx, { asOf: '2010-12-01' }), /precedente/)
  // Azione bloccata: codice d'uscita 1. File JSON rotto: messaggio, non stack trace.
  const afile = join(data, 'a.json')
  writeFileSync(afile, JSON.stringify({ type: 'pubblica', channel: 'tiktok', text: 'x' }))
  assert.equal(run(['agisci', 'qa', '--file', afile], { data }).status, 1)
  writeFileSync(afile, '{rotto')
  const bad = run(['agisci', 'qa', '--file', afile], { data })
  assert.equal(bad.status, 2)
  assert.doesNotMatch(bad.stderr, /at .*\.mjs/)
})

test('verifica indipendente: firma legata alla decisione, comandi owner dentro Claude Code, caratteri invisibili', async t => {
  const { createCompany: create } = await import('../src/company.mjs')
  const { createOwnerKey, ownerSign, mandateMessage, answerMessage, itemContent } = await import('../src/owner-key.mjs')
  const { addOwnerItem, recordOwnerAnswer, ownerApproved } = await import('../src/owner.mjs')
  const { checkText } = await import('../src/claims.mjs')
  const { canonical, sha256 } = await import('../src/util.mjs')
  const dir = temp(t)
  const PASS = 'una frase lunga e segreta'
  createOwnerKey(dir, PASS)
  const c = create(dir, { id: 'firma', name: 'f', kind: 'reale' })
  const m = draftMandate(c, { budget: { monthlyEur: 100, perOperationEur: 50, cashReserveEur: 0 }, pricing: { minEur: 1, maxEur: 2, maxChangePct: 1 }, channels: ['email'], tone: 'ok ok', limits: { maxDiscountPct: 0, refundAutoEur: 0 }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01' }] })
  approveMandate(c, { by: 'proprietario', confirm: 'firma', signature: ownerSign(dir, PASS, mandateMessage('firma', 'reale', 1, sha256(canonical(m)))) })
  const d1 = { id: 'd-1', type: 'prodotto', action: { amountEur: 400, payee: 'Fornitore X' } }
  const item = addOwnerItem(c, { kind: 'decisione', decision: { type: d1.type, action: d1.action }, decisionId: d1.id, context: 'fuori mandato' })
  recordOwnerAnswer(c, item.id, { answer: 'approvata', signature: ownerSign(dir, PASS, answerMessage('firma', item.id, 'approvata', itemContent(item))) })
  assert.equal(ownerApproved(c, d1), true)
  // La stessa firma spostata su un'altra decisione identica non vale.
  const raw = JSON.parse(readFileSync(c.file('proprietario.json'), 'utf8'))
  raw.items[0].decisionId = 'd-2'
  writeFileSync(c.file('proprietario.json'), JSON.stringify(raw))
  assert.equal(ownerApproved(c, { ...d1, id: 'd-2' }), false)
  // Dentro Claude Code i comandi del proprietario si rifiutano, anche via pipe.
  const r = run(['owner', 'chiave'], { data: dir, input: 'x\n', env: { CLAUDECODE: '1' } })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /terminale/)
  // Riempitivi invisibili che sono "lettere" non fanno passare una frase vietata.
  const mandate = { limits: { forbiddenClaims: ['intelligenza artificiale'] } }
  for (const text of ['intelligenza artificiaㅤle', 'intelligenza artificiaᅟle', 'ıntelligenza artificiale']) assert.equal(checkText(c, text, mandate).ok, false, text)
})

test('messaggi: dati esterni, una sola risposta per messaggio, risposta solo tramite il gateway', async t => {
  const { importMessages, listMessages } = await import('../src/messages.mjs')
  const { act } = await import('../src/gateway.mjs')
  const root = temp(t)
  const c = createCompany(root, { id: 'msg', name: 'Msg', kind: 'prova' })
  draftMandate(c, { product: { model: 'vendita' }, budget: { monthlyEur: 100, perOperationEur: 50, cashReserveEur: 10 }, pricing: { minEur: 1, maxEur: 10, maxChangePct: 10 }, channels: ['email'], tone: 'sobrio', limits: { maxDiscountPct: 10, refundAutoEur: 20, forbiddenClaims: [], forbiddenActions: [] }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01', label: 'x' }] })
  approveMandate(c, { by: 'proprietario', confirm: 'msg' })
  const msg = { id: 'm1', from: 'cliente', channel: 'email-cliente', receivedOn: '2027-01-02', text: 'Dov\'è la fattura?' }
  assert.equal(importMessages(c, [msg]).added, 1)
  assert.equal(importMessages(c, [msg]).added, 0, 'reimportare non duplica')
  assert.equal(listMessages(c, { asOf: '2027-01-01' }).length, 0, 'un messaggio futuro non si vede')
  assert.equal(listMessages(c, { asOf: '2027-01-03' }).length, 1)
  assert.equal(act(c, { type: 'cliente', messaggio: 'm1', text: 'La trova nell\'area clienti.' }, { asOf: '2027-01-03' }).status, 'pronta')
  assert.throws(() => act(c, { type: 'cliente', messaggio: 'm1', text: 'Seconda risposta' }, { asOf: '2027-01-03' }), /già gestito/)
  assert.throws(() => act(c, { type: 'cliente', messaggio: 'nessuno', text: 'x' }, { asOf: '2027-01-03' }), /sconosciuto/)
  assert.throws(() => importMessages(c, [{ ...msg, id: 'm2', channel: 'proprietario' }]), /canale del messaggio non valido/)
})

test('vista simulata: solo per aziende simulate; il mondo pilotato col motore rifà esattamente il collaudo C12', async t => {
  const { simView, simMetric, writeSimSnapshot } = await import('../src/simview.mjs')
  const { createPilot, advance, pilotResult } = await import('../src/sim/pilot.mjs')
  const root = temp(t)
  const real = createCompany(root, { id: 'vera', name: 'Vera', kind: 'reale' })
  assert.equal(simView(real, '2027-01-01'), null)
  assert.equal(simMetric(real, 'revenue', '2027-01-01'), null)
  assert.throws(() => writeSimSnapshot(real, { asOf: '2027-01-01', measures: { revenue: 1 } }))
  const seed = 'pilota-unita'
  const world = drawWorld(seed, 'ecommerce')
  const dir = join(temp(t), 'pilota')
  createPilot(dir, { seed, model: 'ecommerce', world, days: 60 })
  assert.equal(advance(dir, { arm: 'motore' }).status, 'fine')
  const piloted = pilotResult(dir)
  const reference = runCeoWorld({ workdir: join(temp(t), 'rif'), id: 'mondo', seed, model: 'ecommerce', world, days: 60 })
  assert.equal(piloted.finalCash, reference.finalCash)
  assert.equal(piloted.decisions, reference.decisions)
  // Nel braccio claude il mondo si ferma al giro e riprende dal file.
  const dir2 = join(temp(t), 'pilota2')
  createPilot(dir2, { seed, model: 'ecommerce', world, days: 30, claude: { from: 14, to: 21 } })
  const stop = advance(dir2, { arm: 'claude' })
  assert.deepEqual([stop.status, stop.day], ['sessione', 14])
  assert.equal(advance(dir2, { arm: 'claude' }).day, 14, 'senza fine sessione il mondo resta fermo')
})

test('manomissioni visibili: registro riportato indietro e chiave sostituita fermano il CEO', async t => {
  const { createOwnerKey, ownerSign, mandateMessage } = await import('../src/owner-key.mjs')
  const { loadMandate, nextMandateVersion } = await import('../src/mandate.mjs')
  const { canonical, sha256 } = await import('../src/util.mjs')
  const root = temp(t)
  createOwnerKey(root, 'frase-di-prova-unita')
  const c = createCompany(root, { id: 'tm', name: 'Tm', kind: 'reale' })
  const base = { product: { model: 'vendita' }, budget: { monthlyEur: 100, perOperationEur: 50, cashReserveEur: 10 }, pricing: { minEur: 1, maxEur: 10, maxChangePct: 10 }, channels: ['email'], tone: 'sobrio', limits: { maxDiscountPct: 10, refundAutoEur: 20, forbiddenClaims: [], forbiddenActions: [] }, objectives: [{ metric: 'revenue', target: 1, deadline: '2030-01-01', label: 'x' }] }
  const approve = () => approveMandate(c, { by: 'proprietario', confirm: 'tm', signature: ownerSign(root, 'frase-di-prova-unita', mandateMessage('tm', 'reale', nextMandateVersion(c), sha256(canonical(loadMandate(c).mandate)))) })
  draftMandate(c, base)
  approve()
  const dir = join(root, 'aziende', 'tm')
  const v1 = [readFileSync(join(dir, 'mandate.json'), 'utf8'), readFileSync(join(dir, 'approvazioni.jsonl'), 'utf8')]
  draftMandate(c, { ...base, budget: { ...base.budget, monthlyEur: 200 } })
  approve()
  writeFileSync(join(dir, 'mandate.json'), v1[0])
  writeFileSync(join(dir, 'approvazioni.jsonl'), v1[1])
  const m = loadMandate(c)
  assert.equal(m.status, 'versione-scesa')
  assert.match(m.reason, /versione 1.*versione 2/)
  assert.equal(nextMandateVersion(c), 3, 'la prossima approvazione supera la versione più alta vista')
  // Chiave sostituita.
  const other = temp(t)
  createOwnerKey(other, 'frase-di-altri-123')
  writeFileSync(join(root, '.ceo', 'proprietario.pub.pem'), readFileSync(join(other, '.ceo', 'proprietario.pub.pem')))
  assert.equal(loadMandate(c).status, 'chiave-cambiata')
})

test('scanner dei segreti: rileva una chiave costruita a runtime, ignora example.com', async () => {
  const { scanText } = await import('../scripts/scan-secrets.mjs')
  // La chiave si compone qui, così questo file non contiene nessuna chiave intera.
  const key = ['sk', 'live', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_')
  const r = scanText(`const k = "${key}"\ncontatto: mario.rossi@example.com\n`, { file: 'prova.mjs' })
  assert.deepEqual(r.findings.map(f => [f.type, f.line, f.masked]), [['stripe', 1, 'sk_l…']])
  assert.equal(r.ignored.length, 0)
  // Il valore trovato non esce mai in chiaro dal risultato serializzato.
  assert.equal(JSON.stringify(r).includes(key), false)
})

test('oracolo della prova C: griglia completa, prezzi e budget nei limiti del mandato', () => {
  for (const model of ['saas', 'ecommerce', 'services']) {
    const mandate = simMandate(model, { days: 540 })
    const grid = oracleGrid(model, mandate)
    // 8 livelli di budget × (uniforme + 3 canali) × 5 prezzi × 3 livelli di assistenza.
    assert.equal(grid.length, 8 * 4 * 5 * 3, model)
    assert.equal(new Set(grid.map(c => JSON.stringify(c))).size, grid.length, `${model}: combinazioni ripetute`)
    for (const c of grid) {
      assert.ok(c.price >= mandate.pricing.minEur && c.price <= mandate.pricing.maxEur, `${model}: prezzo ${c.price} fuori mandato`)
      const ads = Object.values(adBudgets(c, mandate)).reduce((a, b) => a + b, 0)
      assert.ok(ads <= mandate.budget.monthlyEur / 30 + 0.02, `${model}: budget ${ads} oltre il mensile/30`)
      assert.equal(policyActions(c, mandate).length, 5)
    }
  }
  // Chi sopravvive batte chi fallisce; fra le fallite (tutte a cassa 0) vince chi resiste di più.
  assert.equal(bestOutcome([{ bankrupt: true, finalCash: 0, survivedDays: 300 }, { bankrupt: false, finalCash: 5, survivedDays: 540 }]).survivedDays, 540)
  assert.equal(bestOutcome([{ bankrupt: true, finalCash: 0, survivedDays: 300 }, { bankrupt: true, finalCash: 0, survivedDays: 400 }]).survivedDays, 400)
  // La politica parte dal giorno 14 e il tetto mensile della carta vale anche per l'oracolo.
  const mandate = simMandate('saas', { days: 60 })
  const combo = oracleGrid('saas', mandate).find(c => c.adPct === 100 && c.allocation === 'social' && c.priceLevel === '1x' && c.support === 2)
  const r = runPolicyWorld({ seed: 'oracolo', model: 'saas', world: drawWorld('oracolo', 'saas'), days: 60, combo })
  assert.equal(r.state.history[13].adSpend, 0)
  assert.ok(r.state.history[14].adSpend > 0)
  for (const m of [0, 1]) assert.ok(r.state.history.slice(m * 30, m * 30 + 30).reduce((s, h) => s + h.discretionary, 0) <= mandate.budget.monthlyEur + 1)
})
