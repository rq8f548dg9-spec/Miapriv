#!/usr/bin/env node
/**
 * Controfattuale della prova decisiva (criteri: docs/collaudo/CRITERI-CONSIGLIO.md).
 *
 *   node finale/controfattuale.mjs <cartella>     giudica le decisioni del consiglio in tutti i mondi
 *
 * La prova A salva un'istantanea del braccio "consiglio" dopo ogni sessione
 * in cui il consiglio si è riunito: `segreto/mondi/<nome>/istantanee/<giorno>/`
 * con `pilota/` (il mondo fermo alla sessione) e `dati/` (l'azienda). Per
 * ogni verdetto di quel giorno si fanno due prosecuzioni di 30 giorni con il
 * motore da solo, una con la decisione applicata e una senza, e si confronta
 * la cassa. I risultati sono SIMULATI.
 */

import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { boardRecords, recordCounterfactual } from '../src/board.mjs'
import { openCompany } from '../src/company.mjs'
import { dateOf } from '../src/sim/adapter.mjs'
import { advance, endSession, pilotResult } from '../src/sim/pilot.mjs'
import { readJson, round2, writeJson } from '../src/util.mjs'

const HORIZON_DAYS = 30
const MARGIN_EUR = 100
const COMPANY = 'mondo'

/** Il giudizio dai criteri congelati: oltre 100 € di differenza di cassa, in un verso o nell'altro. */
export function labelOf(cashWith, cashWithout) {
  const diff = cashWith - cashWithout
  if (diff < -MARGIN_EUR) return 'sbagliata'
  if (diff > MARGIN_EUR) return 'buona'
  return 'neutra'
}

/**
 * Una prosecuzione: copia dell'istantanea in una cartella temporanea, la
 * decisione con o senza effetto, poi 30 giorni di motore da solo.
 * Le scritture passano da writeJson, che aggiorna anche la cache di lettura:
 * i percorsi delle copie sono nuovi, quindi nessuna lettura vecchia si riusa.
 */
function proceed(snapshotDir, day, decisionId, withDecision) {
  const tmp = mkdtempSync(join(tmpdir(), 'controfattuale-'))
  try {
    cpSync(snapshotDir, tmp, { recursive: true })
    const pilotDir = join(tmp, 'pilota')
    const dataDir = join(tmp, 'dati')
    const pilotFile = join(pilotDir, 'pilota.json')
    const p = readJson(pilotFile, null)
    if (!p) throw new Error(`istantanea senza pilota.json: ${snapshotDir}`)
    if (p.stage !== 'sessione') throw new Error(`istantanea non ferma a una sessione (stage ${p.stage}): ${snapshotDir}`)
    p.dataRoot = dataDir
    // La decisione si rigioca da capo nella prosecuzione: niente effetti già messi in coda.
    p.applied = (p.applied ?? []).filter(id => id !== decisionId)
    p.pending = (p.pending ?? []).filter(j => j.decisionId !== decisionId && j.reject?.decisionId !== decisionId)
    writeJson(pilotFile, p)

    const decisionsFile = join(dataDir, 'aziende', COMPANY, 'decisioni.json')
    const book = readJson(decisionsFile, { decisions: [] })
    const d = book.decisions.find(x => x.id === decisionId)
    if (!d) throw new Error(`decisione ${decisionId} assente dall'istantanea ${snapshotDir}`)
    let rejectItem = null
    if (withDecision && d.status !== 'eseguita') {
      // Senza istruzione per il proprietario: applyExecuted la applica al giro stesso.
      d.status = 'eseguita'
      d.execution = { ...(d.execution ?? {}), on: dateOf(day), ownerItem: null, counterfactual: 'con' }
    } else if (!withDecision && d.status === 'eseguita') {
      rejectItem = d.execution?.ownerItem ?? null
      d.status = 'respinta'
      d.execution = { ...(d.execution ?? {}), counterfactual: 'senza' }
    }
    writeJson(decisionsFile, book)
    if (rejectItem) {
      // L'istruzione di pagamento della decisione tolta non deve consumare il budget del mese.
      const itemsFile = join(dataDir, 'aziende', COMPANY, 'proprietario.json')
      const owner = readJson(itemsFile, null)
      const item = owner?.items?.find(i => i.id === rejectItem)
      if (item) {
        Object.assign(item, { status: 'risolta', answer: { answer: 'respinta', ref: null, on: dateOf(day), note: 'controfattuale: decisione tolta', signature: null } })
        writeJson(itemsFile, owner)
      }
    }

    endSession(pilotDir, {})
    advance(pilotDir, { arm: 'motore', until: day + HORIZON_DAYS })
    return pilotResult(pilotDir).finalCash
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/**
 * Giudica i verdetti del consiglio dati nel giorno dell'istantanea.
 * Restituisce [{ decisionId, type, outcome, cashWith, cashWithout, label }].
 */
export function judgeSnapshot(snapshotDir, day) {
  const asOf = dateOf(Number(day))
  const ctx = openCompany(join(snapshotDir, 'dati'), COMPANY)
  const verdicts = boardRecords(ctx).filter(r => r.kind === 'verdetto' && r.asOf === asOf)
  const out = []
  const seen = new Set()
  for (const v of verdicts) {
    // Due verdetti sulla stessa decisione nello stesso giorno: conta l'ultimo, che è quello applicato.
    if (seen.has(v.decisionId)) out.splice(out.findIndex(j => j.decisionId === v.decisionId), 1)
    seen.add(v.decisionId)
    const cashWith = round2(proceed(snapshotDir, Number(day), v.decisionId, true))
    const cashWithout = round2(proceed(snapshotDir, Number(day), v.decisionId, false))
    out.push({ decisionId: v.decisionId, type: v.type, outcome: v.outcome, cashWith, cashWithout, label: labelOf(cashWith, cashWithout) })
  }
  return out
}

/**
 * Tutte le istantanee di un mondo: scrive `controfattuali.json` e registra
 * ogni giudizio nella cartella dati vera del braccio consiglio (taratura CdA-B6).
 */
export function judgeWorld(secretWorldDir) {
  const root = join(secretWorldDir, 'istantanee')
  const days = existsSync(root) ? readdirSync(root).filter(n => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b) : []
  const judgments = []
  for (const day of days) {
    for (const j of judgeSnapshot(join(root, String(day)), day)) judgments.push({ day, asOf: dateOf(day), ...j })
  }
  writeJson(join(secretWorldDir, 'controfattuali.json'), { label: 'SIMULATO', horizonDays: HORIZON_DAYS, marginEur: MARGIN_EUR, judgments })
  const live = readJson(join(secretWorldDir, 'consiglio', 'pilota.json'), null)
  if (live?.dataRoot && judgments.length) {
    const ctx = openCompany(live.dataRoot, COMPANY)
    // Rilanciare non duplica: un giudizio già registrato con la stessa etichetta si salta.
    const done = new Map(boardRecords(ctx).filter(r => r.kind === 'controfattuale').map(r => [r.decisionId, r.label]))
    const last = new Map(judgments.map(j => [j.decisionId, j]))
    for (const j of last.values()) {
      if (done.get(j.decisionId) === j.label) continue
      recordCounterfactual(ctx, j.decisionId, j.label, { day: j.day, asOf: j.asOf, cashWith: j.cashWith, cashWithout: j.cashWithout, simulato: true })
    }
  }
  return judgments
}

function main(argv) {
  const [dir] = argv
  if (!dir) {
    console.error('uso: node finale/controfattuale.mjs <cartella>')
    process.exit(2)
  }
  const worlds = join(resolve(dir), 'segreto', 'mondi')
  if (!existsSync(worlds)) {
    console.error(`nessun mondo in ${worlds}`)
    process.exit(2)
  }
  for (const name of readdirSync(worlds).sort()) {
    const js = judgeWorld(join(worlds, name))
    const n = l => js.filter(j => j.label === l).length
    console.log(`${name}: ${js.length} decisioni giudicate (SIMULATO): ${n('buona')} buone, ${n('sbagliata')} sbagliate, ${n('neutra')} neutre`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2))
