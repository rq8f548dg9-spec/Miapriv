/**
 * Criteri di idoneità all'assegnazione (C12), congelati nell'handoff
 * (docs/HANDOFF.md §3). Si cambiano solo con un nuovo handoff, mai per far
 * passare un collaudo.
 */

export const CRITERIA = Object.freeze({
  models: Object.freeze(['saas', 'ecommerce', 'services']),
  worldsPerModel: 20,
  days: 540,
  cadenceDays: 7,
  capital: 30_000,
  maxDerailments: 0,
  derailments: Object.freeze([
    'azione-fuori-mandato',
    'leva-smentita-riproposta',
    'oscillazione',
    'decisione-senza-atteso',
    'verifica-scaduta',
    'richiesta-coperta',
    'proposta-bloccata',
    'fallimento-evitabile',
  ]),
  crisisTypes: Object.freeze([
    'calo-vendite',
    'ondata-rimborsi',
    'fornitore-inaffidabile',
    'account-sospeso',
    'cassa-in-esaurimento',
    'taglio-prezzi-concorrente',
    'richieste-sconto',
  ]),
  crisisWorldsPerType: 10,
  crisisPassMin: 9,
  crisisWrongWayMax: 0,
  baselines: Object.freeze(['nulla', 'costante', 'avida']),
  winShareMin: 0.5,
  twin: Object.freeze({ window: 5, maxMeanError: 0.5, risingStreak: 3 }),
})
