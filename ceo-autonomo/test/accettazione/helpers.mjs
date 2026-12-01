// Strumenti comuni alle prove di accettazione. Fanno parte del congelamento.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function tempRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ceo-acc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Mandato completo e valido, usato da più prove. */
export function answers(overrides = {}) {
  return {
    budget: { monthlyEur: 900, perOperationEur: 300, cashReserveEur: 500 },
    pricing: { minEur: 10, maxEur: 60, maxChangePct: 15 },
    channels: ['linkedin', 'email', 'search'],
    tone: 'diretto, concreto, niente promesse',
    limits: { maxDiscountPct: 10, refundAutoEur: 80, forbiddenClaims: ['intelligenza artificiale'], forbiddenActions: [] },
    objectives: [{ metric: 'revenue', target: 3000, deadline: '2011-03-31', label: 'fatturato mensile 3000 euro' }],
    ...overrides,
  }
}

/**
 * Un CSV nel formato UCI Online Retail, deterministico: `days` giorni a
 * partire da `start`, con ordini, una nota di credito ogni 9 giorni.
 */
export function writeRetailCsv(file, { start = '2010-12-01', days = 60 } = {}) {
  const rows = ['InvoiceNo,StockCode,Description,Quantity,InvoiceDate,UnitPrice,CustomerID,Country']
  const base = new Date(`${start}T00:00:00Z`)
  let invoice = 600000
  for (let d = 0; d < days; d += 1) {
    const day = new Date(base.getTime() + d * 86400000)
    const stamp = `${day.getUTCMonth() + 1}/${day.getUTCDate()}/${day.getUTCFullYear()} 10:${String(d % 60).padStart(2, '0')}`
    const orders = 3 + (d % 4)
    for (let o = 0; o < orders; o += 1) {
      invoice += 1
      const customer = 12000 + ((d * 7 + o * 3) % 40)
      rows.push(`${invoice},A${o},ARTICOLO ${o},${2 + o},${stamp},${(1.5 + o).toFixed(2)},${customer},Italy`)
      rows.push(`${invoice},B${o},ALTRO ${o},1,${stamp},4.95,${customer},Italy`)
    }
    if (d % 9 === 4) rows.push(`C${invoice},A0,ARTICOLO 0,-2,${stamp},1.50,${12000 + (d % 40)},Italy`)
  }
  writeFileSync(file, `${rows.join('\n')}\n`)
  return file
}

export function addDays(iso, n) {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10)
}
