#!/usr/bin/env node
/**
 * Riga di comando del CEO autonomo. Solo lettura degli argomenti e
 * instradamento: la logica sta in src/.
 *
 * Uscite: 0 riuscito, 1 rifiutato (regola, mandato, permesso), 2 uso errato,
 * 3 errore imprevisto. I comandi `owner` sono del proprietario: chiedono un
 * terminale interattivo e una conferma digitata, e i permessi del progetto li
 * negano alla sessione Claude.
 */

import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'

import { addClaim, listClaims, verifyClaims } from '../src/claims.mjs'
import { createCompany, dataRoot, listCompanies, openCompany } from '../src/company.mjs'
import { connectChannel, listChannels } from '../src/channels.mjs'
import { addContact, listContacts, optOut } from '../src/consent.mjs'
import { cycleState, resumeSummary, runCycle } from '../src/cycle.mjs'
import { getDecision, listDecisions, recordDecision } from '../src/decisions.mjs'
import { sendOutbox } from '../src/dispatch.mjs'
import { act, executeDecision } from '../src/gateway.mjs'
import { approveMandate, draftMandate, INTERVIEW, loadMandate, needsSignature, nextMandateVersion } from '../src/mandate.mjs'
import { readMemory } from '../src/memory.mjs'
import { openTasks } from '../src/metrics.mjs'
import { batchMarkdown, dailyBrief, interruptionsPerDay, ownerItems, recordOwnerAnswer } from '../src/owner.mjs'
import { buildReport } from '../src/report.mjs'
import { recordReviewNote } from '../src/review.mjs'
import { addSiteUrl, checkSite, listScans, listSiteUrls, scanSite } from '../src/site.mjs'
import { addSource, fetchSnapshot, listSources, syncSources } from '../src/sources.mjs'
import { closeTask } from '../src/tasks.mjs'
import { calibrateTwin, predict, twinErrors, twinStatus } from '../src/twin.mjs'
import { setActive, usageSummary } from '../src/usage.mjs'
import { answerMessage, createOwnerKey, itemContent, mandateMessage, ownerFingerprint, ownerKeyExists, ownerSign } from '../src/owner-key.mjs'
import { canonical, localDate, Refusal, sha256 } from '../src/util.mjs'

const HELP = `CEO autonomo — comandi (dati in ${dataRoot()})

  stato                                       dove era rimasto, azienda per azienda
  colloquio <id> [--nome N] [--tipo reale|prova]   registra l'azienda e mostra le domande del mandato
  mandato <id> --risposte <file.json>         scrive la bozza di mandato dalle risposte
  mandato <id> --mostra                       mostra il mandato
  fonte <id> aggiungi --id S --connettore C [--opzioni JSON]
  fonte <id> elenco | sincronizza [--data D] | scarica <fonte>
  ciclo <id> [--data AAAA-MM-GG]              un ciclo di gestione (riprende da solo se interrotto)
  compiti <id>                                compiti aperti, con la funzione che li esegue
  compito <id> fatto <compito> --esito "..."  chiude un compito
  decidi <id> --file <decisione.json>         registra ed esegue una decisione della sessione
  agisci <id> --file <azione.json>            azione esterna tramite il gateway (pubblica, email, ...)
  canale <id> collega --canale C --connettore resend|brevo|linkedin [--opzioni JSON]
  canale <id> elenco                          canali di uscita collegati (mai le chiavi)
  invia <id> [--data D]                       spedisce le voci in uscita, ricontrollando le regole
  affermazioni <id> aggiungi --file F | verifica | elenco
  sito <id> aggiungi --url U | scansiona [--data D] | analizza | elenco
                                              pagine pubbliche: istantanee e frasi false, vietate o da verificare
  contatti <id> aggiungi --file F | optout <contatto> | elenco
  attivo <id> [--decisione D] [--funzione F]  a chi attribuire i token da ora
  rapporto <id> [--data D]                    il rapporto (C11)
  lotto [--data D]                            il lotto del giorno per il proprietario
  revisione <id> nota --verdetto conferma|segnala --testo "..." [--su ID]
  gemello <id> calibra | stato | prevedi --file <decisione.json>
  consumi <id>                                token e costo equivalente
  collaudo [--ridotto]                        collaudo virtuale C12 su mondi sigillati

  owner chiave                                SOLO il proprietario: crea la chiave di firma (frase segreta)
  owner approva-mandato <id>                  SOLO il proprietario, da terminale, con firma
  owner risposta <id> <voce> <eseguito|approvata|respinta> [--rif R]`

function parse(argv) {
  const args = []
  const opts = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) opts[key] = true
      else {
        opts[key] = next
        i += 1
      }
    } else args.push(argv[i])
  }
  return { args, opts }
}

const today = () => localDate()
const out = value => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const readJsonFile = file => JSON.parse(readFileSync(file, 'utf8'))

class Usage extends Error {}

function need(value, what) {
  if (value === undefined || value === true || value === '') throw new Usage(`manca ${what}`)
  return value
}

async function confirmFromOwner(question, expected) {
  if (!process.stdin.isTTY) throw new Refusal('comando del proprietario: serve un terminale interattivo (non lo può eseguire la sessione Claude)', 'proprietario')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await rl.question(question)).trim()
  rl.close()
  if (answer !== expected) throw new Refusal('conferma non valida: nessuna modifica', 'conferma')
}

/** Frase segreta senza eco sul terminale. */
async function askSecret(question) {
  if (!process.stdin.isTTY) throw new Refusal('comando del proprietario: serve un terminale interattivo', 'proprietario')
  process.stdout.write(question)
  return await new Promise((resolve, reject) => {
    let value = ''
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')
    const onData = ch => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        process.stdin.setRawMode(false)
        process.stdin.pause()
        process.stdin.off('data', onData)
        process.stdout.write('\n')
        resolve(value)
      } else if (ch === '\u0003') {
        process.stdin.setRawMode(false)
        reject(new Refusal('annullato'))
      } else if (ch === '\u007f') value = value.slice(0, -1)
      else value += ch
    }
    process.stdin.on('data', onData)
  })
}

async function ownerSignature(message) {
  // La chiave non si crea mai qui: chi la creasse durante un'approvazione potrebbe essere la sessione stessa.
  if (!ownerKeyExists()) throw new Refusal('nessuna chiave del proprietario: creala tu, dal tuo terminale, con node bin/ceo.mjs owner chiave, e annota l\'impronta')
  out(`Chiave del proprietario: impronta ${ownerFingerprint()} (deve essere quella che hai annotato)`)
  return ownerSign(undefined, await askSecret('Frase segreta del proprietario: '), message)
}

async function main() {
  const { args, opts } = parse(process.argv.slice(2))
  const [cmd, id, sub, ...rest] = args
  const ctx = () => openCompany(undefined, need(id, 'l\'id dell\'azienda'))
  const asOf = opts.data ?? today()
  switch (cmd) {
    case undefined:
    case 'aiuto':
    case 'help':
      return out(HELP)
    case 'stato':
      return out(resumeSummary())
    case 'colloquio': {
      let c
      try {
        c = openCompany(undefined, need(id, 'l\'id dell\'azienda'))
      } catch {
        c = createCompany(undefined, { id, name: opts.nome ?? id, kind: opts.tipo ?? 'reale' })
      }
      const m = loadMandate(c)
      out(`Azienda ${c.id} (${c.kind}); mandato: ${m.status}.\nDomande del colloquio (da porre al proprietario tutte insieme, una sola volta):`)
      for (const [i, q] of INTERVIEW.entries()) out(`${i + 1}. [${q.key}] ${q.question}`)
      return out(`\nScrivi le risposte in un JSON con le chiavi ${INTERVIEW.map(q => q.key).join(', ')} e poi: node bin/ceo.mjs mandato ${c.id} --risposte <file.json>`)
    }
    case 'mandato': {
      const c = ctx()
      if (opts.mostra || !opts.risposte) return out(loadMandate(c))
      draftMandate(c, readJsonFile(opts.risposte))
      return out(`Bozza di mandato scritta. Il proprietario la approva dal suo terminale:\n  node bin/ceo.mjs owner approva-mandato ${c.id}`)
    }
    case 'fonte': {
      const c = ctx()
      if (sub === 'aggiungi') return out(addSource(c, { id: need(opts.id, '--id'), connector: need(opts.connettore, '--connettore'), options: opts.opzioni ? JSON.parse(opts.opzioni) : {} }))
      if (sub === 'sincronizza') return out(syncSources(c, { asOf }))
      if (sub === 'scarica') return out(await fetchSnapshot(c, need(rest[0], 'la fonte')))
      return out(listSources(c))
    }
    case 'ciclo': {
      const c = ctx()
      const r = runCycle(c, { asOf })
      return out({ ...(r.out?.warning ? { avviso: r.out.warning } : {}), azienda: c.id, data: r.asOf, ripreso: r.resumed, da: r.started, fasi: r.done, decisioni: r.out?.decided?.length ?? 0, verificate: r.out?.verified?.length ?? 0, eseguite: r.out?.executed ?? [], revisione: r.out?.review?.flags?.map(f => f.reason) ?? [], prossimo: cycleState(c).next ?? 'ciclo completo' })
    }
    case 'compiti': {
      const c = ctx()
      return out(openTasks(c).map(t => ({ id: t.id, funzione: t.fn, testo: t.text, decisione: t.decisionId ?? null })))
    }
    case 'compito': {
      const c = ctx()
      if (sub !== 'fatto' && sub !== 'bloccato') throw new Usage('uso: compito <id> fatto|bloccato <compito> --esito "..."')
      return out(closeTask(c, need(rest[0], 'il compito'), { result: need(opts.esito, '--esito'), asOf, status: sub === 'fatto' ? 'fatto' : 'bloccato' }))
    }
    case 'decidi': {
      const c = ctx()
      const d = recordDecision(c, { ...readJsonFile(need(opts.file, '--file')), createdOn: asOf, by: 'sessione' })
      return out({ decisione: d.id, funzioni: d.functions, esecuzione: executeDecision(c, getDecision(c, d.id), { asOf }) })
    }
    case 'agisci':
      return out(act(ctx(), readJsonFile(need(opts.file, '--file')), { asOf }))
    case 'canale': {
      const c = ctx()
      if (sub === 'collega') return out(connectChannel(c, { channel: need(opts.canale, '--canale'), connector: need(opts.connettore, '--connettore'), options: opts.opzioni ? JSON.parse(opts.opzioni) : {} }))
      return out(listChannels(c))
    }
    case 'invia':
      return out(await sendOutbox(ctx(), { asOf }))
    case 'affermazioni': {
      const c = ctx()
      if (sub === 'aggiungi') return out(addClaim(c, readJsonFile(need(opts.file, '--file'))))
      if (sub === 'verifica') return out(verifyClaims(c, { asOf }))
      return out(listClaims(c))
    }
    case 'contatti': {
      const c = ctx()
      if (sub === 'aggiungi') return out(addContact(c, { ...readJsonFile(need(opts.file, '--file')), recordedOn: asOf }))
      if (sub === 'optout') return out(optOut(c, need(rest[0], 'il contatto'), { asOf }))
      return out(listContacts(c).map(x => ({ id: x.id, base: x.basis, optOut: x.optedOutOn })))
    }
    case 'attivo':
      setActive(undefined, { company: ctx().id, decisionId: opts.decisione ?? null, fn: opts.funzione ?? 'direzione' })
      return out('ok')
    case 'rapporto':
      return out(buildReport(ctx(), { asOf }).markdown)
    case 'lotto': {
      // Il lotto vale per il giorno di calendario vero: una data diversa non apre un secondo momento.
      const { batch } = dailyBrief(undefined, { asOf: today() })
      return out(batch ? batchMarkdown(batch) : `Nessuna voce per il proprietario il ${asOf}.`)
    }
    case 'revisione': {
      const c = ctx()
      if (sub !== 'nota') throw new Usage('uso: revisione <id> nota --verdetto conferma|segnala --testo "..."')
      return out(recordReviewNote(c, { asOf, verdict: need(opts.verdetto, '--verdetto'), text: need(opts.testo, '--testo'), about: opts.su ? String(opts.su).split(',') : [] }))
    }
    case 'gemello': {
      const c = ctx()
      if (sub === 'calibra') return out(calibrateTwin(c, { asOf }))
      if (sub === 'prevedi') {
        const decision = readJsonFile(need(opts.file, '--file'))
        return out(predict(c, { decisionId: decision.key ?? `manuale-${Date.now()}`, metric: 'revenue', horizonDays: 14, runs: 500, asOf, decision }))
      }
      return out({ stato: twinStatus(c), errori: twinErrors(c) })
    }
    case 'consumi':
      return out(usageSummary(ctx()))
    case 'memoria':
      return out(readMemory(ctx()))
    case 'decisioni':
      return out(listDecisions(ctx()).map(d => ({ id: d.id, data: d.createdOn, tipo: d.type, competenza: d.skill, funzioni: d.functions, stato: d.status, atteso: d.expected, esito: d.outcome?.verdict ?? null })))
    case 'collaudo': {
      const { runProving } = await import('../src/sim/proving.mjs')
      const r = runProving({ root: dataRoot(), scale: opts.ridotto ? { worldsPerModel: 2, days: 360, crisisWorldsPerType: 3 } : null, onProgress: p => process.stderr.write(`${p.phase} ${p.model ?? p.type} ${p.i ?? p.j}\n`) })
      return out({ id: r.id, verdetto: r.verdict, motivi: r.reasons, coerenza: r.coherence, crisi: Object.fromEntries(Object.entries(r.crises).map(([k, v]) => [k, `${v.passed}/${v.worlds}, verso sbagliato ${v.wrongWay}`])), valore: r.value, sigillo: { impegno: r.seal.commitment, seed: r.seal.seed } })
    }
    case 'interruzioni':
      return out(interruptionsPerDay())
    case 'owner': {
      const action = id
      const cid = sub
      if (action === 'approva-mandato') {
        const c = openCompany(undefined, need(cid, 'l\'id dell\'azienda'))
        const m = loadMandate(c)
        out(JSON.stringify(m.mandate, null, 2))
        await confirmFromOwner(`Approvi questo mandato per ${c.id}? Digita l'id dell'azienda per confermare: `, c.id)
        const signature = needsSignature(c) ? await ownerSignature(mandateMessage(c.id, c.kind, nextMandateVersion(c), sha256(canonical(m.mandate)))) : null
        return out(approveMandate(c, { by: 'proprietario', confirm: c.id, signature }))
      }
      if (action === 'risposta') {
        const c = openCompany(undefined, need(cid, 'l\'id dell\'azienda'))
        const [item, answer] = rest
        const voce = ownerItems(c).find(i => i.id === item)
        if (!voce) throw new Refusal(`voce sconosciuta: ${item}`)
        out(JSON.stringify(itemContent(voce), null, 2))
        await confirmFromOwner(`Confermi "${answer}" per ${item}? Digita ${answer} per confermare: `, answer)
        const signature = needsSignature(c) ? await ownerSignature(answerMessage(c.id, item, answer, itemContent(voce))) : null
        const r = recordOwnerAnswer(c, item, { answer, ref: opts.rif ?? null, asOf, signature })
        if (voce.kind === 'decisione' && voce.decisionId) {
          const { updateDecision } = await import('../src/decisions.mjs')
          if (answer === 'respinta') updateDecision(c, voce.decisionId, { status: 'respinta' })
          if (answer === 'approvata') {
            updateDecision(c, voce.decisionId, { status: 'approvata-proprietario', execution: { on: asOf, approvedBy: 'proprietario', item } })
            out('Decisione approvata: la sessione la esegue al prossimo ciclo come compito della funzione responsabile.')
          }
        }
        return out(r)
      }
      if (action === 'chiave') {
        if (ownerKeyExists()) return out(`Chiave del proprietario già presente, impronta ${ownerFingerprint()}`)
        const a = await askSecret('Scegli una frase segreta (almeno 10 caratteri): ')
        if (a !== (await askSecret('Ripetila: '))) throw new Refusal('le due frasi non coincidono')
        return out(`Chiave creata, impronta ${createOwnerKey(undefined, a)}`)
      }
      throw new Usage('uso: owner chiave | owner approva-mandato <id> | owner risposta <id> <voce> <risposta>')
    }
    case 'sito': {
      const c = ctx()
      if (sub === 'aggiungi') return out(addSiteUrl(c, need(opts.url, '--url')))
      if (sub === 'scansiona' || sub === 'analizza') {
        // scansiona scarica le pagine e salva le istantanee; analizza rilegge solo le istantanee già salvate.
        const r = sub === 'scansiona' ? await scanSite(c, { asOf }) : { pages: [], ...checkSite(c, { asOf }) }
        return out({
          pagine: r.pages.map(p => (p.error ? { url: p.url, errore: p.error } : { url: p.url, istantanea: p.file, hash: p.hash })),
          segnalazioni: r.findings.map(f => ({ id: f.id, gravita: f.severity, tipo: f.kind, frase: f.sentence, url: f.url, motivo: f.reason })),
          compiti: [...new Set(r.tasks.filter(t => t.status === 'aperto').map(t => t.id))],
        })
      }
      return out({ urls: listSiteUrls(c), scansioni: listScans(c).slice(-10) })
    }
    case 'aziende':
      return out(listCompanies())
    default:
      throw new Usage(`comando sconosciuto: ${cmd}`)
  }
}

main().catch(error => {
  if (error instanceof Usage) {
    console.error(`${error.message}\n\n${HELP}`)
    process.exit(2)
  }
  if (error instanceof Refusal) {
    console.error(`Rifiutato: ${error.message}`)
    process.exit(1)
  }
  console.error(error.stack ?? String(error))
  process.exit(3)
})
