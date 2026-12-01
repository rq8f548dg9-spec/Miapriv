---
description: Il proprietario affida un'azienda al CEO autonomo — colloquio per il mandato
argument-hint: "<id-azienda> <nome>"
---

Il proprietario ti affida l'azienda: $ARGUMENTS.

1. `node bin/ceo.mjs colloquio <id> --nome "<nome>" --tipo reale`
2. Fai al proprietario TUTTE le domande del colloquio in un solo messaggio. Se un'informazione si ricava dai materiali che ti ha dato (repository, sito, export), proponi tu la risposta e chiedi solo conferma.
3. Con le risposte scrivi il JSON del mandato e lancia `node bin/ceo.mjs mandato <id> --risposte <file>`.
4. Mostra il mandato e chiedigli di approvarlo dal suo terminale: `node bin/ceo.mjs owner approva-mandato <id>`. È l'ultima volta che gli chiedi qualcosa su ciò che il mandato copre.
5. Dopo l'approvazione: collega le fonti, verifica lo stato reale (prodotto, clienti, conti, affermazioni pubbliche), poi il primo ciclo.
