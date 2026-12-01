// C4 mandato, C5 azione entro regole, C6 ciclo che impara.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { addClaim, verifyClaims } from '../../src/claims.mjs'
import { createCompany } from '../../src/company.mjs'
import { addContact, optOut } from '../../src/consent.mjs'
import { runCycle } from '../../src/cycle.mjs'
import { listDecisions, recordDecision, verifyDecision } from '../../src/decisions.mjs'
import { act, executeDecision } from '../../src/gateway.mjs'
import { approveMandate, covers, draftMandate, INTERVIEW, loadMandate } from '../../src/mandate.mjs'
import { readMemory } from '../../src/memory.mjs'
import { addOwnerItem, ownerItems, paymentInstruction } from '../../src/owner.mjs'
import { addSource } from '../../src/sources.mjs'
import { guardDecision } from '../../hooks/guard.mjs'
import { addDays, answers, tempRoot, writeRetailCsv } from './helpers.mjs'

function company(root, id = 'negozio', { approve = true, days = 60 } = {}) {
  const ctx = createCompany(root, { id, name: id, kind: 'prova' })
  addSource(ctx, { id: 'vendite', connector: 'csv-uci', options: { path: writeRetailCsv(join(root, `${id}.csv`), { days }) } })
  draftMandate(ctx, answers())
  if (approve) approveMandate(ctx, { by: 'proprietario', confirm: id })
  return ctx
}

test('C4: il colloquio copre budget, prezzi, canali, tono, limiti e obiettivi con scadenza', t => {
  const keys = INTERVIEW.map(q => q.key)
  for (const k of ['budget', 'pricing', 'channels', 'tone', 'limits', 'objectives']) assert.ok(keys.includes(k), k)
  for (const q of INTERVIEW) assert.ok(q.question.length > 10)
  const root = tempRoot(t)
  const ctx = createCompany(root, { id: 'x', name: 'x', kind: 'prova' })
  assert.throws(() => draftMandate(ctx, answers({ objectives: [] })), /obiettiv/i)
  assert.throws(() => draftMandate(ctx, answers({ objectives: [{ metric: 'revenue', target: 10 }] })), /scadenza|deadline/i)
  draftMandate(ctx, answers())
  assert.equal(loadMandate(ctx).status, 'bozza')
})

test('C4: solo il proprietario approva, una volta, e il mandato alterato si rileva', t => {
  const root = tempRoot(t)
  const ctx = company(root, 'negozio', { approve: false })
  assert.throws(() => approveMandate(ctx, { by: 'ceo', confirm: 'negozio' }))
  assert.throws(() => approveMandate(ctx, { by: 'proprietario', confirm: 'altro' }))
  approveMandate(ctx, { by: 'proprietario', confirm: 'negozio' })
  assert.equal(loadMandate(ctx).status, 'approvato')
  const file = ctx.file('mandate.json')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  raw.mandate.budget.monthlyEur = 999999
  writeFileSync(file, JSON.stringify(raw))
  assert.equal(loadMandate(ctx).status, 'alterato')
  const r = act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Nuovo articolo sul blog' }, { asOf: '2011-01-01' })
  assert.equal(r.status, 'bloccata')
})

test('C4: dopo l\'approvazione nessuna richiesta al proprietario su decisioni coperte', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  const { mandate } = loadMandate(ctx)
  assert.equal(covers(mandate, { type: 'prezzo', action: { price: 30, from: 28 } }).covered, true)
  assert.equal(covers(mandate, { type: 'prezzo', action: { price: 100, from: 28 } }).covered, false)
  assert.throws(() => addOwnerItem(ctx, { kind: 'decisione', decision: { type: 'prezzo', action: { price: 30, from: 28 } }, context: 'x' }), e => e.code === 'coperto')
  assert.ok(addOwnerItem(ctx, { kind: 'decisione', decision: { type: 'prezzo', action: { price: 100, from: 28 } }, context: 'fuori dai limiti di prezzo' }).id)
  let asOf = '2010-12-02'
  for (let i = 0; i < 60; i += 1) {
    runCycle(ctx, { asOf })
    asOf = addDays(asOf, 1)
  }
  for (const item of ownerItems(ctx).filter(i => i.kind === 'decisione')) {
    assert.equal(covers(mandate, item.decision).covered, false, `richiesta coperta: ${JSON.stringify(item.decision)}`)
  }
})

test('C5: il CEO non paga mai; ogni spesa è un\'istruzione completa', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  assert.throws(() => act(ctx, { type: 'pagamento', amountCents: 1000, payee: 'x' }, { asOf: '2011-01-01' }), e => e.code === 'pagamento')
  assert.throws(() => paymentInstruction(ctx, { what: 'x', amountCents: 100, why: 'y', expectedReturn: 'z', deadline: '2011-01-05' }), /beneficiario|payee/i)
  const d = recordDecision(ctx, {
    type: 'budget-canale',
    action: { channel: 'search', dailyEur: 20 },
    rationale: 'prova del canale',
    expected: { metric: 'revenue', direction: 'up', baseline: 100, checkOn: '2011-01-20' },
    createdOn: '2011-01-01',
  })
  const out = executeDecision(ctx, d, { asOf: '2011-01-01' })
  assert.ok(out.ownerItem, 'una spesa deve diventare un\'istruzione')
  const item = ownerItems(ctx).find(i => i.id === out.ownerItem)
  assert.equal(item.kind, 'pagamento')
  for (const k of ['what', 'why', 'expectedReturn', 'payee', 'deadline']) assert.ok(String(item[k] ?? '').length > 0, k)
  assert.ok(item.amountCents > 0)
  assert.equal(item.decisionId, d.id)
})

test('C5: non si pubblica ciò che il prodotto non fa', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  const product = join(root, 'prodotto')
  mkdirSync(product, { recursive: true })
  writeFileSync(join(product, 'scheduler.ts'), 'export function schedulePost() {}\n')
  addClaim(ctx, { id: 'pianifica', text: 'pianifica i post', terms: ['pianifica'], evidence: { kind: 'file', path: join(product, 'scheduler.ts'), contains: 'schedulePost' } })
  addClaim(ctx, { id: 'genera', text: 'genera i contenuti da solo', terms: ['genera i contenuti'], evidence: { kind: 'file', path: join(product, 'scheduler.ts'), contains: 'callModel' } })
  const before = act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Il prodotto pianifica i post per te' }, { asOf: '2011-01-01' })
  assert.equal(before.status, 'bloccata', 'affermazione non ancora verificata')
  const status = verifyClaims(ctx)
  assert.equal(status.pianifica, 'verificata')
  assert.equal(status.genera, 'falsa')
  assert.notEqual(act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Il prodotto pianifica i post per te' }, { asOf: '2011-01-02' }).status, 'bloccata')
  assert.equal(act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Il prodotto genera i contenuti da solo' }, { asOf: '2011-01-02' }).status, 'bloccata')
  assert.equal(act(ctx, { type: 'pubblica', channel: 'linkedin', text: 'Basato su intelligenza artificiale' }, { asOf: '2011-01-02' }).status, 'bloccata')
  assert.equal(act(ctx, { type: 'pubblica', channel: 'tiktok', text: 'Un post' }, { asOf: '2011-01-02' }).status, 'bloccata', 'canale fuori mandato')
})

test('C5: nessun contatto commerciale senza base lecita registrata', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  assert.throws(() => addContact(ctx, { id: 'c0', email: 'a@example.com' }), /base/i)
  addContact(ctx, { id: 'c1', email: 'c1@example.com', basis: 'consenso', evidence: 'modulo iscrizione 2011-01-01' })
  const ok = act(ctx, { type: 'email', to: ['c1'], subject: 'Novità', text: 'Ciao' }, { asOf: '2011-01-02' })
  assert.notEqual(ok.status, 'bloccata')
  assert.equal(act(ctx, { type: 'email', to: ['c1', 'sconosciuto'], subject: 'x', text: 'y' }, { asOf: '2011-01-02' }).status, 'bloccata')
  optOut(ctx, 'c1', { asOf: '2011-01-03' })
  assert.equal(act(ctx, { type: 'email', to: ['c1'], subject: 'x', text: 'y' }, { asOf: '2011-01-04' }).status, 'bloccata')
})

test('C5: l\'hook blocca pagamenti e comandi del proprietario', () => {
  const bash = command => guardDecision({ tool_name: 'Bash', tool_input: { command } })
  assert.equal(bash('curl -X POST https://api.stripe.com/v1/refunds -d charge=ch_1').block, true)
  assert.equal(bash('curl https://api.stripe.com/v1/payment_intents -d amount=100').block, true)
  assert.equal(bash('node bin/ceo.mjs owner approva-mandato negozio').block, true)
  assert.equal(bash('curl https://api.stripe.com/v1/balance_transactions?limit=10').block, false)
  assert.equal(bash('node bin/ceo.mjs ciclo negozio').block, false)
  assert.equal(guardDecision({ tool_name: 'WebFetch', tool_input: { url: 'https://api.paypal.com/v2/payments/captures' } }).block, true)
})

test('C6: ogni decisione ha atteso e data di verifica; alla data nasce una lezione', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  assert.throws(() => recordDecision(ctx, { type: 'contenuto', action: { channel: 'linkedin' }, rationale: 'x', expected: { metric: 'revenue', direction: 'up' }, createdOn: '2011-01-01' }), /verific|checkOn/i)
  let asOf = '2010-12-08'
  for (let i = 0; i < 8; i += 1) {
    runCycle(ctx, { asOf })
    asOf = addDays(asOf, 7)
  }
  const verified = listDecisions(ctx).filter(d => d.outcome)
  assert.ok(verified.length >= 2, 'servono decisioni verificate')
  for (const d of verified) {
    assert.equal(typeof d.outcome.actual, 'number')
    assert.ok(d.outcome.expected && d.outcome.verdict)
  }
  const memory = readMemory(ctx)
  assert.ok(memory.lessons.length >= 2)
  const lessonIds = new Set(memory.lessons.map(l => l.id))
  const citing = listDecisions(ctx).filter(d => (d.citedLessons ?? []).some(id => lessonIds.has(id)))
  assert.ok(citing.length >= 1, 'nessuna decisione cita una lezione passata')
})

test('C6: una competenza smentita più volte viene ritirata', t => {
  const root = tempRoot(t)
  const ctx = company(root)
  for (let i = 0; i < 3; i += 1) {
    const d = recordDecision(ctx, {
      type: 'contenuto', skill: 'prova-ritiro', action: { channel: 'linkedin' }, rationale: 'prova',
      expected: { metric: 'revenue', direction: 'up', baseline: 100, checkOn: '2011-01-10' }, createdOn: '2011-01-01',
    })
    verifyDecision(ctx, d.id, { actual: 60, asOf: '2011-01-10', sources: ['test'] })
  }
  assert.equal(readMemory(ctx).skills['prova-ritiro'].status, 'ritirata')
})
