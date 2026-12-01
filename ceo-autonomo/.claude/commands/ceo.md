---
description: Giro di gestione del CEO autonomo su tutte le aziende (o su quella indicata)
argument-hint: "[id-azienda]"
---

Esegui il giro di gestione secondo CLAUDE.md, sezione "A ogni sessione", per l'azienda $ARGUMENTS (se vuoto: tutte quelle elencate da `node bin/ceo.mjs aziende`).

1. `node bin/ceo.mjs ciclo <id>` per ogni azienda.
2. Esegui i compiti aperti delegando solo alle funzioni necessarie, con `attivo` impostato prima di ogni delega.
3. Se ci sono state decisioni nuove o pubblicazioni: revisore.
4. `node bin/ceo.mjs rapporto <id>`.
5. `node bin/ceo.mjs lotto`: il lotto del proprietario, una volta al giorno, in un solo messaggio. Poi riassumi in tre righe: fatturato, che cosa hai fatto, che cosa aspetta il proprietario.
