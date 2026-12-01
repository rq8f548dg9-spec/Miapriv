/**
 * Affermazioni pubbliche (C5, C7).
 *
 * Ogni cosa che l'azienda dice del prodotto è un'affermazione registrata,
 * con le parole che la riconoscono in un testo e una prova controllabile:
 * un file del prodotto che contiene un simbolo, un test, una pagina. Un testo
 * che usa un'affermazione non verificata, o vietata dal mandato, non esce.
 * È la regola nata da un caso reale: una pagina pubblica descriveva un'AI che
 * nel codice non c'era.
 */

import { existsSync, readFileSync } from 'node:fs'
import { sep } from 'node:path'
import { realpathSync } from 'node:fs'

/** In un'azienda reale una prova su file vale solo dentro il repository del prodotto indicato nel mandato. */
function needsProductRepo(ctx) {
  return !['prova', 'simulata'].includes(ctx.kind)
}

import { localDate, Refusal } from './util.mjs'

const FILE = 'affermazioni.json'
/** Minuscole, senza accenti, spazi compressi: "Intelligenza  Artificiale" e "intelligenza\nartificiale" sono la stessa frase. */
// Lettere cirilliche e greche che sembrano latine: "і" non deve far passare "intelligenza artificiale".
const CONFUSABLE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ɡ: 'g', һ: 'h', к: 'k', м: 'm', т: 't', в: 'b', н: 'h', α: 'a', ο: 'o', ρ: 'p', ι: 'i', ν: 'v', κ: 'k', τ: 't' }
export const normalizeText = s => ` ${String(s)
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/\p{Cf}/gu, '')
  // Lettere "vuote" che non si vedono (riempitivi coreani, spazio braille) e la ı turca.
  .replace(/[\u115F\u1160\u3164\uFFA0\u2800\u180E]/g, '')
  .replace(/ı/g, 'i')
  .toLocaleLowerCase('it')
  .replace(/[\u0370-\u03ff\u0400-\u04ff\u0500-\u052f\u0261]/g, ch => CONFUSABLE[ch] ?? ch)
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()} `
const lower = normalizeText

/** Vero se il testo (già normalizzato) contiene la frase come parole intere. */
export const containsPhrase = (normalized, phrase) => lower(phrase).trim() !== '' && normalized.includes(lower(phrase))

/**
 * Le frasi vietate dal mandato e le affermazioni registrate che un testo usa.
 * Unica regola di riconoscimento, per i testi del CEO e per il sito pubblico.
 */
export function matchClaims(text, { claims = [], forbiddenClaims = [] } = {}) {
  const t = lower(text)
  return { forbidden: forbiddenClaims.filter(phrase => containsPhrase(t, phrase)), used: claims.filter(c => c.terms.some(term => containsPhrase(t, term))) }
}

export function listClaims(ctx) {
  return ctx.read(FILE, { claims: [] }).claims
}

export function addClaim(ctx, { id, text, terms, evidence }) {
  if (!/^[a-z0-9-]{2,40}$/.test(String(id))) throw new Refusal(`id affermazione non valido: ${id}`)
  if (!text || !Array.isArray(terms) || terms.length === 0) throw new Refusal('affermazione senza testo o parole chiave')
  if (!evidence || !['file', 'assente'].includes(evidence.kind)) throw new Refusal('prova non valida: { kind: "file", path, contains } oppure { kind: "assente" } per ciò che il prodotto non fa')
  if (evidence.kind === 'file' && (!evidence.path || typeof evidence.contains !== 'string' || evidence.contains.trim().length < 3)) throw new Refusal('una prova su file richiede il percorso e un testo da cercare (almeno 3 caratteri)')
  const data = ctx.read(FILE, { claims: [] })
  const prev = data.claims.find(c => c.id === id)
  data.claims = data.claims.filter(c => c.id !== id)
  // Un'affermazione già trovata falsa resta falsa finché una verifica sul prodotto non dice il contrario.
  const status = evidence.kind === 'assente' || prev?.status === 'falsa' ? 'falsa' : 'da-verificare'
  data.claims.push({ id, text, terms, evidence, status, checkedOn: prev?.checkedOn ?? null })
  ctx.write(FILE, data)
  return data.claims.at(-1)
}

/** Controlla la prova di ogni affermazione sul prodotto com'è adesso. */
export function verifyClaims(ctx, { asOf = localDate(), productRoot = null } = {}) {
  const data = ctx.read(FILE, { claims: [] })
  const root = productRoot ?? ctx.read('mandate.json', null)?.mandate?.product?.repo ?? null
  const out = {}
  for (const c of data.claims) {
    if (c.evidence.kind === 'file') {
      // Se il mandato indica il repository del prodotto, la prova deve stare lì dentro.
      // Percorso reale: un collegamento simbolico dentro il prodotto verso un file qualsiasi non vale.
      let real = null
      try {
        real = realpathSync(c.evidence.path)
      } catch {
        real = null
      }
      let rootReal = null
      try {
        rootReal = root ? realpathSync(root) : null
      } catch {
        rootReal = null
      }
      const inProduct = Boolean(real) && (!root ? !needsProductRepo(ctx) : Boolean(rootReal) && real.startsWith(rootReal + sep))
      const ok = inProduct && existsSync(c.evidence.path) && readFileSync(c.evidence.path, 'utf8').includes(c.evidence.contains)
      c.status = ok ? 'verificata' : 'falsa'
    }
    c.checkedOn = asOf
    out[c.id] = c.status
  }
  ctx.write(FILE, data)
  return out
}

/** Le affermazioni che un testo usa, e i problemi che impediscono di pubblicarlo. */
export function checkText(ctx, text, mandate) {
  const match = matchClaims(text, { claims: listClaims(ctx), forbiddenClaims: mandate?.limits?.forbiddenClaims ?? [] })
  const problems = match.forbidden.map(phrase => `affermazione vietata dal mandato: "${phrase}"`)
  const used = []
  for (const c of match.used) {
    used.push(c.id)
    if (c.status !== 'verificata') problems.push(`affermazione "${c.text}" ${c.status === 'falsa' ? 'falsa: il prodotto non lo fa' : 'non ancora verificata sul prodotto'}`)
  }
  return { ok: problems.length === 0, problems, claimsUsed: used }
}

export function claimCounts(ctx) {
  const claims = listClaims(ctx)
  return { verified: claims.filter(c => c.status === 'verificata').length, unverified: claims.filter(c => c.status === 'da-verificare').length, false: claims.filter(c => c.status === 'falsa').length }
}
