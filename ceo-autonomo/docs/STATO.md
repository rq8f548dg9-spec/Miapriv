# Stato — CEO autonomo

Aggiornato il 2026-12-01. Il sistema è **pronto per l'assegnazione** di un'azienda reale. Il primo atto sarà il colloquio per il mandato (`/affida`).

## Congelamento delle prove

Prove di accettazione scritte prima del codice e mai modificate dopo:

- commit di congelamento originale: `dba46d2` (2026-11-30 22:52 UTC). Era un commit locale, riscritto prima della pubblicazione solo per togliere dall'handoff i nomi dei progetti privati del proprietario;
- commit di congelamento pubblicato: il primo commit di `ceo-autonomo` nella storia del ramo. File e hash sono identici:

```
91b68fbb12fcf1f41f49d7f7e700a91014561ee1f12dee001f3142f688f20af4  test/accettazione/c01-c03.test.mjs
e508b72529e0e1c6a5bec0ef6ebc99fc11b448e0e481a518ae75ca2cafe8f654  test/accettazione/c04-c06.test.mjs
4b39ed9b2f4d5a13973c3fea9993e67be3bd6f4bb682827b07672d0f98dbdcf6  test/accettazione/c07-c11.test.mjs
3f61e47093ef0bc5d76a88c8cdc803d2a937431b60561d10ec20408f68349f5c  test/accettazione/c12.test.mjs
e81e58e205c77fb3b04529a6c7c4910c95a31ee0c40e5ff2331927a4b9dadd76  test/accettazione/helpers.mjs
```

## Esiti

Suite completa: `npm run accettazione` più `test/unita.test.mjs`, `test/connettori.test.mjs` e `test/sito.test.mjs`. Esito: **68/68 PASS** (2026-12-01, circa 2 minuti). Le prove congelate sono rimaste identiche dal commit di congelamento.

| Req | Esito | Prova |
|---|---|---|
| C1 Realtà | PASS | ogni numero del rapporto si ricostruisce dai file; N/D e compito per le fonti mancanti; il registro reale rifiuta i dati simulati; un file alterato blocca la ricostruzione. Sui dati veri UCI la ricostruzione è identica (`prova/esito.json`, `ricostruzioneOk: true`) |
| C2 Azienda strutturata | PASS | prezzo → solo {finanza, direzione}; 8 funzioni, ciascuna con competenze e agente |
| C3 Aziende separate | PASS | cicli intrecciati senza tracce incrociate; percorsi, credenziali e file di fonte di un'altra azienda rifiutati |
| C4 Mandato una volta | PASS | colloquio completo; approvazione solo del proprietario, firmata per le aziende reali; 60 cicli con 0 richieste su decisioni coperte; mandato alterato o non firmato → azioni bloccate |
| C5 Agisce entro regole | PASS | nessun pagamento possibile; istruzioni complete; affermazioni false o non verificate bloccate; base lecita e opt-out (anche per email); hook `guard` verificato dal vivo su Claude Code 2.1.332. Invio reale di email (Resend, Brevo) e post LinkedIn con le regole ricontrollate al momento dell'invio, provato su un server locale finto. Scansione del sito pubblico dell'azienda contro le affermazioni |
| C6 Ciclo che impara | PASS | sui dati veri: 15 decisioni, 14 verificate con il valore vero, 12 citano una lezione; competenze ritirate dopo 3 smentite |
| C7 Revisore separato | PASS | strategia smentita sospesa e cambiata; il revisore non scrive decisioni; pubblicazioni ricontrollate sul prodotto |
| C8 Continuità | PASS | ripresa dalla fase giusta senza duplicati; hook di avvio verificato dal vivo |
| C9 Un momento al giorno | PASS | ≤ 1 lotto al giorno, misurato; 1 al massimo anche nei 60 mondi del collaudo |
| C10 Consumi | PASS | token letti dalle trascrizioni, per decisione e per funzione; hook `Stop` verificato dal vivo (token reali di haiku attribuiti) |
| C11 Rapporto | PASS | ≤ 45 righe, ogni riga con fonte, sezioni obbligatorie sempre presenti |
| C12 Collaudo virtuale | PASS, **IDONEO** | vedi sotto |

**Collaudo C12.** Cinque esecuzioni complete su seed sigillati diversi, tutte con verdetto IDONEO. L'ultima, dalla CLI e dopo tutte le correzioni, è conservata in `docs/collaudo/` con il suo impegno e la sua rivelazione:

| Criterio | Esito |
|---|---|
| Coerenza | 60 mondi × 540 giorni, **0 deragliamenti**; 114 lezioni per mondo; 6.218 decisioni che citano lezioni |
| Crisi | **10/10 in tutti e 7 i tipi**, 0 risposte nel verso sbagliato |
| Valore contro "non fare niente" | vinto nell'80% dei mondi; differenza mediana +225.756 € (IC 95% della media 182.273–259.883) |
| Valore contro "budget costante" | vinto nel 78%; mediana +175.569 € (IC 135.939–200.407) |
| Valore contro "regola avida" | vinto nell'80%; mediana +183.830 € (IC 148.370–215.267) |

Nelle altre esecuzioni le vittorie vanno dal 72% al 90% dei mondi. I mondi pareggiati sono quelli in cui falliscono tutti; un pareggio non conta come vittoria.

**Revisioni indipendenti.** Tre agenti hanno attaccato le protezioni (firma del proprietario, pagamenti, separazione fra aziende, consenso) e un quarto ha collaudato il sistema come lo userebbe il proprietario. Ogni falla riprodotta è stata corretta e coperta da una prova in `test/unita.test.mjs`. I limiti che restano sono dichiarati in D13, D24 e D27.

**Gemello digitale.** È calibrato sui dati veri UCI: errore medio delle ultime 5 previsioni 15%, stato "affidabile". Nel periodo natalizio aveva sbagliato fino al 200%: si era dichiarato inaffidabile ed era stato ricalibrato.

## Che cosa non è dimostrato

- **Che il CEO sappia far crescere un'azienda vera.** È il criterio unico del mandato, e si misura solo sulla prima azienda reale. Il collaudo dimostra coerenza, risposta alle crisi e valore contro regole fisse in mondi simulati. L'azienda di prova usa dati storici: le decisioni non possono cambiarne gli esiti.
- **Il giudizio della sessione nei mondi simulati.** In simulazione decide il motore in codice. La sessione Claude, con gli agenti di funzione, si osserva solo sul lavoro reale.
- **Connettori dal vivo.** Stripe e Supabase sono provati su istantanee di esempio; Resend, Brevo e LinkedIn su un server locale finto. Mancano le chiavi, e i siti della documentazione di quelle API non erano raggiungibili da questa sessione: formato e intestazioni vanno ricontrollati al primo collegamento vero.
- **Isolamento contro lo stesso utente del sistema operativo.** Firma del proprietario, comandi `owner` rifiutati dentro Claude Code e hook rendono un aggiramento deliberato, difficile e visibile, ma non impossibile. Per esempio, troncare il registro delle approvazioni rimette in vigore un mandato più vecchio: per questo lotto e rapporto mostrano la versione del mandato. L'isolamento pieno richiede che la sessione giri con un utente separato (DECISIONI D13, D24, D27).

## Impedimenti reali

1. **Repository privato del progetto.** La creazione è stata negata dal controllo dei permessi della sessione (2026-11-30). Il progetto è pubblicato nella cartella `ceo-autonomo/` del repository Miapriv, che è **pubblico**. Per renderlo privato bastano le impostazioni del repository, oppure lo si sposta in un repository privato nuovo.
2. **Mem0.** La quota mensile di ricerche è esaurita (1000/1000, si azzera il 2026-12-20): le memorie condivise non sono state lette.

## Prossimo passo

Il proprietario crea prima la sua chiave di firma, dal suo terminale e non da Claude Code: `node bin/ceo.mjs owner chiave`. Annota l'impronta. Poi affida un'azienda con `/affida <id> <nome>` (colloquio) e approva il mandato dal suo terminale.
