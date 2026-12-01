/**
 * Metriche con provenienza (C1).
 *
 * Ogni valore porta le fonti da cui nasce (id di voci e osservazioni) e la
 * formula. Una metrica che nessuna fonte collegata fornisce è N/D, mai 0, e
 * genera il compito di collegarla. `reconstruct` ricalcola lo stesso numero
 * rileggendo i file di origine, senza passare dal registro.
 */

import { entries as ledgerEntries, entryId } from './ledger.mjs'
import { ownerItems } from './owner.mjs'
import { healthySources, listSources, observations as ledgerObservations, providedMetrics, provides, rereadSource } from './sources.mjs'
import { listTasks } from './tasks.mjs'
import { ND, Refusal, round2 } from './util.mjs'

const DAY = 86400000
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)

/** Le metriche che un'azienda deve avere collegate per essere gestita sui numeri. */
export const CORE_METRICS = ['revenue', 'refunds', 'orders', 'customers', 'costs', 'adSpend', 'cash', 'leads']

const HOW_TO_CONNECT = {
  revenue: 'export delle vendite (CSV) o Stripe in sola lettura',
  refunds: 'export delle vendite con note di credito, o Stripe',
  orders: 'export delle vendite',
  customers: 'export delle vendite con id cliente',
  costs: 'CSV delle uscite (estratto conto o contabilità) con il connettore csv-voci',
  adSpend: 'export della spesa pubblicitaria per canale (csv-voci, categoria pubblicita)',
  cash: 'saldo di cassa periodico (csv-voci, tipo cassa) o estratto conto',
  leads: 'contatti per canale (csv-metriche) da analytics o CRM',
}

const STALE_DAYS = 14
const sumCents = list => list.reduce((s, e) => s + e.amountCents, 0)
const ids = list => list.map(e => e.id)

/**
 * Definizioni: `needs` è ciò che una fonte deve dichiarare di fornire.
 * `calc` riceve le voci e le osservazioni fino ad asOf e la finestra.
 */
const DEFS = {
  revenue: { needs: 'revenue', unit: 'valuta', formula: 'somma dei ricavi nella finestra', calc: ({ inWindow }) => money(inWindow('ricavo')) },
  refunds: { needs: 'refunds', unit: 'valuta', formula: 'somma dei rimborsi nella finestra', calc: ({ inWindow }) => money(inWindow('rimborso')) },
  orders: { needs: 'orders', unit: 'numero', formula: 'numero di ricavi (ordini) nella finestra', calc: ({ inWindow }) => count(inWindow('ricavo')) },
  customers: {
    needs: 'customers',
    unit: 'numero',
    formula: 'clienti distinti con almeno un ordine nella finestra',
    calc: ({ inWindow }) => {
      const list = inWindow('ricavo').filter(e => e.customer)
      return { value: new Set(list.map(e => e.customer)).size, sources: ids(list) }
    },
  },
  newCustomers: {
    needs: 'customers',
    unit: 'numero',
    formula: 'clienti il cui primo ordine di sempre cade nella finestra',
    calc: ({ all, from, asOf }) => {
      const first = new Map()
      for (const e of all) if (e.type === 'ricavo' && e.customer && e.date <= asOf && (!first.has(e.customer) || e.date < first.get(e.customer).date)) first.set(e.customer, e)
      const list = [...first.values()].filter(e => e.date > from)
      return { value: list.length, sources: ids(list) }
    },
  },
  costs: { needs: 'costs', unit: 'valuta', formula: 'somma dei costi nella finestra', calc: ({ inWindow }) => money(inWindow('costo')) },
  ownerPayments: { needs: 'ownerPayments', unit: 'valuta', stale: false, formula: 'pagamenti eseguiti dal proprietario e confermati nella finestra', calc: ({ inWindow }) => money(inWindow('costo')) },
  adSpend: { needs: 'adSpend', unit: 'valuta', formula: 'costi di categoria pubblicita nella finestra', calc: ({ inWindow }) => money(inWindow('costo').filter(e => e.category === 'pubblicita')) },
  fees: { needs: 'fees', unit: 'valuta', formula: 'commissioni di incasso nella finestra', calc: ({ inWindow }) => money(inWindow('costo').filter(e => e.category === 'commissioni')) },
  cash: {
    needs: 'cash',
    unit: 'valuta',
    formula: 'ultimo saldo di cassa registrato',
    calc: ({ all, asOf }) => {
      const last = all.filter(e => e.type === 'cassa' && e.date <= asOf).sort((a, b) => a.date.localeCompare(b.date)).at(-1)
      return last ? { value: last.amountCents / 100, sources: [last.id], currency: last.currency } : { value: ND, sources: [], missing: 'nessun saldo registrato' }
    },
  },
  leads: { needs: 'leads', unit: 'numero', formula: 'somma dei contatti nella finestra', calc: ({ obsInWindow }) => obsSum(obsInWindow('leads')) },
  tickets: { needs: 'tickets', unit: 'numero', formula: 'richieste di assistenza nella finestra', calc: ({ obsInWindow }) => obsSum(obsInWindow('tickets')) },
}

function money(list) {
  // Valute diverse non si sommano: meglio N/D di un numero sbagliato.
  const currencies = new Set(list.map(e => e.currency))
  if (currencies.size > 1) return { value: ND, sources: ids(list), missing: `valute diverse (${[...currencies].join(', ')})` }
  return { value: round2(sumCents(list) / 100), sources: ids(list), currency: [...currencies][0] ?? null }
}
function count(list) {
  return { value: list.length, sources: ids(list) }
}
function obsSum(list) {
  return { value: list.reduce((s, o) => s + o.value, 0), sources: list.map(o => o.id) }
}

/** Metriche derivate: rapporti fra metriche di base, con le fonti di entrambe. */
const DERIVED = {
  avgOrderValue: { of: ['revenue', 'orders'], formula: 'ricavi / ordini', calc: (r, o) => (o > 0 ? round2(r / o) : ND) },
  refundRate: { of: ['refunds', 'revenue'], formula: 'rimborsi / ricavi', calc: (f, r) => (r > 0 ? round2(f / r) : ND) },
  netRevenue: { of: ['revenue', 'refunds'], formula: 'ricavi − rimborsi', calc: (r, f) => round2(r - f) },
}

export const METRIC_NAMES = [...Object.keys(DEFS), ...Object.keys(DERIVED)]

/**
 * Una fonte contribuisce solo alle metriche che dichiara di fornire: due
 * fonti che registrano le stesse vendite non si sommano per sbaglio, e il
 * numero coincide con quello ricostruito dai file di quelle sole fonti.
 */
function computeAll({ all: everything, obs: allObs, asOf, windowDays, provided, providers }) {
  const from = addDays(asOf, -windowDays)
  const out = {}
  for (const [name, def] of Object.entries(DEFS)) {
    if (!provided.has(def.needs)) {
      out[name] = { value: ND, sources: [], formula: def.formula, missing: def.needs }
      continue
    }
    const ok = providers.get(def.needs) ?? new Set()
    const all = everything.filter(e => ok.has(e.source.sourceId))
    const obs = allObs.filter(o => ok.has(o.source.sourceId))
    // Dati fermi: se l'ultima voce delle fonti è di oltre 14 giorni prima, la finestra non è misurata.
    if (def.stale !== false) {
      const last = [...all, ...obs].reduce((max, e) => (e.date > max ? e.date : max), '')
      if (last && last < addDays(asOf, -STALE_DAYS)) {
        out[name] = { value: ND, sources: [], formula: def.formula, missing: `dati fermi al ${last}` }
        continue
      }
    }
    const inWindow = type => all.filter(e => e.type === type && e.date > from && e.date <= asOf)
    const obsInWindow = metric => obs.filter(o => o.metric === metric && o.date > from && o.date <= asOf)
    out[name] = { ...def.calc({ all, inWindow, obsInWindow, from, asOf }), formula: def.formula, unit: def.unit }
  }
  for (const [name, def] of Object.entries(DERIVED)) {
    const parts = def.of.map(m => out[m])
    if (parts.some(p => p.value === ND)) out[name] = { value: ND, sources: [], formula: def.formula, missing: parts.find(p => p.value === ND).missing }
    else out[name] = { value: def.calc(...parts.map(p => p.value)), sources: parts.flatMap(p => p.sources), formula: def.formula }
  }
  return out
}

/** Vista delle metriche ad `asOf`, con la finestra precedente per i confronti. */
/** Per ogni metrica fornita, gli id delle fonti che la forniscono. */
function providerMap(ctx) {
  const map = new Map([['ownerPayments', new Set(['proprietario'])]])
  for (const source of healthySources(ctx)) {
    for (const need of provides(source)) {
      if (!map.has(need)) map.set(need, new Set())
      map.get(need).add(source.id)
    }
  }
  return map
}

export function metricsView(ctx, { asOf, windowDays = 30 }) {
  const all = ledgerEntries(ctx).filter(e => e.date <= asOf)
  const obs = ledgerObservations(ctx).filter(o => o.date <= asOf)
  const provided = providedMetrics(ctx)
  const providers = providerMap(ctx)
  const currency = ctx.read('mandate.json', null)?.mandate?.currency ?? all.find(e => e.type === 'ricavo')?.currency ?? 'EUR'
  return {
    asOf,
    windowDays,
    currency,
    metrics: computeAll({ all, obs, asOf, windowDays, provided, providers }),
    previous: computeAll({ all, obs, asOf: addDays(asOf, -windowDays), windowDays, provided, providers }),
  }
}

/**
 * Ricostruisce una metrica rileggendo i file di origine delle fonti che la
 * forniscono. Il registro non entra nel calcolo: se un numero del rapporto
 * non coincide, il registro e la fonte divergono.
 */
export function reconstruct(ctx, metric, { asOf, windowDays = 30 }) {
  const needed = DERIVED[metric] ? DERIVED[metric].of.map(m => DEFS[m].needs) : [DEFS[metric]?.needs]
  if (!needed[0]) throw new Refusal(`metrica sconosciuta: ${metric}`)
  const all = []
  const obs = []
  for (const source of listSources(ctx)) {
    if (source.lastError || !provides(source).some(p => needed.includes(p))) continue
    const read = rereadSource(ctx, source)
    // Le istantanee possono sovrapporsi: una voce conta una volta, come nel registro.
    const seen = new Set(all.map(e => e.id))
    for (const e of read.entries) {
      const id = entryId(e.source)
      if (e.date <= asOf && !seen.has(id)) {
        all.push({ ...e, id })
        seen.add(id)
      }
    }
    for (const o of read.observations) if (o.date <= asOf) obs.push(o)
  }
  // I pagamenti confermati dal proprietario si rileggono dalle sue risposte.
  if (needed.includes('ownerPayments')) {
    for (const i of ownerItems(ctx)) {
      if (i.kind !== 'pagamento' || i.answer?.answer !== 'eseguito' || i.answer.on > asOf) continue
      const source = { connector: 'conferma-proprietario', sourceId: 'proprietario', ref: `${i.id}${i.answer.ref ? `:${i.answer.ref}` : ''}` }
      all.push({ date: i.answer.on, type: 'costo', amountCents: i.amountCents, currency: i.currency ?? 'EUR', category: i.category ?? null, source, id: entryId(source) })
    }
  }
  return computeAll({ all, obs, asOf, windowDays, provided: providedMetrics(ctx), providers: providerMap(ctx) })[metric].value
}

/** Compiti aperti: fonti da collegare (derivati) più quelli registrati. */
export function openTasks(ctx) {
  const provided = providedMetrics(ctx)
  const derived = CORE_METRICS.filter(m => !provided.has(DEFS[m].needs)).map(metric => ({
    id: `collegare-${metric}`,
    type: 'collegare',
    metric,
    fn: 'direzione',
    text: `Collegare la fonte di "${metric}": ${HOW_TO_CONNECT[metric]}`,
  }))
  return [...derived, ...listTasks(ctx).filter(t => t.status === 'aperto')]
}
