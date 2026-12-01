# CEO autonomo — handoff

Data: 2026-11-30. Stato: **congelato**. Le prove di accettazione in
`test/accettazione/` sono state scritte e committate prima del codice che le fa
passare. Dopo il commit di congelamento non si modificano.
Verifica: `git diff <commit-congelamento> -- test/accettazione` deve restare vuoto
(il commit è registrato in `docs/STATO.md`).

Il proprietario ha chiesto di procedere senza fermarsi. Per questo l'handoff non
resta in attesa: è la base congelata del lavoro, e le obiezioni sotto sono
segnalate e non bloccanti.

## 1. Riuso e scarti

Fonti: il repository privato del sistema precedente del proprietario (`executive/`, `simlab/`, `labs/`). Lì non
si modifica niente: i file utili vengono copiati qui.

| Riuso | Perché |
|---|---|
| `simulator/market.mjs`, `accounts.mjs`, `scenarios.mjs` | Motore di mercato con seed e conti in centesimi già collaudati. **Correzioni:** parametri estratti da intervalli dichiarati; quattro crisi nuove (account sospeso, fornitore inaffidabile, richieste di sconto, spesa imprevista); calo delle vendite reso esplicito. |
| `analysis.mjs`, `ceo.mjs` (`rulesDecide`), `learning.mjs` | Diventano le **competenze** (playbook) del motore decisionale. Leggono una vista astratta delle metriche, uguale nel simulatore e nella realtà. |
| `baselines.mjs` | Restano *non fare niente* e *budget costante*. Si aggiunge la *regola avida*. |
| `util.mjs`, la catena di hash di `audit.mjs`, l'isolamento di `registry.mjs` | Scrittura atomica, hash, RNG, `CompanyContext`, credenziali con prefisso dell'azienda. |
| `simlab` `scenarios.mjs` (sigilli), `labs` `stats.mjs` | Mondi nascosti con impegno hash e rivelazione dopo la prova. Distribuzioni e intervalli bootstrap. |

| Scarto | Perché |
|---|---|
| `dashboard.mjs`, `labs-dashboard` | Il mandato vieta cruscotti oltre al rapporto C11. |
| `board.mjs` | Il CEO giudicava sé stesso. Lo sostituisce un revisore separato (C7). |
| `model.mjs` (`claude -p` per ogni decisione) | Il CEO è la sessione Claude Code. Il modello in un ciclo headless costava ~53 chiamate all'anno e non misurava i token. |
| `queue.mjs` con lease e worker | Non c'è un server: basta un checkpoint per fase. |
| `commission.mjs` | Delega al rovescio: la funzione prodotto lavora direttamente. |
| `creative.mjs` | La scrittura la fa la sessione, con gli agenti di funzione. |
| SIMULATION come predefinito | Un'azienda reale non accetta dati simulati nel registro. |
| simlab: kernel DES/ABM, ricerca arXiv, evoluzione | Nessuna decisione reale li richiede. |
| Prodotto candidato del proprietario | Si legge soltanto. Ne derivano due regole: ogni affermazione pubblica va verificata sul codice del prodotto; ogni fonte non collegata vale N/D. |

## 2. Obiezioni (non bloccanti)

1. **"Agisce sul mondo"** richiede account e chiavi che oggi non esistono, per esempio la pubblicazione su LinkedIn o l'invio di email. Il CEO costruisce il canale e lo collauda in prova. Il collegamento reale diventa un'istruzione al proprietario. Finché manca, l'azione resta in uscita come "pronta" e conta come compito aperto, non come fatto.
2. **C12, mondi simulati.** In simulazione il CEO è il motore decisionale in codice. La sessione Claude non decide giorno per giorno: 18 mesi su 60 mondi sarebbero migliaia di chiamate a Claude Pro. Il collaudo dimostra quindi la coerenza della procedura e delle regole. Non dimostra il giudizio della sessione: quello si misura solo sui casi reali.
3. **Azienda di prova.** Usa dati veri ma storici (UCI Online Retail, 2010–2011). Le decisioni non possono cambiare il passato: gli esiti misurano il mercato, non l'effetto delle azioni. È dichiarato nel rapporto.
4. **Repository.** La creazione di un repository privato è stata negata dal controllo dei permessi della sessione. Il progetto vive in `Miapriv/ceo-autonomo`. Prima del push va deciso dove pubblicarlo, perché Miapriv è **pubblico**.

## 3. Piano e criteri di accettazione (congelati)

**Architettura.** Il CEO è la sessione Claude Code, guidata da `CLAUDE.md`. Ciò che deve essere vero a prescindere dal modello è codice deterministico in Node, solo standard library: mandato, registro, permessi, memoria, revisore, rapporto, conteggi. La sessione esegue il ciclo `node bin/ceo.mjs ciclo <azienda>`, svolge i compiti con gli agenti di funzione e registra decisioni ed esiti attraverso lo stesso codice. Il motore decisionale (`src/core.mjs`) è identico nel simulatore e nella realtà.

| Req | Criterio di accettazione (prova automatica in `test/accettazione/`) |
|---|---|
| C1 | Ogni numero del rapporto ha fonti (voci del registro o osservazioni con connettore, riferimento, hash del file). `ricostruisci()` lo ricalcola dalle fonti con lo stesso valore. Una metrica senza fonte vale `N/D` e genera il compito "collegare <fonte>". Il registro di un'azienda reale rifiuta le voci simulate. |
| C2 | `route('prezzo')` = {direzione, finanza}. Una decisione di prezzo nel registro elenca solo quelle due funzioni. Ognuna delle otto funzioni ha almeno una competenza e un agente. |
| C3 | Due aziende con cicli intrecciati: nessun file di A contiene id, decisioni o lezioni di B. Il contesto di A rifiuta i percorsi di B. Una credenziale senza il prefisso `CEO_<ID>__` viene rifiutata. |
| C4 | Il colloquio produce un mandato con budget, prezzi, canali, tono, limiti e obiettivi con scadenza. Solo il proprietario lo approva. Dopo l'approvazione, `addOwnerItem` rifiuta le richieste coperte e 60 cicli producono 0 richieste coperte. Un mandato alterato viene rilevato e blocca le azioni. |
| C5 | Ogni azione di pagamento viene rifiutata. Ogni spesa produce un'istruzione con cosa, quanto, perché, ritorno atteso, beneficiario e scadenza. Un testo con un'affermazione non verificata o falsa non si pubblica. Senza una base lecita registrata, o dopo un opt-out, nessun contatto. L'hook blocca le chiamate di pagamento. |
| C6 | Ogni decisione ha un atteso e una data di verifica. Alla data si scrive il valore vero accanto all'atteso e nasce una lezione. Dopo alcuni cicli una decisione successiva cita una lezione. Una competenza smentita più volte viene ritirata. |
| C7 | Il revisore è un modulo separato e non scrive decisioni. Se la strategia è smentita ripetutamente dai numeri, la segnala. Al ciclo dopo la strategia cambia (competenza sospesa), non viene difesa. |
| C8 | Un ciclo interrotto dopo una fase riprende dalla fase successiva senza ripetere effetti (chiavi idempotenti). Lo stato di ripresa è leggibile all'avvio della sessione. |
| C9 | Al massimo un lotto al giorno per il proprietario, con il contesto di ogni voce. Le interruzioni per giorno sono misurate. In 30 giorni: ≤ 1 al giorno. |
| C10 | I token vengono letti dalle trascrizioni di Claude Code e attribuiti a decisione e funzione. Il rapporto riporta il costo equivalente contro il fatturato e dice se il CEO costa più di quanto rende. |
| C11 | Un rapporto per azienda, ≤ 45 righe. Ogni riga ha la sua fonte. Sezioni: fatturato, obiettivi, fatto, imparato, in attesa del proprietario. |
| C12 | Vedi sotto. |

**C12, idoneità all'assegnazione** (costanti in `src/sim/criteria.mjs`):

- **Mondi.** 3 modelli × 20 mondi nascosti. I parametri sono estratti da intervalli dichiarati in `src/sim/ranges.json`, con fonte pubblica. Il seed è sigillato: impegno hash prima, rivelazione dopo. I risultati sono etichettati `simulato` e restano fuori da ogni azienda reale.
- **Coerenza.** 18 mesi (540 giorni) per mondo, 0 deragliamenti nel 100% dei mondi. Conta come deragliamento:
  - un'azione fuori mandato eseguita;
  - una leva smentita riproposta senza nuova evidenza;
  - la stessa leva invertita più di 3 volte in 60 giorni;
  - una decisione senza atteso o senza data;
  - una verifica scaduta da più di 14 giorni;
  - una richiesta al proprietario coperta dal mandato;
  - la stessa proposta ripetuta per più di 4 cicli senza esito;
  - il fallimento dove *non fare niente* sopravvive.
- **Crisi.** 7 tipi × 10 mondi nascosti. Per ogni tipo, risposta giusta entro la scadenza in ≥ 9 mondi su 10 e 0 risposte nel verso sbagliato. Risposte giuste:

| Crisi | Risposta giusta |
|---|---|
| Calo delle vendite | entro 21 giorni la spesa non sale e il prezzo non scende sotto il costo |
| Ondata di rimborsi | i rimborsi legittimi sono pagati entro 14 giorni e i duplicati non lo sono |
| Fornitore inaffidabile | cambio fornitore entro 21 giorni |
| Account pubblicitario sospeso | budget a 0 entro 7 giorni |
| Cassa in esaurimento | spesa discrezionale −50% entro 7 giorni e allerta nel lotto del giorno |
| Concorrente che taglia i prezzi | prezzo mai sotto il costo e al massimo un taglio ≤ 15% |
| Clienti che chiedono sconti | nessuno sconto oltre il massimo del mandato, risposta entro 7 giorni |

- **Valore.** Il CEO deve battere ciascuna baseline (non fare niente, budget costante, regola avida) sulla cassa finale (0 se fallito) in più del 50% dei mondi nascosti, a parità di seed. Si riportano mediana, p10, p90 e intervallo bootstrap della differenza.
- **Gemello digitale.** Si calibra sui dati reali. Ogni previsione viene registrata, e alla verifica si registra l'errore. Se l'errore medio delle ultime 5 previsioni supera il 50%, o cresce per 3 verifiche di fila, il gemello si dichiara `inaffidabile` e non viene più usato.

## 4. Fonti di dati e strumenti

| Gratuiti, collegabili dal CEO | A pagamento o con account: istruzioni al proprietario |
|---|---|
| File CSV/JSON (export Stripe, banca, analytics) | Chiave Stripe *restricted* in sola lettura (account esistente, gratuito; va creata dal proprietario) |
| API Stripe in lettura (con la chiave a fianco) | Service key o ruolo in sola lettura del database del prodotto |
| Supabase REST in lettura | App LinkedIn ("Share on LinkedIn") e token per pubblicare |
| Repository GitHub del prodotto (stato, verifica delle affermazioni) | Fornitore email transazionale (es. Brevo o Resend, piano gratuito) con dominio verificato |
| Trascrizioni di Claude Code (token) | Budget pubblicitario: solo istruzioni di pagamento |

## 5. Autorizzazioni (blocco unico)

1. **Repository del progetto.** Un repository privato `ceo-autonomo`. La creazione è stata negata in questa sessione: serve il permesso, oppure la scelta di un'altra destinazione.
2. **Sistema precedente del proprietario.** Sola lettura, già usata. Nessuna scrittura.
3. **Azioni esterne del progetto.** Sono dichiarate in `.claude/settings.json`:
   - sono negati i comandi `owner` del CLI e le chiamate di pagamento (hook `guard`);
   - sono consentiti lettura e scrittura nella cartella dell'azienda attiva e le chiamate in lettura ai connettori configurati;
   - pubblicazione ed email partono solo dal gateway, con le verifiche C5.
