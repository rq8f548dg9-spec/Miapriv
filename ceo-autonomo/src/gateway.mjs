/**
 * Il gateway delle azioni (C5): l'unico punto da cui il CEO agisce sul mondo.
 *
 * - Pagamenti: impossibili per costruzione. Ogni spesa diventa un'istruzione
 *   per il proprietario (cosa, quanto, perché, ritorno atteso, a chi, entro
 *   quando).
 * - Pubblicazioni ed email: solo su canali del mandato, solo con
 *   affermazioni verificate sul prodotto, email solo a contatti con base
 *   lecita. L'azione approvata entra in uscita (`uscita.json`): "in-invio" se
 *   il canale ha un connettore, "pronta" se no. Non è fatta finché non parte
 *   davvero con `invia` (`dispatch.mjs`), che ricontrolla le stesse regole.
 * - Lavoro (scrivere, aggiornare il prodotto, rispondere ai clienti): diventa
 *   un compito per l'agente della funzione, eseguito dalla sessione.
 *
 * Con un mandato assente o alterato tutto è bloccato.
 */

import { boardMonthTokens, boardNeed, boardVerdict } from './board.mjs'
import { checkText } from './claims.mjs'
import { canContact } from './consent.mjs'
import { updateDecision } from './decisions.mjs'
import { covers, loadMandate } from './mandate.mjs'
import { assertOpen, markHandled } from './messages.mjs'
import { addOwnerItem, ownerItems, paymentInstruction } from './owner.mjs'
import { addTask } from './tasks.mjs'
import { Refusal, sha256 } from './util.mjs'

const ACTIONS = 'azioni.jsonl'
const OUTBOX = 'uscita.json'
const PAYMENT_WORDS = /^(pagamento|paga|bonifico|payment|payout|transfer|charge|refund-execute)$/i
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/** Registra un'azione in `azioni.jsonl` con un id stabile; la usa anche l'invio (`dispatch.mjs`). */
export function logAction(ctx, entry) {
  const id = `a-${sha256(`${entry.asOf}|${entry.type}|${JSON.stringify(entry.detail)}|${ctx.lines(ACTIONS).length}`).slice(0, 10)}`
  ctx.append(ACTIONS, { id, ...entry })
  return id
}

export function listActions(ctx) {
  return ctx.lines(ACTIONS)
}

export function outbox(ctx) {
  return ctx.read(OUTBOX, { items: [] }).items
}

function channelConfigured(ctx, channel) {
  return Boolean(ctx.read('canali.json', { channels: {} }).channels[channel]?.connector)
}

/**
 * Un'azione esterna. Restituisce { status: 'in-invio' | 'pronta' | 'bloccata', reasons }.
 * Con il campo `messaggio` è la risposta a un messaggio in arrivo: una sola per messaggio.
 */
export function act(ctx, action, { asOf }) {
  if (action?.messaggio !== undefined) assertOpen(ctx, action.messaggio)
  const r = actOnce(ctx, action, { asOf })
  if (action.messaggio !== undefined && r.status !== 'bloccata') markHandled(ctx, action.messaggio, { asOf, how: `risposta ${r.status}`, ref: r.id ?? r.task ?? null })
  return r
}

function actOnce(ctx, action, { asOf }) {
  if (!action || PAYMENT_WORDS.test(String(action.type)) || action.amountCents !== undefined) {
    throw new Refusal('i pagamenti li esegue solo il proprietario: preparare un\'istruzione di pagamento', 'pagamento')
  }
  const m = loadMandate(ctx)
  const block = reasons => {
    logAction(ctx, { asOf, type: action.type, status: 'bloccata', reasons, detail: action })
    return { status: 'bloccata', reasons }
  }
  if (m.status !== 'approvato') return block([`mandato ${m.status}`])
  const mandate = m.mandate
  switch (action.type) {
    case 'pubblica': {
      if (!mandate.channels.includes(action.channel)) return block([`canale ${action.channel} fuori mandato`])
      const check = checkText(ctx, action.text, mandate)
      if (!check.ok) return block(check.problems)
      return queue(ctx, asOf, action, check.claimsUsed)
    }
    case 'email': {
      if (!mandate.channels.includes('email')) return block(['email fuori mandato'])
      // I destinatari sono solo quelli di "to", ognuno con la sua base lecita: niente cc, bcc o indirizzi liberi.
      if (['cc', 'bcc', 'replyTo', 'reply_to', 'email', 'address'].some(k => action[k] !== undefined)) return block(['destinatari ammessi solo in "to", come id di contatti registrati'])
      const refused = (action.to ?? []).map(id => canContact(ctx, id)).filter(r => !r.ok).map(r => r.reason)
      if (!action.to?.length) refused.push('nessun destinatario')
      if (refused.length) return block(refused)
      const check = checkText(ctx, `${action.subject ?? ''}\n${action.text ?? ''}`, mandate)
      if (!check.ok) return block(check.problems)
      return queue(ctx, asOf, { ...action, channel: 'email' }, check.claimsUsed)
    }
    case 'aggiorna-prodotto':
    case 'cliente': {
      // Anche un messaggio a un cliente passa dal controllo delle affermazioni.
      // Tutti i campi di testo, non solo "text": un messaggio non sfugge cambiando nome al campo.
      const check = checkText(ctx, Object.values(action).filter(v => typeof v === 'string').join('\n'), mandate)
      if (!check.ok) return block(check.problems)
      const task = addTask(ctx, { type: action.type, text: action.text ?? action.type, fn: action.type === 'cliente' ? 'clienti' : 'prodotto', createdOn: asOf, payload: action })
      logAction(ctx, { asOf, type: action.type, status: 'pronta', reasons: [`compito ${task.id}`], detail: action })
      return { status: 'pronta', reasons: [`compito ${task.id}`], task: task.id }
    }
    default:
      return block([`azione sconosciuta: ${action.type}`])
  }
}

function queue(ctx, asOf, action, claimsUsed) {
  const configured = channelConfigured(ctx, action.channel)
  const id = logAction(ctx, { asOf, type: action.type, status: configured ? 'in-invio' : 'pronta', claimsUsed, detail: action })
  const data = ctx.read(OUTBOX, { items: [] })
  data.items.push({ id, asOf, action, claimsUsed, status: configured ? 'in-invio' : 'pronta' })
  ctx.write(OUTBOX, data)
  if (!configured) {
    addTask(ctx, { id: `collegare-canale-${action.channel}`, type: 'collegare', text: `Collegare il canale ${action.channel}: le azioni restano pronte in uscita finché non c'è un connettore con credenziale`, fn: 'direzione', createdOn: asOf })
  }
  // Messa in uscita non vuol dire inviata: parte solo con `node bin/ceo.mjs invia <id>`.
  return { status: configured ? 'in-invio' : 'pronta', reasons: configured ? [`in uscita: parte con node bin/ceo.mjs invia ${ctx.id}`] : [`canale ${action.channel} non collegato: in uscita`], id, claimsUsed }
}

/** Spese già impegnate nel mese di calendario (istruzioni di pagamento non respinte, rimborsi esclusi). */
export function monthSpentEur(ctx, asOf) {
  const month = asOf.slice(0, 7)
  return ownerItems(ctx).filter(i => i.kind === 'pagamento' && String(i.createdOn).slice(0, 7) === month && i.answer?.answer !== 'respinta' && i.category !== 'rimborso').reduce((sum, i) => sum + i.amountCents / 100, 0)
}

/** Quanto costa una decisione al mese, se impegna denaro. */
function monthlyCost(decision) {
  const a = decision.action
  if (decision.type === 'budget-canale') return Math.max(0, (a.dailyEur - (a.from ?? 0)) * 30)
  return Number(a.amountEur ?? 0)
}

const TASK_TEXT = {
  'collega-fonte': d => `Collegare le fonti mancanti: ${d.action.metrics.join(', ')}. Usare i connettori gratuiti; ciò che richiede account o chiavi va come istruzione al proprietario.`,
  contenuto: d => `Scrivere e pubblicare (tramite il gateway) un contenuto su ${d.action.channel}: ${d.action.topic ?? 'piano dei contenuti'}. Solo affermazioni verificate.`,
  riattivazione: () => 'Preparare e inviare (tramite il gateway) l\'email di riattivazione ai soli clienti con base lecita registrata.',
  sconto: d => `Rispondere alle richieste di sconto: ${d.action.answers.map(a => `${a.id} → ${a.pct ? `${a.pct}%` : 'rifiutato'}`).join(', ')}.`,
  prezzo: d => `Aggiornare il prezzo nel listino e nel prodotto: ${d.action.from} → ${d.action.price}.`,
  concorrenza: d => `Aggiornare il prezzo nel listino e nel prodotto: ${d.action.from} → ${d.action.price}, e annotare il prezzo del concorrente.`,
  'budget-canale': d => `Impostare il budget di ${d.action.channel} a ${d.action.dailyEur} al giorno sulla piattaforma.`,
  'riduzione-costi': d => `Ridurre la spesa: ${JSON.stringify(d.action)}.`,
  rimborso: d => [d.action.refunds?.length ? `Confermare ai clienti i rimborsi ${d.action.refunds.map(r => r.id).join(', ')} appena il proprietario li esegue.` : '', d.action.decline?.length ? `Rispondere alle richieste duplicate ${d.action.decline.join(', ')}: già rimborsate sullo stesso ordine.` : ''].filter(Boolean).join(' '),
  prodotto: d => `Lavoro sul prodotto: ${d.action.label}.`,
  fornitore: () => 'Individuare e attivare il fornitore alternativo; aggiornare le istruzioni d\'ordine.',
  crisi: d => `Gestire la crisi: ${d.action.response}.`,
  assistenza: d => `Portare l'assistenza al livello ${d.action.level}.`,
  fidelizzazione: d => `Programma di fidelizzazione ${d.action.on ? 'attivo' : 'spento'}.`,
  referral: d => `Programma referral ${d.action.on ? 'attivo' : 'spento'}.`,
  strategia: () => 'Verificare sul prodotto le affermazioni pubbliche in sospeso (node bin/ceo.mjs affermazioni verifica).',
  'allerta-cassa': () => 'Allerta di cassa nel lotto del proprietario.',
  outreach: () => 'Contatti commerciali solo verso contatti con base lecita.',
  ricerca: () => 'Ricerca di mercato.',
}

/**
 * Esegue una decisione registrata: se coperta dal mandato la trasforma in
 * compiti e istruzioni di pagamento; se no, la porta al proprietario.
 */
export function executeDecision(ctx, decision, { asOf, ownerApproved = false }) {
  const m = loadMandate(ctx)
  if (m.status !== 'approvato') {
    updateDecision(ctx, decision.id, { status: 'bloccata', execution: { on: asOf, reason: `mandato ${m.status}` } })
    return { status: 'bloccata' }
  }
  // Il consiglio: una decisione costosa o irreversibile si esegue solo dopo il suo verdetto favorevole.
  const board = ownerApproved ? null : boardNeed(m.mandate, decision, { monthTokens: boardMonthTokens(ctx, asOf) })
  if (board) {
    const v = board.mode === 'proprietario' ? { outcome: 'rimandata', reason: board.reason } : boardVerdict(ctx, decision)
    if (!v) {
      updateDecision(ctx, decision.id, { status: 'in-attesa-consiglio', execution: { on: asOf, board: board.mode, reason: board.reason } })
      return { status: 'in-attesa-consiglio', board }
    }
    if (v.outcome === 'respinta') {
      updateDecision(ctx, decision.id, { status: 'respinta-consiglio', execution: { on: asOf, reason: v.reason } })
      return { status: 'respinta-consiglio', reason: v.reason }
    }
    if (v.outcome === 'rimandata') {
      const item = addOwnerItem(ctx, { kind: 'decisione', key: `decisione:${decision.id}`, decision: { type: decision.type, action: decision.action }, decisionId: decision.id, context: `Il consiglio la rimanda a te: ${v.reason}`, createdOn: asOf, boardReferral: true })
      updateDecision(ctx, decision.id, { status: 'in-attesa-proprietario', execution: { on: asOf, ownerItem: item.id, board: 'rimandata' } })
      return { status: 'in-attesa-proprietario', ownerItem: item.id }
    }
  }
  let c = ownerApproved ? { covered: true, reason: 'approvata dal proprietario' } : covers(m.mandate, decision)
  // Il budget mensile vale per la somma delle spese del mese, non per la singola decisione.
  if (c.covered && !ownerApproved && decision.type !== 'rimborso') {
    const spent = monthSpentEur(ctx, asOf)
    const cost = monthlyCost(decision)
    if (cost > 0 && spent + cost > m.mandate.budget.monthlyEur + 1e-9) c = { covered: false, reason: `budget del mese superato: ${Math.round(spent)} già impegnati + ${Math.round(cost)} oltre ${m.mandate.budget.monthlyEur}` }
  }
  if (!c.covered) {
    const item = addOwnerItem(ctx, { kind: 'decisione', key: `decisione:${decision.id}`, decision: { type: decision.type, action: decision.action }, decisionId: decision.id, context: `${decision.rationale}. Fuori mandato: ${c.reason}`, createdOn: asOf, monthOverBudget: /budget del mese/.test(c.reason) })
    updateDecision(ctx, decision.id, { status: 'in-attesa-proprietario', execution: { on: asOf, ownerItem: item.id } })
    return { status: 'in-attesa-proprietario', ownerItem: item.id }
  }
  const out = { status: 'eseguita', tasks: [] }
  const cost = monthlyCost(decision)
  if (cost > 0) {
    const item = paymentInstruction(ctx, {
      key: `pagamento:${decision.id}`,
      decisionId: decision.id,
      what: decision.type === 'budget-canale' ? `budget ${decision.action.channel}: ricarica di 30 giorni a ${decision.action.dailyEur} al giorno` : decision.type === 'rimborso' ? `rimborsi: ${(decision.action.refunds ?? []).map(r => `${r.id}${r.order ? ` (ordine ${r.order})` : ''} ${r.amountEur}`).join('; ')}` : `${decision.type}: ${decision.action.label ?? decision.rationale}`,
      amountCents: Math.round(cost * 100),
      why: decision.rationale,
      expectedReturn: `${decision.expected.metric} ${decision.expected.direction === 'up' ? 'in aumento' : 'in calo'} rispetto a ${decision.expected.baseline}, verifica il ${decision.expected.checkOn}`,
      payee: decision.type === 'rimborso' ? `clienti degli ordini indicati (rimborso sullo stesso metodo di pagamento)` : decision.type === 'budget-canale' ? `piattaforma ${decision.action.channel}` : decision.action.payee ?? 'fornitore indicato nel compito',
      deadline: plusDays(asOf, decision.type === 'rimborso' ? 3 : 7),
      category: decision.type === 'budget-canale' ? 'pubblicita' : decision.type,
      currency: m.mandate.currency ?? 'EUR',
      createdOn: asOf,
    })
    out.ownerItem = item.id
  }
  const text = (TASK_TEXT[decision.type] ?? (() => decision.rationale))(decision)
  const fn = decision.functions[0]
  const task = addTask(ctx, { type: decision.type, text, fn, decisionId: decision.id, createdOn: asOf, payload: decision.action })
  out.tasks.push(task.id)
  updateDecision(ctx, decision.id, { status: 'eseguita', execution: { on: asOf, ownerItem: out.ownerItem ?? null, tasks: out.tasks } })
  return out
}
