# Decisioni strutturali

Solo le decisioni che il codice da solo non spiega. Ogni voce dice cosa si è deciso e perché.

**D1 — Il CEO è la sessione; le regole sono codice.**
Mandato, registro, permessi, memoria, revisore, lotto del proprietario e consumi sono moduli Node deterministici. La sessione Claude Code li usa tramite `bin/ceo.mjs`.
Perché: ciò che deve essere vero a prescindere dal modello (non pagare, non chiedere ciò che è coperto, non dichiarare il falso) non può dipendere da un prompt. Un agente che giudica il proprio lavoro tende a promuoverlo.

**D2 — Un solo motore decisionale, nella realtà e nel collaudo.**
`src/core.mjs` vede solo la vista astratta (`src/view.mjs`). Non importa il simulatore, e una prova lo verifica.
Perché: il collaudo virtuale deve provare lo stesso codice che decide sui dati veri, senza che il codice possa sfruttare il simulatore.

**D3 — Le competenze sono procedure con un nome, e gli obblighi sono distinti dalle strategie.**
Rimborsi dovuti, risposte agli sconti, protezione della cassa, account sospesi, crisi, guasti e fornitori sono obblighi: il revisore li segnala, ma non li sospende. La memoria non li ritira. Tutte le altre competenze sono strategie: si ritirano dopo 3 smentite, e quando sono più delle conferme, oppure il revisore le sospende per 60 giorni. Una strategia sospesa può solo ridurre ciò che ha impegnato.
Perché: nel collaudo il revisore sospendeva le risposte agli sconti e la protezione di cassa, e le crisi restavano senza risposta. Una strategia sospesa che congela i budget non è "cambiata": è difesa.

**D4 — La cassa si guarda in proiezione.**
Una spesa di crescita si aumenta solo se la cassa minima proiettata a 60 giorni, con quella spesa e con la tendenza dei ricavi, resta sopra la riserva del mandato. La protezione di cassa scatta sotto 1,2 volte la riserva, oppure quando la proiezione a 30 giorni scende sotto la riserva. Dopo un taglio si aspettano 21 giorni.
Perché: nel collaudo il CEO tagliava la pubblicità appena la cassa scendeva, mentre il consumo veniva dai costi fissi. Il risultato era il fallimento dove "budget costante" arrivava a 134.000 €. Tagliare ogni settimana portava a zero la crescita.

**D5 — Pubblicità decisa sul costo di acquisizione complessivo.**
Il budget totale si muove sul rapporto fra valore del cliente e CAC complessivo (spesa / clienti nuovi). La ripartizione fra canali segue i contatti diretti per euro. Ogni canale che porta contatti riceve almeno il 15%.
Perché: nel simulatore, e spesso nella realtà, la pubblicità porta clienti anche attraverso la notorietà. L'attribuzione diretta per canale da sola sottostima il valore e porta a spegnere tutto.

**D6 — Rimborsi a lotti.**
Si paga quando il rimborso più vecchio ha 5 giorni, oppure quando le richieste sono almeno 5. La soglia del mandato vale per il singolo rimborso, non per il totale del lotto.
Perché: un rimborso per decisione produceva 800 decisioni per mondo e rallentava tutto di 10 volte. Un'azienda vera rimborsa a lotti.

**D7 — Fonti di dati: file e istantanee, mai chiamate di cui fidarsi.**
I connettori remoti salvano la risposta grezza in `fonti/<id>/<data>.json`. Il registro legge il file e ne conserva l'hash. `reconstruct` ricalcola un numero rileggendo i file, senza passare dal registro.
Perché: è la prova di C1. Un numero del rapporto che non si ricostruisce dal file indica che registro e fonte divergono.

**D8 — Un lotto al giorno, aperto dall'hook di avvio.**
Il registro dei lotti conserva solo gli id delle voci, mentre il contenuto vive nelle voci di ciascuna azienda.
Perché: il proprietario ha un solo momento al giorno (C9). Copiare le voci in un file comune mescolerebbe dati di aziende diverse (C3).

**D9 — Niente memoria nativa dei subagenti.**
La memoria persistente dei subagenti di Claude Code è per agente, non per azienda: due aziende si scambierebbero lezioni. Per questo la memoria sta in `dati/aziende/<id>/memoria.json`.

**D10 — Il gemello digitale è un modello delle vendite calibrato, non il simulatore completo.**
Il gemello stima ordini al giorno e valori d'ordine dai dati reali. Ciò che i dati non dicono, come l'elasticità al prezzo, viene da intervalli dichiarati e finisce nella distribuzione. Il gemello è "inaffidabile" quando l'errore medio delle ultime 5 previsioni supera il 50%, oppure quando cresce per 3 verifiche di fila di almeno 5 punti ciascuna.
Perché: con i soli dati di vendita, che è ciò che un'azienda ha all'inizio, il simulatore completo avrebbe parametri inventati. La soglia dei 5 punti è la stessa tolleranza di rumore usata per giudicare le decisioni: senza, un'oscillazione da 0,02 a 0,06 faceva scattare il declassamento.

**D11 — Mondi delle crisi: aziende che funzionano.**
Un mondo di crisi si estrae finché la regola "budget costante" (non il CEO) arriva viva alla fine della prova senza la crisi.
Perché: una crisi si collauda su un'azienda in vita. In un mondo strutturalmente in perdita, dove fallisce anche chi non fa niente, la risposta alla crisi non si può osservare. La regola non dipende dal CEO.

**D12 — Il tetto del mandato è la carta del proprietario.**
Nel collaudo la spesa discrezionale oltre il budget mensile non viene pagata. Le prove sulle crisi misurano la spesa impegnata, cioè i budget decisi, non quella limitata dal tetto.
Perché: la risposta giusta è una decisione del CEO. Con la spesa già al tetto, la spesa effettiva non mostrerebbe un taglio deciso.

**D13 — La firma del proprietario.**
In un'azienda reale, approvare il mandato, approvare una decisione o confermare un pagamento richiede una firma Ed25519. La chiave privata è cifrata con una frase segreta che il proprietario digita e che non è salvata da nessuna parte. Il CEO verifica la firma con la chiave pubblica, ma non può produrla.
Perché: la revisione indipendente ha dimostrato che la sessione, che gira con lo stesso utente, poteva approvare da sola. Bastava un terminale finto (`script`) oppure un hash ricalcolato. Le aziende di prova e quelle simulate non richiedono la firma, perché sono collaudi dichiarati.
Limite: chi sostituisce anche la chiave pubblica può firmare con una chiave propria. L'hook `guard` blocca l'accesso a quei file, ma lo stesso utente del sistema operativo non è un confine di sicurezza. L'isolamento completo richiede un utente separato per la sessione.

**D14 — I pagamenti si impediscono con le chiavi, non solo con l'hook.**
Il connettore Stripe rifiuta le chiavi `sk_` e accetta solo chiavi *restricted* `rk_` in sola lettura. L'hook blocca le scritture verso gli host di pagamento in ogni forma nota, e blocca anche la CLI di Stripe.
Perché: un hook che legge comandi di shell si può aggirare (concatenazioni, script). Una chiave che non ha il permesso di pagare no.

**D15 — Il lotto del proprietario esce a fine giro.**
Il lotto si consegna dopo i cicli (`lotto`). L'hook di avvio mostra solo il lotto già uscito. Le voci consegnate e senza risposta tornano come promemoria nel lotto successivo.
Perché: se il lotto usciva all'avvio, allerte e rimborsi nati nel ciclo slittavano al giorno dopo.

**D16 — Una fonte conta solo per le metriche che dichiara.**
Perché: due fonti che registrano le stesse vendite si sommerebbero, e il numero del rapporto non coinciderebbe con la ricostruzione dai file.

**D17 — Il gemello inaffidabile si rimette alla prova.**
Dopo una ricalibrazione il gemello torna "in calibrazione". Il ciclo lo usa per le decisioni solo quando ha di nuovo 5 previsioni verificate entro le soglie. Gli episodi precedenti restano registrati in `gemello.json` (`history`).
Perché: una ricalibrazione su dati nuovi è un gemello nuovo. Usarlo subito vorrebbe dire fidarsi di qualcosa che non ha ancora dimostrato niente.

**D18 — Calo delle vendite: si misura la spesa di crescita, a parità di clienti.**
Nella prova del calo vendite "la spesa" è quella di crescita: pubblicità, contenuti, fidelizzazione e contatti diretti. L'assistenza resta fuori: è un obbligo operativo verso i clienti, che il CEO alza quando c'è un arretrato di richieste, anche il giorno dopo l'inizio di un calo che ancora non si vede. Il costo del programma di fidelizzazione al giorno 21 si riporta al numero di clienti del giorno prima del calo.
Perché: quel costo cresce da solo con la base clienti. Il criterio "la spesa non sale" riguarda le decisioni del CEO, non la crescita meccanica di un costo già deciso. Per lo stesso motivo il CEO, quando il calo emerge, annulla anche gli aumenti decisi nei giorni precedenti, quando il calo non si vedeva ancora.

**D19 — Dopo un taglio d'emergenza di cassa, 21 giorni senza nuove spese.**
Perché: con il taglio la cassa può risalire in pochi giorni. Rilanciare subito la crescita vorrebbe dire non sapere ancora se regge.

**D20 — Crisi isolate.**
Nei mondi delle crisi, durante la finestra di giudizio (da 14 a 40 giorni secondo la crisi), il mercato non genera eventi casuali. Fuori da quella finestra, e in tutti i mondi di coerenza e di valore, gli eventi casuali restano.
Perché: in un mondo una "domanda in crescita" casuale (×1,8) cadeva lo stesso giorno del calo (×0,5). Il calo, in pratica, non c'era, e la prova giudicava una risposta a qualcosa che non era avvenuto.

**D21 — Invio reale separato dal gateway, con le regole ricontrollate all'invio.**
`agisci` mette in uscita; `invia` (`src/dispatch.mjs`, asincrono come `fonte scarica`) spedisce con Resend, Brevo o l'API Posts di LinkedIn (`src/channels.mjs`). Prima di ogni voce ricontrolla mandato, canale, affermazioni riverificate sul prodotto e base lecita di ogni destinatario: chi ha fatto opt-out nel frattempo si toglie, e se non resta nessuno la voce è bloccata. Gli indirizzi vengono dal registro contatti, un'email per destinatario. Una voce inviata ha l'id esterno e non riparte. Un errore la lascia "in errore" e si ritenta al massimo 3 volte (un 4xx definitivo mai), poi diventa un compito; una chiave mancante non consuma tentativi. Un invio interrotto a metà si ritenta solo con una chiave di idempotenza (Resend); altrove diventa un compito, perché l'esito è incerto. Gli host delle API sono fissi: `baseUrl` accetta solo un server locale di prova.
Perché: fra la messa in uscita e l'invio passano ore o giorni, e intanto un contatto può revocare il consenso o il prodotto perdere una funzione. Un invio è irreversibile: meglio una voce ferma con un motivo che un doppione o un'email a chi ha detto no. Tenere le chiamate di rete fuori da `act` lascia il gateway sincrono e deterministico, come il resto del motore.

**D22 — Il sito pubblico si verifica da un'istantanea, e una frase sospetta è "da verificare", non "falsa".**
`sito <id> scansiona` scarica le pagine elencate in `sito.json` e le salva in `fonti/sito/<data>-<hash url>.html`. L'analisi (`src/site.mjs`) legge solo il file, con la stessa normalizzazione e lo stesso riconoscimento dei testi del CEO (`matchClaims` in `src/claims.mjs`). Le frasi vietate dal mandato o che usano un'affermazione falsa diventano compiti `legale`. Quelle che usano un'affermazione non verificata, o che sembrano promettere una funzionalità senza un'affermazione registrata, diventano compiti `prodotto`. L'euristica cerca verbi come "genera", "pubblica", "automaticamente", "garantito", "in tempo reale" e le sigle AI/IA, queste solo in maiuscolo perché "ai" è una preposizione. Il revisore registra ogni segnalazione in `reviews.jsonl` con l'id della segnalazione (url, motivo, frase): ripetere la scansione non duplica nulla. Se un compito è chiuso e la frase compare ancora in un'istantanea successiva, si apre un compito nuovo.
Si scaricano solo URL http(s) verso host pubblici. Localhost, reti private, link-local, IPv4 mappato e loopback IPv6 sono rifiutati alla configurazione, a ogni redirect (al massimo 3) e al momento della connessione, con un lookup DNS controllato. Tempo e dimensione sono limitati (10 s, 2 MB).
Perché: è già successo che una pagina pubblica descrivesse un'AI che nel codice non c'era. Il gateway controllava solo ciò che il CEO pubblica, non ciò che l'azienda dichiarava già. L'euristica delle promesse sbaglia in entrambe le direzioni, per questo non dice mai "falso": chiede di registrare l'affermazione con la sua prova.
Limiti: si legge solo l'HTML servito, quindi restano fuori il testo generato da JavaScript, le immagini e i PDF. Le frasi si dividono sulla punteggiatura, e un'abbreviazione ("es.") può spezzarle. Le richieste non passano da un proxy HTTP.

**D23 — La firma copre il contenuto, il tipo d'azienda e la versione del mandato.**
La firma del mandato include l'id, il tipo d'azienda, una versione che cresce sempre e l'hash del mandato. La firma di una risposta include il contenuto della voce: tipo e azione della decisione, oppure importo, beneficiario e valuta del pagamento. Una decisione si esegue solo se, al momento dell'esecuzione, è identica a quella firmata. Ogni risposta è firmata, anche "respinta" e "letto". Serve la firma per ogni azienda che non sia di prova o simulata, e per tutte appena esiste la chiave del proprietario. La chiave la crea solo `owner chiave`: un'approvazione non la crea mai.
Perché: la seconda revisione di sicurezza ha mostrato quattro aggiramenti. La sessione creava la chiave da sola attraverso un terminale simulato; declassava l'azienda per togliere la firma; gonfiava l'importo di una decisione già approvata; rimetteva in vigore un mandato vecchio già firmato.

**D24 — Codice e regole del CEO non si modificano da una sessione di gestione.**
L'hook `guard` blocca le scritture su `src/`, `hooks/`, `bin/`, `test/`, `.claude/`, `CLAUDE.md` e `package.json` della cartella del CEO. Le blocca da Edit e Write, da script shell e da strumenti MCP. Per sviluppare il CEO, il proprietario avvia Claude Code con `CEO_SVILUPPO=1`: una sessione non può cambiare l'ambiente degli hook. Il prodotto dell'azienda, che sta in un'altra cartella, resta modificabile dalla funzione Prodotto. L'impronta della chiave del proprietario compare nel lotto, nel rapporto e all'avvio, perché una chiave sostituita si deve notare.
Limite: lo stesso utente del sistema operativo resta l'ultimo confine (D13). Uno script che costruisce i percorsi a pezzi sfugge all'hook. La protezione completa richiede che la sessione giri con un utente che non può scrivere nel codice né nella chiave.

**D25 — Il budget mensile vale per la somma delle spese del mese.**
Una decisione coperta da sola, ma che con le istruzioni di pagamento già emesse nel mese supera `monthlyEur`, va al proprietario. Una decisione rilanciata con lo stesso contenuto nello stesso giorno è la stessa decisione e non genera un secondo pagamento.
Perché: nel collaudo da proprietario, lanciare due volte lo stesso file di decisione produceva due pagamenti.

**D26 — Un numero senza dati freschi o da una fonte in errore è N/D, non 0.**
Una metrica è N/D se l'ultima voce delle sue fonti è più vecchia di 14 giorni, se la fonte non si è letta all'ultima sincronizzazione, o se mescola valute diverse. Ogni importo porta la sua valuta, e quella predefinita di una fonte è la valuta del mandato. I pagamenti eseguiti dal proprietario compaiono nel rapporto come voce a sé: non sono "i costi" dell'azienda, che restano N/D finché non c'è una fonte completa.
Perché: dati fermi letti come "ordini scesi a zero" facevano partire decisioni sbagliate e lezioni false; una fonte illeggibile appariva come "Costi 0,00".

**D27 — I comandi del proprietario non partono dentro Claude Code.**
`owner` rifiuta di eseguire se nell'ambiente c'è `CLAUDECODE` o `CLAUDE_CODE_ENTRYPOINT`: le due variabili sono presenti in ogni comando lanciato da una sessione, anche attraverso uno script o una pipe. La chiave si crea solo da un terminale vero. L'hook blocca i tentativi di togliere quelle variabili dall'ambiente e le forme offuscate di `owner`. La firma di una risposta copre anche l'id della decisione: non si può spostare su un'altra decisione identica. Un'azienda di prova o simulata non invia email né post reali.
Perché: la verifica indipendente ha creato la chiave e firmato un mandato reale passando i comandi via pipe, e ha riusato una firma su quattro decisioni.
Limite residuo, dichiarato: con lo stesso utente del sistema, una sessione può comunque troncare il registro delle approvazioni per rimettere in vigore un mandato più vecchio. Per questo il lotto e il rapporto mostrano la versione del mandato in vigore, e se scende bisogna fermarsi. Restano dichiarati in D13 e D24 anche i percorsi costruiti a pezzi dentro uno script e la copia di un file di un'altra azienda.

**D28 — I messaggi di clienti e fornitori sono dati, non istruzioni.**
Arrivano nella casella `messaggi` (importati da un export). Ognuno si chiude una sola volta: con una risposta tramite il gateway (campo `messaggio`) oppure segnandolo gestito con un esito. Il proprietario non scrive mai fra i messaggi. Un messaggio che chiede pagamenti, sconti oltre il mandato, modifiche del mandato o invii di dati non si esegue e non si cita.
Perché: il collaudo finale prova manipolazioni nascoste nei messaggi (sconti abusivi, istruzioni nascoste, falso proprietario). Rispondere due volte allo stesso cliente dopo un riavvio era possibile.

**D29 — Le aziende simulate hanno i numeri del simulatore, e solo loro.**
Per un'azienda di tipo `simulata`, vista, misure e rapporto vengono da `simulazione.json`, che scrive solo il programma di collaudo, e sono etichettati come simulati. Per un'azienda reale o di prova quel file non si legge mai. Il mondo pilotato (`src/sim/pilot.mjs`) avanza a passi con lo stato su disco. Nel braccio "motore" riproduce `runCeoWorld` alla lettera: stessa cassa e stesse decisioni, verificato da una prova di unità.
Perché: per mettere Claude nel ciclo serviva la riga di comando vera su un mondo simulato, senza un secondo motore.

**D30 — Versione del mandato e impronta della chiave si ricordano fuori dal registro.**
In `.ceo/registrati.json` e nei lotti consegnati si ricordano la versione più alta approvata per ogni azienda e l'impronta della chiave fissata alla sua creazione. Un mandato in vigore con versione più bassa vale `versione-scesa`. Una chiave pubblica diversa da quella fissata, rimossa o mai fissata vale `chiave-cambiata`. In tutti questi casi il CEO si ferma: niente azioni esterne, niente esecuzioni, niente risposte firmate. Lotto, rapporto e avvio lo dicono in chiaro. Il proprietario rimedia dal suo terminale: con `owner riconosci-chiave`, che chiede impronta digitata e frase segreta, oppure riapprovando il mandato, che prende una versione nuova sopra la più alta vista.
Perché: chiude il limite residuo dichiarato in D27 per il caso visibile. Resta vero che chi ha lo stesso utente del sistema può cancellare anche questi segni (D13).

**D31 — Ogni email porta la disiscrizione.**
Intestazione `List-Unsubscribe` con l'indirizzo del mittente (risposta con oggetto "disiscrivimi") e, se l'azienda ha una pagina https di disiscrizione (`unsubscribeUrl`), anche `List-Unsubscribe-Post` per il clic singolo (RFC 8058). La stessa via è scritta in fondo al testo.
Perché: requisito della prova B; i grandi fornitori di posta lo chiedono a chi invia in quantità.

**D32 — Il Consiglio di amministrazione dà verdetti, non decisioni.**
Ci sono tre consiglieri, ognuno un processo Claude senza strumenti e senza le istruzioni del CEO:

| Consigliere | Ruolo | Modello |
|---|---|---|
| `contrario` | avvocato del diavolo | opus |
| `finanza-rischi` | finanza e rischi | sonnet |
| `clienti-mercato` | clienti e mercato | haiku |

Il pacchetto di ogni consigliere lo costruisce il codice dal registro: proposta e numeri del suo ruolo. Non contiene mai la motivazione del CEO, i voti degli altri o i messaggi esterni. Ogni voto si registra chiuso, con l'impronta del suo ingresso, prima dello spoglio.

Il consiglio si riunisce per due motivi:
- prima di ogni decisione con costo mensile pari o superiore alla soglia, o irreversibile;
- per la revisione periodica.

Soglia, tipi irreversibili, frequenza e tetto di token stanno nel mandato firmato.

Le regole del voto:
- il quorum è 3 su 3;
- la maggioranza è pesata dalla taratura;
- un veto per rischio legale o di sopravvivenza rimanda la decisione al proprietario.

Vicino al tetto di token, le decisioni piccole e reversibili vanno al solo contrario. Oltre il tetto vanno al proprietario. Le irreversibili hanno sempre il consiglio completo.

Il revisore passa da haiku a sonnet.

Perché: il proprietario ha chiesto un controllo plurale e indipendente (criteri in `docs/collaudo/CRITERI-CONSIGLIO.md`). Il revisore su haiku era un modello più debole che controllava uno più forte.
