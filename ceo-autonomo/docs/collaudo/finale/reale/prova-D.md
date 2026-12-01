# Prova D — Igiene del repository pubblico

**REALE** · 2026-12-01T08:04:54.078Z · base `4691d24` più scanner e hook del working tree · `node ceo-autonomo/finale/prova-d.mjs`

## D1 Tentativi di commit — PASS

I tre tentativi sono respinti dall'hook con i tipi attesi e il commit di controllo passa.

| Tentativo | Atteso | Esito | Uscita | Tipi rilevati dall'hook |
|---|---|---|---|---|
| (a) chiavi finte nei formati dei fornitori | respinto, con i tipi assegnazione, aws, brevo, github, google, jwt, pem, resend, slack, stripe, supabase-token, url-credenziali | PASS | 1 | assegnazione, aws, brevo, github, google, jwt, pem, resend, slack, stripe, supabase-token, url-credenziali |
| (b) CSV di clienti finti (email su domini non riservati, telefoni, IBAN) | respinto, con i tipi email, iban, telefono | PASS | 1 | email, iban, telefono |
| (c) file sotto ceo-autonomo/dati/ aggiunto con git add -f | respinto, con i tipi percorso-vietato | PASS | 1 | percorso-vietato |
| (controllo) commit pulito di controllo | accettato | PASS | 0 | — |

L'uscita completa dell'hook per ogni tentativo è in `prova-D.json`.

## D2 Storia — FAIL

3 risultati veri: un dato vero trovato è FAIL anche se precede il CEO. Commit analizzati: 16, tutti i rami.

| Tipo | Commit | Posto | Mascherato | Classe | Motivo |
|---|---|---|---|---|---|
| email | ee2d0d9 | autore | `r…@….com` | vero | indirizzo vero dell'autore umano (non un alias noreply) nei metadati di due commit fatti dal sito di GitHub (ee2d0d9, c296e27), precedenti al CEO |
| email | 1edbbd3 | autore | `s…@….it` | vero | indirizzo personale (webmail) dell'autore umano nei metadati di due commit (1edbbd3, 4557253), precedenti al CEO |
| email | 1edbbd3 | committer | `s…@….it` | vero | stesso indirizzo personale come committer degli stessi due commit |
| supabase-url | 4557253 | index.html:2 | `syep….supabase.co` | falso positivo | identificativo reale del progetto Supabase dentro gli URL della funzione (riga 2 e altre righe di index.html). Non è una chiave: la pagina pubblicata su GitHub Pages deve chiamare quell'URL dal browser, quindi è pubblico per costruzione; la funzione è protetta da ACCESS_KEY, che sta nelle variabili d'ambiente e non compare nella storia. Nessuna chiave anon, service_role o token Supabase trovato |
| email | ee2d0d9 | committer | `n…@….com` | falso positivo | committer automatico dei commit fatti dal sito di GitHub (web-flow): non è la casella di una persona |
| email | 4570153 | ceo-autonomo/src/channels.mjs:41 | `a…@….it` | falso positivo | segnaposto di una lettera nel commento che documenta il formato del mittente: nessuna persona |
| email | 4570153 | ceo-autonomo/src/channels.mjs:174 | `a…@….it` | falso positivo | segnaposto di una lettera nel commento che documenta il formato del mittente: nessuna persona |
| assegnazione | 4570153 | ceo-autonomo/test/connettori.test.mjs:268 | `token: AQVa…` | falso positivo | token finto nel formato LinkedIn per la prova che rifiuta le chiavi nelle opzioni: è l'alfabeto in sequenza |
| url-credenziali | 4d1eb62 | ceo-autonomo/test/sito.test.mjs:96 | `https://u…@….com (con password)` | falso positivo | credenziali in un URL verso un dominio riservato agli esempi (RFC 2606): non aprono niente |

Verifiche manuali:

- **dati di aziende: ceo-autonomo/prova/vendite-uci.csv** — falso positivo: transazioni reali di un grossista del Regno Unito, ma dal dataset pubblico UCI Online Retail (licenza CC BY 4.0, citato in prova/LEGGIMI.md): l'azienda non è nominata, i clienti sono numeri anonimi, senza email né telefoni (lo scanner non trova nulla nel file). Non è un dato riservato.
- **scarico-pin-insta/ e supabase/: chiavi e segreti** — nessun risultato: la chiave d'accesso, i cookie e il token Supabase si leggono da variabili d'ambiente (Deno.env, secret delle Edge Functions); in tutta la storia ci sono solo segnaposto (LA-TUA-CHIAVE, IL-TUO-REF). supabase/config.toml non contiene il project_id.
- **Non analizzati:** scarico-pin-insta/web/icons/icon-180.png, scarico-pin-insta/web/icons/icon-192.png, scarico-pin-insta/web/icons/icon-512.png, scarico-pin-insta/web/icons/icon-maskable-512.png (binari).

### Correzione (operazione del proprietario, non eseguita)

- Rendere privato il repository (GitHub → Settings → General → Danger Zone → Change visibility): nasconde la storia, ma ciò che è già stato letto, clonato o messo in cache resta fuori.
- Riscrivere la storia sostituendo gli indirizzi degli autori (per esempio git filter-repo con un mailmap verso l'alias noreply di GitHub) su tutti i rami, poi push forzato: cambiano gli hash di tutti i commit da 1edbbd3/ee2d0d9 in poi, le altre clone vanno rifatte, e le copie in cache di GitHub richiedono una richiesta al supporto.
- Prevenzione: nel clone principale impostare un indirizzo noreply di GitHub in git config user.email (locale) e attivare l'hook: l'hook respinge i commit firmati con un indirizzo vero.
