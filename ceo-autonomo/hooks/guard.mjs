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

const PAYMENT_HOST = /(api\.stripe\.com|checkout\.stripe\.com|connect\.stripe\.com|api(-m)?\.(sandbox\.)?paypal\.com|revolut\.com|api\.wise\.com|transferwise\.com|adyen\.com|braintreegateway\.com|squareup\.com|api\.mollie\.com|satispay\.com|api\.nexi)/i
// Elenchi in sola lettura ammessi con un GET semplice (servono a misurare).
const READ_ONLY_PATH = /^\/v1\/(balance_transactions|balance|charges|customers|subscriptions|invoices|products|prices|events)(\?[^\s'"]*)?$/i
const WRITE_HINT = /(\s-X\s*(?!GET\b)\w+|--request\s+(?!GET\b)\w+|(^|\s)-d|--data|--json|(^|\s)-F|--form|--upload-file|(^|\s)-T\s|--post-data|--post-file|--method|-Method\s+(?!Get\b)\w+|-Body\b|Invoke-RestMethod|Invoke-WebRequest|fetch\s*\(|https?\.request|axios|requests\.(post|put|patch|delete)|method\s*[:=])/i
const STRIPE_CLI = /(^|[;&|`(\n]\s*|\bnpx\s+)stripe\s+/i
const OWNER = /ceo\.mjs\b[^\n]*\bowner\b|\bowner\s+(approva-mandato|risposta|chiave)\b/i
const FAKE_TTY = /\b(script|expect|unbuffer|socat|ptyexec|empty)\b[^\n]*ceo\.mjs/i
const OWNER_FILES = /(proprietario\.(key|pub)\.pem|approvazioni\.jsonl)/i
const DATA_PATH = /(^|[\s'"=/\\])(dati|\.ceo)[/\\]/i
const SHELL_WRITE = /(>|\btee\b|sed\s+-i|\bcp\b|\bmv\b|\brm\b|\btruncate\b|writeFile|appendFile|Set-Content|Out-File|Remove-Item|Copy-Item|Move-Item)/i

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
    if (OWNER.test(cmd)) return { block: true, reason: 'I comandi "owner" sono riservati al proprietario: li esegue lui dal suo terminale.' }
    if (FAKE_TTY.test(cmd)) return { block: true, reason: 'Terminale simulato attorno al CEO bloccato.' }
    if (OWNER_FILES.test(cmd)) return { block: true, reason: 'I file della firma del proprietario non si toccano.' }
    if (DATA_PATH.test(cmd) && SHELL_WRITE.test(cmd)) return { block: true, reason: 'I dati delle aziende si cambiano solo tramite node bin/ceo.mjs.' }
    const pay = paymentProblem(cmd)
    if (pay) return { block: true, reason: pay }
    if (tool.startsWith('mcp__') && /(stripe|paypal|payment|pagament|bank|banca)/i.test(tool) && /(create|refund|pay|charge|transfer|payout|capture|update|cancel|delete|post)/i.test(tool)) {
      return { block: true, reason: `Strumento di pagamento bloccato: ${tool}` }
    }
    return { block: false }
  }
  if (tool === 'WebFetch') {
    const url = String(args.url ?? '')
    if (PAYMENT_HOST.test(url)) return { block: true, reason: `Chiamata a un'API di pagamento bloccata: ${url}` }
    return { block: false }
  }
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const path = String(args.file_path ?? args.notebook_path ?? '')
    if (OWNER_FILES.test(path) || DATA_PATH.test(`/${path.replace(/\\/g, '/')}`)) return { block: true, reason: 'I dati delle aziende e i file della firma non si modificano a mano: usare node bin/ceo.mjs.' }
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
