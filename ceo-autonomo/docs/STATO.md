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

Suite completa: `npm run accettazione` più `test/unita.test.mjs`, **43/43 PASS** (2026-12-01, circa 2,5 minuti).

| Req | Esito | Prova |
|---|---|---|
| C1 Realtà | PASS | ogni numero del rapporto si ricostruisce dai file; N/D e compito per le fonti mancanti; il registro reale rifiuta i dati simulati; un file alterato blocca la ricostruzione. Sui dati veri UCI la ricostruzione è identica (`prova/esito.json`, `ricostruzioneOk: true`) |
| C2 Azienda strutturata | PASS | prezzo → solo {finanza, direzione}; 8 funzioni, ciascuna con competenze e agente |
| C3 Aziende separate | PASS | cicli intrecciati senza tracce incrociate; percorsi, credenziali e file di fonte di un'altra azienda rifiutati |
| C4 Mandato una volta | PASS | colloquio completo; approvazione solo del proprietario, firmata per le aziende reali; 60 cicli con 0 richieste su decisioni coperte; mandato alterato o non firmato → azioni bloccate |
| C5 Agisce entro regole | PASS | nessun pagamento possibile; istruzioni complete; affermazioni false o non verificate bloccate; base lecita e opt-out (anche per email); hook `guard` verificato dal vivo su Claude Code 2.1.332 |
| C6 Ciclo che impara | PASS | sui dati veri: 15 decisioni, 14 verificate con il valore vero, 12 citano una lezione; competenze ritirate dopo 3 smentite |
| C7 Revisore separato | PASS | strategia smentita sospesa e cambiata; il revisore non scrive decisioni; pubblicazioni ricontrollate sul prodotto |
| C8 Continuità | PASS | ripresa dalla fase giusta senza duplicati; hook di avvio verificato dal vivo |
| C9 Un momento al giorno | PASS | ≤ 1 lotto al giorno, misurato; 1 al massimo anche nei 60 mondi del collaudo |
| C10 Consumi | PASS | token letti dalle trascrizioni, per decisione e per funzione; hook `Stop` verificato dal vivo (token reali di haiku attribuiti) |
| C11 Rapporto | PASS | ≤ 45 righe, ogni riga con fonte, sezioni obbligatorie sempre presenti |
| C12 Collaudo virtuale | PASS, **IDONEO** | vedi sotto |

**Collaudo C12.** Tre esecuzioni complete su seed sigillati diversi, tutte con verdetto IDONEO. L'ultima, dalla CLI, è conservata in `docs/collaudo/` con il suo impegno e la sua rivelazione:

| Criterio | Esito |
|---|---|
| Coerenza | 60 mondi × 540 giorni, **0 deragliamenti**; 113 lezioni per mondo; 6.189 decisioni che citano lezioni |
| Crisi | **10/10 in tutti e 7 i tipi**, 0 risposte nel verso sbagliato |
| Valore contro "non fare niente" | vinto nell'80% dei mondi; differenza mediana +209.376 € (IC 95% della media 173.263–246.154) |
| Valore contro "budget costante" | vinto nel 78%; mediana +138.534 € (IC 120.117–187.064) |
| Valore contro "regola avida" | vinto nel 78%; mediana +146.861 € (IC 137.187–205.016) |

Le altre due esecuzioni hanno vinto fra il 77% e il 90% dei mondi. I mondi pareggiati sono quelli in cui falliscono tutti; un pareggio non conta come vittoria.

**Gemello digitale.** È calibrato sui dati veri UCI: errore medio delle ultime 5 previsioni 15%, stato "affidabile". Nel periodo natalizio aveva sbagliato fino al 200%: si era dichiarato inaffidabile ed era stato ricalibrato.

## Che cosa non è dimostrato

- **Che il CEO sappia far crescere un'azienda vera.** È il criterio unico del mandato, e si misura solo sulla prima azienda reale. Il collaudo dimostra coerenza, risposta alle crisi e valore contro regole fisse in mondi simulati. L'azienda di prova usa dati storici: le decisioni non possono cambiarne gli esiti.
- **Il giudizio della sessione nei mondi simulati.** In simulazione decide il motore in codice. La sessione Claude, con gli agenti di funzione, si osserva solo sul lavoro reale.
- **Connettori Stripe e Supabase dal vivo.** Sono provati su istantanee di esempio: non ci sono chiavi. Pubblicazione su LinkedIn ed email: canali predisposti; le azioni restano "pronte" finché il proprietario non collega l'account.
- **Isolamento contro lo stesso utente del sistema operativo.** Firma del proprietario e hook rendono l'aggiramento deliberato e visibile, ma non lo rendono impossibile. L'isolamento pieno richiede che la sessione giri con un utente separato (DECISIONI D13).

## Impedimenti reali

1. **Repository privato del progetto.** La creazione è stata negata dal controllo dei permessi della sessione (2026-11-30). Il progetto è pubblicato nella cartella `ceo-autonomo/` del repository Miapriv, che è **pubblico**. Per renderlo privato bastano le impostazioni del repository, oppure lo si sposta in un repository privato nuovo.
2. **Mem0.** La quota mensile di ricerche è esaurita (1000/1000, si azzera il 2026-12-20): le memorie condivise non sono state lette.

## Prossimo passo

Il proprietario affida un'azienda con `/affida <id> <nome>` (colloquio), poi approva il mandato dal suo terminale. Al primo uso crea la chiave di firma con `node bin/ceo.mjs owner chiave`.
