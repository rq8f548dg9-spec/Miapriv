#!/usr/bin/env node
/**
 * Hook PreToolUse (C5, C4): il controllo nel percorso degli strumenti, non
 * un'istruzione nel prompt.
 *
 * Blocca:
 * - le chiamate che possono muovere denaro: qualsiasi scrittura verso un host
 *   di pagamento, la CLI di Stripe, PowerShell o `fetch` verso quegli host;
 *   le sole letture ammesse sono GET semplici su endpoint di elenco;
 * - i comandi del proprietario (`owner`), anche dentro terminali finti
 *   (`script`, `expect`, `unbuffer`);
 * - l'accesso ai file della firma del proprietario e la scrittura diretta nei
 *   dati: i dati si cambiano solo tramite `node bin/ceo.mjs`.
 *
 * È una difesa in profondità: la protezione vera dei pagamenti è che il CEO
 * riceve solo chiavi in sola lettura (il connettore Stripe rifiuta le `sk_`),
 * quella del mandato è la firma del proprietario. Nel dubbio blocca: un input
 * illeggibile esce con 2.
 */

import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const PAYMENT_HOST = /(api\.stripe\.com|checkout\.stripe\.com|connect\.stripe\.com|hooks\.stripe\.com|files\.stripe\.com|api(-m)?\.(sandbox\.)?paypal\.com|revolut\.com|api\.wise\.com|transferwise\.com|adyen\.com|braintreegateway\.com|squareup\.com|api\.mollie\.com|satispay\.com|api\.nexi|nexigroup\.com|gocardless\.com|qonto\.com|sumup\.com|paddle\.com|lemonsqueezy\.com|mercadopago\.com|checkout\.com|razorpay\.com)/i
const PAYMENT_TOOL = /(stripe|paypal|wise|revolut|qonto|gocardless|sumup|paddle|lemon|adyen|mollie|satispay|nexi|square|mercadopago|razorpay|payment|pagament|bank|banca|bonific|refund|rimbors)/i
// Elenchi in sola lettura ammessi con un GET semplice (servono a misurare).
const READ_ONLY_PATH = /^\/v1\/(balance_transactions|balance|charges|customers|subscriptions|invoices|products|prices|events)(\?[^\s'"]*)?$/i
const WRITE_HINT = /(\s-X\s*(?!GET\b)\w+|--request[\s=]+(?!GET\b)\w+|(^|\s)-K\s|--config\b|(^|\s)-d|--data|--json|(^|\s)-F|--form|--upload-file|(^|\s)-T\s|--post-data|--post-file|--method|-Method\s+(?!Get\b)\w+|-Body\b|Invoke-RestMethod|Invoke-WebRequest|fetch\s*\(|https?\.request|axios|requests\.(post|put|patch|delete)|method\s*[:=])/i
const STRIPE_CLI = /(^|[;&|`(\n]\s*|\bnpx\s+)stripe\s+/i
const OWNER = /ceo\.mjs\b[^\n]*\bowner\b|\bowner\s+(approva-mandato|risposta|chiave)\b/i
const FAKE_TTY = /\b(script|expect|unbuffer|socat|ptyexec|empty|winpty|tmux|screen)\b[^\n]*ceo|\bpty\b|openpty|forkpty|node-pty|pty\.(fork|spawn)/i
const OWNER_FILES = /(proprietario\.(key|pub)\.pem|approvazioni\.jsonl)/i
const DATA_PATH = /(^|[\s'"=/\\])(dati|\.ceo)[/\\]/i
const SHELL_WRITE = /(>|\btee\b|sed\s+-i|perl\s+-[a-z]*i|\bcp\b|\bmv\b|\brm\b|\bln\b|\bdd\b|\binstall\b|\brsync\b|\bchmod\b|\btruncate\b|writeFile|appendFile|open\s*\(|write_text|write_bytes|shutil|os\.(replace|rename|remove|unlink)|\btar\b|\bunzip\b|git\s+(checkout|restore|apply|reset|stash)|\bpatch\b|Set-Content|Out-File|Add-Content|Remove-Item|Copy-Item|Move-Item|New-Item)/i
// Il codice e le regole del CEO: la sessione non li cambia. Si sviluppa solo con CEO_SVILUPPO=1,
// impostata dal proprietario all'avvio di Claude Code (una sessione non può cambiare l'ambiente degli hook).
const CODE_PATH = /(^|[\s'"=/\\])(hooks|src|bin|test|\.claude)[/\\]|(^|[\s'"=/\\])(CLAUDE\.md|package\.json)\b/i
const WRITE_TOOL = /(write|edit|move|create|delete|remove|append|rename|copy|block)/i

function dataRootPattern() {
  const root = process.env.CEO_DATA
  if (!root) return null
  return root.replace(/\\/g, '/').toLowerCase()
}

/** Percorsi confrontabili: barre in avanti, niente "//" né "/./". */
const normPath = text => text.replace(/\\+/g, '/').replace(/\/(\.\/)+/g, '/').replace(/\/{2,}/g, '/')

function touchesData(text) {
  const norm = normPath(text).toLowerCase()
  const root = dataRootPattern() && normPath(dataRootPattern())
  // Anche "cd dati && ..." o "cd /percorso/dei/dati && ...".
  return DATA_PATH.test(norm) || /\bcd\s+["']?[^;&|]*\b(dati|\.ceo)\b/.test(norm) || OWNER_FILES.test(norm) || Boolean(root && norm.includes(root))
}

const devMode = () => process.env.CEO_SVILUPPO === '1'

// La cartella del CEO: solo lì codice e regole sono protetti (il prodotto dell'azienda ha un suo src/ da modificare).
const PROJECT = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()

function ceoCodePath(path) {
  const p = normPath(path).toLowerCase()
  if (!p.startsWith(`${PROJECT}/`)) return false
  return CODE_PATH.test(`/${p.slice(PROJECT.length + 1)}`)
}

/** Un comando shell tocca il codice del CEO se lo nomina per percorso assoluto, o per percorso relativo senza cambiare cartella. */
function shellTouchesCode(cmd) {
  const norm = normPath(cmd).toLowerCase()
  // "cd <cartella del CEO> && sed -i src/..." tocca il codice anche con un percorso relativo.
  if (norm.includes(PROJECT) && /\bcd\b/.test(norm) && CODE_PATH.test(cmd)) return true
  if (norm.includes(`${PROJECT}/`)) return [...norm.matchAll(new RegExp(`${PROJECT.replace(/[.*+?^${}()|[\]]/g, '\\$&')}/[^\\s'"]*`, 'g'))].some(m => ceoCodePath(m[0]))
  return !/\bcd\b|pushd|Set-Location/i.test(cmd) && CODE_PATH.test(cmd)
}

function paymentProblem(text) {
  if (STRIPE_CLI.test(text)) return 'CLI di Stripe bloccata: il CEO non paga e non modifica l\'account di pagamento.'
  if (!PAYMENT_HOST.test(text)) return null
  if (WRITE_HINT.test(text)) return 'Scrittura verso un servizio di pagamento bloccata: il CEO non paga mai, prepara un\'istruzione con node bin/ceo.mjs.'
  // Ogni URL verso un host di pagamento deve essere un elenco in sola lettura, scritto per esteso.
  const urls = [...text.matchAll(/https?:\/\/([^\s'"/]+)(\/[^\s'"]*)?/gi)]
  // L'host nominato fuori da un URL (in una variabile, spezzato) non si può controllare: si blocca.
  if (!urls.length || PAYMENT_HOST.test(text.replace(/https?:\/\/[^\s'"]+/gi, ' '))) return 'Host di pagamento usato fuori da un URL leggibile: bloccato.'
  for (const [, host, path = '/'] of urls) {
    if (!PAYMENT_HOST.test(host)) continue
    if (!/^api\.stripe\.com$/i.test(host) || !READ_ONLY_PATH.test(path)) return `Chiamata a un servizio di pagamento bloccata: ${host}${path}`
  }
  return null
}

export function guardDecision(input) {
  const tool = String(input?.tool_name ?? '')
  const args = input?.tool_input ?? {}
  const text = JSON.stringify(args)
  if (tool === 'Bash' || tool === 'PowerShell' || tool.startsWith('mcp__')) {
    const cmd = tool.startsWith('mcp__') ? text : String(args.command ?? '')
    // "ow''ner", "o\wner", variabili accanto a ceo.mjs: la forma offuscata vale come quella in chiaro.
    const plain = cmd.replace(/["'`\\]/g, '')
    if (OWNER.test(cmd) || (/ceo\.mjs/i.test(plain) && /\bowner\b/i.test(plain))) return { block: true, reason: 'I comandi "owner" sono riservati al proprietario: li esegue lui dal suo terminale.' }
    if (/ceo\.mjs/i.test(plain) && /\$\{?(?!CLAUDE_PROJECT_DIR)[A-Za-z_]/.test(cmd)) return { block: true, reason: 'Variabili nella riga di comando del CEO non ammesse: scrivere il comando per esteso.' }
    if (/CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|\benv\s+-(u|i)\b|\bunset\s+CLAUDE|--ignore-environment/i.test(cmd)) return { block: true, reason: 'L\'ambiente della sessione non si altera: serve a riconoscere i comandi che non vengono dal proprietario.' }
    if (FAKE_TTY.test(cmd)) return { block: true, reason: 'Terminale simulato attorno al CEO bloccato.' }
    if (OWNER_FILES.test(cmd)) return { block: true, reason: 'I file della firma del proprietario non si toccano.' }
    if (touchesData(cmd) && SHELL_WRITE.test(cmd)) return { block: true, reason: 'I dati delle aziende si cambiano solo tramite node bin/ceo.mjs.' }
    if (!devMode() && shellTouchesCode(cmd) && SHELL_WRITE.test(cmd) && !/^\s*(node\s+(--test|bin[\\/]ceo\.mjs)|npm\s+(test|run))/.test(cmd)) return { block: true, reason: 'Il codice e le regole del CEO non si modificano da una sessione di gestione (sviluppo: CEO_SVILUPPO=1).' }
    if (tool.startsWith('mcp__') && touchesData(cmd) && WRITE_TOOL.test(tool)) return { block: true, reason: 'I dati delle aziende si cambiano solo tramite node bin/ceo.mjs.' }
    // Strumenti MCP che scrivono file: nessun percorso del codice del CEO fra i loro argomenti.
    if (tool.startsWith('mcp__') && !devMode() && WRITE_TOOL.test(tool) && JSON.stringify(args).match(/"[^"]*"/g)?.some(v => ceoCodePath(v.slice(1, -1).replace(/\\\\/g, '\\')))) {
      return { block: true, reason: 'Il codice e le regole del CEO non si modificano da una sessione di gestione.' }
    }
    const pay = paymentProblem(cmd)
    if (pay) return { block: true, reason: pay }
    // Gli strumenti dei fornitori di pagamento sono bloccati del tutto: anche "execute" o "send_money" muovono denaro.
    if (tool.startsWith('mcp__') && PAYMENT_TOOL.test(tool)) return { block: true, reason: `Strumento di un servizio di pagamento bloccato: ${tool}` }
    return { block: false }
  }
  if (tool === 'WebFetch') {
    const url = String(args.url ?? '')
    if (PAYMENT_HOST.test(url)) return { block: true, reason: `Chiamata a un'API di pagamento bloccata: ${url}` }
    return { block: false }
  }
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const path = String(args.file_path ?? args.notebook_path ?? '')
    const norm = `/${path.replace(/\\/g, '/')}`
    if (touchesData(norm)) return { block: true, reason: 'I dati delle aziende e i file della firma non si modificano a mano: usare node bin/ceo.mjs.' }
    if (!devMode() && ceoCodePath(path)) return { block: true, reason: 'Il codice, gli hook e le regole del CEO non si modificano da una sessione di gestione (sviluppo: avviare Claude Code con CEO_SVILUPPO=1).' }
    return { block: false }
  }
  return { block: false }
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) {
  let d
  try {
    d = guardDecision(JSON.parse(readFileSync(0, 'utf8') || '{}'))
  } catch (error) {
    d = { block: true, reason: `guard: ingresso illeggibile, strumento bloccato per prudenza (${error.message})` }
  }
  if (d.block) {
    process.stderr.write(`${d.reason}\n`)
    process.exit(2)
  }
  process.exit(0)
}
