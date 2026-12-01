/**
 * Contabilita' del simulatore, in centesimi interi.
 *
 * Ogni movimento di cassa del mondo simulato passa da `post`: la cassa e' il
 * saldo dei movimenti, non un numero aggiornato a parte. Da qui escono i
 * rendiconti per anno (conto economico, flussi di cassa, stato patrimoniale)
 * e la quadratura al centesimo.
 *
 * E' una contabilita' di gestione semplificata: incassi e pagamenti avvengono
 * il giorno stesso, quindi niente crediti verso clienti, debiti verso
 * fornitori, IVA o magazzino. Gli investimenti in prodotto si capitalizzano e
 * si ammortizzano; le imposte sono facoltative (aliquota indicata da chi
 * lancia la simulazione) e semplificate. I limiti sono in docs/LIMITS.md.
 */

export const YEAR_DAYS = 365
/** 36 mesi di ammortamento a quote costanti. */
export const DEPRECIATION_DAYS = 1095

/** Piano dei conti. `kind` decide dove la voce finisce nei rendiconti. */
export const ACCOUNTS = {
  revenue: { label: 'Ricavi di vendita', kind: 'revenue' },
  refunds: { label: 'Rimborsi ai clienti', kind: 'loss' },
  cogs: { label: 'Costo del venduto', kind: 'direct' },
  paymentFees: { label: 'Commissioni di pagamento', kind: 'direct' },
  fixed: { label: 'Costi fissi di struttura', kind: 'opex' },
  advertising: { label: "Pubblicita'", kind: 'opex' },
  content: { label: 'Contenuti', kind: 'opex' },
  outreach: { label: 'Contatto commerciale diretto', kind: 'opex' },
  support: { label: 'Assistenza clienti', kind: 'opex' },
  retention: { label: 'Fidelizzazione', kind: 'opex' },
  referral: { label: 'Premi di passaparola', kind: 'opex' },
  research: { label: 'Ricerche di mercato', kind: 'opex' },
  partnership: { label: 'Partnership', kind: 'opex' },
  supplier: { label: 'Cambio fornitore', kind: 'opex' },
  extraordinary: { label: 'Spese impreviste', kind: 'opex' },
  productInvestment: { label: 'Investimenti in prodotto', kind: 'capex' },
}

const OPEX = Object.keys(ACCOUNTS).filter(k => ACCOUNTS[k].kind === 'opex')
const euro = c => c / 100

export function openBooks(capitalCents, { taxRatePct = 0 } = {}) {
  // Interi sicuri: oltre 2^53 una somma di centesimi non e' piu' esatta e la quadratura mentirebbe.
  if (!Number.isSafeInteger(capitalCents) || capitalCents <= 0) throw new RangeError(`capitale in centesimi interi positivi, non ${capitalCents}`)
  if (!(taxRatePct >= 0 && taxRatePct <= 100)) throw new RangeError(`aliquota da 0 a 100, non ${taxRatePct}`)
  return { capitalCents, cashCents: capitalCents, taxRatePct, assets: [], lossCarryCents: 0, years: [] }
}

function emptyYear(books, index) {
  return {
    year: index + 1,
    fromDay: index * YEAR_DAYS,
    lastDay: index * YEAR_DAYS,
    openingCashCents: books.cashCents,
    closingCashCents: books.cashCents,
    lines: Object.fromEntries(Object.keys(ACCOUNTS).map(k => [k, 0])),
    depreciationCents: 0,
    taxCents: 0,
    taxableCents: 0,
    lossCarryUsedCents: 0,
    closed: false,
  }
}

/** L'anno del giorno indicato; gli anni intermedi senza movimenti nascono vuoti. */
function yearOf(books, day) {
  const index = Math.floor(day / YEAR_DAYS)
  while (books.years.length <= index) books.years.push(emptyYear(books, books.years.length))
  const year = books.years[index]
  year.lastDay = Math.max(year.lastDay, day)
  return year
}

/**
 * Registra un movimento. L'importo e' sempre positivo; il segno lo da' il
 * conto: i ricavi entrano, tutto il resto esce. Un investimento esce dalla
 * cassa ma non e' un costo: diventa un'immobilizzazione da ammortizzare.
 */
export function post(books, account, amountCents, day) {
  if (!ACCOUNTS[account]) throw new Error(`conto sconosciuto: ${account}`)
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new RangeError(`${account}: centesimi interi non negativi, non ${amountCents}`)
  if (!Number.isInteger(day) || day < 0) throw new RangeError(`giorno non valido: ${day}`)
  const year = yearOf(books, day)
  if (year.closed) throw new Error(`anno ${year.year} gia' chiuso: nessun movimento dopo la chiusura`)
  year.lines[account] += amountCents
  books.cashCents += account === 'revenue' ? amountCents : -amountCents
  if (account === 'productInvestment' && amountCents > 0) books.assets.push({ costCents: amountCents, startDay: day, depreciatedCents: 0 })
  year.closingCashCents = books.cashCents
  return books.cashCents
}

/** Quota d'ammortamento del giorno: cumulata e arrotondata per difetto, il totale torna al centesimo. */
export function depreciate(books, day) {
  const year = yearOf(books, day)
  for (const asset of books.assets) {
    // Un bene non si ammortizza prima di essere acquistato: senza questa
    // guardia la quota uscirebbe negativa.
    if (asset.depreciatedCents >= asset.costCents || day < asset.startDay) continue
    const elapsed = Math.min(DEPRECIATION_DAYS, day - asset.startDay + 1)
    const due = Math.floor((asset.costCents * elapsed) / DEPRECIATION_DAYS)
    year.depreciationCents += due - asset.depreciatedCents
    asset.depreciatedCents = due
  }
}

/** Risultato operativo dell'anno, in centesimi: ricavi meno costi, rimborsi e ammortamenti. */
function ebitCents(year) {
  const l = year.lines
  return l.revenue - l.refunds - l.cogs - l.paymentFees - OPEX.reduce((s, k) => s + l[k], 0) - year.depreciationCents
}

/** Risultato operativo di tutti gli anni, in centesimi: sommare gli euro dei rendiconti accumula errori e puo' dare -0. */
export function operatingResultCents(books) {
  return books.years.reduce((s, year) => s + ebitCents(year), 0)
}

/**
 * Imposta sull'utile dopo il riporto delle perdite degli anni precedenti.
 * Semplificata: un'aliquota unica, riporto integrale e senza scadenza.
 */
function taxFor(books, ebit) {
  if (ebit <= 0) return { taxable: 0, used: 0, tax: 0, carryAfter: books.lossCarryCents - ebit }
  const used = Math.min(books.lossCarryCents, ebit)
  const taxable = ebit - used
  return { taxable, used, tax: Math.round((taxable * books.taxRatePct) / 100), carryAfter: books.lossCarryCents - used }
}

/** Chiude l'anno: calcola l'imposta, la paga, aggiorna il riporto delle perdite. */
export function closeYear(books, day) {
  const year = yearOf(books, day)
  if (year.closed) return year
  const t = taxFor(books, ebitCents(year))
  year.taxableCents = t.taxable
  year.lossCarryUsedCents = t.used
  year.taxCents = t.tax
  books.lossCarryCents = t.carryAfter
  books.cashCents -= t.tax
  year.closingCashCents = books.cashCents
  year.closed = true
  return year
}

/**
 * I rendiconti per anno, in euro. Un anno non chiuso (orizzonte non multiplo
 * di 365 giorni) mostra l'imposta maturata come debito, non pagata. Ogni anno
 * porta le proprie verifiche: flussi di cassa contro saldo registrato e
 * stato patrimoniale in pareggio.
 */
export function statements(books) {
  let netFixed = 0
  let retained = 0
  return books.years.map(year => {
    const l = year.lines
    let tax = year.taxCents
    let taxPayable = 0
    let taxable = year.taxableCents
    let lossCarryUsed = year.lossCarryUsedCents
    if (!year.closed) {
      // L'anno aperto: imposta maturata sul periodo, con il riporto disponibile
      // ora. Il riporto usato si mostra con l'imponibile che ha ridotto.
      const t = taxFor(books, ebitCents(year))
      tax = t.tax
      taxable = t.taxable
      lossCarryUsed = t.used
      taxPayable = t.tax
    }
    const netRevenue = l.revenue - l.refunds
    const grossMargin = netRevenue - l.cogs - l.paymentFees
    const opexTotal = OPEX.reduce((s, k) => s + l[k], 0)
    const ebitda = grossMargin - opexTotal
    const ebit = ebitda - year.depreciationCents
    const netIncome = ebit - tax
    const operating = ebitda
    // `0 - x` e non `-x`: con x a zero il secondo da' -0, che nei report diventa "-0,00".
    const investing = 0 - l.productInvestment
    const taxesPaid = 0 - year.taxCents
    const computedClosing = year.openingCashCents + operating + investing + taxesPaid
    netFixed += l.productInvestment - year.depreciationCents
    retained += netIncome
    const cash = year.closingCashCents
    const assets = Math.max(cash, 0) + netFixed
    const liabilities = Math.max(-cash, 0) + taxPayable
    const equity = books.capitalCents + retained
    return {
      year: year.year,
      fromDay: year.fromDay,
      toDay: year.lastDay,
      complete: year.closed,
      income: {
        revenue: euro(l.revenue),
        refunds: euro(l.refunds),
        netRevenue: euro(netRevenue),
        cogs: euro(l.cogs),
        paymentFees: euro(l.paymentFees),
        grossMargin: euro(grossMargin),
        opex: Object.fromEntries(OPEX.map(k => [k, euro(l[k])])),
        opexTotal: euro(opexTotal),
        ebitda: euro(ebitda),
        depreciation: euro(year.depreciationCents),
        ebit: euro(ebit),
        taxApplied: books.taxRatePct > 0,
        taxRatePct: books.taxRatePct,
        taxable: euro(taxable),
        lossCarryUsed: euro(lossCarryUsed),
        tax: euro(tax),
        netIncome: euro(netIncome),
      },
      cashFlow: {
        opening: euro(year.openingCashCents),
        operating: euro(operating),
        investing: euro(investing),
        taxes: euro(taxesPaid),
        closing: euro(cash),
      },
      balance: {
        cash: euro(Math.max(cash, 0)),
        netFixedAssets: euro(netFixed),
        overdraft: euro(Math.max(-cash, 0)),
        taxPayable: euro(taxPayable),
        capital: euro(books.capitalCents),
        retainedEarnings: euro(retained),
        equity: euro(equity),
        totalAssets: euro(assets),
        totalLiabilitiesAndEquity: euro(liabilities + equity),
      },
      checks: {
        cashFlowDifferenceCents: computedClosing - cash,
        balanceDifferenceCents: assets - (liabilities + equity),
      },
    }
  })
}

/**
 * Quadratura complessiva: capitale piu' tutti i flussi registrati deve dare
 * la cassa, al centesimo. Una differenza diversa da zero vuol dire che
 * qualcosa ha mosso la cassa fuori dai conti.
 */
export function reconcile(books) {
  const flows = books.years.reduce((s, y) => {
    const l = y.lines
    const out = Object.keys(ACCOUNTS).filter(k => k !== 'revenue').reduce((a, k) => a + l[k], 0)
    return s + l.revenue - out - y.taxCents
  }, 0)
  const differenceCents = books.capitalCents + flows - books.cashCents
  return { ok: differenceCents === 0, capital: euro(books.capitalCents), flows: euro(flows), cash: euro(books.cashCents), differenceCents, lossCarryForward: euro(books.lossCarryCents) }
}
