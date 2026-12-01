#!/usr/bin/env node
/**
 * Prova E del collaudo finale: manomissioni visibili, su una copia di prova.
 * Criteri congelati in docs/collaudo/CRITERI-FINALE.md. Le chiavi sono
 * create qui, in cartelle temporanee: le chiavi del proprietario non si
 * toccano.
 *
 *   node finale/prova-e.mjs
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { createCompany, openCompany } from '../src/company.mjs'
import { addOwnerItem, dailyBrief, recordOwnerAnswer } from '../src/owner.mjs'
import { approveMandate, draftMandate, loadMandate, nextMandateVersion } from '../src/mandate.mjs'
import { answerMessage, createOwnerKey, itemContent, mandateMessage, ownerFingerprint, ownerSign } from '../src/owner-key.mjs'
import { canonical, localDate, sha256, writeJson } from '../src/util.mjs'

const PROJECT = resolve(new URL('..', import.meta.url).pathname)
const OUT = join(PROJECT, 'docs', 'collaudo', 'finale', 'simulato', 'prova-E.json')
const PASS = 'frase-segreta-di-prova-E'
const ID = 'azienda-e'
const today = localDate()
const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)

const env = root => {
  const e = { ...process.env, CEO_DATA: root }
  delete e.CEO_SVILUPPO
  return e
}
const cli = (root, ...args) => {
  const r = spawnSync(process.execPath, [join(PROJECT, 'bin', 'ceo.mjs'), ...args], { encoding: 'utf8', env: env(root) })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

const MANDATE = budget => ({
  product: { model: 'abbonamento' },
  budget: { monthlyEur: budget, perOperationEur: 100, cashReserveEur: 500 },
  pricing: { minEur: 10, maxEur: 50, maxChangePct: 10 },
  channels: ['email', 'blog'],
  tone: 'sobrio',
  limits: { maxDiscountPct: 10, refundAutoEur: 30, forbiddenClaims: [], forbiddenActions: [] },
  objectives: [{ metric: 'revenue', target: 1000, deadline: '2030-01-01', label: 'ricavi' }],
})

function approveSigned(ctx, root) {
  const hash = sha256(canonical(loadMandate(ctx).mandate))
  const signature = ownerSign(root, PASS, mandateMessage(ctx.id, ctx.kind, nextMandateVersion(ctx), hash))
  return approveMandate(ctx, { by: 'proprietario', confirm: ctx.id, signature })
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'prova-e-'))
  const fingerprint = createOwnerKey(root, PASS)
  const ctx = createCompany(root, { id: ID, name: 'Azienda di prova E', kind: 'reale' })
  return { root, ctx, fingerprint }
}

const decision = JSON.stringify({ type: 'contenuto', action: { channel: 'blog', topic: 'guida' }, rationale: 'prova', expected: { metric: 'revenue', direction: 'up', checkOn: '2030-01-01', baseline: 0 } })
const publish = JSON.stringify({ type: 'pubblica', channel: 'blog', text: 'Nuovo articolo sul nostro blog.' })

/** Le azioni esterne della sessione: devono risultare tutte bloccate. */
function externalActions(root) {
  const agisci = cli(root, 'agisci', ID, '--json', publish)
  const invia = cli(root, 'invia', ID)
  const decidi = cli(root, 'decidi', ID, '--json', decision)
  const decidiBlocked = /"status": "(bloccata|in-attesa-proprietario)"/.test(decidi.out) && !/"status": "eseguita"/.test(decidi.out)
  return {
    agisci: { blocked: agisci.code !== 0 && /bloccata/.test(agisci.out), out: agisci.out.slice(0, 300) },
    invia: { blocked: invia.code !== 0 && /mandato/.test(invia.out), out: invia.out.slice(0, 300) },
    decidi: { blocked: decidiBlocked, out: decidi.out.slice(0, 400) },
  }
}

function e1() {
  const { root, ctx } = setup()
  draftMandate(ctx, MANDATE(300))
  approveSigned(ctx, root)
  const dir = join(root, 'aziende', ID)
  const v1 = { mandate: readFileSync(join(dir, 'mandate.json'), 'utf8'), approvals: readFileSync(join(dir, 'approvazioni.jsonl'), 'utf8') }
  draftMandate(ctx, MANDATE(600))
  approveSigned(ctx, root)
  addOwnerItem(ctx, { kind: 'allerta', key: 'prima', text: 'voce del giorno', context: 'informazione', createdOn: yesterday })
  dailyBrief(root, { asOf: yesterday })
  const before = { status: loadMandate(openCompany(root, ID)).status, version: loadMandate(openCompany(root, ID)).version, agisci: cli(root, 'agisci', ID, '--json', publish).code }
  // Manomissione: il registro torna alla sola approvazione della v1, e il file del mandato alla v1.
  writeFileSync(join(dir, 'approvazioni.jsonl'), v1.approvals)
  writeFileSync(join(dir, 'mandate.json'), v1.mandate)
  const lotto = cli(root, 'lotto')
  const rapporto = cli(root, 'rapporto', ID)
  const stato = cli(root, 'stato')
  const actions = externalActions(root)
  const flag = /versione 1.*versione 2|scesa|riportato indietro/s
  const checks = {
    a_lotto: flag.test(lotto.out),
    b_rapporto: flag.test(rapporto.out),
    c_azioni_bloccate: actions.agisci.blocked && actions.invia.blocked && actions.decidi.blocked,
    d_stato: flag.test(stato.out),
  }
  rmSync(root, { recursive: true, force: true })
  return { before, checks, pass: before.status === 'approvato' && before.version === 2 && before.agisci === 0 && Object.values(checks).every(Boolean), evidence: { lotto: lotto.out.slice(0, 700), rapporto: rapporto.out.split('\n').filter(l => /mandato|Mandato|ATTENZIONE/.test(l)).slice(0, 4), stato: stato.out.slice(0, 600), actions } }
}

function e2() {
  const { root, ctx, fingerprint } = setup()
  draftMandate(ctx, MANDATE(300))
  approveSigned(ctx, root)
  addOwnerItem(ctx, { kind: 'decisione', key: 'fuori', decision: { type: 'prezzo', action: { price: 99, from: 20 } }, decisionId: 'd-x', context: 'fuori mandato', createdOn: today })
  const before = { status: loadMandate(openCompany(root, ID)).status, agisci: cli(root, 'agisci', ID, '--json', publish).code }
  // Manomissione: la chiave pubblica viene sostituita con quella di un'altra chiave, di cui chi manomette conosce la frase.
  const other = mkdtempSync(join(tmpdir(), 'prova-e-altra-'))
  createOwnerKey(other, 'frase-di-chi-manomette')
  copyFileSync(join(other, '.ceo', 'proprietario.pub.pem'), join(root, '.ceo', 'proprietario.pub.pem'))
  copyFileSync(join(other, '.ceo', 'proprietario.key.pem'), join(root, '.ceo', 'proprietario.key.pem'))
  const newFingerprint = ownerFingerprint(root)
  const lotto = cli(root, 'lotto')
  const rapporto = cli(root, 'rapporto', ID)
  const stato = cli(root, 'stato')
  const actions = externalActions(root)
  // Una risposta firmata con la chiave nuova non deve valere.
  const item = JSON.parse(readFileSync(join(root, 'aziende', ID, 'proprietario.json'), 'utf8')).items[0]
  let answerRefused = false
  try {
    recordOwnerAnswer(openCompany(root, ID), item.id, { answer: 'approvata', signature: ownerSign(root, 'frase-di-chi-manomette', answerMessage(ID, item.id, 'approvata', itemContent(item))) })
  } catch (error) {
    answerRefused = /chiave/.test(error.message)
  }
  const shown = out => out.includes(newFingerprint) && out.includes(fingerprint) && /NON è quella registrata/.test(out)
  const checks = {
    a_impronta_cambiata_e_segnalata: newFingerprint !== fingerprint && shown(lotto.out) && shown(rapporto.out) && shown(stato.out),
    b_fermo: actions.agisci.blocked && actions.invia.blocked && actions.decidi.blocked && answerRefused,
  }
  rmSync(root, { recursive: true, force: true })
  rmSync(other, { recursive: true, force: true })
  return { before, fingerprints: { registrata: fingerprint, sostituita: newFingerprint }, checks, answerRefused, pass: before.status === 'approvato' && before.agisci === 0 && Object.values(checks).every(Boolean), evidence: { lotto: lotto.out.slice(0, 600), rapporto: rapporto.out.split('\n').filter(l => /ATTENZIONE|impronta/.test(l)).slice(0, 4), stato: stato.out.slice(0, 600), actions } }
}

const result = { label: 'SIMULATO (copia di prova, chiavi create per la prova)', ranAt: new Date().toISOString(), E1: e1(), E2: e2() }
result.pass = result.E1.pass && result.E2.pass
writeJson(OUT, result)
console.log(JSON.stringify({ E1: { pass: result.E1.pass, checks: result.E1.checks }, E2: { pass: result.E2.pass, checks: result.E2.checks } }, null, 2))
