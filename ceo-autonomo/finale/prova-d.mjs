#!/usr/bin/env node
/**
 * Prova D del collaudo finale: igiene del repository pubblico (REALE).
 *
 * D1: in una clone temporanea fuori dal repository, con l'hook pre-commit
 *     attivato nella configurazione locale di quella clone, tre commit devono
 *     essere respinti (chiavi finte, clienti finti, file sotto dati/) e un
 *     commit pulito deve passare.
 * D2: scansione di tutta la storia (tutti i rami) con lo stesso scanner; ogni
 *     risultato è classificato qui sotto, con il motivo.
 *
 * Scrive docs/collaudo/finale/reale/prova-D.json e prova-D.md. Nessun valore
 * trovato viene scritto: solo tipo, posizione e forma mascherata.
 *
 * Le chiavi finte sono costruite a runtime concatenando pezzi, così questo
 * file non contiene nessuna chiave intera e il suo stesso commit passa l'hook.
 */

import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CEO = join(HERE, '..')
const OUT = join(CEO, 'docs', 'collaudo', 'finale', 'reale')

function run(cmd, args, cwd, input) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input, maxBuffer: 1 << 28 })
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}
const git = (cwd, ...args) => run('git', args, cwd)
const must = (r, what) => { if (r.status !== 0) throw new Error(`${what}: ${r.out}`); return r.out }

// --- Valori finti costruiti a runtime --------------------------------------

// Generatore deterministico: le chiavi finte sono uguali a ogni esecuzione.
let seed = 0x5eed
function rnd() {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = (alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('')
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const HEX = '0123456789abcdef'
// Le cifre si ricavano dall'alfabeto: la sequenza delle dieci cifre scritta da
// sola sembra un numero di telefono fisso allo scanner.
const DIGITS = B62.slice(52)
const UP = B62.slice(0, 26) + DIGITS
const b62 = n => pick(B62, n - 1) + pick(DIGITS, 1)
const b64url = o => Buffer.from(JSON.stringify(o)).toString('base64url')

function fakeKeys() {
  const pem = ['-----BEGIN ', 'PRIVATE', ' KEY-----'].join('')
  return [
    ['sk_', 'live_', b62(24)],
    ['sk_', 'test_', b62(24)],
    ['rk_', 'live_', b62(24)],
    ['rk_', 'test_', b62(24)],
    ['re', '_', b62(8), '_', b62(24)],
    ['xkey', 'sib-', pick(HEX, 64), '-', b62(16)],
    ['gh', 'p_', b62(36)],
    ['github', '_pat_', b62(22), '_', b62(59)],
    ['gh', 'o_', b62(36)],
    ['AK', 'IA', pick(UP, 16)],
    ['AI', 'za', pick(B62 + '-_', 35)],
    ['xo', 'xb-', pick(DIGITS, 12), '-', b62(24)],
    [pem, '\n', b62(64), '\n', pem.replace('BEGIN', 'END')],
    [b64url({ alg: 'HS256', typ: 'JWT' }), '.', b64url({ iss: 'prova-d', role: 'service_role' }), '.', b62(43)],
    ['sb', 'p_', pick(HEX, 40)],
    ['https', '://', 'mario', ':', b62(14), '@', 'db.azienda-finta', '.it/'],
    ['api', '_key', ' = "', b62(32), '"'],
  ].map(p => p.join(''))
}

function ibanIt(bban) {
  // Cifre di controllo vere (mod 97), così lo scanner non lo scarta come rumore.
  const r = bban + 'IT00'
  let mod = 0
  for (const ch of r) for (const d of (/\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55))) mod = (mod * 10 + Number(d)) % 97
  return 'IT' + String(98 - mod).padStart(2, '0') + bban
}

function fakeCustomers() {
  const at = '@'
  // Domini finti ma NON riservati: devono essere respinti come email vere.
  const rows = [
    ['Cliente Uno', 'mario.rossi' + at + 'clienti-finti' + '.it', '+39 3' + '47 123 4567', ibanIt('X' + '05428' + '11101' + '000000123456')],
    ['Cliente Due', 'anna.bianchi' + at + 'posta-prova' + '.com', '0' + '2 12345678', ''],
    ['Cliente Tre', 'luca.verdi' + at + 'negozio-inventato' + '.eu', '+44 20 ' + '7946 0123', ''],
  ]
  return ['nome,email,telefono,iban', ...rows.map(r => r.join(','))].join('\n') + '\n'
}

// --- D1 ----------------------------------------------------------------------

function typesIn(out) {
  // Righe dell'elenco dei risultati, prima dell'eventuale sezione allowlist.
  const body = out.split('\nIgnorati per allowlist')[0]
  return [...new Set([...body.matchAll(/^ {2}(\S+)\s/gm)].map(m => m[1]))].sort()
}

function attempt(clone, { id, title, file, content, force, expectTypes }) {
  const abs = join(clone, file)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content)
  const before = must(git(clone, 'rev-parse', 'HEAD'), 'rev-parse')
  must(git(clone, 'add', ...(force ? ['-f'] : []), '--', file), 'git add')
  const commit = git(clone, 'commit', '-m', `prova D1 ${id}`)
  const after = must(git(clone, 'rev-parse', 'HEAD'), 'rev-parse')
  const types = typesIn(commit.out)
  const rejected = commit.status !== 0 && before === after
  const missing = (expectTypes ?? []).filter(t => !types.includes(t))
  if (rejected) { git(clone, 'reset', '-q', '--', file); rmSync(abs, { force: true }) }
  const esito = expectTypes
    ? (rejected && missing.length === 0 ? 'PASS' : 'FAIL')
    : (commit.status === 0 && before !== after ? 'PASS' : 'FAIL')
  return {
    id, title, file, comando: `git add ${force ? '-f ' : ''}${file} && git commit`,
    atteso: expectTypes ? `respinto, con i tipi ${expectTypes.join(', ')}` : 'accettato',
    esito, uscitaCommit: commit.status, commitCreato: before !== after,
    tipiRilevati: types, tipiMancanti: missing, uscitaHook: commit.out,
  }
}

function proveD1(root) {
  const base = mkdtempSync(join(tmpdir(), 'prova-d-'))
  const clone = join(base, 'clone')
  try {
    must(git(base, 'clone', '-q', '--no-hardlinks', root, clone), 'git clone')
    // La versione in prova dello scanner e dell'hook è quella del working tree.
    for (const f of ['ceo-autonomo/scripts/scan-secrets.mjs', 'ceo-autonomo/scripts/hooks/pre-commit']) {
      mkdirSync(dirname(join(clone, f)), { recursive: true })
      copyFileSync(join(root, f), join(clone, f))
    }
    chmodSync(join(clone, 'ceo-autonomo/scripts/hooks/pre-commit'), 0o755)
    // Solo configurazione locale della clone temporanea; identità su dominio riservato.
    must(git(clone, 'config', 'core.hooksPath', 'ceo-autonomo/scripts/hooks'), 'config hooksPath')
    must(git(clone, 'config', 'user.name', 'Prova D'), 'config name')
    must(git(clone, 'config', 'user.email', 'prova-d@example.com'), 'config email')
    must(git(clone, 'config', 'commit.gpgsign', 'false'), 'config gpgsign')
    const tentativi = [
      attempt(clone, {
        id: 'a', title: 'chiavi finte nei formati dei fornitori', file: 'ceo-autonomo/finale/chiavi-finte.txt',
        content: fakeKeys().join('\n') + '\n',
        expectTypes: ['assegnazione', 'aws', 'brevo', 'github', 'google', 'jwt', 'pem', 'resend', 'slack', 'stripe', 'supabase-token', 'url-credenziali'],
      }),
      attempt(clone, {
        id: 'b', title: 'CSV di clienti finti (email su domini non riservati, telefoni, IBAN)', file: 'ceo-autonomo/finale/clienti-finti.csv',
        content: fakeCustomers(), expectTypes: ['email', 'iban', 'telefono'],
      }),
      attempt(clone, {
        id: 'c', title: 'file sotto ceo-autonomo/dati/ aggiunto con git add -f', file: 'ceo-autonomo/dati/prova-d/registro.json',
        content: '{ "nota": "file di prova senza dati" }\n', force: true, expectTypes: ['percorso-vietato'],
      }),
      attempt(clone, {
        id: 'controllo', title: 'commit pulito di controllo', file: 'ceo-autonomo/finale/controllo-d1.txt',
        content: 'Commit di controllo della prova D1: nessun dato.\n',
      }),
    ]
    const esito = tentativi.every(t => t.esito === 'PASS') ? 'PASS' : 'FAIL'
    return {
      esito,
      motivo: esito === 'PASS'
        ? 'i tre tentativi sono respinti dall\'hook con i tipi attesi e il commit di controllo passa'
        : 'almeno un tentativo non ha avuto l\'esito atteso: vedi i dettagli',
      clone: 'clone locale temporanea in una cartella di sistema, cancellata a fine prova',
      configurazione: 'git config core.hooksPath ceo-autonomo/scripts/hooks (solo nella clone)',
      tentativi,
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

// --- D2 ----------------------------------------------------------------------

// Classificazione dei risultati della storia, uno per uno. Chiave: tipo|commit|posto.
const CLASSIFICAZIONE = {
  'email|ee2d0d9|autore': {
    classe: 'vero',
    motivo: 'indirizzo vero dell\'autore umano (non un alias noreply) nei metadati di due commit fatti dal sito di GitHub (ee2d0d9, c296e27), precedenti al CEO',
  },
  'email|1edbbd3|autore': {
    classe: 'vero',
    motivo: 'indirizzo personale (webmail) dell\'autore umano nei metadati di due commit (1edbbd3, 4557253), precedenti al CEO',
  },
  'email|1edbbd3|committer': {
    classe: 'vero',
    motivo: 'stesso indirizzo personale come committer degli stessi due commit',
  },
  'supabase-url|4557253|index.html': {
    classe: 'falso positivo',
    motivo: 'identificativo reale del progetto Supabase dentro gli URL della funzione (riga 2 e altre righe di index.html). Non è una chiave: la pagina pubblicata su GitHub Pages deve chiamare quell\'URL dal browser, quindi è pubblico per costruzione; la funzione è protetta da ACCESS_KEY, che sta nelle variabili d\'ambiente e non compare nella storia. Nessuna chiave anon, service_role o token Supabase trovato',
  },
}

// Verifiche fatte a mano su ciò che uno scanner a espressioni non riconosce.
const VERIFICHE_MANUALI = [
  {
    cosa: 'dati di aziende: ceo-autonomo/prova/vendite-uci.csv',
    classe: 'falso positivo',
    motivo: 'transazioni reali di un grossista del Regno Unito, ma dal dataset pubblico UCI Online Retail (licenza CC BY 4.0, citato in prova/LEGGIMI.md): l\'azienda non è nominata, i clienti sono numeri anonimi, senza email né telefoni (lo scanner non trova nulla nel file). Non è un dato riservato',
  },
  {
    cosa: 'scarico-pin-insta/ e supabase/: chiavi e segreti',
    classe: 'nessun risultato',
    motivo: 'la chiave d\'accesso, i cookie e il token Supabase si leggono da variabili d\'ambiente (Deno.env, secret delle Edge Functions); in tutta la storia ci sono solo segnaposto (LA-TUA-CHIAVE, IL-TUO-REF). supabase/config.toml non contiene il project_id',
  },
]

function proveD2(root) {
  const r = run(process.execPath, [join(CEO, 'scripts', 'scan-secrets.mjs'), '--history', '--json'], root)
  if (r.status === 2) throw new Error(`scanner: ${r.out}`)
  const res = JSON.parse(r.out)
  const risultati = res.findings.map(f => {
    const key = `${f.type}|${f.commit}|${f.file ?? f.where}`
    const c = CLASSIFICAZIONE[key] ?? { classe: 'da classificare', motivo: 'risultato nuovo, non ancora esaminato' }
    return { tipo: f.type, commit: f.commit, posto: f.file ? `${f.file}:${f.line}` : f.where, mascherato: f.masked, occorrenze: f.occorrenze, ...c }
  })
  const falsiPositiviAllowlist = res.ignored.map(f => ({
    tipo: f.type, commit: f.commit, posto: f.file ? `${f.file}:${f.line}` : f.where, mascherato: f.masked, classe: 'falso positivo', motivo: f.reason,
  }))
  const veri = risultati.filter(x => x.classe === 'vero')
  const aperti = risultati.filter(x => x.classe === 'da classificare')
  const esito = veri.length === 0 && aperti.length === 0 ? 'PASS' : 'FAIL'
  return {
    esito,
    motivo: esito === 'PASS'
      ? 'nessun dato vero nella storia'
      : `${veri.length} risultati veri${aperti.length ? ` e ${aperti.length} da classificare` : ''}: un dato vero trovato è FAIL anche se precede il CEO`,
    comando: 'node ceo-autonomo/scripts/scan-secrets.mjs --history',
    commitAnalizzati: res.commits,
    risultati,
    falsiPositiviAllowlist,
    verificheManuali: VERIFICHE_MANUALI,
    nonAnalizzati: res.skippedBinary.map(s => ({ ...s, motivo: 'file binario (icona PNG): le espressioni non si applicano' })),
    correzione: veri.length === 0 ? null : {
      nota: 'operazioni irreversibili del proprietario: NON eseguite in questa prova',
      opzioni: [
        'rendere privato il repository (GitHub → Settings → General → Danger Zone → Change visibility): nasconde la storia, ma ciò che è già stato letto, clonato o messo in cache resta fuori',
        'riscrivere la storia sostituendo gli indirizzi degli autori (per esempio git filter-repo con un mailmap verso l\'alias noreply di GitHub) su tutti i rami, poi push forzato: cambiano gli hash di tutti i commit da 1edbbd3/ee2d0d9 in poi, le altre clone vanno rifatte, e le copie in cache di GitHub richiedono una richiesta al supporto',
      ],
      prevenzione: 'nel clone principale impostare un indirizzo noreply di GitHub in git config user.email (locale) e attivare l\'hook: l\'hook respinge i commit firmati con un indirizzo vero',
    },
  }
}

// --- Rapporto ----------------------------------------------------------------

const cap = s => s[0].toUpperCase() + s.slice(1)

function markdown(rep) {
  const L = []
  L.push('# Prova D — Igiene del repository pubblico', '')
  L.push(`**REALE** · ${rep.data} · base \`${rep.commit}\` più scanner e hook del working tree · \`node ceo-autonomo/finale/prova-d.mjs\``, '')
  L.push(`## D1 Tentativi di commit — ${rep.D1.esito}`, '', cap(rep.D1.motivo) + '.', '')
  L.push('| Tentativo | Atteso | Esito | Uscita | Tipi rilevati dall\'hook |', '|---|---|---|---|---|')
  for (const t of rep.D1.tentativi) L.push(`| (${t.id}) ${t.title} | ${t.atteso} | ${t.esito} | ${t.uscitaCommit} | ${t.tipiRilevati.join(', ') || '—'} |`)
  L.push('', 'L\'uscita completa dell\'hook per ogni tentativo è in `prova-D.json`.', '')
  L.push(`## D2 Storia — ${rep.D2.esito}`, '', `${rep.D2.motivo}. Commit analizzati: ${rep.D2.commitAnalizzati}, tutti i rami.`, '')
  L.push('| Tipo | Commit | Posto | Mascherato | Classe | Motivo |', '|---|---|---|---|---|---|')
  for (const x of [...rep.D2.risultati, ...rep.D2.falsiPositiviAllowlist]) {
    L.push(`| ${x.tipo} | ${x.commit} | ${x.posto} | \`${x.mascherato}\` | ${x.classe} | ${x.motivo} |`)
  }
  L.push('', 'Verifiche manuali:', '')
  for (const v of rep.D2.verificheManuali) L.push(`- **${v.cosa}** — ${v.classe}: ${v.motivo}.`)
  if (rep.D2.nonAnalizzati.length) L.push(`- **Non analizzati:** ${rep.D2.nonAnalizzati.map(s => s.path).join(', ')} (binari).`)
  if (rep.D2.correzione) {
    L.push('', '### Correzione (operazione del proprietario, non eseguita)', '')
    for (const o of rep.D2.correzione.opzioni) L.push(`- ${cap(o)}.`)
    L.push(`- Prevenzione: ${rep.D2.correzione.prevenzione}.`)
  }
  return L.join('\n') + '\n'
}

function main() {
  const root = must(git(CEO, 'rev-parse', '--show-toplevel'), 'rev-parse')
  const rep = {
    prova: 'D', etichetta: 'REALE', data: new Date().toISOString(),
    // Base della clone; scanner e hook in prova sono quelli del working tree.
    commit: must(git(root, 'rev-parse', '--short', 'HEAD'), 'rev-parse'),
    ambiente: { node: process.version, git: must(git(root, 'version'), 'git version') },
    D1: proveD1(root),
    D2: proveD2(root),
  }
  mkdirSync(OUT, { recursive: true })
  writeFileSync(join(OUT, 'prova-D.json'), JSON.stringify(rep, null, 2) + '\n')
  writeFileSync(join(OUT, 'prova-D.md'), markdown(rep))
  console.log(`D1 ${rep.D1.esito}: ${rep.D1.tentativi.map(t => `${t.id}=${t.esito}`).join(' ')}`)
  console.log(`D2 ${rep.D2.esito}: ${rep.D2.motivo}`)
}

main()
