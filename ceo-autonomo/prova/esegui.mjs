#!/usr/bin/env node
/**
 * Azienda di prova su dati veri forniti come file (C1-C11, C12 gemello).
 *
 * Dati: UCI Online Retail (Chen, Sain e Guo, 2012; CC BY 4.0), transazioni
 * reali di un grossista online del Regno Unito, dicembre 2010 - marzo 2011.
 * Le date sono storiche: il CEO gira un ciclo a settimana "rivivendo" il
 * periodo con il dato disponibile a quella data. Le sue decisioni non possono
 * cambiare il passato: gli esiti misurano il mercato, non l'effetto delle
 * azioni, e il rapporto lo dichiara.
 *
 * L'approvazione del mandato, atto del proprietario, è eseguita dallo script
 * e dichiarata (in reale: solo da terminale). I compiti delle funzioni
 * restano aperti: li esegue la sessione Claude, non lo script.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createCompany } from '../src/company.mjs'
import { cycleState, resumeSummary, runCycle } from '../src/cycle.mjs'
import { listDecisions } from '../src/decisions.mjs'
import { approveMandate, draftMandate } from '../src/mandate.mjs'
import { readMemory } from '../src/memory.mjs'
import { reconstruct } from '../src/metrics.mjs'
import { dailyBrief, interruptionsPerDay, ownerItems } from '../src/owner.mjs'
import { buildReport } from '../src/report.mjs'
import { listReviews } from '../src/review.mjs'
import { addSource } from '../src/sources.mjs'
import { twinErrors, twinStatus } from '../src/twin.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, 'dati')
const DAY = 86400000
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })
const ctx = createCompany(ROOT, { id: 'negozio-uci', name: 'Grossista online UCI (dati veri 2010-2011)', kind: 'prova' })
addSource(ctx, { id: 'vendite', connector: 'csv-uci', options: { path: join(HERE, 'vendite-uci.csv'), currency: 'GBP' } })
draftMandate(ctx, JSON.parse(readFileSync(join(HERE, 'mandato.json'), 'utf8')))
approveMandate(ctx, { by: 'proprietario', confirm: 'negozio-uci', note: 'prova: approvazione eseguita dallo script per conto del proprietario' })

const log = []
let asOf = '2010-12-15'
let interrupted = null
while (asOf <= '2011-03-30') {
  // A metà del periodo una sessione si chiude dopo la fase "decidi": la successiva deve riprendere da lì.
  if (asOf === '2011-02-02' && !interrupted) {
    const r = runCycle(ctx, { asOf, stopAfter: 'decidi' })
    interrupted = { asOf, next: cycleState(ctx).next, summary: resumeSummary(ROOT), decisionsAfterStop: listDecisions(ctx).length }
    log.push(`${asOf}: interrotto dopo ${r.done.at(-1)}`)
  }
  const r = runCycle(ctx, { asOf })
  log.push(`${asOf}: ${r.resumed ? `ripreso da ${r.started}; ` : ''}decisioni ${r.out?.decided?.length ?? 0}, verificate ${r.out?.verified?.length ?? 0}, previsioni del gemello verificate ${r.out?.twinScored?.length ?? 0}`)
  dailyBrief(ROOT, { asOf })
  asOf = addDays(asOf, 7)
}
const last = '2011-03-30'
const report = buildReport(ctx, { asOf: last })
const decisions = listDecisions(ctx)
const memory = readMemory(ctx)
const lessonIds = new Set(memory.lessons.map(l => l.id))
const metricLines = report.lines.filter(l => l.kind === 'metrica' && typeof l.value === 'number')
const reconstructed = metricLines.map(l => ({ riga: l.text, valore: l.value, ricostruito: reconstruct(ctx, l.metric, { asOf: last, windowDays: l.windowDays }) }))
const esito = {
  dati: 'UCI Online Retail, dic 2010 - mar 2011, file prova/vendite-uci.csv (dati veri, CC BY 4.0)',
  cicli: log,
  interruzione: interrupted,
  decisioni: decisions.length,
  decisioniVerificate: decisions.filter(d => d.outcome).length,
  decisioniCheCitanoLezioni: decisions.filter(d => d.citedLessons.some(id => lessonIds.has(id))).length,
  funzioniPerTipo: Object.fromEntries([...new Set(decisions.map(d => d.type))].map(t => [t, decisions.find(d => d.type === t).functions])),
  lezioni: memory.lessons.length,
  esempioLezione: memory.lessons.at(-1)?.text ?? null,
  competenze: memory.skills,
  revisioni: listReviews(ctx).map(r => `${r.asOf} ${r.kind}: ${r.reason ?? r.text ?? ''}`),
  vociProprietario: ownerItems(ctx).length,
  interruzioniPerGiorno: interruptionsPerDay(ROOT),
  gemello: { stato: twinStatus(ctx), errori: twinErrors(ctx) },
  ricostruzione: reconstructed,
  ricostruzioneOk: reconstructed.every(r => r.valore === r.ricostruito),
  righeRapporto: report.lines.length,
}
writeFileSync(join(HERE, 'RAPPORTO-PROVA.md'), report.markdown)
writeFileSync(join(HERE, 'esito.json'), `${JSON.stringify(esito, null, 2)}\n`)
console.log(report.markdown)
console.log(JSON.stringify({ decisioni: esito.decisioni, verificate: esito.decisioniVerificate, citano: esito.decisioniCheCitanoLezioni, lezioni: esito.lezioni, gemello: esito.gemello.stato, ricostruzioneOk: esito.ricostruzioneOk, interruzione: { asOf: interrupted?.asOf, next: interrupted?.next } }, null, 2))
