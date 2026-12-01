#!/usr/bin/env node
/**
 * Scanner di segreti e dati personali per un repository pubblico (prova D).
 *
 * Modalità:
 *   --staged   righe aggiunte nei file in stage e identità di chi committa
 *              (lo usa l'hook pre-commit);
 *   --history  tutti i commit di tutti i rami: contenuto dei file, messaggi,
 *              autore e committer.
 *   --json     stampa il risultato come JSON (sempre mascherato).
 *
 * Esce con 1 se trova qualcosa, 2 per un errore, 0 se è pulito.
 *
 * Regola: il valore trovato non viene mai stampato né salvato. Si stampano
 * tipo, posizione e una forma mascherata. Solo standard library di Node.
 */

import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// --- Riconoscitori ---------------------------------------------------------

// Ogni voce: tipo, espressione, eventuale verifica aggiuntiva sul valore.
// Le espressioni sono globali perché si cercano tutte le occorrenze.
const DETECTORS = [
  { type: 'stripe', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g },
  // Resend: re_ e almeno 20 caratteri; serve almeno una cifra per non
  // scambiare per chiave un identificatore snake_case che inizia con re_.
  { type: 'resend', re: /\bre_[A-Za-z0-9][A-Za-z0-9_]{19,}/g, check: v => /\d/.test(v.slice(3)) },
  { type: 'brevo', re: /\bx(?:keysib|smtpsib)-[A-Za-z0-9-]{20,}/g },
  { type: 'github', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { type: 'aws', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: 'google', re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { type: 'slack', re: /\bxox[bpoas]-[A-Za-z0-9-]{10,}/g },
  { type: 'pem', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, note: jwtNote },
  { type: 'supabase-token', re: /\b(?:sbp_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9_-]{10,}|sb_publishable_[A-Za-z0-9_-]{10,})/g },
  // L'identificativo di progetto Supabase dentro un URL: non è un segreto,
  // ma lega il repository a un progetto reale, quindi si riporta.
  { type: 'supabase-url', re: /\b[a-z0-9]{20}\.supabase\.(?:co|in)\b/g },
  { type: 'url-credenziali', re: /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@'"<>]+:[^\s/@'"<>]+@[A-Za-z0-9.-]*/g },
  { type: 'assegnazione', re: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"\n]{12,}/gi },
  { type: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, check: isRealEmail },
  // Telefoni: internazionale con +, cellulare italiano, fisso italiano.
  // I bordi escludono cifre attaccate a lettere, punti o trattini (hash,
  // decimali, date), che sono la fonte principale di falsi positivi.
  { type: 'telefono', re: /(?<![\w+.\/-])\+\d{1,3}(?:[ .-]?\d){7,13}(?![\w.])/g },
  { type: 'telefono', re: /(?<![\w+.\/-])(?:0039[ .-]?)?3\d{2}[ .-]?\d{3}[ .-]?\d{3,4}(?![\w.])/g },
  { type: 'telefono', re: /(?<![\w+.\/-])0\d{1,3}[ .-]?\d{5,8}(?![\w.])/g, check: v => { const n = v.replace(/\D/g, '').length; return n >= 9 && n <= 11 } },
  { type: 'iban', re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, check: ibanValid },
]

// Domini riservati dagli standard (RFC 2606, RFC 6761) e indirizzi automatici.
const RESERVED_EMAIL = /@(?:(?:[a-z0-9-]+\.)*example\.(?:com|org|net)|(?:[a-z0-9-]+\.)*[a-z0-9-]+\.(?:example|test|invalid|localhost)|localhost)$/i

function isRealEmail(v) {
  if (RESERVED_EMAIL.test(v)) return false
  if (v.toLowerCase() === 'noreply@anthropic.com') return false
  return true
}

function ibanValid(v) {
  const s = v.replace(/ /g, '')
  if (s.length < 15 || s.length > 34) return false
  const r = s.slice(4) + s.slice(0, 4)
  let mod = 0
  for (const ch of r) {
    const n = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55)
    for (const d of n) mod = (mod * 10 + Number(d)) % 97
  }
  return mod === 1
}

// Per un JWT si legge solo il ruolo dichiarato (anon, service_role…): serve a
// classificare il risultato senza mostrare il token.
function jwtNote(v) {
  try {
    const payload = JSON.parse(Buffer.from(v.split('.')[1], 'base64url').toString('utf8'))
    const parts = []
    if (payload.iss) parts.push(`iss=${String(payload.iss).slice(0, 8)}`)
    if (payload.role) parts.push(`role=${payload.role}`)
    return parts.join(' ') || undefined
  } catch {
    return undefined
  }
}

// --- Allowlist dei falsi positivi noti ------------------------------------
//
// Ogni voce dice perché è un falso positivo. I risultati ignorati non spariscono:
// si contano e si elencano (mascherati) con il loro motivo.
export const ALLOWLIST = [
  {
    type: 'email', value: /^noreply@github\.com$/i, where: /^(committer|autore)$/,
    reason: 'committer automatico dei commit fatti dal sito di GitHub (web-flow): non è la casella di una persona',
  },
  {
    type: 'email', value: /@users\.noreply\.github\.com$/i,
    reason: 'alias noreply di GitHub: non riceve posta e mostra solo il nome utente pubblico; è l\'indirizzo da usare nei commit pubblici',
  },
  {
    type: 'email', value: /^git@github\.com$/i,
    reason: 'utente SSH di GitHub negli URL dei remoti: non è una casella di posta',
  },
  {
    type: 'url-credenziali', value: /@(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|[A-Za-z0-9-]+\.(?:example|test|invalid))$/i,
    reason: 'credenziali in un URL verso un dominio riservato agli esempi (RFC 2606): non aprono niente',
  },
  {
    type: 'assegnazione', path: /^ceo-autonomo\/test\/connettori\.test\.mjs$/, value: /^token:\s*'AQVabcdefghijklmnopqrstuvwxyz\d{6}$/,
    reason: 'token finto nel formato LinkedIn per la prova che rifiuta le chiavi nelle opzioni: è l\'alfabeto in sequenza',
  },
  {
    type: 'email', path: /^ceo-autonomo\/src\/channels\.mjs$/, value: /^[a-z]@[a-z]\.it$/,
    reason: 'segnaposto di una lettera nel commento che documenta il formato del mittente: nessuna persona',
  },
  {
    type: 'email', path: /^ceo-autonomo\/finale\/prova-b\.mjs$/, value: /^onboarding@resend\.dev$/i,
    reason: 'mittente pubblico di prova di Resend (documentato dal fornitore per gli account senza dominio verificato): non è la casella di una persona',
  },
  // Fixture dei test (ceo-autonomo/test/): le chiavi finte come `sk_live_aaa`,
  // `re_test_finta` e `xkeysib-abc123def456` sono più corte dei formati veri e
  // i riconoscitori non le prendono, quindi non serve escluderle. Se una prova
  // futura usa una chiave finta di lunghezza vera, la si costruisce a runtime
  // concatenando i pezzi, non la si aggiunge qui.
]

function allowed(f, raw) {
  for (const a of ALLOWLIST) {
    if (a.type !== f.type) continue
    if (a.path && !a.path.test(f.file ?? '')) continue
    if (a.where && !a.where.test(f.where ?? '')) continue
    if (a.value && !a.value.test(raw)) continue
    return a.reason
  }
  return null
}

// --- Mascheramento ---------------------------------------------------------

export function mask(type, v) {
  if (type === 'email') {
    const [local, domain] = v.split('@')
    const tld = domain.split('.').pop()
    return `${local[0]}…@….${tld}`
  }
  if (type === 'supabase-url') return `${v.slice(0, 4)}….supabase.${v.split('.').pop()}`
  // Le forme mascherate non devono a loro volta sembrare un segreto, altrimenti
  // il rapporto che le contiene verrebbe respinto dall'hook: niente "u:p@" e
  // niente virgolette dopo l'assegnazione.
  if (type === 'url-credenziali') {
    const tld = v.includes('.') ? `….${v.split('.').pop()}` : '…'
    return `${v.split('://')[0]}://${v.split('://')[1][0]}…@${tld} (con password)`
  }
  if (type === 'assegnazione') {
    const m = v.match(/^([^:=]+?)\s*([:=])\s*['"](.*)$/s)
    return m ? `${m[1]}${m[2]} ${m[3].slice(0, 4)}…` : `${v.slice(0, 4)}…`
  }
  if (type === 'percorso-vietato') return v
  return `${v.slice(0, 4)}…`
}

// --- Scansione di un testo -------------------------------------------------

/**
 * Cerca segreti e dati personali in un testo. `onlyLines`, se dato, limita la
 * ricerca a quei numeri di riga (le righe aggiunte in stage).
 * Restituisce { findings, ignored } con i valori già mascherati.
 */
export function scanText(text, { file, where, onlyLines } = {}) {
  const findings = []
  const ignored = []
  const lineStarts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1)
  const lineOf = idx => {
    let lo = 0, hi = lineStarts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1 }
    return lo + 1
  }
  const seen = new Set()
  // Un tratto già riconosciuto non si riporta due volte: il cellulare dentro
  // un numero con +39, o "password@host" dentro un URL con credenziali, che
  // altrimenti sembrerebbe un'email.
  const spans = []
  const covered = (type, start, end) => spans.some(s => start < s.end && end > s.start &&
    (s.type === type || (type === 'email' && s.type === 'url-credenziali')))
  for (const d of DETECTORS) {
    d.re.lastIndex = 0
    for (const m of text.matchAll(d.re)) {
      const raw = m[0]
      if (d.check && !d.check(raw)) continue
      const line = lineOf(m.index)
      if (onlyLines && !onlyLines.has(line)) continue
      const key = `${d.type}|${line}|${raw}`
      if (seen.has(key) || covered(d.type, m.index, m.index + raw.length)) continue
      seen.add(key)
      spans.push({ type: d.type, start: m.index, end: m.index + raw.length })
      const f = { type: d.type, file, where, line, masked: mask(d.type, raw) }
      const note = d.note?.(raw)
      if (note) f.note = note
      const reason = allowed(f, raw)
      if (reason) ignored.push({ ...f, reason })
      else findings.push(Object.defineProperty(f, 'raw', { value: raw, enumerable: false }))
    }
  }
  return { findings, ignored }
}

// Qualunque file sotto una cartella `dati/`: i dati delle aziende restano sul
// disco del proprietario (vedi .gitignore), anche se aggiunti con `git add -f`.
export function forbiddenPath(path) {
  return /(^|\/)dati\//.test(path)
}

// --- Git -------------------------------------------------------------------

function git(args, opts = {}) {
  const encoding = opts.encoding === 'buffer' ? undefined : 'utf8'
  const r = spawnSync('git', args, { encoding, maxBuffer: 1 << 30, input: opts.input })
  if (r.status !== 0) {
    if (opts.allowFail) return null
    throw new Error(`git ${args.join(' ')}: ${String(r.stderr).trim()}`)
  }
  return r.stdout
}

// Legge molti oggetti in una sola chiamata a `git cat-file --batch`.
function readObjects(shas) {
  const out = new Map()
  if (shas.length === 0) return out
  const buf = git(['cat-file', '--batch'], { encoding: 'buffer', input: shas.join('\n') + '\n' })
  let pos = 0
  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos)
    const header = buf.subarray(pos, nl).toString('utf8').split(' ')
    if (header[1] === 'missing') { pos = nl + 1; continue }
    const size = Number(header[2])
    out.set(header[0], buf.subarray(nl + 1, nl + 1 + size))
    pos = nl + 1 + size + 1
  }
  return out
}

function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0)
}

function emailOf(ident) {
  const m = ident.match(/<([^>]*)>/)
  return m ? m[1] : ''
}

function scanIdentity(email, where, extra) {
  const res = { findings: [], ignored: [] }
  if (!email) return res
  const raw = email.trim()
  if (!/^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(raw) || !isRealEmail(raw)) return res
  const f = { type: 'email', where, ...extra, masked: mask('email', raw) }
  const reason = allowed(f, raw)
  if (reason) res.ignored.push({ ...f, reason })
  else res.findings.push(Object.defineProperty(f, 'raw', { value: raw, enumerable: false }))
  return res
}

// --- Modalità --staged -----------------------------------------------------

function scanStaged() {
  const findings = []
  const ignored = []
  const skipped = []
  const z = git(['diff', '--cached', '--name-status', '-z', '--no-renames', '--diff-filter=ACMT']).split('\0').filter(Boolean)
  const hasHead = git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true }) !== null
  for (let i = 0; i < z.length; i += 2) {
    const status = z[i]
    const path = z[i + 1]
    if (forbiddenPath(path)) findings.push({ type: 'percorso-vietato', file: path, masked: path })
    const blob = git(['cat-file', 'blob', `:${path}`], { encoding: 'buffer' })
    if (isBinary(blob)) { skipped.push(path); continue }
    const text = blob.toString('utf8')
    // Per un file modificato si guardano solo le righe nuove: un dato già
    // presente nella storia si corregge riscrivendo la storia, non bloccando
    // ogni commit che tocca quel file.
    let onlyLines
    if (status === 'M' && hasHead) {
      const old = git(['cat-file', 'blob', `HEAD:${path}`], { allowFail: true })
      if (old !== null) {
        const oldLines = new Set(old.split('\n'))
        onlyLines = new Set()
        text.split('\n').forEach((l, idx) => { if (!oldLines.has(l)) onlyLines.add(idx + 1) })
      }
    }
    const r = scanText(text, { file: path, onlyLines })
    findings.push(...r.findings)
    ignored.push(...r.ignored)
  }
  // Anche l'indirizzo di chi committa finisce nella storia pubblica.
  for (const [v, where] of [['GIT_AUTHOR_IDENT', 'autore'], ['GIT_COMMITTER_IDENT', 'committer']]) {
    const ident = git(['var', v], { allowFail: true })
    if (ident) {
      const r = scanIdentity(emailOf(ident), where)
      findings.push(...r.findings)
      ignored.push(...r.ignored)
    }
  }
  return { mode: 'staged', findings, ignored, skippedBinary: skipped }
}

// --- Modalità --history ----------------------------------------------------

function scanHistory() {
  const commits = git(['rev-list', '--all', '--date-order', '--reverse']).split('\n').filter(Boolean)
  const findings = new Map()
  const ignored = new Map()
  const skipped = new Map()
  const scannedBlobs = new Map()
  const add = (map, f, commit, raw) => {
    // Un risultato si riporta una volta per tipo, posto e valore, con il primo
    // commit in cui compare e il numero di commit che lo contengono.
    const key = `${f.type}|${f.file ?? f.where}|${raw}`
    const prev = map.get(key)
    if (prev) { prev.commits.add(commit); return }
    map.set(key, { ...f, commit: commit.slice(0, 7), commits: new Set([commit]) })
  }
  const commitObjs = readObjects(commits)
  for (const c of commits) {
    const raw = commitObjs.get(c).toString('utf8')
    const sep = raw.indexOf('\n\n')
    const head = raw.slice(0, sep)
    const message = raw.slice(sep + 2)
    for (const [field, where] of [['author', 'autore'], ['committer', 'committer']]) {
      const line = head.split('\n').find(l => l.startsWith(field + ' '))
      const email = line ? emailOf(line) : ''
      const r = scanIdentity(email, where)
      for (const f of r.findings) add(findings, f, c, f.raw)
      for (const f of r.ignored) add(ignored, f, c, email)
    }
    const rm = scanText(message, { where: 'messaggio' })
    for (const f of rm.findings) add(findings, f, c, f.raw)
    for (const f of rm.ignored) add(ignored, f, c, f.masked + f.line)

    const tree = git(['ls-tree', '-r', '-z', c]).split('\0').filter(Boolean)
    const entries = []
    for (const e of tree) {
      const tab = e.indexOf('\t')
      const [, kind, sha] = e.slice(0, tab).split(' ')
      if (kind === 'blob') entries.push({ sha, path: e.slice(tab + 1) })
    }
    // Si legge solo il contenuto che non è già stato analizzato a quel percorso.
    const todo = [...new Set(entries.filter(e => !scannedBlobs.has(`${e.sha}|${e.path}`)).map(e => e.sha))]
    const blobs = readObjects(todo)
    for (const { sha, path } of entries) {
      if (forbiddenPath(path)) add(findings, { type: 'percorso-vietato', file: path, masked: path }, c, path)
      const key = `${sha}|${path}`
      if (scannedBlobs.has(key)) {
        // Stesso contenuto già analizzato: si aggiorna solo il conteggio.
        for (const k of scannedBlobs.get(key)) (findings.get(k) ?? ignored.get(k))?.commits.add(c)
        continue
      }
      const buf = blobs.get(sha)
      const keys = []
      scannedBlobs.set(key, keys)
      if (!buf || isBinary(buf)) {
        if (!skipped.has(path)) skipped.set(path, c.slice(0, 7))
        continue
      }
      const r = scanText(buf.toString('utf8'), { file: path })
      for (const f of r.findings) { add(findings, f, c, f.raw); keys.push(`${f.type}|${path}|${f.raw}`) }
      for (const f of r.ignored) { const id = f.masked + f.line; add(ignored, f, c, id); keys.push(`${f.type}|${path}|${id}`) }
    }
  }
  const out = m => [...m.values()].map(({ commits, ...f }) => ({ ...f, occorrenze: commits.size }))
  return {
    mode: 'history',
    commits: commits.length,
    findings: out(findings),
    ignored: out(ignored),
    skippedBinary: [...skipped].map(([path, commit]) => ({ path, commit })),
  }
}

// --- Uscita ----------------------------------------------------------------

function where(f) {
  const parts = []
  if (f.commit) parts.push(f.commit)
  if (f.file) parts.push(f.line ? `${f.file}:${f.line}` : f.file)
  if (f.where) parts.push(f.line ? `${f.where}:${f.line}` : f.where)
  return parts.join(' ')
}

function printHuman(res) {
  const out = []
  if (res.findings.length === 0) out.push(`scan-secrets (${res.mode}): nessun risultato.`)
  else {
    out.push(`scan-secrets (${res.mode}): ${res.findings.length} risultati. Commit respinto o storia da correggere.`)
    for (const f of res.findings) {
      out.push(`  ${f.type.padEnd(16)} ${where(f).padEnd(48)} ${f.masked}${f.note ? `  (${f.note})` : ''}${f.occorrenze > 1 ? `  [${f.occorrenze} commit]` : ''}`)
    }
  }
  if (res.ignored.length) {
    out.push(`Ignorati per allowlist: ${res.ignored.length}`)
    for (const f of res.ignored) out.push(`  ${f.type.padEnd(16)} ${where(f).padEnd(48)} ${f.masked}  motivo: ${f.reason}`)
  }
  if (res.skippedBinary.length) {
    out.push(`File binari non analizzati: ${res.skippedBinary.length} (${res.skippedBinary.map(s => s.path ?? s).join(', ')})`)
  }
  return out.join('\n')
}

function main(argv) {
  const mode = argv.includes('--history') ? 'history' : argv.includes('--staged') ? 'staged' : null
  if (!mode) {
    process.stderr.write('Uso: node scan-secrets.mjs --staged | --history [--json]\n')
    return 2
  }
  let res
  try {
    res = mode === 'history' ? scanHistory() : scanStaged()
  } catch (e) {
    process.stderr.write(`scan-secrets: errore: ${e.message}\n`)
    return 2
  }
  const text = argv.includes('--json') ? JSON.stringify(res, null, 2) : printHuman(res)
  ;(res.findings.length ? process.stderr : process.stdout).write(text + '\n')
  return res.findings.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
