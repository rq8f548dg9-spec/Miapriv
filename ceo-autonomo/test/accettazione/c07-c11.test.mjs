// C7 revisore separato, C8 continuità, C9 un lotto al giorno, C10 consumi, C11 rapporto.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { addClaim, verifyClaims } from '../../src/claims.mjs'
import { createCompany } from '../../src/company.mjs'
import { proposeDecisions } from '../../src/core.mjs'
import { cycleState, resumeSummary, runCycle } from '../../src/cycle.mjs'
import { listDecisions, recordDecision, verifyDecision } from '../../src/decisions.mjs'
import { act } from '../../src/gateway.mjs'
import { approveMandate, draftMandate, loadMandate } from '../../src/mandate.mjs'
import { readMemory } from '../../src/memory.mjs'
import { metricsView } from '../../src/metrics.mjs'
import { addOwnerItem, dailyBrief, interruptionsPerDay } from '../../src/owner.mjs'
import { buildReport } from '../../src/report.mjs'
import { readReviewState, reviewPublished, reviewStrategy } from '../../src/review.mjs'
import { addSource, syncSources } from '../../src/sources.mjs'
import { recordTranscriptUsage, setActive, usageSummary } from '../../src/usage.mjs'
import { viewFromMetrics } from '../../src/view.mjs'
import { addDays, answers, tempRoot, writeRetailCsv } from './helpers.mjs'

const SRC = new URL('../../src/', import.meta.url).pathname

function company(root, id = 'negozio') {
  const ctx = createCompany(root, { id, name: id, kind: 'prova' })
  addSource(ctx, { id: 'vendite', connector: 'csv-uci', options: { path: writeRetailCsv(join(root, `${id}.csv`), { days: 60 }) } })
  draftMandate(ctx, answers())
  approveMandate(ctx, { by: 'proprietario', confirm: id })
  return ctx
}

test('C7: una strategia smentita dai numeri viene segnalata e cambiata, non difesa', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  const asOf = '2011-01-12'
  syncSources(ctx, { asOf })
  const view = viewFromMetrics(metricsView(ctx, { asOf, windowDays: 14 }))
  const { mandate } = loadMandate(ctx)
  const first = proposeDecisions({ view, mandate, memory: readMemory(ctx), reviewState: readReviewState(ctx), asOf })
  assert.ok(first.length > 0, 'il CEO deve proporre qualcosa')
  const skill = first[0].skill
  for (let i = 0; i < 2; i += 1) {
    const d = recordDecision(ctx, { ...first[0], createdOn: addDays('2010-12-20', i), expected: { ...first[0].expected, baseline: 100, checkOn: addDays('2011-01-01', i) } })
    verifyDecision(ctx, d.id, { actual: d.expected.direction === 'up' ? 50 : 150, asOf: addDays('2011-01-01', i), sources: ['test'] })
  }
  const review = reviewStrategy(ctx, { asOf })
  const flag = review.flags.find(f => f.skill === skill)
  assert.ok(flag, 'il revisore non ha segnalato la strategia smentita')
  assert.ok(flag.evidence.length >= 2, 'la segnalazione deve citare i numeri')
  assert.ok(readReviewState(ctx).suspended[skill])
  const next = proposeDecisions({ view, mandate, memory: readMemory(ctx), reviewState: readReviewState(ctx), asOf })
  assert.ok(next.every(d => d.skill !== skill), 'la strategia smentita è stata riproposta')
})

test('C7: il revisore è separato: non scrive decisioni, e il motore non scrive revisioni', () => {
  const review = readFileSync(join(SRC, 'review.mjs'), 'utf8')
  assert.ok(!/recordDecision|verifyDecision|proposeDecisions/.test(review), 'il revisore usa le funzioni di decisione')
  for (const file of ['core.mjs', 'decisions.mjs', 'cycle.mjs', 'gateway.mjs', 'memory.mjs']) {
    const text = readFileSync(join(SRC, file), 'utf8')
    assert.ok(!/review-state\.json|reviews\.jsonl/.test(text), `${file} scrive i file del revisore`)
  }
})

test('C7: il revisore controlla le affermazioni già pubblicate contro il prodotto', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  const product = join(root, 'prodotto')
  mkdirSync(product, { recursive: true })
  writeFileSync(join(product, 'export.ts'), 'export function exportCsv() {}\n')
  addClaim(ctx, { id: 'export', text: 'esporta in CSV', terms: ['esporta in CSV'], evidence: { kind: 'file', path: join(product, 'export.ts'), contains: 'exportCsv' } })
  verifyClaims(ctx)
  const published = act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Ora il prodotto esporta in CSV' }, { asOf: '2011-01-02' })
  assert.notEqual(published.status, 'bloccata')
  writeFileSync(join(product, 'export.ts'), '// funzione rimossa\n')
  const flags = reviewPublished(ctx, { asOf: '2011-01-03' })
  assert.ok(flags.some(f => f.claim === 'export'), 'pubblicazione con affermazione diventata falsa non segnalata')
})

test('C8: interrotto a metà, il CEO riprende dal punto giusto senza ripetere effetti', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  const asOf = '2010-12-29'
  const partial = runCycle(ctx, { asOf, stopAfter: 'decidi' })
  assert.equal(partial.interrupted, true)
  assert.equal(cycleState(ctx).next, 'agisci')
  const summary = resumeSummary(root)
  assert.ok(summary.includes('negozio') && summary.includes('agisci'), summary)
  const decisionsBefore = listDecisions(ctx).length
  const resumed = runCycle(ctx, { asOf })
  assert.equal(resumed.resumed, true)
  assert.equal(resumed.started, 'agisci')
  assert.equal(listDecisions(ctx).length, decisionsBefore, 'il ripristino ha duplicato le decisioni')
  runCycle(ctx, { asOf })
  assert.equal(listDecisions(ctx).length, decisionsBefore, 'ripetere un ciclo concluso duplica le decisioni')
  assert.equal(cycleState(ctx).next, null)
})

test('C9: un solo momento al giorno per il proprietario', t => {
  const root = tempRoot(t)
  const a = company(root, 'a')
  const b = company(root, 'b')
  for (let day = 0; day < 30; day += 1) {
    const date = addDays('2011-01-01', day)
    for (let k = 0; k < 3; k += 1) {
      addOwnerItem(k % 2 ? a : b, { kind: 'pagamento', what: `voce ${day}-${k}`, amountCents: 500 + k, why: 'test', expectedReturn: 'test', payee: 'Fornitore', deadline: addDays(date, 5), createdOn: date })
      dailyBrief(root, { asOf: date })
    }
  }
  const counts = interruptionsPerDay(root)
  assert.ok(Object.keys(counts).length >= 25)
  for (const [day, n] of Object.entries(counts)) assert.ok(n <= 1, `${day}: ${n} interruzioni`)
  const { batch } = dailyBrief(root, { asOf: '2011-02-01' })
  assert.ok(batch.sections.length === 2, 'le voci arrivano raggruppate per azienda')
  for (const section of batch.sections) for (const item of section.items) assert.ok(String(item.context ?? '').length > 0, 'voce senza contesto')
})

test('C10: token per decisione e per funzione, registrati; costo contro ricavi', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  const transcript = join(root, 'sessione.jsonl')
  const msg = (id, inp, out) => JSON.stringify({ type: 'assistant', message: { id, role: 'assistant', model: 'claude-sonnet', usage: { input_tokens: inp, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })
  writeFileSync(transcript, [msg('m1', 1000, 200), msg('m1', 1000, 200), msg('m2', 500, 100)].join('\n') + '\n')
  setActive(root, { company: 'negozio', decisionId: 'd-prova', fn: 'marketing' })
  recordTranscriptUsage(root, { transcriptPath: transcript })
  recordTranscriptUsage(root, { transcriptPath: transcript })
  const usage = usageSummary(ctx)
  assert.equal(usage.byDecision['d-prova'], 1800)
  assert.equal(usage.byFunction.marketing, 1800)
  assert.equal(usage.totalTokens, 1800)
  assert.equal(typeof usage.equivalentCostEur, 'number')
  syncSources(ctx, { asOf: '2011-01-29' })
  const report = buildReport(ctx, { asOf: '2011-01-29' })
  const line = report.lines.find(l => l.section === 'consumi')
  assert.ok(line && line.sources.length > 0)
  assert.match(line.text, /costa più di quanto rende|rende più di quanto costa/)
})

test('C11: un rapporto onesto, breve, ogni riga con la sua fonte', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  let asOf = '2010-12-08'
  for (let i = 0; i < 6; i += 1) {
    runCycle(ctx, { asOf })
    asOf = addDays(asOf, 7)
  }
  const report = buildReport(ctx, { asOf: '2011-01-12' })
  assert.ok(report.lines.length <= 45, `${report.lines.length} righe`)
  for (const s of ['fatturato', 'obiettivi', 'fatto', 'imparato', 'proprietario']) assert.ok(report.lines.some(l => l.section === s), `sezione ${s} assente`)
  for (const line of report.lines) assert.ok(line.sources?.length > 0, `riga senza fonte: ${line.text}`)
  assert.ok(report.markdown.split('\n').length <= 70)
  assert.ok(readFileSync(ctx.file('rapporto.md'), 'utf8').length > 0)
})
