/**
 * Consumi (C10): token letti dalle trascrizioni di Claude Code, attribuiti
 * alla decisione e alla funzione attive, e il loro costo equivalente.
 *
 * L'hook di fine turno (hooks/usage.mjs) chiama `recordTranscriptUsage`. Su
 * Claude Pro il costo vero è l'abbonamento: il costo "equivalente" usa il
 * listino pubblico delle API (src/prezzi.json) per confrontare il consumo con
 * ciò che l'azienda incassa. Un messaggio si conta una sola volta.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { dataRoot, openCompany } from './company.mjs'
import { readJson, round2, writeJson } from './util.mjs'

const PRICES = JSON.parse(readFileSync(new URL('./prezzi.json', import.meta.url), 'utf8'))

function ceoDir(root) {
  const d = join(dataRoot(root), '.ceo')
  mkdirSync(d, { recursive: true })
  return d
}

/** Chi sta lavorando adesso: l'azienda, la decisione, la funzione. */
export function setActive(root, { company, decisionId = null, fn = 'direzione' }) {
  writeJson(join(ceoDir(root), 'attivo.json'), { company, decisionId, fn, since: new Date().toISOString() })
}

export function getActive(root) {
  return readJson(join(ceoDir(root), 'attivo.json'), null)
}

function family(model) {
  const m = String(model ?? '').toLowerCase()
  return ['opus', 'haiku', 'sonnet', 'fable'].find(f => m.includes(f)) ?? 'sonnet'
}

/** Costo equivalente in euro di un messaggio secondo il listino dichiarato. */
export function equivalentCost(u, model) {
  const p = PRICES.models[family(model)]
  const usd = (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6
  return usd * PRICES.eurPerUsd
}

export function recordTranscriptUsage(root, { transcriptPath, agent = null }) {
  if (!transcriptPath || !existsSync(transcriptPath)) return { recorded: 0 }
  const active = getActive(root)
  const seenFile = join(ceoDir(root), 'consumi-visti.json')
  const seen = new Set(readJson(seenFile, { ids: [] }).ids)
  const fresh = []
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const msg = row.message
    if (row.type !== 'assistant' || !msg?.usage || !msg.id || seen.has(msg.id)) continue
    seen.add(msg.id)
    const u = { input: msg.usage.input_tokens ?? 0, output: msg.usage.output_tokens ?? 0, cacheRead: msg.usage.cache_read_input_tokens ?? 0, cacheWrite: msg.usage.cache_creation_input_tokens ?? 0 }
    fresh.push({ id: msg.id, model: msg.model ?? null, ...u, tokens: u.input + u.output + u.cacheRead + u.cacheWrite, eur: equivalentCost(u, msg.model) })
  }
  writeJson(seenFile, { ids: [...seen].slice(-20000) })
  if (!fresh.length) return { recorded: 0 }
  const at = new Date().toISOString()
  if (active?.company) {
    const ctx = openCompany(root, active.company)
    for (const f of fresh) ctx.append('consumi.jsonl', { ...f, at, decisionId: active.decisionId, fn: active.fn, agent })
  } else {
    const file = join(ceoDir(root), 'consumi-non-attribuiti.json')
    const data = readJson(file, { items: [] })
    data.items.push(...fresh.map(f => ({ ...f, at, agent })))
    writeJson(file, data)
  }
  return { recorded: fresh.length, company: active?.company ?? null }
}

export function usageSummary(ctx, { from = null, to = null } = {}) {
  const rows = ctx.lines('consumi.jsonl').filter(r => (!from || r.at.slice(0, 10) >= from) && (!to || r.at.slice(0, 10) <= to))
  const byDecision = {}
  const byFunction = {}
  let totalTokens = 0
  let eur = 0
  for (const r of rows) {
    totalTokens += r.tokens
    eur += r.eur
    if (r.decisionId) byDecision[r.decisionId] = (byDecision[r.decisionId] ?? 0) + r.tokens
    byFunction[r.fn ?? 'direzione'] = (byFunction[r.fn ?? 'direzione'] ?? 0) + r.tokens
  }
  return { totalTokens, byDecision, byFunction, equivalentCostEur: round2(eur), entries: rows.map(r => r.id), priceSource: PRICES.source }
}
