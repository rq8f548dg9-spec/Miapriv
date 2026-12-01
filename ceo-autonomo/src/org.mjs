/**
 * L'organizzazione (C2): una direzione e sette funzioni, e per ogni tipo di
 * decisione il minimo di funzioni che servono. Una decisione non attiva
 * l'intera azienda: cambiare un prezzo coinvolge finanza e direzione.
 *
 * Una funzione è un insieme di competenze (src/core.mjs) e un agente
 * (.claude/agents/<id>.md) che la sessione chiama solo quando un compito lo
 * richiede: niente agenti permanenti, niente token spesi per funzioni ferme.
 */

import { Refusal } from './util.mjs'

export const FUNCTIONS = {
  direzione: { label: 'Direzione', agent: null, scope: 'mandato, obiettivi, priorità, decisioni fra funzioni, fonti da collegare' },
  finanza: { label: 'Finanza', agent: 'finanza', scope: 'cassa, margini, budget, istruzioni di pagamento, prezzi' },
  marketing: { label: 'Marketing e social', agent: 'marketing', scope: 'contenuti, canali, pubblicità, tono' },
  vendite: { label: 'Vendite', agent: 'vendite', scope: 'offerte, sconti, riattivazione clienti, contatti commerciali' },
  prodotto: { label: 'Prodotto e tecnologia', agent: 'prodotto', scope: 'sviluppo e correzione del prodotto, verifica delle affermazioni' },
  clienti: { label: 'Clienti', agent: 'clienti', scope: 'assistenza, rimborsi, fidelizzazione, reclami' },
  mercato: { label: 'Mercato e concorrenza', agent: 'mercato', scope: 'ricerca, concorrenti, prezzi di mercato' },
  legale: { label: 'Legale e conformità', agent: 'legale', scope: 'consenso, regole delle piattaforme, affermazioni pubbliche' },
}

/** Tipo di decisione → funzioni coinvolte (la prima è la responsabile). */
export const ROUTES = {
  prezzo: ['finanza', 'direzione'],
  'budget-canale': ['marketing', 'finanza'],
  sconto: ['vendite', 'finanza'],
  rimborso: ['clienti', 'finanza'],
  contenuto: ['marketing'],
  riattivazione: ['vendite', 'legale'],
  outreach: ['vendite', 'legale'],
  prodotto: ['prodotto', 'finanza'],
  assistenza: ['clienti', 'finanza'],
  fidelizzazione: ['clienti'],
  referral: ['marketing', 'vendite'],
  ricerca: ['mercato'],
  concorrenza: ['mercato', 'direzione'],
  fornitore: ['finanza', 'direzione'],
  crisi: ['direzione', 'clienti', 'legale'],
  'riduzione-costi': ['finanza', 'direzione'],
  'allerta-cassa': ['finanza', 'direzione'],
  'collega-fonte': ['direzione'],
  strategia: ['direzione'],
}

export const DECISION_TYPES = Object.keys(ROUTES)

/**
 * Obblighi, non strategie: rimborsi dovuti, risposte ai clienti, protezione
 * della cassa, account sospesi, crisi, guasti, fornitore che non consegna.
 * Il revisore li segnala se i numeri non tornano, ma non si sospendono né si
 * ritirano: smettere di pagare un rimborso dovuto non è un cambio di strategia.
 */
export const OBLIGATIONS = Object.freeze(['protezione-cassa', 'sospensione-canale', 'sconti-richiesti', 'rimborsi-dovuti', 'crisi-reputazione', 'guasto', 'fornitore'])

export function route(type) {
  const fns = ROUTES[type]
  if (!fns) throw new Refusal(`tipo di decisione sconosciuto: ${type}`)
  return [...fns]
}
