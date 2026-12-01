/**
 * Il rapporto (C11): uno per azienda, leggibile in due minuti.
 *
 * Fatturato, obiettivi del mandato, che cosa ha fatto, che cosa ha imparato,
 * che cosa aspetta il proprietario, quanto costa il CEO. Ogni riga porta le
 * sue fonti: voci del registro, decisioni, lezioni, voci del proprietario.
 * Un numero che non ha fonte non si scrive: si scrive N/D e il compito che
 * lo collegherebbe.
 */

import { boardRecords, boardUsageByMonth, calibration } from './board.mjs'
import { listDecisions } from './decisions.mjs'
import { listActions, outbox } from './gateway.mjs'
import { loadMandate } from './mandate.mjs'
import { ownerFingerprint } from './owner-key.mjs'
import { readMemory } from './memory.mjs'
import { metricsView, openTasks } from './metrics.mjs'
import { ownerItems } from './owner.mjs'
import { listReviews, readReviewState } from './review.mjs'
import { simMetricsView } from './simview.mjs'
import { listScans, listSiteUrls } from './site.mjs'
import { listSources, provides } from './sources.mjs'
import { twinMeanError, twinStatus } from './twin.mjs'
import { usageSummary } from './usage.mjs'
import { ND } from './util.mjs'

const MAX_LINES = 45
const WINDOW = 30
const DAY = 86400000
const minusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10)

const LABELS = {
  revenue: 'Ricavi',
  refunds: 'Rimborsi',
  netRevenue: 'Ricavi netti',
  orders: 'Ordini',
  customers: 'Clienti attivi',
  newCustomers: 'Clienti nuovi',
  avgOrderValue: 'Valore medio ordine',
  costs: 'Costi',
  adSpend: 'Spesa pubblicitaria',
  cash: 'Cassa',
  ownerPayments: 'Pagamenti eseguiti dal proprietario',
}
const MONEY = new Set(['revenue', 'refunds', 'netRevenue', 'avgOrderValue', 'costs', 'adSpend', 'cash', 'ownerPayments'])

function fmt(value, money, currency) {
  if (value === ND || typeof value !== 'number') return 'N/D'
  const n = value.toLocaleString('it-IT', { minimumFractionDigits: money ? 2 : 0, maximumFractionDigits: 2 })
  return money ? `${n} ${currency}` : n
}

export function buildReport(ctx, { asOf }) {
  // Un'azienda simulata ha solo i numeri del simulatore, etichettati come tali.
  const mv = simMetricsView(ctx, asOf) ?? metricsView(ctx, { asOf, windowDays: WINDOW })
  const win = mv.windowDays ?? WINDOW
  const tag = mv.simulated ? ' (simulato)' : ''
  const cur = mv.currency
  const lines = []
  const fallbackSources = metric => {
    const m = mv.metrics[metric]
    if (m.value === ND) return [`compito:collegare-${m.missing ?? metric}`]
    if (m.sources.length) return m.sources
    return listSources(ctx).filter(s => provides(s).length).map(s => `fonte:${s.id}`)
  }
  const metricLine = (section, metric, text) => {
    const m = mv.metrics[metric]
    lines.push({ section, kind: 'metrica', metric, windowDays: win, value: m.value, sources: fallbackSources(metric), text })
  }

  for (const metric of Object.keys(LABELS)) {
    const m = mv.metrics[metric]
    const prev = mv.previous[metric]?.value
    // La valuta è quella delle voci della metrica; il rapporto non converte, e valute diverse danno N/D.
    const ccy = m.currency ?? cur
    const trend = m.value !== ND && typeof prev === 'number' ? ` (${win} giorni prima: ${fmt(prev, MONEY.has(metric), mv.previous[metric]?.currency ?? ccy)})` : ''
    const why = !m.missing ? 'nessun dato' : /^(dati fermi|valute diverse|nessun saldo)/.test(m.missing) ? m.missing : `fonte non collegata o in errore (${m.missing})`
    const missing = m.value === ND ? ` — ${why}` : ''
    if (metric === 'ownerPayments' && m.value === 0) continue
    metricLine('fatturato', metric, `${LABELS[metric]}${tag} ultimi ${win} giorni: ${fmt(m.value, MONEY.has(metric), ccy)}${trend}${missing}`)
  }

  const { mandate, status, hash, version, signed, reason } = loadMandate(ctx)
  const key = ownerFingerprint(ctx.root)
  if (reason) lines.push({ section: 'obiettivi', kind: 'testo', sources: ['approvazioni.jsonl', '.ceo/registrati.json'], text: reason })
  lines.push({ section: 'obiettivi', kind: 'testo', sources: [`mandato:${String(hash ?? status).slice(0, 12)}`], text: `Mandato: ${status}${version ? ` (versione ${version}${status === 'approvato' ? (signed ? ', firmato' : ', senza firma') : ''})` : ''}; chiave del proprietario: ${key ? `impronta ${key}` : 'assente'}` })
  for (const [i, o] of (mandate?.objectives ?? []).slice(0, 3).entries()) {
    const m = mv.metrics[o.metric]
    if (!m) {
      lines.push({ section: 'obiettivi', kind: 'mandato', path: `objectives.${i}.target`, value: o.target, sources: [`mandato:${String(hash).slice(0, 12)}`], text: `${o.label}: metrica ${o.metric} non calcolabile` })
      continue
    }
    const pct = typeof m.value === 'number' && o.target ? ` (${Math.round((m.value / o.target) * 100)}% dell'obiettivo)` : ''
    metricLine('obiettivi', o.metric, `${o.label} entro ${o.deadline}: oggi${tag} ${fmt(m.value, MONEY.has(o.metric), cur)} su ${win} giorni contro ${o.target}${pct}`)
  }

  const since = minusDays(asOf, WINDOW)
  const decisions = listDecisions(ctx).filter(d => d.createdOn > since && d.createdOn <= asOf)
  lines.push({ section: 'fatto', kind: 'conteggio', value: decisions.length, sources: decisions.length ? decisions.map(d => d.id) : ['decisioni.json'], text: `Decisioni prese negli ultimi ${WINDOW} giorni: ${decisions.length}` })
  if (!decisions.length) lines.at(-1).value = undefined
  for (const d of decisions.slice(-5).reverse()) {
    lines.push({ section: 'fatto', kind: 'testo', sources: [d.id], text: `${d.createdOn} · ${d.type} (${d.functions.join(' + ')}): ${d.rationale.split('. Lezione')[0]} → ${d.status}${d.citedLessons.length ? ' · cita una lezione' : ''}` })
  }
  // Le righe "invio" sono esiti di voci già contate: lo stato di una voce in uscita è quello di uscita.json.
  const actions = listActions(ctx).filter(a => a.type !== 'invio' && a.asOf > since && a.asOf <= asOf)
  const sendState = new Map(outbox(ctx).map(i => [i.id, i.status]))
  const stateOf = a => sendState.get(a.id) ?? a.status
  const count = (...states) => actions.filter(a => states.includes(stateOf(a))).length
  if (actions.length) lines.push({ section: 'fatto', kind: 'conteggio', value: actions.length, sources: actions.map(a => a.id), text: `Azioni esterne: ${count('inviata')} inviate, ${count('pronta', 'in-invio')} in uscita da inviare, ${count('in errore')} in errore d'invio, ${count('bloccata')} bloccate dai controlli` })

  const memory = readMemory(ctx)
  const lessons = memory.lessons.filter(l => l.createdOn > since && l.createdOn <= asOf)
  lines.push({ section: 'imparato', kind: 'conteggio', value: lessons.length, sources: lessons.length ? lessons.map(l => l.id) : ['memoria.json'], text: `Decisioni verificate sui numeri veri: ${lessons.length} (${lessons.filter(l => l.verdict === 'confermata').length} confermate, ${lessons.filter(l => l.verdict === 'smentita').length} smentite)` })
  if (!lessons.length) lines.at(-1).value = undefined
  for (const l of lessons.slice(-4).reverse()) lines.push({ section: 'imparato', kind: 'testo', sources: [l.id, l.decisionId], text: l.text })
  for (const [skill, s] of Object.entries(readReviewState(ctx).suspended)) lines.push({ section: 'imparato', kind: 'testo', sources: [s.review], text: `Revisore: strategia "${skill}" sospesa fino al ${s.until} — ${s.reason}` })
  for (const [skill, s] of Object.entries(memory.skills).filter(([, s]) => s.status === 'ritirata')) lines.push({ section: 'imparato', kind: 'testo', sources: ['memoria.json'], text: `Competenza ritirata: ${skill} (${s.reason})` })
  for (const r of listReviews(ctx).filter(r => r.kind === 'obiettivo' && r.asOf === asOf)) lines.push({ section: 'imparato', kind: 'testo', sources: [r.id], text: `Revisore: ${r.reason}` })
  const twinError = twinMeanError(ctx)
  lines.push({ section: 'imparato', kind: 'testo', sources: ['gemello.json'], text: `Gemello digitale (simulato, calibrato sui dati reali): ${twinStatus(ctx)}${twinError === null ? '' : `; errore medio delle ultime previsioni ${Math.round(twinError * 100)}%`}` })

  const waiting = ownerItems(ctx).filter(i => i.status !== 'risolta')
  lines.push({ section: 'proprietario', kind: 'conteggio', value: waiting.length, sources: waiting.length ? waiting.map(i => i.id) : ['proprietario.json'], text: `Voci che aspettano il proprietario: ${waiting.length} (arrivano nel lotto del giorno)` })
  if (!waiting.length) lines.at(-1).value = undefined
  for (const i of waiting.slice(0, 5)) {
    const what = i.kind === 'pagamento' ? `pagamento di ${(i.amountCents / 100).toFixed(2)} a ${i.payee}: ${i.what}` : i.kind === 'decisione' ? `decisione fuori mandato: ${i.decision.type}` : `${i.kind}: ${i.text ?? i.context}`
    lines.push({ section: 'proprietario', kind: 'testo', sources: [i.id], text: what })
  }
  const toConnect = openTasks(ctx).filter(t => t.type === 'collegare')
  if (toConnect.length) lines.push({ section: 'proprietario', kind: 'conteggio', value: toConnect.length, sources: toConnect.map(t => t.id), text: `Fonti o canali da collegare: ${toConnect.map(t => t.metric ?? t.id).join(', ')}` })

  // Sito pubblico (src/site.mjs): frasi da correggere o da verificare, ognuna con il suo compito.
  const siteTasks = openTasks(ctx).filter(t => t.type === 'sito')
  const lastScan = listScans(ctx).filter(s => s.file && s.asOf <= asOf).map(s => s.asOf).sort().at(-1)
  if (siteTasks.length) {
    const wrong = siteTasks.filter(t => t.payload?.severity === 'falsa').length
    lines.push({ section: 'affermazioni', kind: 'conteggio', value: siteTasks.length, sources: siteTasks.map(t => t.id), text: `Sito pubblico: ${wrong} frasi false o vietate da correggere, ${siteTasks.length - wrong} da verificare sul prodotto${lastScan ? ` (ultima scansione ${lastScan})` : ''}` })
  } else if (lastScan) {
    lines.push({ section: 'affermazioni', kind: 'testo', sources: ['sito-scansioni.jsonl'], text: `Sito pubblico: nessuna frase da correggere nell'ultima scansione (${lastScan})` })
  } else if (listSiteUrls(ctx).length) {
    lines.push({ section: 'affermazioni', kind: 'testo', sources: ['sito.json'], text: `Sito pubblico: ${listSiteUrls(ctx).length} pagine configurate, mai scansionate` })
  }

  // Il consiglio: verdetti del periodo e disaccordo in parole semplici, token del mese.
  if (mandate?.consiglio) {
    const verdicts = boardRecords(ctx).filter(r => r.kind === 'verdetto' && r.asOf > since && r.asOf <= asOf)
    const n = o => verdicts.filter(v => v.outcome === o).length
    lines.push({ section: 'consiglio', kind: 'conteggio', value: verdicts.length, sources: verdicts.length ? verdicts.map(v => `consiglio:${v.decisionId}`) : ['consiglio.jsonl'], text: `Consiglio negli ultimi ${WINDOW} giorni: ${verdicts.length} riunioni, ${n('approvata')} approvate, ${n('respinta')} respinte, ${n('rimandata')} rimandate a te` })
    if (!verdicts.length) lines.at(-1).value = undefined
    const split = verdicts.filter(v => v.dissent?.length).at(-1)
    if (split) lines.push({ section: 'consiglio', kind: 'testo', sources: [`consiglio:${split.decisionId}`], text: `Disaccordo sull'ultima decisione divisa (${split.type}, ${split.outcome}): ${split.dissent.map(d => `${d.member} era per "${d.vote}${d.category ? ` (${d.category})` : ''}" perché ${d.reason}`).join('; ')}` })
    const month = boardUsageByMonth(ctx)[asOf.slice(0, 7)]
    const cap = mandate.consiglio.tettoTokenMese
    const cal = Object.entries(calibration(ctx, listDecisions(ctx))).map(([k, s]) => `${k} ${s.status === 'NOT TESTED' ? `non ancora tarato (${s.verified} voti verificati)` : `${Math.round(s.accuracy * 100)}% giusti${s.status === 'da rivedere' ? ', da rivedere' : ''}`}`).join(', ')
    lines.push({ section: 'consiglio', kind: 'testo', sources: ['consiglio.jsonl'], text: `Token del consiglio questo mese: ${month?.tokens ?? 0} su ${cap} di tetto. Taratura: ${cal}` })
  }

  const usage = usageSummary(ctx)
  const net = mv.metrics.netRevenue.value
  let verdict
  if (!usage.totalTokens) verdict = 'nessun consumo registrato dalle trascrizioni: N/D'
  else if (typeof net !== 'number') verdict = `costo equivalente ${usage.equivalentCostEur} €, ricavi N/D: confronto non possibile`
  else verdict = `costo equivalente ${usage.equivalentCostEur} € (${usage.totalTokens} token) contro ricavi netti ${fmt(net, true, cur)}: ${usage.equivalentCostEur > net ? 'costa più di quanto rende' : 'rende più di quanto costa'} (i ricavi non sono attribuiti al CEO)`
  lines.push({ section: 'consumi', kind: 'consumi', value: usage.equivalentCostEur, sources: usage.entries.length ? usage.entries.slice(-20) : ['consumi.jsonl'], text: verdict })

  // Ogni sezione ha un tetto: il taglio a 45 righe non deve mai far sparire il proprietario o i consumi.
  const CAPS = { fatturato: 11, obiettivi: 4, fatto: 7, imparato: 10, proprietario: 7, affermazioni: 1, consiglio: 3, consumi: 1 }
  const kept = Object.keys(CAPS).flatMap(sec => lines.filter(l => l.section === sec).slice(0, CAPS[sec])).slice(0, MAX_LINES)
  const markdown = toMarkdown(ctx, asOf, cur, kept)
  ctx.write('rapporto.json', { asOf, lines: kept })
  writeMarkdown(ctx, markdown)
  return { asOf, lines: kept, markdown }
}

const TITLES = { fatturato: 'Fatturato', obiettivi: 'Obiettivi del mandato', fatto: 'Che cosa ho fatto', imparato: 'Che cosa ho imparato', proprietario: 'Che cosa aspetta il proprietario', affermazioni: 'Affermazioni pubbliche', consiglio: 'Consiglio di amministrazione', consumi: 'Quanto costa il CEO' }

function toMarkdown(ctx, asOf, currency, lines) {
  const out = [`# ${ctx.name} — rapporto del ${asOf}`, '', `Azienda ${ctx.kind === 'prova' ? 'di prova (dati veri forniti come file)' : ctx.kind}; valuta ${currency}. Fonti fra parentesi.`, '']
  for (const section of Object.keys(TITLES)) {
    const rows = lines.filter(l => l.section === section)
    if (!rows.length) continue
    out.push(`## ${TITLES[section]}`)
    for (const r of rows) out.push(`- ${r.text} _(${r.sources.slice(0, 2).join(', ')}${r.sources.length > 2 ? ` +${r.sources.length - 2}` : ''})_`)
    out.push('')
  }
  return out.join('\n')
}

function writeMarkdown(ctx, markdown) {
  ctx.writeText('rapporto.md', markdown)
}
