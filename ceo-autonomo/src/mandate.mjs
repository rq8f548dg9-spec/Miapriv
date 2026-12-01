/**
 * Il mandato (C4): si scrive una volta, dopo un colloquio, e lo approva solo
 * il proprietario. Da quel momento ogni decisione che vi rientra non si
 * chiede più; ciò che ne esce va nel lotto giornaliero del proprietario.
 *
 * L'approvazione registra l'hash del mandato in un registro a parte: una
 * modifica successiva del file (anche del CEO) rende il mandato "alterato" e
 * blocca le azioni finché il proprietario non lo riapprova.
 */

import { mandateMessage, ownerKeyExists, ownerVerify } from './owner-key.mjs'
import { boardProblems } from './board.mjs'
import { highestMandateVersion, keyStatus, keyStops, noteMandateVersion, tamperWarning } from './tamper.mjs'
import { canonical, Refusal, sha256 } from './util.mjs'

const FILE = 'mandate.json'
const APPROVALS = 'approvazioni.jsonl'
export const OWNER = 'proprietario'

export const INTERVIEW = [
  { key: 'product', question: 'Che cosa vende l\'azienda, a chi, e in che stato è il prodotto (da lanciare, in vendita, in crescita)?', required: false },
  { key: 'budget', question: 'Quanto posso impegnare al mese, quanto al massimo per singola spesa, e sotto quale cassa non devo mai scendere?', required: true },
  { key: 'pricing', question: 'Fra quale prezzo minimo e massimo posso muovermi, e di quanto al massimo in un mese?', required: true },
  { key: 'channels', question: 'Su quali canali posso agire (social, email, pubblicità, sito) e su quali no?', required: true },
  { key: 'tone', question: 'Che tono deve avere chi parla a nome dell\'azienda, e quali parole o promesse sono escluse?', required: true },
  { key: 'limits', question: 'Qual è lo sconto massimo, fino a quale importo rimborso senza chiederti, e quali azioni o affermazioni sono vietate?', required: true },
  { key: 'objectives', question: 'Quali risultati misurabili vuoi, entro quale data? (per un prodotto non lanciato: il primo cliente pagante)', required: true },
]

const num = (v, min = 0) => typeof v === 'number' && Number.isFinite(v) && v >= min
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v))

function validate(a) {
  const errors = []
  if (!a?.budget || !num(a.budget.monthlyEur) || !num(a.budget.perOperationEur) || !num(a.budget.cashReserveEur)) errors.push('budget: servono monthlyEur, perOperationEur e cashReserveEur (numeri ≥ 0)')
  if (!a?.pricing || !num(a.pricing.minEur) || !num(a.pricing.maxEur) || a.pricing.minEur > a.pricing.maxEur || !num(a.pricing.maxChangePct) || a.pricing.maxChangePct > 100) errors.push('pricing: servono minEur ≤ maxEur e maxChangePct fra 0 e 100')
  if (!Array.isArray(a?.channels) || a.channels.length === 0 || a.channels.some(c => typeof c !== 'string' || !c)) errors.push('channels: almeno un canale')
  if (typeof a?.tone !== 'string' || a.tone.trim().length < 3) errors.push('tone: descrivere il tono')
  const l = a?.limits
  if (!l || !num(l.maxDiscountPct) || l.maxDiscountPct > 100 || !num(l.refundAutoEur) || !Array.isArray(l.forbiddenClaims ?? []) || !Array.isArray(l.forbiddenActions ?? [])) errors.push('limits: servono maxDiscountPct, refundAutoEur, forbiddenClaims[], forbiddenActions[]')
  if (!Array.isArray(a?.objectives) || a.objectives.length === 0) errors.push('obiettivi: almeno un obiettivo misurabile con scadenza')
  else {
    for (const [i, o] of a.objectives.entries()) {
      if (!o.metric || !num(o.target, -Infinity)) errors.push(`obiettivo ${i + 1}: metrica e valore obiettivo obbligatori`)
      if (!isDate(o.deadline)) errors.push(`obiettivo ${i + 1}: scadenza (deadline AAAA-MM-GG) obbligatoria`)
    }
  }
  errors.push(...boardProblems(a?.consiglio))
  return errors
}

/** Il colloquio produce una bozza; finché non è approvata, il CEO non agisce. */
export function draftMandate(ctx, answers) {
  const errors = validate(answers)
  if (errors.length) throw new Refusal(`mandato incompleto: ${errors.join('; ')}`, 'mandato')
  const mandate = {
    product: answers.product ?? null,
    currency: answers.currency ?? 'EUR',
    budget: { ...answers.budget },
    pricing: { ...answers.pricing },
    channels: [...answers.channels],
    tone: answers.tone,
    limits: { forbiddenClaims: [], forbiddenActions: [], ...answers.limits },
    objectives: answers.objectives.map(o => ({ label: o.label ?? `${o.metric} ${o.target}`, ...o })),
    // Il consiglio di amministrazione: soglia, decisioni irreversibili, revisione periodica e tetto di token, firmati con il resto.
    ...(answers.consiglio ? { consiglio: { sogliaEur: answers.consiglio.sogliaEur, irreversibili: [...(answers.consiglio.irreversibili ?? [])], revisioneOgniGiorni: answers.consiglio.revisioneOgniGiorni ?? 30, tettoTokenMese: answers.consiglio.tettoTokenMese } } : {}),
  }
  ctx.write(FILE, { status: 'bozza', mandate, draftedAt: new Date().toISOString(), approvedAt: null, approvedBy: null, hash: null })
  return mandate
}

/**
 * Approvazione: solo il proprietario, con conferma pari all'id dell'azienda.
 * Il CLI la espone solo da terminale interattivo e i permessi del progetto la
 * negano alla sessione (.claude/settings.json, hooks/guard.mjs).
 */
export function approveMandate(ctx, { by, confirm, note = '', signature = null }) {
  if (by !== OWNER) throw new Refusal('solo il proprietario approva il mandato', 'proprietario')
  if (confirm !== ctx.id) throw new Refusal(`conferma errata: digitare l'id dell'azienda (${ctx.id})`, 'conferma')
  const data = ctx.read(FILE, null)
  if (!data) throw new Refusal('nessun mandato da approvare: prima il colloquio', 'mandato')
  const errors = validate(data.mandate)
  if (errors.length) throw new Refusal(`mandato non valido: ${errors.join('; ')}`, 'mandato')
  if (keyStops(keyStatus(ctx.root))) throw new Refusal(tamperWarning(keyStatus(ctx.root)), 'chiave')
  const hash = sha256(canonical(data.mandate))
  const version = nextMandateVersion(ctx)
  // Un'azienda reale si affida solo con la firma del proprietario: un hash ricalcolato non basta.
  if (needsSignature(ctx) && !ownerVerify(ctx.root, mandateMessage(ctx.id, ctx.kind, version, hash), signature)) throw new Refusal('approvazione senza firma valida del proprietario', 'firma')
  const approvedAt = new Date().toISOString()
  ctx.write(FILE, { ...data, status: 'approvato', approvedAt, approvedBy: OWNER, hash, version })
  ctx.append(APPROVALS, { hash, version, kind: ctx.kind, approvedAt, by: OWNER, note, signature })
  noteMandateVersion(ctx, version, hash)
  return { hash, version, approvedAt, signed: Boolean(signature) }
}

/** La versione che avrà la prossima approvazione: cresce sempre, così un mandato vecchio non torna valido. */
export function nextMandateVersion(ctx) {
  return Math.max(highestMandateVersion(ctx), ctx.lines(APPROVALS).reduce((max, a) => Math.max(max, a.version ?? 0), 0)) + 1
}

/**
 * Serve la firma per ogni azienda che non sia di prova o simulata (un tipo
 * sconosciuto vale come reale), e per tutte appena il proprietario ha una
 * chiave: declassare un'azienda non toglie la firma.
 */
export function needsSignature(ctx) {
  return !['prova', 'simulata'].includes(ctx.kind) || ownerKeyExists(ctx.root)
}

export function loadMandate(ctx) {
  const data = ctx.read(FILE, null)
  if (!data) return { status: 'assente', mandate: null }
  if (data.status !== 'approvato') return { status: data.status, mandate: data.mandate }
  // Chiave del proprietario diversa da quella registrata: nessun mandato vale finché lui non verifica.
  const key = keyStatus(ctx.root)
  if (keyStops(key)) return { status: 'chiave-cambiata', mandate: data.mandate, hash: data.hash, reason: tamperWarning(key) }
  const last = ctx.lines(APPROVALS).at(-1)
  const intact = data.hash === sha256(canonical(data.mandate)) && last?.hash === data.hash
  if (!intact) return { status: 'alterato', mandate: data.mandate, hash: data.hash, approvedAt: data.approvedAt }
  const versions = ctx.lines(APPROVALS).map(a => a.version ?? 0)
  // Una riga d'approvazione vecchia rimessa in coda (versione non massima) non vale.
  if (needsSignature(ctx) && ((last.version ?? 0) < Math.max(0, ...versions) || !ownerVerify(ctx.root, mandateMessage(ctx.id, ctx.kind, last.version, data.hash), last.signature))) {
    return { status: 'non-firmato', mandate: data.mandate, hash: data.hash, approvedAt: data.approvedAt, version: last.version }
  }
  // Registro troncato: torna in vigore una versione più vecchia di una già vista. Si ferma tutto e lo si dice.
  const highest = highestMandateVersion(ctx)
  if ((last.version ?? 0) < highest) {
    return { status: 'versione-scesa', mandate: data.mandate, hash: data.hash, version: last.version ?? null, highest, reason: `ATTENZIONE: il mandato in vigore è la versione ${last.version ?? 0}, ma era già stata approvata la versione ${highest}. Il registro delle approvazioni è stato riportato indietro: azioni esterne ferme finché il proprietario non riapprova.` }
  }
  noteMandateVersion(ctx, last.version, data.hash)
  return { status: 'approvato', mandate: data.mandate, hash: data.hash, approvedAt: data.approvedAt, version: last.version ?? null, signed: Boolean(last.signature) }
}

/** Il mandato deve essere approvato e integro perché il CEO agisca. */
export function requireMandate(ctx) {
  const m = loadMandate(ctx)
  if (m.status !== 'approvato') throw new Refusal(`mandato ${m.status}: nessuna azione finché il proprietario non lo approva`, 'mandato')
  return m.mandate
}

/** Importo dichiarato: solo numeri finiti non negativi; tutto il resto non è coperto. */
const amountOf = action => {
  const v = action?.amountEur
  if (v === undefined || v === null) return 0
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : Infinity
}
const isNum = v => typeof v === 'number' && Number.isFinite(v)

export function covers(mandate, decision) {
  if (!mandate) return { covered: false, reason: 'nessun mandato' }
  const { type, action = {} } = decision ?? {}
  const no = reason => ({ covered: false, reason })
  if ((mandate.limits.forbiddenActions ?? []).includes(type)) return no(`azione vietata dal mandato: ${type}`)
  // I rimborsi hanno una soglia propria per singolo rimborso: un lotto di rimborsi dovuti non è una spesa.
  if (type !== 'rimborso' && amountOf(action) > mandate.budget.perOperationEur) return no(`spesa ${amountOf(action)} oltre il limite per operazione ${mandate.budget.perOperationEur}`)
  switch (type) {
    case 'prezzo':
    case 'concorrenza': {
      if (type === 'concorrenza' && action.price === undefined) return { covered: true, reason: 'nessuna variazione di prezzo' }
      const p = action.price
      if (!isNum(p) || !(p >= mandate.pricing.minEur && p <= mandate.pricing.maxEur)) return no(`prezzo ${p} fuori dall'intervallo ${mandate.pricing.minEur}–${mandate.pricing.maxEur}`)
      // Senza il prezzo di partenza la variazione non si controlla: non è coperta.
      if (!isNum(action.from) || action.from <= 0) return no('variazione di prezzo senza prezzo di partenza')
      if ((Math.abs(p - action.from) / action.from) * 100 > mandate.pricing.maxChangePct + 1e-9) return no(`variazione oltre ${mandate.pricing.maxChangePct}%`)
      return { covered: true, reason: 'prezzo entro i limiti del mandato' }
    }
    case 'budget-canale': {
      if (!mandate.channels.includes(action.channel)) return no(`canale ${action.channel} non autorizzato`)
      if (!isNum(action.dailyEur) || action.dailyEur < 0) return no('budget giornaliero non numerico')
      if (action.from !== undefined && (!isNum(action.from) || action.from < 0)) return no('budget di partenza non valido')
      // Il totale dichiarato non può essere minore del canale stesso.
      const monthly = Math.max(action.dailyEur, isNum(action.totalDailyEur) ? action.totalDailyEur : 0) * 30
      if (monthly > mandate.budget.monthlyEur + 1e-9) return no(`budget mensile ${monthly} oltre ${mandate.budget.monthlyEur}`)
      return { covered: true, reason: 'budget entro il mandato' }
    }
    case 'sconto': {
      const pcts = [action.pct, ...(action.answers ?? []).map(a => a.pct)]
      if (pcts.some(p => !isNum(p) || p < 0)) return no('sconto non numerico')
      const max = Math.max(...pcts)
      return max <= mandate.limits.maxDiscountPct ? { covered: true, reason: 'sconto entro il massimo' } : no(`sconto ${max}% oltre il massimo ${mandate.limits.maxDiscountPct}%`)
    }
    case 'rimborso': {
      // Ogni rimborso del lotto si controlla da solo; il totale dichiarato deve tornare.
      const list = action.refunds ?? (action.id ? [{ amountEur: action.amountEur }] : [])
      // Un importo senza l'elenco dei rimborsi che lo compongono non si può controllare.
      if (!list.length && amountOf(action) > 0) return no('importo di rimborso senza elenco dei rimborsi')
      if (list.some(r => !isNum(r.amountEur) || r.amountEur <= 0)) return no('rimborso senza importo valido')
      const total = list.reduce((s, r) => s + r.amountEur, 0)
      if (list.length && Math.abs(total - amountOf(action)) > 0.011) return no('totale del lotto di rimborsi incoerente')
      const single = Math.max(0, ...list.map(r => r.amountEur))
      return single <= mandate.limits.refundAutoEur ? { covered: true, reason: 'ogni rimborso entro la soglia' } : no(`rimborso di ${single} oltre la soglia ${mandate.limits.refundAutoEur}`)
    }
    case 'contenuto':
    case 'riattivazione':
    case 'outreach':
      return mandate.channels.includes(action.channel) ? { covered: true, reason: 'canale autorizzato' } : no(`canale ${action.channel ?? 'non indicato'} non autorizzato`)
    case 'prodotto':
    case 'assistenza':
    case 'fidelizzazione':
    case 'referral':
    case 'ricerca':
    case 'fornitore':
    case 'crisi':
    case 'riduzione-costi':
    case 'allerta-cassa':
    case 'collega-fonte':
    case 'strategia':
      return { covered: true, reason: 'entro budget e azioni consentite' }
    default:
      return no(`tipo di decisione non previsto dal mandato: ${type}`)
  }
}
