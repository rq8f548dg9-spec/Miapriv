#!/usr/bin/env node
/**
 * Hook Stop e SubagentStop (C10): legge la trascrizione della sessione (o del
 * subagente) e attribuisce i token nuovi all'azienda, decisione e funzione
 * attive. Osserva soltanto: non blocca mai e non solleva mai.
 */

import { readFileSync } from 'node:fs'

import { recordTranscriptUsage } from '../src/usage.mjs'

try {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
  const paths = [input.agent_transcript_path, input.transcript_path].filter(Boolean)
  for (const transcriptPath of paths) recordTranscriptUsage(undefined, { transcriptPath, agent: input.agent_type ?? input.subagent_type ?? null })
} catch {
  // un consumo non registrato resta N/D nel rapporto: meglio di una sessione bloccata
}
process.exit(0)
