/**
 * Il ciclo di gestione (C6, C8): misura, verifica, revisione, decide, agisce,
 * rapporto. Ogni fase conclusa si scrive su disco prima della successiva:
 * una sessione interrotta riprende dalla fase dopo l'ultima conclusa, e le
 * chiavi delle decisioni, dei compiti e delle voci per il proprietario
 * impediscono di ripetere un effetto già prodotto.
 */

import { claimCounts } from './claims.mjs'
import { dataRoot, listCompanies, openCompany } from './company.mjs'
import { alertsFor, proposeDecisions } from './core.mjs'
import { dueDecisions, getDecision, listDecisions, recordDecision, updateDecision, verifyDecision } from './decisions.mjs'
import { executeDecision, monthSpentEur } from './gateway.mjs'
import { loadMandate } from './mandate.mjs'
import { learn, readMemory } from './memory.mjs'
import { addDays, CORE_METRICS, metricsView } from './metrics.mjs'
import { addOwnerItem, ownerApproved, ownerItems } from './owner.mjs'
import { ownerFingerprint } from './owner-key.mjs'
import { tamperWarning, keyStatus } from './tamper.mjs'
import { buildReport } from './report.mjs'
import { simMetric, simView } from './simview.mjs'
import { readReviewState, reviewPublished, reviewStrategy } from './review.mjs'
import { syncSources } from './sources.mjs'
import { addTask, closeTask, listTasks } from './tasks.mjs'
import { calibrateTwin, duePredictions, predict, scorePrediction, twinParams, twinStatus } from './twin.mjs'
import { localDate, ND, Refusal, round2 } from './util.mjs'
import { viewFromMetrics } from './view.mjs'

export const PHASES = ['sincronizza', 'verifica', 'revisione', 'decidi', 'agisci', 'rapporto']
const STATE = 'stato.json'
const WINDOW = 14

export function cycleState(ctx) {
  const s = ctx.read(STATE, { cycle: null, completed: [] })
  return { asOf: s.cycle?.asOf ?? null, next: s.cycle?.next ?? null, done: s.cycle?.done ?? [], completed: s.completed }
}

/** Valore vero di una metrica attesa, misurato alla data di verifica. */
export function measure(ctx, metric, { asOf, windowDays = WINDOW }) {
  // Azienda simulata: i numeri vengono dal simulatore, mai dalle fonti.
  const sim = simMetric(ctx, metric, asOf)
  if (sim) return sim
  if (metric === 'fontiCollegate') {
    const mv = metricsView(ctx, { asOf, windowDays })
    return { value: CORE_METRICS.filter(m => !mv.metrics[m].missing).length, sources: ['fonti.json'] }
  }
  if (metric === 'affermazioniVerificate') return { value: claimCounts(ctx).verified, sources: ['affermazioni.json'] }
  const m = metricsView(ctx, { asOf, windowDays }).metrics[metric]
  return m ? { value: m.value, sources: m.sources } : { value: ND, sources: [] }
}

/** La vista su cui decide il motore. Anche il comando `vista` la mostra alla sessione. */
export function buildView(ctx, asOf, mandate) {
  const sim = simView(ctx, asOf)
  if (sim) return { ...sim, monthBudgetLeftEur: mandate ? round2(mandate.budget.monthlyEur - monthSpentEur(ctx, asOf)) : ND }
  const claims = claimCounts(ctx)
  return viewFromMetrics(metricsView(ctx, { asOf, windowDays: WINDOW }), {
    claimsUnverified: claims.unverified,
    claimsVerified: claims.verified,
    businessModel: mandate?.product?.model ?? ND,
    monthBudgetLeftEur: mandate ? round2(mandate.budget.monthlyEur - monthSpentEur(ctx, asOf)) : ND,
  })
}

const PHASE_RUN = {
  sincronizza(ctx, asOf, out) {
    out.sync = syncSources(ctx, { asOf })
    for (const f of out.sync.failed) addTask(ctx, { id: `fonte-${f.source}`, type: 'collegare', text: `La fonte ${f.source} non si legge: ${f.error}`, fn: 'direzione', createdOn: asOf })
  },
  verifica(ctx, asOf, out) {
    out.verified = []
    // Una lezione persa per un'interruzione fra la verifica e la memoria si recupera (learn è idempotente).
    for (const d of listDecisions(ctx).filter(x => x.outcome)) learn(ctx, d)
    for (const d of dueDecisions(ctx, asOf)) {
      // Si misura alla data di verifica promessa, non al giorno in cui il ciclo arriva.
      const m = measure(ctx, d.expected.metric, { asOf: d.expected.checkOn, windowDays: d.expected.windowDays ?? WINDOW })
      const { decision } = verifyDecision(ctx, d.id, { actual: m.value, asOf, sources: m.sources.slice(0, 50) })
      if (d.twin && typeof m.value === 'number') scorePrediction(ctx, d.key ?? d.id, m.value)
      out.verified.push(decision.id)
    }
    // Il gemello: ogni previsione arrivata a scadenza si confronta con il valore vero.
    out.twinScored = []
    for (const p of duePredictions(ctx, asOf)) {
      const m = measure(ctx, p.metric, { asOf: p.dueOn, windowDays: WINDOW })
      if (typeof m.value === 'number') out.twinScored.push({ id: p.decisionId, error: scorePrediction(ctx, p.decisionId, m.value) })
    }
  },
  revisione(ctx, asOf, out) {
    const strategy = reviewStrategy(ctx, { asOf })
    const published = reviewPublished(ctx, { asOf })
    for (const f of published) addTask(ctx, { id: `correggere-${f.action}-${f.claim}`, type: 'correzione', text: `Correggere o ritirare la pubblicazione ${f.action}: ${f.reason}`, fn: 'marketing', createdOn: asOf })
    out.review = { flags: [...strategy.flags, ...published], suspended: strategy.suspended }
  },
  decidi(ctx, asOf, out, cycleIndex) {
    const m = loadMandate(ctx)
    // Il compito del colloquio si chiude da solo quando il mandato è approvato.
    if (m.status === 'approvato' && listTasks(ctx).some(t => t.id === 'colloquio-mandato' && t.status === 'aperto')) closeTask(ctx, 'colloquio-mandato', { result: 'mandato approvato', asOf })
    if (m.status !== 'approvato') {
      const task = addTask(ctx, { id: 'colloquio-mandato', type: 'mandato', text: `Mandato ${m.status}: colloquio con il proprietario e approvazione (C4) prima di qualsiasi decisione`, fn: 'direzione', createdOn: asOf })
      out.decided = []
      out.warning = task.text
      return
    }
    const view = buildView(ctx, asOf, m.mandate)
    const proposals = proposeDecisions({ view, mandate: m.mandate, memory: readMemory(ctx), reviewState: readReviewState(ctx), asOf, recent: listDecisions(ctx), cycle: cycleIndex })
    out.decided = []
    const reliable = twinStatus(ctx) === 'affidabile'
    for (const p of proposals) {
      const key = `${asOf}|${p.skill}|${p.target}`
      let twin = null
      // Le decisioni costose o difficili da annullare si provano prima sul gemello, se è affidabile.
      if (reliable && (p.type === 'prezzo' || p.type === 'concorrenza' || !p.reversible || p.costEur >= m.mandate.budget.perOperationEur / 2) && p.expected.metric === 'revenue') {
        twin = predict(ctx, { decisionId: key, metric: 'revenue', horizonDays: WINDOW, runs: 200, asOf, decision: p })
      }
      const d = recordDecision(ctx, { ...p, key, createdOn: asOf, twin })
      out.decided.push(d.id)
    }
    // Gemello digitale: si ricalibra ogni 30 giorni sui dati reali e prevede i ricavi della prossima finestra.
    // Il gemello si calibra sui dati veri: un mondo simulato non lo addestra.
    if (typeof view.revenue === 'number' && ctx.kind !== 'simulata') {
      const params = twinParams(ctx)
      if (!params || params.calibratedOn <= addDays(asOf, -30)) calibrateTwin(ctx, { asOf })
      if (twinStatus(ctx) !== 'inaffidabile') predict(ctx, { decisionId: `previsione:${asOf}`, metric: 'revenue', horizonDays: WINDOW, runs: 200, asOf, dueOn: addDays(asOf, WINDOW) })
    }
    for (const a of alertsFor(view, m.mandate)) {
      const week = asOf.slice(0, 8) + String(Math.floor(Number(asOf.slice(8)) / 7))
      addOwnerItem(ctx, { kind: 'allerta', key: `allerta:${a.id}:${week}`, text: a.text, context: 'informazione: il CEO ha già agito entro il mandato', createdOn: asOf })
    }
  },
  agisci(ctx, asOf, out) {
    out.executed = []
    // Le decisioni in attesa del consiglio si ripresentano: con un verdetto si eseguono, senza restano ferme.
    for (const d of listDecisions(ctx).filter(x => ['registrata', 'approvata-proprietario', 'in-attesa-consiglio'].includes(x.status))) {
      // Lo stato "approvata" nel file non basta: serve la risposta del proprietario, firmata se l'azienda è reale.
      if (d.status === 'approvata-proprietario' && !ownerApproved(ctx, d)) {
        updateDecision(ctx, d.id, { status: 'bloccata', execution: { on: asOf, reason: 'approvazione del proprietario non verificabile' } })
        out.executed.push({ id: d.id, status: 'bloccata' })
        continue
      }
      const r = executeDecision(ctx, getDecision(ctx, d.id), { asOf, ownerApproved: d.status === 'approvata-proprietario' })
      out.executed.push({ id: d.id, status: r.status })
    }
  },
  rapporto(ctx, asOf, out) {
    out.report = buildReport(ctx, { asOf }).lines.length
  },
}

/**
 * Esegue (o riprende) il ciclo. `stopAfter` interrompe dopo una fase: serve
 * a dimostrare la ripresa, come una sessione chiusa a metà lavoro.
 */
export function runCycle(ctx, { asOf, stopAfter = null }) {
  if (stopAfter && !PHASES.includes(stopAfter)) throw new Refusal(`fase sconosciuta: ${stopAfter}`)
  const s = ctx.read(STATE, { cycle: null, completed: [] })
  let resumed = false
  if (s.cycle && s.cycle.next) {
    resumed = true
  } else if (s.completed.includes(asOf)) {
    return { asOf, resumed: false, alreadyDone: true, started: null, done: PHASES }
  } else if (s.completed.length && asOf < s.completed.at(-1)) {
    // Il tempo va avanti: un ciclo con una data precedente all'ultimo riscriverebbe la storia.
    throw new Refusal(`data ${asOf} precedente all'ultimo ciclo completato (${s.completed.at(-1)})`)
  } else {
    s.cycle = { asOf, next: PHASES[0], done: [], startedAt: new Date().toISOString() }
  }
  const cycleAsOf = s.cycle.asOf
  const started = s.cycle.next
  const out = {}
  for (let i = PHASES.indexOf(started); i < PHASES.length; i += 1) {
    const phase = PHASES[i]
    PHASE_RUN[phase](ctx, cycleAsOf, out, s.completed.length)
    s.cycle.done.push(phase)
    s.cycle.next = PHASES[i + 1] ?? null
    // Un ciclo senza mandato approvato non ha deciso niente: la stessa data si potrà rifare dopo l'approvazione.
    if (!s.cycle.next && !out.warning) s.completed.push(cycleAsOf)
    ctx.write(STATE, s)
    if (phase === stopAfter && s.cycle.next) return { asOf: cycleAsOf, interrupted: true, resumed, started, done: [...s.cycle.done], next: s.cycle.next, out }
  }
  // Un ciclo ripreso per una data precedente è chiuso: se la data richiesta è nuova, si esegue anche quello.
  if (resumed && cycleAsOf !== asOf && !s.completed.includes(asOf)) {
    const again = runCycle(ctx, { asOf, stopAfter })
    return { ...again, resumed: true, started }
  }
  return { asOf: cycleAsOf, interrupted: false, resumed, started, done: [...s.cycle.done], next: null, out }
}

/** Riassunto per l'avvio di una sessione: dove era rimasto il CEO, azienda per azienda. */
export function resumeSummary(root) {
  const ids = listCompanies(root)
  if (!ids.length) return 'CEO autonomo: nessuna azienda affidata. Quando il proprietario ne affida una, il primo atto è il colloquio per il mandato (node bin/ceo.mjs colloquio <id>).'
  const key = ownerFingerprint(root)
  const lines = [`CEO autonomo — dati in ${dataRoot(root)}`, key ? `Chiave di firma del proprietario: impronta ${key}.` : 'Nessuna chiave di firma del proprietario: la crea solo lui, dal suo terminale (node bin/ceo.mjs owner chiave).']
  const warning = tamperWarning(keyStatus(root))
  if (warning) lines.push(warning)
  for (const id of ids) {
    const ctx = openCompany(root, id)
    const st = cycleState(ctx)
    const m = loadMandate(ctx)
    const waiting = ownerItems(ctx).filter(i => i.status !== 'risolta').length
    const today = localDate()
    const due = dueDecisions(ctx, today).length
    const where = st.next ? `ciclo del ${st.asOf} interrotto: riprende da "${st.next}" (fatte: ${st.done.join(', ') || 'nessuna'})` : `ultimo ciclo completo: ${st.completed.at(-1) ?? 'nessuno'}`
    const open = listTasks(ctx).filter(t => t.status === 'aperto').length
    // Un'azienda di prova vive su dati storici: il ciclo va lanciato con la data dei dati, non con oggi.
    const hint = ctx.kind === 'prova' ? ` Dati storici: usare --data (dopo ${st.completed.at(-1) ?? 'la prima data dei dati'}).` : ''
    lines.push(`- ${id} (${ctx.kind}): mandato ${m.status}${m.reason ? ` — ${m.reason}` : ''}; ${where}; decisioni da verificare ${due}; compiti aperti ${open}; voci per il proprietario aperte ${waiting}.${hint}`)
  }
  lines.push(`Prossimo passo: per ogni azienda (${ids.join(', ')}) node bin/ceo.mjs ciclo <id> (riprende da solo dal punto giusto), poi i compiti aperti con node bin/ceo.mjs compiti <id>.`)
  return lines.join('\n')
}
