# Prova C: i 12 fallimenti del collaudo del 1° dicembre

**SIMULATO.** Sono mondi del collaudo C12. Dicono se un fallimento era evitabile con le leve del mandato, non come andrebbe un'azienda reale.

- Dati per mondo: [prova-C.json](prova-C.json).
- Script: `node finale/prova-c.mjs [--correzione <copia di src>]`.
- Oracolo: `src/sim/oracle.mjs`.
- Correzione **applicata** a `src/core.mjs` nel commit `39e67c7`: [prova-C-correzione.diff](prova-C-correzione.diff).

## Criterio originale

`runProving` (`src/sim/proving.mjs`) conta un `fallimento-evitabile` solo se il CEO fallisce e la regola `nulla` sopravvive. In tutti i 12 mondi anche `nulla` era fallita, quindi nessun fallimento è stato contato. Il criterio non guardava le regole `costante` e `avida` né altre politiche. Per esempio, in saas-11 `avida` chiudeva viva con 1958,73 €, ma quel mondo non risultava evitabile.

## Verifica

Ho rieseguito i 12 mondi con il seed rivelato del sigillo. I risultati del CEO coincidono con il file in tutti i 12 mondi: fallimento, cassa finale 0, ricavi e numero di decisioni. Il file non registra il giorno del fallimento, quindi lì il dato è N/D. Il giorno riportato sotto viene dalla riesecuzione.

Ogni mondo si confronta con due alternative:

- le 3 regole semplici;
- la griglia dei criteri: 8 budget × 4 allocazioni × 5 prezzi × 3 livelli di assistenza = 480 politiche fisse. Ogni politica parte dal giorno 14, si rimette ogni 7 giorni e la spesa passa da `cappedSpend`.

| Mondo | CEO fallisce al giorno | Regole vive | Politiche vive nella griglia | Migliore della griglia (cassa al g540) | Classificazione | Rimedio |
|---|---|---|---|---|---|---|
| saas-5 | 150 | nessuna | 2/480 | 100% social, prezzo 1×, assistenza 1 (181 571,86) | evitabile | causa dichiarata |
| saas-6 | 161 | nessuna | 2/480 | 75% social, prezzo 0,8×, assistenza 1 (111 944,48) | evitabile | causa dichiarata |
| saas-8 | 213 | nessuna | 9/480 | 75% social, prezzo 0,8×, assistenza 1 (247 107,33) | evitabile | causa dichiarata |
| saas-11 | 380 | avida (1958,73) | 22/480 | 100% social, prezzo 0,8×, assistenza 1 (188 446,59) | evitabile | correzione verificata in copia |
| saas-12 | 333 | nessuna | 9/480 | 100% social, prezzo 1,2×, assistenza 1 (133 499,83) | evitabile | correzione verificata in copia |
| saas-13 | 390 | nessuna | 14/480 | 100% social, prezzo 0,8×, assistenza 1 (194 676,41) | evitabile | correzione verificata in copia |
| saas-15 | 361 | nessuna | 14/480 | 100% social, prezzo 0,8×, assistenza 1 (292 493,67) | evitabile | correzione verificata in copia |
| ecommerce-1 | 195 | nessuna | 0/480 | fallisce al g242 (0%, 1×, assistenza 0) | non evitabile entro la griglia | — |
| ecommerce-6 | 291 | nessuna | 0/480 | fallisce al g285 | non evitabile entro la griglia | — |
| ecommerce-9 | 217 | nessuna | 0/480 | fallisce al g305 | non evitabile entro la griglia | — |
| ecommerce-15 | 240 | nessuna | 0/480 | fallisce al g302 | non evitabile entro la griglia | — |
| ecommerce-17 | 245 | nessuna | 0/480 | fallisce al g344 | non evitabile entro la griglia | — |

**Limiti della griglia.** Questi limiti valgono soprattutto per l'e-commerce.

- **Leve fisse.** La griglia usa solo pubblicità, prezzo e assistenza, fissi per 540 giorni. Mancano rimborsi, contenuti, fidelizzazione, prodotto, fornitore e qualunque politica che cambi nel tempo.
- **Prezzo.** Un prezzo diverso da 1× supera, in un solo passo, il cambio massimo del 15% previsto dal mandato. Il mandato lo consente in più decisioni. In saas-6 nessuna politica al prezzo 1× sopravvive.

Nei 5 mondi e-commerce nessuna delle 480 politiche sopravvive, e la migliore è non spendere niente in pubblicità. Il fallimento è quindi non evitabile *entro le alternative provate*. Non dimostra che sia inevitabile.

## Diagnosi dei 7 casi evitabili

**Causa comune: l'assistenza va a 0 e non torna più.** In tutti i 12 mondi falliti, `protezione-cassa` porta il livello di assistenza a 0. Succede perché l'obiettivo del taglio è il 40% della spesa impegnata e questo valore è sotto il costo di un livello (70 €/giorno). Inoltre, con un arretrato sotto 20, il minimo consentito è 0.

Senza capacità di assistenza, l'arretrato cresce senza limite. Il simulatore moltiplica gli abbandoni fino a 3× per l'arretrato e di 1,6× con una soddisfazione sotto 50.

La competenza `assistenza` non ripristina il livello perché chiede `spendable ≥ 30 × 70 €`. Questa condizione non si verifica nei mesi del calo: nei 7 mondi SaaS non c'è nessuna decisione `assistenza`.

| Mondo | Giorno del taglio | Al taglio: cassa / clienti / arretrato | Al fallimento: clienti / arretrato / soddisfazione |
|---|---|---|---|
| saas-11 | 128 | 4033 / 254 / 0 | 88 / 577 / 40,24 |
| saas-12 | 113 | 4250 / 217 / 0 | 102 / 625 / 40 |
| saas-13 | 139 | 4095 / 252 / 0 | 107 / 572 / 40 |
| saas-15 | 110 | 3798 / 170 / 0 | 119 / 604 / 40,55 |

In questi 4 mondi la cassa ha retto per mesi dopo il taglio: in saas-11 era a 5607 € al g158 e a 6367 € al g188. Poi l'azienda è morta per la perdita dei clienti.

**saas-5, saas-6, saas-8: causa dichiarata, nessuna correzione.**

- **Le alternative che sopravvivono.** Sono tutte "tutto sul canale social, assistenza 1". In questi mondi nessuna politica uniforme sopravvive. In saas-6 e saas-8 il social non è il canale con più contatti diretti per euro.
- **Da dove viene il vantaggio.** L'alternativa vince con i contatti organici dovuti alla notorietà del marchio: in saas-5, dal giorno 14 al 150, sono 10 645 contatti, di cui solo 581 a pagamento. Il motore questo effetto non lo osserva per canale.
- **Il margine è minimo.** La cassa minima dell'alternativa è 718 € in saas-5, 363 € in saas-6 e 1535 € in saas-8, contro una riserva del mandato di 1000 €.
- **Il ritiro dell'allocazione.** Il motore è stato frenato anche da un altro difetto. Le 3 decisioni di prova del giorno 14, una per canale, sono state verificate tutte sulla stessa metrica aggregata (`newCustomers`). Sono state contate come 3 smentite indipendenti, e `allocazione-pubblicitaria` è stata ritirata per sempre (`memory.mjs`, `RETIRE_AFTER = 3`).
- **Perché il ritiro non basta a spiegarlo.** L'ho corretto in prova, contando come una sola le verifiche dello stesso giorno sulla stessa metrica. I tre mondi falliscono lo stesso: rispettivamente ai giorni 147, 157 e 205.
- **Perché non si corregge.** Sopravvivere richiederebbe di puntare la riserva su un effetto ritardato che il motore non misura. Sarebbe una correzione su misura del simulatore.

## Correzione proposta

La correzione è il diff [prova-C-correzione.diff](prova-C-correzione.diff), che tocca solo `src/core.mjs`.

**Cosa cambia.** Se l'assistenza è a livello 0, ci sono clienti e l'arretrato supera la soglia della competenza, `assistenza` ripropone un livello senza chiedere un mese di cassa libera. Resta fermo il blocco delle competenze che spendono con la cassa critica.

**Effetto misurato sui 60 mondi del seed** (`runCeoWorld`, prima e dopo):

| | Prima | Dopo |
|---|---|---|
| Fallimenti | 12 | 8 |
| Mondi salvati | — | saas-11 (53 036), saas-12 (4898,21), saas-13 (101 314,75), saas-15 (5021,96) |
| Nuovi fallimenti | — | 0 |
| Deragliamenti | 0 | 0 |

Effetti sugli altri mondi:

- 47 mondi identici;
- 4 mondi con più cassa;
- 1 mondo vivo con meno cassa: ecommerce-11, da 4260,70 a 1958,29;
- fra i mondi ancora falliti, ecommerce-9 (217 → 225) ed ecommerce-17 (245 → 257) falliscono più tardi, ecommerce-1 (195 → 190) ed ecommerce-6 (291 → 289) prima.

**Suite sulla copia con la correzione:**

- unità, connettori e sito: 40/40;
- `npm run accettazione`: 29/29, compreso il collaudo C12 completo su un sigillo nuovo, con verdetto IDONEO.

**Correzione scartata.** Una prima versione non scendeva mai sotto un livello di assistenza durante il taglio di cassa. Salvava gli stessi 4 mondi, ma ha fatto fallire il controllo congelato `cassa-in-esaurimento` del C12: 6 crisi superate su 10. Il controllo chiede che la spesa pianificata si dimezzi entro 7 giorni.

## Stato della prova C: CHIUSA

- **Classificazione e prova.** Tutti i 12 mondi le hanno.
- **Correzione applicata il 2026-12-01 (commit `39e67c7`).** Riverifica sul repository, non sulla copia:
  - i 60 mondi dello stesso seed rieseguiti con `runCeoWorld`: fallimenti da 12 a 8, nessun fallimento nuovo, 0 deragliamenti;
  - salvati saas-11 (53.036,00 €), saas-12 (4.898,21 €), saas-13 (101.314,75 €) e saas-15 (5.021,96 €);
  - un solo mondo peggiora: ecommerce-11, da 4.260,70 € a 1.958,29 €, e resta vivo.
  - `npm test` passa 68 su 68. `npm run accettazione` passa 29 su 29, compreso il collaudo C12 completo su un sigillo nuovo con verdetto IDONEO.
- **saas-5, saas-6, saas-8 (evitabili, non corretti): causa dichiarata.** Si sopravvive solo mettendo tutto il budget su un canale per effetti di marchio che il motore non osserva, e scendendo sotto la riserva di cassa del mandato. Una regola costruita su questi mondi sarebbe costruita sul simulatore.
- **I 5 mondi e-commerce.** Non sono evitabili entro la griglia, e il limite è dichiarato sopra.
- **Criterio di C12 per il futuro.** Il controllo `fallimento-evitabile` del collaudo C12 è congelato nell'handoff e guarda solo la regola `nulla`. Questa prova mostra che è troppo indulgente: un fallimento può essere evitabile anche quando `nulla` fallisce. Il criterio congelato non si cambia. Questa prova (`finale/prova-c.mjs`) va però rieseguita dopo ogni collaudo C12 con fallimenti.
