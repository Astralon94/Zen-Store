# Zen Store

Gestionale di cassa **self-hosted e 100% locale** per bar, tabaccherie e piccoli esercizi: vendita al banco touch, conti/tavoli, magazzino, listini, Gratta e Vinci, comande di cucina, registratore telematico e cassa automatica. Niente cloud, niente abbonamenti: un server Node **senza dipendenze** e un database SQLite in un singolo file.

## Caratteristiche

- **Cassa touch** — vendita al banco con ricerca/barcode (multi-barcode), vista cassa personalizzabile con sezioni e drag & drop, sconti di riga e sul totale, resi, vendita a credito, auto-consumo, listini multipli.
- **Conti e tavoli** — parcheggia lo scontrino su un conto o tavolo, riprendilo e chiudilo; sicuro in multi-postazione (lock ottimistico, guardie su doppia chiusura e prezzi non aggiornati).
- **Chiusura di cassa** — riepilogo giornaliero per metodo e reparto con contante atteso e differenza; movimenti di servizio (lotto, bollettini, spese), prelievi e versamenti.
- **Magazzino** — giacenze multi-magazzino con trasferimenti, carico merce, rettifiche, storico movimenti, sotto-scorta e proposta di riordino; ordini a fornitore con ricezione merce.
- **Tabaccheria** — aggi per reparto/articolo con distinta nel report, ordinazione elettronica Logista (export ordine + import conferma), importazioni da bolla/fattura, **Gratta e Vinci a pacchi** con rendicontazione AAMS.
- **Documenti e sospesi** — fatture, ricevute e preventivi con numerazione annuale; credito clienti con saldo e incasso.
- **Report e statistiche** — KPI, andamento giornaliero e orario, margini per reparto, articoli più venduti, valorizzazione magazzino, riepilogo IVA/corrispettivi; export CSV e stampa PDF dalle liste.
- **Hardware** — registratore telematico Ditron (documento commerciale, reso, chiusura Z), cassa automatica CashLogy, POS Ingenico, stampanti comande ESC/POS. Ogni modulo ha una **modalità simulatore** per lavorare senza hardware (vedi [docs/INTEGRAZIONE-HARDWARE.md](docs/INTEGRAZIONE-HARDWARE.md)).
- **Multi-utente** — due aree separate (Cassa per gli operatori, Amministrazione per i gestori), login con permessi granulari per sezione e azione.
- **Backup automatico** del database e **aggiornamenti in-app** — l'app controlla le release di questo repository e si aggiorna da sola (vedi sotto).

## Requisiti

- **Node.js ≥ 22.5** (usa il modulo nativo `node:sqlite`; consigliata l'ultima LTS).
- Nessuna dipendenza: non serve `npm install`.

## Avvio rapido

```bash
git clone https://github.com/Astralon94/Zen-Store.git
cd Zen-Store
npm start            # avvia il server su http://localhost:4321
```

In alternativa, sul PC di cassa: doppio click su **`Avvia-ZenStore.bat`** (Windows) o **`Avvia-ZenStore.command`** (macOS) — il launcher verifica Node, avvia il server, apre il browser e rilancia l'app dopo un aggiornamento. Arresto con `Ferma-ZenStore.bat` / `.command`.

Al primo avvio viene creato il database (`data/zenstore.db`) con due utenti demo:

| Utente  | Password | Ruolo          |
|---------|----------|----------------|
| `admin` | `admin`  | Amministratore |
| `cassa` | `cassa`  | Operatore (solo cassa) |

> ⚠️ Cambiare le password al primo accesso. La cartella `data/` (database + backup) non è mai versionata e non viene mai toccata dagli aggiornamenti.

Le altre postazioni in rete si collegano puntando il browser all'indirizzo del PC server (es. `http://192.168.1.38:4321`), mostrato all'avvio.

> **Nota di sicurezza** — l'app è pensata per uso locale o su rete privata. Se esposta a Internet, va protetta con un livello di autenticazione aggiuntivo (VPN o reverse proxy con access control).

## Aggiornamenti

Il software è pubblicato come [release](https://github.com/Astralon94/Zen-Store/releases) di questo repository. Su ogni cassa, una volta sola, in **Impostazioni → Aggiornamento software**:

1. incolla l'**URL del manifest** (stabile, punta sempre all'ultima versione):

   ```
   https://github.com/Astralon94/Zen-Store/releases/latest/download/manifest.json
   ```

2. spunta **"Controlla automaticamente all'avvio e ogni 12 ore"** e salva.

Quando esce una versione nuova compare l'avviso con il tasto **Installa e riavvia**: l'app fa da sé un backup del database e dei file sostituiti (in `data/updates-backup/`), applica l'aggiornamento e si riavvia sul nuovo codice. Se ci sono tavoli aperti o vendite recenti chiede conferma prima di installare.

## Architettura

```
server.js            server node:http — statici da public/ + REST API /api con auth e guardie permessi
src/
├─ db.js             schema SQLite (WAL), migrazioni leggere, seed, backup
├─ auth.js           hashing scrypt + sessioni via token
├─ permissions.js    catalogo permessi — unica fonte di verità (backend, menu e UI ne derivano)
├─ cashlogy.js       cassa automatica CashLogy (simulatore + connector TCP)
├─ pos.js            POS carte Ingenico (simulatore + filedrop + adapter TCP)
├─ fiscale.js        registratore telematico Ditron (documento commerciale, reso, chiusura Z)
├─ comande.js        comande cucina/bar ESC/POS
└─ updater.js        aggiornamento automatico da GitHub Releases
public/              SPA vanilla JS (nessun framework): app.js, ui.js, views/ — una vista per schermata
scripts/             build-update.mjs — costruisce pacchetto + manifest di aggiornamento in dist/
data/                database + backup — locale, mai versionato
```

Zero dipendenze esterne, frontend vanilla con helper hyperscript `h()` e router a hash. Ogni endpoint API è protetto da permessi (`401` se non autenticato, `403` se manca il permesso).

## Sviluppo

```bash
node server.js       # dev server su :4321
npm run reset-db     # azzera i dati (rigenerati al riavvio)
node scripts/build-update.mjs --note "..."   # costruisce pacchetto + manifest in dist/
```

## Licenza

Rilasciato sotto licenza [MIT](LICENSE).

## Famiglia Zen

Zen Store fa parte di una piccola famiglia di app self-hosted con la stessa filosofia (Node + SQLite, zero dipendenze): [Zen Finance](https://github.com/Astralon94/Zen-Finance) (contabilità e fatture), [Zen Warehouse](https://github.com/Astralon94/Zen-Warehouse) (ordini fornitori e magazzino) e [Zen Human](https://github.com/Astralon94/Zen-Human) (presenze e turni del personale).
