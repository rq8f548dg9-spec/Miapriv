#!/usr/bin/env node
/**
 * Hook SessionStart (C8, C9): all'apertura di una sessione il CEO sa dove era
 * rimasto senza che il proprietario rispieghi nulla, e se il lotto del giorno
 * per il proprietario è già uscito. Il lotto si consegna a fine giro, dopo i
 * cicli, così ciò che nasce nel ciclo arriva il giorno stesso.
 * Non solleva mai: un errore qui non deve impedire di aprire la sessione.
 */

import { resumeSummary } from '../src/cycle.mjs'
import { batchMarkdown, todaysBatch } from '../src/owner.mjs'

try {
  const lines = [resumeSummary()]
  // Il lotto si consegna a fine giro (node bin/ceo.mjs lotto), dopo i cicli: qui si mostra solo se c'è già.
  const batch = todaysBatch(undefined)
  lines.push('', batch ? `Lotto di oggi già consegnato al proprietario:\n${batchMarkdown(batch)}` : 'Il lotto di oggi per il proprietario non è ancora uscito: si consegna a fine giro con node bin/ceo.mjs lotto.')
  process.stdout.write(`${lines.join('\n')}\n`)
} catch (error) {
  process.stdout.write(`CEO autonomo: stato non leggibile (${error.message}). Eseguire node bin/ceo.mjs stato.\n`)
}
