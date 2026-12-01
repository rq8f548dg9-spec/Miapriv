# CEO autonomo

Un CEO che gestisce da solo le aziende che il proprietario gli affida, dentro Claude Code. Agisce sul mondo entro un mandato approvato una volta. Non paga mai: ogni spesa diventa un'istruzione che il proprietario esegue a mano, in un solo lotto al giorno.

## Requisiti

- Node 20 o successivo. Nessuna dipendenza da installare.
- Claude Code. La prima volta va aperto **interattivamente** in questa cartella e va accettata la fiducia nella cartella: finché non lo si fa, Claude Code ignora i permessi `allow` di `.claude/settings.json`. Gli hook e i divieti funzionano comunque.

## Come si usa

1. Apri Claude Code in questa cartella. All'avvio l'hook mostra dove era rimasto il CEO e il lotto di oggi.
2. Per affidare un'azienda: `/affida <id> <nome>`. Segue il colloquio. Poi approva il mandato **dal tuo terminale**: `node bin/ceo.mjs owner approva-mandato <id>`.
3. Ogni giorno: `/ceo`. Il CEO esegue il ciclo e i compiti, e scrive il rapporto (`node bin/ceo.mjs rapporto <id>`).
4. Per rispondere a una voce del lotto (pagamento eseguito, decisione approvata o respinta), sempre dal tuo terminale: `node bin/ceo.mjs owner risposta <id> <voce> <eseguito|approvata|respinta> [--rif <riferimento>]`.

I dati delle aziende stanno in `dati/`, che non è versionata. In alternativa li puoi tenere nella cartella indicata da `CEO_DATA`. Le credenziali sono solo variabili d'ambiente `CEO_<ID>__<NOME>`.

## Prove

```
npm test                # unità e accettazione C1-C11 (circa 1 minuto)
npm run accettazione    # tutto, compreso il collaudo virtuale completo C12 (alcuni minuti)
node bin/ceo.mjs collaudo   # il collaudo C12 su mondi sigillati, con il suo verdetto
node prova/esegui.mjs   # l'azienda di prova su dati veri (UCI Online Retail)
```

## Documenti

| Documento | Contenuto |
|---|---|
| [docs/HANDOFF.md](docs/HANDOFF.md) | riuso, obiezioni, criteri congelati, fonti, autorizzazioni |
| [docs/DECISIONI.md](docs/DECISIONI.md) | decisioni strutturali e motivi |
| [docs/STATO.md](docs/STATO.md) | stato, prove ed esiti |
| [CLAUDE.md](CLAUDE.md) | protocollo della sessione CEO |
