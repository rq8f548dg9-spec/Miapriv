/**
 * Invio reale delle voci in uscita (C5): `node bin/ceo.mjs invia <id>`.
 *
 * Il gateway (`act`) mette in `uscita.json` ciò che ha superato i controlli;
 * qui le voci partono davvero. Fra la messa in uscita e l'invio le condizioni
 * possono cambiare, quindi ogni voce si ricontrolla con le stesse regole del
 * gateway: mandato approvato e integro, canale nel mandato, affermazioni
 * riverificate sul prodotto, base lecita per ogni destinatario. Un
 * destinatario che nel frattempo ha fatto opt-out si toglie dall'invio; se
 * non resta nessuno la voce è "bloccata".
 *
 * Gli indirizzi email vengono dal registro contatti, mai dal testo
 * dell'azione. Un'email per destinatario: nessuno vede gli indirizzi altrui.
 *
 * Stati di una voce: pronta | in-invio → inviata | bloccata | in errore.
 * - inviata: con id esterno della piattaforma e data; non si rinvia mai.
 * - in errore: con il messaggio; si ritenta al giro successivo finché i
 *   tentativi (chiamate vere alla piattaforma) sono meno di 3 e l'errore non
 *   è definitivo. Una chiave mancante non consuma tentativi: nessuna
 *   chiamata è partita.
 * - Un invio interrotto a metà (processo terminato durante la chiamata) ha
 *   esito incerto: si ritenta solo dove la piattaforma ha una chiave di
 *   idempotenza (Resend); altrove diventa un compito per la direzione.
 *
 * Ogni esito è registrato in `azioni.jsonl` come tipo "invio", senza
 * indirizzi né chiavi.
 */

import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

import { CHANNEL_CONNECTORS, channelConfig, configProblems, credentialName } from './channels.mjs'
import { checkText, verifyClaims } from './claims.mjs'
import { readCredential } from './company.mjs'
import { canContact, listContacts } from './consent.mjs'
import { logAction } from './gateway.mjs'
import { loadMandate } from './mandate.mjs'
import { addTask } from './tasks.mjs'
import { Refusal } from './util.mjs'

const OUTBOX = 'uscita.json'
const LOCK = 'invio.lock'
const LOCK_STALE_MS = 10 * 60_000
export const MAX_ATTEMPTS = 3

function eligible(item) {
  if (item.status === 'pronta' || item.status === 'in-invio') return true
  return item.status === 'in errore' && item.retry !== false && (item.attempts ?? 0) < MAX_ATTEMPTS
}

function getItem(ctx, id) {
  return ctx.read(OUTBOX, { items: [] }).items.find(i => i.id === id)
}

/** Aggiorna una voce rileggendo il file: ogni passo resta su disco prima del successivo. */
function updateItem(ctx, id, patch) {
  const data = ctx.read(OUTBOX, { items: [] })
  const item = data.items.find(i => i.id === id)
  Object.assign(item, patch)
  ctx.write(OUTBOX, data)
  return item
}

/** Un solo invio per azienda alla volta: due processi insieme spedirebbero due volte. */
function acquireLock(ctx) {
  const file = ctx.file(LOCK)
  const token = randomUUID()
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = openSync(file, 'wx')
      writeSync(handle, token)
      closeSync(handle)
      return () => {
        try {
          if (readFileSync(file, 'utf8') === token) unlinkSync(file)
        } catch {
          // già rimosso: niente da fare
        }
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let age = 0
      try {
        age = Date.now() - statSync(file).mtimeMs
      } catch {
        continue
      }
      if (age < LOCK_STALE_MS) break
      // Un lock vecchio è di un processo morto: si toglie e si riprova una volta.
      try {
        unlinkSync(file)
      } catch {
        // un altro processo l'ha già tolto
      }
    }
  }
  throw new Refusal(`un altro invio è in corso per ${ctx.id}: riprovare più tardi`, 'occupato')
}

function record(ctx, asOf, item, status, extra = {}) {
  logAction(ctx, { asOf, type: 'invio', status, detail: { item: item.id, channel: item.action.channel, ...extra } })
}

function block(ctx, asOf, item, reasons) {
  updateItem(ctx, item.id, { status: 'bloccata', reasons, blockedOn: asOf, inFlight: null })
  record(ctx, asOf, item, 'bloccata', { reasons })
  return { outcome: 'bloccate', id: item.id, channel: item.action.channel, reasons }
}

function fail(ctx, asOf, item, message, { retry = true, attempts = item.attempts ?? 0 } = {}) {
  const final = !retry || attempts >= MAX_ATTEMPTS
  updateItem(ctx, item.id, { status: 'in errore', error: message, errorOn: asOf, attempts, retry: !final, inFlight: null })
  record(ctx, asOf, item, 'in errore', { error: message, attempts, final })
  if (final) {
    addTask(ctx, { id: `invio-${item.id}`, type: 'invio', text: `Voce ${item.id} (${item.action.channel}) non inviata e non più ritentata: ${message}. Verificare sulla piattaforma e, se serve, rimettere in uscita con una nuova azione (agisci).`, fn: 'direzione', createdOn: asOf })
  }
  return { outcome: 'errori', id: item.id, channel: item.action.channel, error: message, attempts, final }
}

/** Le stesse regole del gateway, sulla voce com'è oggi. */
function recheck(ctx, item, mandate, isEmailConnector) {
  const action = item.action
  const reasons = []
  if (!mandate.channels.includes(action.channel)) reasons.push(`canale ${action.channel} fuori mandato`)
  if (isEmailConnector !== (action.type === 'email')) reasons.push(`azione ${action.type} non inviabile sul canale ${action.channel}`)
  const text = action.type === 'email' ? `${action.subject ?? ''}\n${action.text ?? ''}` : action.text
  const check = checkText(ctx, text ?? '', mandate)
  if (!check.ok) reasons.push(...check.problems)
  if (!String(action.text ?? '').trim()) reasons.push('testo vuoto')
  if (action.type === 'email' && !String(action.subject ?? '').trim()) reasons.push('email senza oggetto')
  if (action.type !== 'email') return { reasons, targets: [{ key: 'post' }], excluded: {} }
  const contacts = listContacts(ctx)
  const targets = []
  const excluded = {}
  for (const id of new Set(action.to ?? [])) {
    const allowed = canContact(ctx, id)
    const email = contacts.find(c => c.id === id)?.email
    if (!allowed.ok) excluded[id] = allowed.reason
    else if (!email) excluded[id] = `${id}: nessun indirizzo email nel registro contatti`
    else targets.push({ key: id, to: email })
  }
  if (!targets.length) reasons.push(...(Object.keys(excluded).length ? Object.values(excluded) : ['nessun destinatario']))
  return { reasons, targets, excluded }
}

async function sendItem(ctx, id, { asOf, env, mandate, now }) {
  let item = getItem(ctx, id)
  const channel = item.action.channel
  const config = channelConfig(ctx, channel)
  if (!config) return { outcome: 'nonCollegate', id, channel, reason: `canale ${channel} non collegato: node bin/ceo.mjs canale ${ctx.id} collega` }
  const problems = configProblems(channel, config)
  if (problems.length) return fail(ctx, asOf, item, `configurazione del canale ${channel} non valida: ${problems.join('; ')}`)
  const connector = CHANNEL_CONNECTORS[config.connector]

  // Una chiamata partita e mai conclusa: senza idempotenza un nuovo invio potrebbe essere un doppione.
  if (item.inFlight && !connector.idempotent) {
    return fail(ctx, asOf, item, `invio interrotto il ${item.inFlight.since} con esito incerto: controllare sulla piattaforma ${config.connector} se è partito`, { retry: false })
  }

  const { reasons, targets, excluded } = recheck(ctx, item, mandate, connector.channel === 'email')
  if (reasons.length) return block(ctx, asOf, item, reasons)

  let key
  try {
    key = readCredential(ctx, credentialName(config), env)
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return fail(ctx, asOf, item, `voce non inviata: ${error.message}`)
  }

  const deliveries = { ...(item.deliveries ?? {}) }
  const attempts = (item.attempts ?? 0) + 1
  item = updateItem(ctx, id, { status: 'in-invio', attempts, excluded, inFlight: { since: now().toISOString() } })
  for (const target of targets.filter(t => !deliveries[t.key])) {
    try {
      const externalId = await connector.send(config, key, {
        to: target.to,
        subject: item.action.subject,
        text: item.action.text,
        // Stabile per voce e destinatario: lo stesso invio ripetuto la piattaforma lo riconosce.
        idempotencyKey: `ceo-${ctx.id}-${item.id}-${target.key}`,
      })
      deliveries[target.key] = { externalId, sentAt: now().toISOString() }
      item = updateItem(ctx, id, { deliveries })
    } catch (error) {
      return fail(ctx, asOf, item, error.message, { retry: !error.permanent, attempts })
    }
  }
  const externalIds = Object.values(deliveries).map(d => d.externalId)
  item = updateItem(ctx, id, { status: 'inviata', sentOn: asOf, sentAt: now().toISOString(), externalId: externalIds.length === 1 ? externalIds[0] : null, externalIds, error: null, inFlight: null })
  record(ctx, asOf, item, 'inviata', { connector: config.connector, external: externalIds, recipients: Object.keys(deliveries).filter(k => k !== 'post'), excluded: Object.keys(excluded) })
  return { outcome: 'inviate', id, channel, external: externalIds, excluded }
}

/**
 * Spedisce le voci in uscita di un'azienda. Restituisce le voci per esito:
 * { inviate, bloccate, errori, nonCollegate }.
 */
export async function sendOutbox(ctx, { asOf, env = process.env, now = () => new Date() }) {
  const release = acquireLock(ctx)
  try {
    const m = loadMandate(ctx)
    if (m.status !== 'approvato') {
      logAction(ctx, { asOf, type: 'invio', status: 'bloccata', reasons: [`mandato ${m.status}`], detail: { all: true } })
      throw new Refusal(`mandato ${m.status}: nessun invio finché il proprietario non lo approva`, 'mandato')
    }
    // Un'azienda di prova o simulata non contatta persone vere: si invia solo verso server locali di prova.
    if (['prova', 'simulata'].includes(ctx.kind)) {
      const channels = ctx.read('canali.json', { channels: {} }).channels
      if (Object.values(channels).some(c => !c.baseUrl)) throw new Refusal(`${ctx.id} è un'azienda di ${ctx.kind}: niente invii reali`, 'prova')
    }
    // Le affermazioni si riverificano sul prodotto di oggi, non su com'era quando la voce è entrata in uscita.
    verifyClaims(ctx, { asOf })
    const summary = { inviate: [], bloccate: [], errori: [], nonCollegate: [] }
    const ids = ctx.read(OUTBOX, { items: [] }).items.filter(eligible).map(i => i.id)
    for (const id of ids) {
      const { outcome, ...rest } = await sendItem(ctx, id, { asOf, env, mandate: m.mandate, now })
      summary[outcome].push(rest)
    }
    return summary
  } finally {
    release()
  }
}
