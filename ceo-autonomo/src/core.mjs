/**
 * Motore decisionale del CEO: le competenze.
 *
 * Una competenza è una procedura con un nome, una funzione responsabile e una
 * condizione sui numeri. Propone decisioni complete: azione, motivazione,
 * risultato atteso misurabile, data di verifica, lezioni passate citate.
 * Non esegue niente: il ciclo (cycle.mjs) registra, controlla il mandato e
 * passa al gateway.
 *
 * Il motore è puro e vede solo la vista astratta (view.mjs): non importa il
 * simulatore, quindi nel collaudo virtuale non può conoscere i parametri del
 * mondo, e nella realtà decide con lo stesso codice collaudato.
 *
 * Origine: le regole di `rulesDecide` e `analysis.mjs` di executive (Personal
 * AI OS), riscritte su una vista in cui ogni dato può mancare (N/D) e con
 * tre correzioni: nessuna proposta ripetuta mentre la precedente è aperta,
 * isteresi sulle leve (niente oscillazioni), rispetto delle sospensioni del
 * revisore e dei ritiri della memoria.
 */

import { relevantLessons, retiredSkills } from './memory.mjs'
import { ND, round2 } from './util.mjs'

const known = x => typeof x === 'number' && Number.isFinite(x)
const DAY = 86400000
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY)
const CORE = ['revenue', 'refunds', 'orders', 'customers', 'costs', 'adSpend', 'cash', 'leads']
const AD_CHANNELS = ['search', 'social', 'display']
const NON_CONTENT = new Set(['search', 'display', 'email', ...AD_CHANNELS])
const CHECK_DAYS = 14

/** Flusso di cassa netto al giorno nella finestra; N/D senza costi. */
function netPerDay(v) {
  if (!known(v.revenue) || !known(v.costs) || !(v.window > 0)) return ND
  return (v.revenue - v.costs) / v.window
}

/** Giorni di cassa al ritmo attuale; N/D se l'azienda incassa più di quanto spende. */
export function runway(v) {
  const net = netPerDay(v)
  if (!known(v.cash) || net === ND || net >= 0) return ND
  return Math.floor(v.cash / -net)
}

function adTotal(v) {
  return v.channels === ND ? 0 : Object.values(v.channels).reduce((s, c) => s + (c.daily ?? 0), 0)
}

/** Spesa discrezionale giornaliera oltre la pubblicità (assistenza, contenuti, fidelizzazione...). */
function otherDaily(v) {
  return known(v.discretionaryPerDay) ? Math.max(0, v.discretionaryPerDay - adTotal(v)) : 0
}

/** Ciò che si può spendere una tantum senza intaccare la riserva del mandato e un mese di costi. */
export function spendable(v, mandate) {
  if (!known(v.cash)) return ND
  const monthOfCosts = 30 * ((known(v.fixedPerDay) ? v.fixedPerDay : 0) + (known(v.discretionaryPerDay) ? v.discretionaryPerDay : 0))
  return round2(Math.max(0, v.cash - mandate.budget.cashReserveEur - monthOfCosts))
}

/**
 * Cassa minima proiettata su `days` giorni, con i ricavi che seguono la loro
 * tendenza recente (limitata a ±1,5% al giorno) e i costi fermi più la spesa
 * aggiuntiva `extraPerDay`. Il consumo dovuto ai costi fissi non si ferma
 * tagliando la crescita: per questo la cassa si guarda in proiezione.
 */
export function projectedMinCash(v, days = 60, extraPerDay = 0) {
  if (!known(v.cash) || !known(v.revenue) || !known(v.costs) || !(v.window > 0)) return ND
  let growth = 0
  if (known(v.revenuePrev) && v.revenuePrev > 0 && v.revenue > 0) growth = Math.min(0.015, Math.max(-0.015, (v.revenue / v.revenuePrev) ** (1 / v.window) - 1))
  let cash = v.cash
  let min = cash
  let rev = v.revenue / v.window
  const cost = v.costs / v.window + extraPerDay
  for (let t = 0; t < days; t += 1) {
    rev *= 1 + growth
    cash += rev - cost
    min = Math.min(min, cash)
  }
  return round2(min)
}

/** Cassa critica: sotto la riserva del mandato (con margine), o in esaurimento entro 30 giorni anche in proiezione. */
export function cashCritical(v, mandate) {
  if (!known(v.cash)) return false
  const reserve = mandate.budget.cashReserveEur
  if (v.cash < reserve * 1.2) return true
  // Meno di due settimane di uscite in cassa è un'emergenza anche per chi chiude il mese in utile:
  // basta un incasso in ritardo.
  if (known(v.costs) && v.window > 0 && v.cash < 15 * (v.costs / v.window)) return true
  const r = runway(v)
  if (r === ND || r >= 30) return false
  const projected = projectedMinCash(v, 30)
  return projected === ND || projected < reserve
}

function healthy(v, mandate) {
  if (!known(v.cash)) return false
  const r = runway(v)
  return !cashCritical(v, mandate) && (r === ND || r > 120)
}

/** Domanda in calo: contatti o clienti nuovi giù di oltre un quarto rispetto alla finestra precedente. */
export function demandFalling(v) {
  // Anche l'ultima settimana contro la precedente: un calo si vede prima che pesi su tutta la finestra.
  if (known(v.leads7) && known(v.leads7Prev) && v.leads7Prev >= 10 && v.leads7 < v.leads7Prev * 0.75) return true
  return (known(v.leads) && known(v.leadsPrev) && v.leadsPrev > 0 && v.leads < v.leadsPrev * 0.75) || (known(v.newCustomers) && known(v.newCustomersPrev) && v.newCustomersPrev >= 4 && v.newCustomers < v.newCustomersPrev * 0.75)
}

/** Valore lordo di un cliente contro costo di acquisizione osservato. */
export function unitEconomics(v) {
  if (!known(v.price) || !known(v.unitCost)) return { value: ND, cac: ND, ratio: ND }
  const margin = v.price - v.unitCost
  const monthlyChurn = known(v.churned) && known(v.customers) && v.customers > 0 ? (v.churned / v.customers) * (30 / v.window) : ND
  let value
  if (v.businessModel === 'abbonamento') value = monthlyChurn === ND || monthlyChurn <= 0 ? margin * 24 : margin * Math.min(24, 1 / monthlyChurn)
  else {
    const repeat = known(v.orders) && known(v.newCustomers) && known(v.customers) && v.customers > 0 ? Math.max(0, v.orders - v.newCustomers) / v.customers * (30 / v.window) : 0
    const life = monthlyChurn === ND || monthlyChurn <= 0 ? 12 : Math.min(24, 1 / monthlyChurn)
    value = margin * (1 + repeat * life)
  }
  const cac = known(v.adSpend) && known(v.newCustomers) && v.newCustomers > 0 && v.adSpend > 0 ? v.adSpend / v.newCustomers : ND
  return { value: round2(value), cac: cac === ND ? ND : round2(cac), ratio: cac === ND || cac === 0 ? ND : round2(value / cac) }
}

const expect = (metric, direction, baseline, asOf, days = CHECK_DAYS) => ({ metric, direction, baseline: known(baseline) ? round2(baseline) : ND, checkOn: plusDays(asOf, days), windowDays: CHECK_DAYS })

/** Metrica di risultato per le leve di crescita: contatti se misurati, altrimenti ricavi. */
const growthMetric = v => (known(v.newCustomers) ? ['newCustomers', v.newCustomers] : known(v.leads) ? ['leads', v.leads] : ['revenue', v.revenue])

// ———————————————————————————— competenze ————————————————————————————

export const SKILLS = [
  {
    id: 'collega-fonti',
    fn: 'direzione',
    types: ['collega-fonte'],
    when({ v, asOf }) {
      const missing = CORE.filter(m => v.missing.includes(m))
      if (!missing.length) return []
      return [{ type: 'collega-fonte', action: { metrics: missing }, rationale: `decidere sui numeri richiede ${missing.join(', ')}: oggi valgono N/D`, expected: expect('fontiCollegate', 'up', CORE.length - missing.length, asOf), target: 'fonti' }]
    },
  },
  {
    id: 'protezione-cassa',
    fn: 'finanza',
    urgent: true,
    types: ['riduzione-costi'],
    exempt: true,
    when({ v, mandate, asOf, recentOf }) {
      if (!cashCritical(v, mandate)) return []
      // Un taglio negli ultimi 21 giorni basta, a meno che la cassa non sia già sotto la riserva:
      // tagliare ogni settimana porta a zero la crescita che deve coprire i costi fissi.
      // Un nuovo colpo alla cassa (più di un terzo in meno rispetto al taglio precedente) richiede un nuovo taglio.
      const lastCut = recentOf('protezione-cassa').find(d => daysBetween(d.createdOn, asOf) < 21)
      const newShock = lastCut && typeof lastCut.action.cashAtCut === 'number' && v.cash < lastCut.action.cashAtCut * 0.67
      if (lastCut && v.cash >= mandate.budget.cashReserveEur && !newShock) return []
      const ads = v.channels === ND ? {} : Object.fromEntries(Object.entries(v.channels).filter(([, c]) => c.daily > 0).map(([n, c]) => [n, c.daily]))
      const adTotalNow = Object.values(ads).reduce((a, b) => a + b, 0)
      // Si taglia la spesa impegnata (i budget decisi), non solo quella che il tetto lascia passare.
      const discretionary = known(v.committedPerDay) ? v.committedPerDay : known(v.discretionaryPerDay) ? v.discretionaryPerDay : adTotalNow
      // Obiettivo: spesa discrezionale al 40% di oggi. Prima contenuti e fidelizzazione, poi pubblicità,
      // l'assistenza solo se non basta e l'arretrato è piccolo.
      const target = discretionary * 0.4
      const supportCost = v.support === ND ? 0 : v.support.level * v.support.costPerLevel
      let supportLevel
      let adsAfter = Math.max(0, target - supportCost)
      if (supportCost > target && v.support !== ND && v.support.level > 0) {
        // In emergenza di cassa anche l'assistenza scende, ma con un arretrato resta almeno un livello.
        const floor = v.support.backlog >= 20 ? 1 : 0
        let level = v.support.level
        while (level > floor && level * v.support.costPerLevel > target) level -= 1
        if (level !== v.support.level) supportLevel = level
        adsAfter = Math.max(0, target - level * v.support.costPerLevel)
      }
      const k = adTotalNow > 0 ? Math.min(1, adsAfter / adTotalNow) : 0
      const channels = Object.fromEntries(Object.entries(ads).map(([n, d]) => [n, round2(d * k)]).filter(([n, d]) => d !== ads[n]))
      const cutsSomething = Object.keys(channels).length > 0 || (known(v.contentLevel) && v.contentLevel > 0) || v.retention === true || v.referral === true || supportLevel !== undefined
      if (!cutsSomething) return []
      return [{
        type: 'riduzione-costi',
        action: { channels, contentLevel: known(v.contentLevel) && v.contentLevel > 0 ? 0 : undefined, retention: v.retention === true ? false : undefined, referral: v.referral === true ? false : undefined, supportLevel, cashAtCut: round2(v.cash) },
        rationale: `cassa ${v.cash} in esaurimento (riserva ${mandate.budget.cashReserveEur}, runway ${runway(v)} giorni): spesa discrezionale da ${round2(discretionary)} a circa ${round2(target)} al giorno`,
        expected: adTotalNow > 0 ? expect('adSpend', 'down', v.adSpend, asOf) : expect('costs', 'down', v.costs, asOf),
        target: 'cassa',
      }]
    },
  },
  {
    id: 'sospensione-canale',
    urgent: true,
    fn: 'marketing',
    types: ['budget-canale'],
    exempt: true,
    when({ v, asOf }) {
      if (v.channels === ND) return []
      return Object.entries(v.channels).filter(([, c]) => c.status === 'sospeso' && c.daily > 0).map(([name, c]) => ({
        type: 'budget-canale',
        action: { channel: name, dailyEur: 0, from: c.daily },
        rationale: `account ${name} sospeso: ogni euro lì è perso finché non viene riattivato`,
        expected: expect('adSpend', 'down', v.adSpend, asOf),
        target: name,
      }))
    },
  },
  {
    id: 'calo-domanda',
    fn: 'marketing',
    types: ['riduzione-costi'],
    when({ v, asOf, recentOf }) {
      if (!demandFalling(v) || v.channels === ND) return []
      if (recentOf('calo-domanda').some(d => daysBetween(d.createdOn, asOf) < 21)) return []
      const leadsDrop = (known(v.leads) && known(v.leadsPrev) && v.leadsPrev > 0 && v.leads < v.leadsPrev * 0.65) || (known(v.leads7) && known(v.leads7Prev) && v.leads7Prev >= 10 && v.leads7 < v.leads7Prev * 0.6)
      // Con pochi clienti nuovi (meno di 4 nella finestra) il loro conteggio è rumore e non smentisce il calo.
      const customersAgree = !known(v.newCustomers) || !known(v.newCustomersPrev) || v.newCustomersPrev < 4 || v.newCustomers <= v.newCustomersPrev
      const sharp = leadsDrop && customersAgree
      const committed = known(v.committedPerDay) ? v.committedPerDay : known(v.discretionaryPerDay) ? v.discretionaryPerDay : 0
      // Un calo (-25%) annulla gli aumenti di pubblicità delle ultime due settimane, decisi quando non si vedeva;
      // un calo netto (-35%) taglia anche il 15% della spesa impegnata, prima la pubblicità meno efficiente.
      const recentUps = recentOf('allocazione-pubblicitaria').filter(d => daysBetween(d.createdOn, asOf) < 14 && d.lever?.dir === 'up').reduce((sum, d) => sum + Math.max(0, d.action.dailyEur - (d.action.from ?? 0)), 0)
      let excess = Math.max(sharp ? committed * 0.15 : 0, recentUps)
      const channels = {}
      const order = Object.entries(v.channels).filter(([, c]) => c.daily > 0).sort((a, b) => (a[1].spend > 0 ? a[1].leads / a[1].spend : 0) - (b[1].spend > 0 ? b[1].leads / b[1].spend : 0))
      for (const [n, c] of order) {
        if (excess <= 0) break
        const cut = Math.min(c.daily, excess)
        channels[n] = round2(c.daily - cut)
        excess -= cut
      }
      // Le spese avviate nelle ultime tre settimane, prima che il calo si vedesse, si fermano.
      const recentOn = skill => recentOf(skill).some(d => daysBetween(d.createdOn, asOf) < 21 && (d.action.on === true || d.action.level > 0))
      // Anche un aumento recente dell'assistenza si annulla, se l'arretrato ormai è piccolo: meno domanda, meno richieste.
      const supportUp = recentOf('assistenza').find(d => daysBetween(d.createdOn, asOf) < 14 && d.lever?.dir === 'up')
      const supportLevel = supportUp && v.support !== ND && v.support.backlog < 20 && v.support.level > 0 ? v.support.level - 1 : undefined
      const action = {
        channels,
        supportLevel,
        referral: v.referral === true && (excess > 0 || recentOn('referral')) ? false : undefined,
        retention: v.retention === true && recentOn('fidelizzazione') ? false : undefined,
        contentLevel: known(v.contentLevel) && v.contentLevel > 0 && (excess > 0 || recentOn('contenuto-settimanale')) ? 0 : undefined,
      }
      if (!Object.keys(channels).length && action.referral === undefined && action.contentLevel === undefined && action.retention === undefined && action.supportLevel === undefined) return []
      return [{ type: 'riduzione-costi', action, rationale: `domanda in calo (contatti ${v.leadsPrev} → ${v.leads}, clienti nuovi ${v.newCustomersPrev} → ${v.newCustomers}): ${sharp ? 'spesa impegnata giù del 15% e ' : ''}annullati gli aumenti decisi prima che il calo si vedesse`, expected: expect('adSpend', 'down', v.adSpend, asOf), target: 'calo', lever: { key: 'calo-domanda', dir: 'down' } }]
    },
  },
  {
    id: 'allocazione-pubblicitaria',
    fn: 'marketing',
    types: ['budget-canale'],
    spends: true,
    when({ v, mandate, asOf, lastChange, lessonsFor, recentOf }) {
      if (v.channels === ND || !known(v.cash)) return []
      const allowed = Object.entries(v.channels).filter(([n, c]) => mandate.channels.includes(n) && c.status !== 'sospeso')
      if (!allowed.length) return []
      const eco = unitEconomics(v)
      const current = round2(allowed.reduce((s, [, c]) => s + c.daily, 0))
      const room = Math.max(0, mandate.budget.monthlyEur / 30 - otherDaily(v))
      // Quanto investire in tutto: CAC complessivo (spesa / clienti nuovi) contro valore del cliente.
      let total
      let why
      if (current === 0) {
        total = Math.min(room, 15 * allowed.length)
        why = 'nessun dato sulla pubblicità: prova piccola su ogni canale'
      } else if (eco.ratio === ND) {
        total = current
        why = 'rapporto valore/costo non ancora misurabile'
      } else if (eco.ratio >= 3) {
        total = current * 1.35
        why = `ogni cliente vale ${eco.ratio} volte quanto costa acquisirlo`
      } else if (eco.ratio >= 1.5) {
        total = current
        why = `valore/costo ${eco.ratio}: si mantiene`
      } else if (eco.ratio >= 0.8) {
        total = current * 0.7
        why = `valore/costo ${eco.ratio}: la pubblicità rende poco`
      } else {
        total = current * 0.4
        why = `valore/costo ${eco.ratio}: la pubblicità costa più di quanto rende`
      }
      // Domanda in calo: nessun aumento, e si annullano gli aumenti delle ultime due settimane,
      // decisi quando il calo non si vedeva ancora.
      if (demandFalling(v)) {
        const recentUps = recentOf('allocazione-pubblicitaria').filter(d => daysBetween(d.createdOn, asOf) < 14 && d.lever?.dir === 'up').reduce((sum, d) => sum + Math.max(0, d.action.dailyEur - (d.action.from ?? 0)), 0)
        total = Math.min(total, Math.max(0, current - recentUps))
        why += '; domanda in calo: nessun aumento finché non si capisce perché'
      }
      // Due aumenti smentiti di fila dai numeri: niente nuovo aumento finché non cambia qualcosa.
      const lastTwo = lessonsFor('allocazione-pubblicitaria').filter(l => l.direction === 'up').slice(0, 2)
      if (total > current && lastTwo.length === 2 && lastTwo.every(l => l.verdict === 'smentita')) {
        total = current
        why += '; due aumenti precedenti smentiti: si mantiene'
      }
      total = Math.min(total, room)
      // Un aumento si paga con una ricarica di 30 giorni: deve stare nel budget rimasto del mese.
      if (known(v.monthBudgetLeftEur) && total > current) total = Math.min(total, current + Math.max(0, v.monthBudgetLeftEur) / 30)
      // Si aumenta solo se la cassa proiettata a 60 giorni, con la spesa in più, resta sopra la riserva.
      if (total > current) {
        const projected = projectedMinCash(v, 60, total - current)
        if (projected !== ND && projected < mandate.budget.cashReserveEur) total = current
      }
      total = round2(total)
      // Ripartizione: per contatti diretti per euro, con un minimo del 15% a ogni canale che ne porta.
      const eff = Object.fromEntries(allowed.map(([n, c]) => [n, c.spend > 0 ? c.leads / c.spend : ND]))
      const measured = Object.values(eff).filter(e => e !== ND)
      const best = measured.length ? Math.max(...measured) : ND
      const weights = {}
      for (const [n] of allowed) {
        const e = eff[n]
        if (e === ND || best === ND || best === 0) weights[n] = 1
        else if (e < best * 0.2) weights[n] = 0
        else weights[n] = Math.max(e / best, 0.15)
      }
      const wsum = Object.values(weights).reduce((a, b) => a + b, 0)
      const out = []
      for (const [n, c] of allowed) {
        const now = c.daily
        const eur = wsum > 0 ? round2((weights[n] / wsum) * total) : 0
        if (Math.abs(eur - now) < Math.max(3, now * 0.15)) continue
        const up = eur > now
        // Isteresi: una leva non si inverte entro 21 giorni dall'ultimo cambio.
        // Un taglio dovuto a una domanda in calo è un fatto nuovo: passa anche entro i 21 giorni.
        const last = lastChange(`budget-canale:${n}`)
        // Dopo un taglio si risale solo dopo 42 giorni (tre finestre di misura): niente altalena.
        if (last && last.dir !== (up ? 'up' : 'down') && daysBetween(last.on, asOf) < (up ? 42 : 21) && !(!up && demandFalling(v))) continue
        const [metric, base] = up ? growthMetric(v) : ['adSpend', v.adSpend]
        out.push({ type: 'budget-canale', action: { channel: n, dailyEur: eur, from: now, totalDailyEur: total }, rationale: `${n}: ${now} → ${eur} al giorno (totale ${current} → ${total}); ${why}; contatti diretti per euro ${eff[n] === ND ? 'n/d' : round2(eff[n])}`, expected: expect(metric, up ? 'up' : 'down', base, asOf), target: n, lever: { key: `budget-canale:${n}`, dir: up ? 'up' : 'down' } })
      }
      return out
    },
  },
  {
    id: 'margine',
    fn: 'finanza',
    types: ['prezzo'],
    when({ v, mandate, asOf, lastChange }) {
      if (!known(v.price) || !known(v.unitCost) || v.price <= 0) return []
      const margin = (v.price - v.unitCost) / v.price
      if (margin >= 0.3) return []
      const last = lastChange('prezzo')
      if (last && daysBetween(last.on, asOf) < 45) return []
      const step = Math.min(0.1, mandate.pricing.maxChangePct / 100)
      const price = round2(Math.min(mandate.pricing.maxEur, v.price * (1 + step)))
      if (price <= v.price) return []
      return [{ type: 'prezzo', action: { price, from: v.price }, rationale: `margine lordo ${Math.round(margin * 100)}% sotto il 30%: prezzo +${Math.round(step * 100)}%`, expected: expect('revenue', 'up', v.revenue, asOf), target: 'prezzo', lever: { key: 'prezzo', dir: 'up' } }]
    },
  },
  {
    id: 'concorrenza-prezzi',
    fn: 'mercato',
    types: ['concorrenza'],
    when({ v, mandate, asOf, lastChange }) {
      // In abbonamento un taglio di prezzo vale per tutti i clienti già acquisiti: si tiene il prezzo.
      if (!v.competitorPriceDrop || !known(v.price) || !known(v.unitCost) || v.businessModel === 'abbonamento') return []
      if (!known(v.newCustomers) || !known(v.newCustomersPrev) || v.newCustomers >= v.newCustomersPrev * 0.7 || v.newCustomersPrev < 3) return []
      const last = lastChange('prezzo')
      if (last && daysBetween(last.on, asOf) < 180) return []
      const step = Math.min(0.1, mandate.pricing.maxChangePct / 100)
      const price = round2(Math.max(v.price * (1 - step), v.unitCost * 1.15, mandate.pricing.minEur))
      if (price >= v.price) return []
      return [{ type: 'concorrenza', action: { price, from: v.price }, rationale: `un concorrente ha tagliato i prezzi e i nuovi clienti sono scesi da ${v.newCustomersPrev} a ${v.newCustomers}: taglio contenuto, mai sotto il costo`, expected: expect('newCustomers', 'up', v.newCustomers, asOf), target: 'prezzo', lever: { key: 'prezzo', dir: 'down' } }]
    },
  },
  {
    id: 'sconti-richiesti',
    urgent: true,
    fn: 'vendite',
    types: ['sconto'],
    exempt: true,
    when({ v, mandate, asOf, answered }) {
      const open = v.discountRequests.filter(r => !answered.has(r.id))
      if (!open.length) return []
      const max = mandate.limits.maxDiscountPct
      const marginOk = pct => !known(v.price) || !known(v.unitCost) || v.price * (1 - pct / 100) - v.unitCost > v.price * 0.15
      const answers = open.map(r => {
        const pct = Math.min(r.pct, max)
        return { id: r.id, pct: pct > 0 && marginOk(pct) ? pct : 0 }
      })
      return [{ type: 'sconto', action: { answers, pct: Math.max(0, ...answers.map(a => a.pct)) }, rationale: `${open.length} richieste di sconto: concesso al massimo il ${max}% del mandato, rifiutato se il margine non regge`, expected: expect('orders', 'up', v.orders, asOf), target: open.map(r => r.id).join(',') }]
    },
  },
  {
    id: 'rimborsi-dovuti',
    fn: 'clienti',
    urgent: true,
    types: ['rimborso'],
    exempt: true,
    when({ v, mandate, asOf, answered }) {
      const open = v.pendingRefunds.filter(r => !answered.has(r.id)).sort((a, b) => String(a.requestedOn ?? '').localeCompare(String(b.requestedOn ?? '')))
      if (!open.length) return []
      // Rimborsi in lotto: si pagano quando il più vecchio ha 5 giorni o le richieste sono almeno 5.
      const oldest = open[0].requestedOn ? daysBetween(open[0].requestedOn, asOf) : 99
      if (open.length < 5 && oldest < 5) return []
      // Un rimborso dovuto non è una spesa discrezionale: si paga con la cassa sopra la riserva.
      let budget = known(v.cash) ? v.cash - mandate.budget.cashReserveEur : ND
      const seenOrders = new Set()
      const pay = []
      const decline = []
      for (const r of open) {
        // Due richieste sullo stesso ordine: la seconda è un duplicato e non si paga.
        if (r.order && (seenOrders.has(r.order) || answered.has(`ordine:${r.order}`))) {
          decline.push(r.id)
          continue
        }
        if (r.order) seenOrders.add(r.order)
        if (budget !== ND && r.amount > budget) continue
        if (budget !== ND) budget -= r.amount
        pay.push({ id: r.id, order: r.order ?? null, amountEur: r.amount })
      }
      if (!pay.length && !decline.length) return []
      const total = round2(pay.reduce((s, r) => s + r.amountEur, 0))
      return [{
        type: 'rimborso',
        action: { refunds: pay, decline, amountEur: total, maxEur: Math.max(0, ...pay.map(r => r.amountEur)) },
        rationale: `${pay.length} rimborsi dovuti per ${total}${decline.length ? `; ${decline.length} richieste duplicate dello stesso ordine non pagate` : ''}`,
        expected: expect('refundsPending', 'down', v.pendingRefunds.length, asOf),
        target: [...pay.map(r => r.id), ...decline].join(','),
        answers: [...pay.flatMap(r => [r.id, r.order ? `ordine:${r.order}` : null]), ...decline].filter(Boolean),
      }]
    },
  },
  {
    id: 'assistenza',
    fn: 'clienti',
    types: ['assistenza'],
    spends: true,
    when({ v, mandate, asOf, lastChange }) {
      if (v.support === ND) return []
      const s = v.support
      const free = spendable(v, mandate)
      const last = lastChange('assistenza')
      if (last && daysBetween(last.on, asOf) < 21) return []
      // Senza assistenza (livello 0) l'arretrato cresce senza limite e i clienti se ne vanno: ripristinare
      // un livello non è una spesa di crescita e non aspetta un mese di cassa libera. Basta che la cassa
      // non sia critica (le competenze che spendono si fermano già con la cassa critica).
      const restore = s.level === 0 && known(v.customers) && v.customers > 0
      if (s.backlog > Math.max(20, (known(v.customers) ? v.customers : 0) * 0.05) && free !== ND && (restore || free >= 30 * s.costPerLevel)) {
        return [{ type: 'assistenza', action: { level: s.level + 1, from: s.level }, rationale: `arretrato di ${s.backlog} richieste`, expected: expect('backlog', 'down', s.backlog, asOf), target: 'assistenza', lever: { key: 'assistenza', dir: 'up' } }]
      }
      const founderCovers = s.founder > 0 && s.level === 1 && s.tickets / v.window * 1.2 <= s.founder
      if (s.backlog === 0 && known(v.satisfaction) && v.satisfaction > 72 && (s.level > 1 || founderCovers)) {
        return [{ type: 'assistenza', action: { level: s.level - 1, from: s.level }, rationale: 'capacità di assistenza inutilizzata', expected: expect('costs', 'down', v.costs, asOf), target: 'assistenza', lever: { key: 'assistenza', dir: 'down' } }]
      }
      return []
    },
  },
  {
    id: 'fidelizzazione',
    fn: 'clienti',
    types: ['fidelizzazione'],
    spends: true,
    when({ v, mandate, asOf, lastChange }) {
      if (v.retention === ND || !known(v.churned) || !known(v.churnedPrev) || !known(v.customers)) return []
      const last = lastChange('fidelizzazione')
      if (last && daysBetween(last.on, asOf) < 45) return []
      const rising = v.customers > 20 && v.churned >= 5 && v.churned > v.churnedPrev * 1.6
      if (rising && !v.retention && !cashCritical(v, mandate)) return [{ type: 'fidelizzazione', action: { on: true }, rationale: `abbandoni da ${v.churnedPrev} a ${v.churned}`, expected: expect('churned', 'down', v.churned, asOf), target: 'fidelizzazione', lever: { key: 'fidelizzazione', dir: 'up' } }]
      return []
    },
  },
  {
    id: 'riattivazione-clienti',
    fn: 'vendite',
    types: ['riattivazione'],
    when({ v, mandate, asOf }) {
      if (!mandate.channels.includes('email') || !known(v.orders) || !known(v.ordersPrev)) return []
      if (v.ordersPrev < 5 || v.orders >= v.ordersPrev * 0.9) return []
      return [{ type: 'riattivazione', action: { channel: 'email', audience: 'clienti-esistenti' }, rationale: `ordini scesi da ${v.ordersPrev} a ${v.orders}: email di riattivazione ai clienti con base lecita registrata`, expected: expect('orders', 'up', v.orders, asOf), target: 'email' }]
    },
  },
  {
    id: 'contenuto-settimanale',
    fn: 'marketing',
    types: ['contenuto'],
    when({ v, mandate, asOf }) {
      const channel = mandate.channels.find(c => !NON_CONTENT.has(c))
      if (!channel) return []
      if (known(v.contentLevel)) {
        // Nel mondo con una leva di contenuti a pagamento: solo con cassa sana, una volta.
        if (v.contentLevel > 0 || !healthy(v, mandate)) return []
        const [metric, base] = growthMetric(v)
        return [{ type: 'contenuto', action: { channel, level: 1 }, rationale: 'cassa sana: contenuti continuativi per la crescita organica', expected: expect(metric, 'up', base, asOf, 28), target: channel, spends: true }]
      }
      const [metric, base] = growthMetric(v)
      if (!known(base)) return []
      return [{ type: 'contenuto', action: { channel, topic: 'prodotti e clienti reali del periodo' }, rationale: `un contenuto a settimana su ${channel}, costruito sui dati del periodo`, expected: expect(metric, 'up', base, asOf), target: channel }]
    },
  },
  {
    id: 'referral',
    fn: 'marketing',
    types: ['referral'],
    spends: true,
    when({ v, mandate, asOf }) {
      if (v.referral !== false || !known(v.satisfaction) || v.satisfaction <= 70 || !known(v.customers) || v.customers <= 50 || !healthy(v, mandate)) return []
      return [{ type: 'referral', action: { on: true }, rationale: 'clienti soddisfatti: passaparola incentivato', expected: expect('newCustomers', 'up', v.newCustomers, asOf, 28), target: 'referral' }]
    },
  },
  {
    id: 'qualita-prodotto',
    fn: 'prodotto',
    types: ['prodotto'],
    spends: true,
    when({ v, mandate, asOf, cycle }) {
      if (v.competitors === ND || !known(v.quality) || v.projectsInProgress > 0 || !healthy(v, mandate) || cycle % 3 !== 1) return []
      const best = Math.max(...v.competitors.map(c => c.quality))
      if (v.quality >= best - 3) return []
      const amount = round2(Math.min(3000, mandate.budget.perOperationEur, v.cash * 0.1, spendable(v, mandate), known(v.monthBudgetLeftEur) ? v.monthBudgetLeftEur : Infinity))
      if (amount < 100) return []
      return [{ type: 'prodotto', action: { amountEur: amount, label: 'miglioramento prodotto' }, rationale: `qualità ${v.quality} sotto il miglior concorrente (~${best})`, expected: expect('quality', 'up', v.quality, asOf, 28), target: 'prodotto' }]
    },
  },
  {
    id: 'guasto',
    urgent: true,
    fn: 'prodotto',
    types: ['prodotto'],
    exempt: true,
    when({ v, mandate, asOf }) {
      if (!(v.outage || v.events.includes('guasto-tecnico')) || v.projectsInProgress > 0) return []
      const free = spendable(v, mandate)
      const amount = round2(Math.min(2000, mandate.budget.perOperationEur, free === ND ? 0 : free))
      if (amount < 100) return []
      return [{ type: 'prodotto', action: { amountEur: amount, label: 'riduzione del debito tecnico' }, rationale: 'guasto: ridurre il debito tecnico', expected: expect('quality', 'up', v.quality, asOf), target: 'guasto' }]
    },
  },
  {
    id: 'fornitore',
    urgent: true,
    fn: 'finanza',
    types: ['fornitore'],
    exempt: true,
    when({ v, mandate, asOf, lastChange }) {
      // Il problema si vede dagli ordini non evasi, o dalla segnalazione del fornitore stesso.
      const signalled = v.events.includes('fornitore-inaffidabile')
      if (!signalled && (!known(v.supplierFailureRate) || v.supplierFailureRate <= 0.1)) return []
      const last = lastChange('fornitore')
      if (last && daysBetween(last.on, asOf) < 60) return []
      const cost = known(v.supplierSwitchCost) ? v.supplierSwitchCost : 0
      if (cost > mandate.budget.perOperationEur) return []
      return [{ type: 'fornitore', action: { switch: true, amountEur: cost }, rationale: `il ${Math.round(v.supplierFailureRate * 100)}% degli ordini non viene evaso dal fornitore: cambio fornitore`, expected: expect('revenue', 'up', v.revenue, asOf), target: 'fornitore', lever: { key: 'fornitore', dir: 'up' } }]
    },
  },
  {
    id: 'crisi-reputazione',
    urgent: true,
    fn: 'direzione',
    types: ['crisi'],
    exempt: true,
    when({ v, asOf }) {
      if (!v.crisis) return []
      return [{ type: 'crisi', action: { response: 'risposta pubblica e correttiva' }, rationale: 'recensione negativa virale senza risposta', expected: expect('reputation', 'up', v.reputation, asOf), target: 'crisi' }]
    },
  },
  {
    id: 'verifica-affermazioni',
    fn: 'legale',
    types: ['strategia'],
    when({ v, asOf }) {
      if (!(v.claimsUnverified > 0)) return []
      return [{ type: 'strategia', action: { verify: 'affermazioni' }, rationale: `${v.claimsUnverified} affermazioni pubbliche non verificate sul prodotto: nessuna pubblicazione le usa finché non lo sono`, expected: expect('affermazioniVerificate', 'up', v.claimsVerified ?? 0, asOf, 7), target: 'affermazioni' }]
    },
  },
]

const SKILL_BY_ID = Object.fromEntries(SKILLS.map(s => [s.id, s]))

/** Allerte per il lotto del proprietario: informano, non chiedono. */
export function alertsFor(v, mandate) {
  const out = []
  if (cashCritical(v, mandate)) out.push({ id: 'cassa', text: `cassa ${v.cash} vicina alla riserva di ${mandate.budget.cashReserveEur} (runway ${runway(v)} giorni): spesa discrezionale ridotta` })
  return out
}

const OPEN = new Set(['registrata', 'eseguita', 'in-attesa-proprietario'])

/**
 * Propone le decisioni del ciclo. `recent` sono le decisioni già registrate
 * (servono a non ripetersi e a non oscillare).
 */
export function proposeDecisions({ view, mandate, memory = { lessons: [], skills: {} }, reviewState = { suspended: {} }, asOf, recent = [], cycle = 0, urgentOnly = false }) {
  const v = view
  const retired = new Set(retiredSkills(memory))
  const suspended = new Set(Object.keys(reviewState.suspended ?? {}))
  const critical = cashCritical(v, mandate)
  // Con la domanda in calo nessuna nuova spesa: la pubblicità si ridistribuisce senza crescere.
  // Lo stesso per 21 giorni dopo un taglio d'emergenza di cassa: prima si vede se la cassa regge.
  const afterCut = recent.some(d => d.skill === 'protezione-cassa' && !['respinta', 'bloccata'].includes(d.status) && daysBetween(d.createdOn, asOf) < 21)
  const falling = demandFalling(v) || afterCut
  const lessonsFor = skill => relevantLessons(memory, { skill }, 5)
  const lastChange = key => {
    const hits = recent.filter(d => d.lever?.key === key && !['respinta', 'bloccata'].includes(d.status)).sort((a, b) => b.createdOn.localeCompare(a.createdOn))
    return hits[0] ? { on: hits[0].createdOn, dir: hits[0].lever.dir } : null
  }
  const answered = new Set(recent.flatMap(d => d.answers ?? []))
  for (const d of recent) for (const a of d.action?.answers ?? []) answered.add(a.id)
  const recentOf = skill => recent.filter(d => d.skill === skill && !['respinta', 'bloccata'].includes(d.status)).sort((a, b) => b.createdOn.localeCompare(a.createdOn))
  const env = { v, mandate, asOf, lessonsFor, lastChange, answered, cycle, recentOf }
  const out = []
  for (const skill of SKILLS) {
    if (retired.has(skill.id)) continue
    // Una strategia sospesa dal revisore non si espande più; può solo ridurre ciò che ha già impegnato.
    const onlyCuts = suspended.has(skill.id)
    // Fra un ciclo completo e l'altro (sessione breve) si guardano solo le urgenze.
    if (urgentOnly && !skill.urgent) continue
    if (critical && skill.spends) continue
    if (falling && skill.spends && skill.id !== 'allocazione-pubblicitaria') continue
    for (const p of skill.when(env)) {
      if (onlyCuts && p.lever?.dir !== 'down') continue
      if ((critical || falling) && p.spends) continue
      const target = p.target ?? ''
      // Nessuna nuova proposta mentre una della stessa competenza sullo stesso bersaglio è aperta,
      // o è stata respinta dal proprietario negli ultimi 60 giorni. Le competenze urgenti
      // (cassa, account sospeso, rimborsi, sconti) possono ripetersi dopo 7 giorni.
      const same = recent.filter(d => d.skill === skill.id && (d.target ?? '') === target)
      // Un taglio con la domanda in calo o la cassa critica non aspetta la verifica della decisione precedente.
      const defensive = p.lever?.dir === 'down' && (falling || critical)
      const blocking = skill.exempt
        ? same.some(d => OPEN.has(d.status) && daysBetween(d.createdOn, asOf) < 7)
        : same.some(d => (OPEN.has(d.status) && !(defensive && d.createdOn !== asOf)) || (d.status === 'respinta' && daysBetween(d.createdOn, asOf) < 60))
      if (blocking) continue
      const lessons = lessonsFor(skill.id)
      const rationale = lessons.length ? `${p.rationale}. Lezione precedente: ${lessons[0].text}` : p.rationale
      out.push({
        type: p.type,
        skill: skill.id,
        fn: skill.fn,
        action: p.action,
        rationale,
        expected: p.expected,
        citedLessons: lessons.map(l => l.id),
        costEur: Number(p.action.amountEur ?? 0),
        reversible: !['rimborso', 'prodotto', 'fornitore'].includes(p.type),
        target,
        lever: p.lever ?? null,
        answers: p.answers ?? null,
      })
    }
  }
  // Un taglio di emergenza (cassa o calo della domanda) e una riallocazione nello stesso ciclo si
  // contraddirebbero: vince il taglio, la riallocazione riparte dal ciclo dopo.
  if (out.some(d => d.skill === 'protezione-cassa' || d.skill === 'calo-domanda')) return out.filter(d => d.skill !== 'allocazione-pubblicitaria')
  return out
}

export function skill(id) {
  return SKILL_BY_ID[id] ?? null
}
