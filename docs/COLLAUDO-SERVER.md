# Collaudo sul PC server — checklist "chiavi in mano"

Guida rapida per testare Zen-Store con i 3 dispositivi (CashLogy, POS Ingenico, RT Ditron)
sul PC server. Dettagli tecnici dei protocolli in `INTEGRAZIONE-HARDWARE.md`.

## 0. Prerequisiti
- **Node.js ≥ 22.5** installato (il launcher lo verifica; se manca, da https://nodejs.org, versione LTS).
- I middleware dei dispositivi **avviati**:
  - CashLogy: `cashlogyConnector.exe` (Zen-Store può avviarlo da solo).
  - POS Ingenico: il servizio **MobilePosAdapter** in ascolto sulla cartella `C:\pos`.
  - RT Ditron: accesa e collegata (Ethernet o seriale/bridge).

## 1. Avvio
1. Copia la cartella `zen-store` sul PC server.
2. Doppio click su **`Avvia-ZenStore.bat`**. Si apre il browser da solo su `http://localhost:4321`.
3. Login: **admin / admin** (poi cambia la password: icona 🔑 in basso a sinistra).
   - Sui PC/tablet cassa in rete: apri l'indirizzo `http://<IP-server>:4321` mostrato nella finestra.

> All'avvio i 3 dispositivi sono in **Simulatore/spento**: nulla tocca l'hardware finché non lo attivi tu.

## 2. Configurazione dei dispositivi (Amministrazione → Impostazioni)

### CashLogy (cassa automatica contanti)
- Attiva CashLogy · Modalità **Connector reale** · Host `127.0.0.1` porta `8092`.
- **Prova connessione** → deve dare ✓. (Se ECONNREFUSED: connector spento.)

### POS — carta (Ingenico)
- Attiva POS · Modalità **Scambio file C:\pos (Ingenico)**.
- Cartella scambio `C:\pos`, file richiesta `in`, file esito `out`.
- **Prova connessione** → ✓ (verifica che la cartella sia scrivibile; segnala se l'adapter è pronto).

### Cassa fiscale — RT (Ditron)
- Attiva RT · Modalità **Ditron ECR** · Host `192.168.1.4` porta `9100` · Matricola (se richiesta).
- Verifica i **reparti**: Amministrazione → Reparti → per ciascuno il campo *"Reparto cassa fiscale Ditron"*
  (vuoto = automatico: 0=non riscossa, 1=10%, 2=tabacchi, 3=22%; oppure imposta il numero esatto della tua Ditron).
- **Prova connessione** → ✓.

➡️ **Salva impostazioni** dopo la configurazione (il test funziona anche senza salvare, ma la cassa usa i valori salvati).

## 3. Test transazioni (in Cassa)
1. Aggiungi qualche prodotto al carrello.
2. **Incassa**:
   - **Contanti** → parte CashLogy (incasso + resto). Verifica versamento ed erogazione resto.
   - **Carta** → parte il POS Ingenico: sul terminale compare l'importo, presenti la carta, l'esito torna in cassa.
   - Ad ogni vendita → l'**RT Ditron** stampa lo scontrino (`VEND`/`CHIUS`).
3. Metodi di riserva se un collegamento è in avaria:
   - **Contanti 2**: vendita senza scontrino (solo gestionale).
   - **Carta Backup**: scontrino "Bancomat" senza attivare POS né cassa automatica.

## 4. Se qualcosa non va
| Sintomo | Causa probabile |
|---|---|
| "Prova connessione" → ECONNREFUSED | middleware/dispositivo spento o IP/porta errati |
| "Prova connessione" → Timeout | IP irraggiungibile / firewall |
| POS: `out.xml` non arriva | MobilePosAdapter non attivo o cartella `C:\pos` diversa |
| RT: connette ma non stampa | la Ditron su `:9100` potrebbe volere il bridge `Com2IPDes.exe`/driver — vedi INTEGRAZIONE-HARDWARE.md |
| Scontrino su reparto sbagliato | correggi il campo "Reparto Ditron" del reparto |

## 5. Da tarare in loco (non bloccante)
- **POS**: confermare i nomi ROOT dell'XML con un `in.xml`/`out.xml` reali (gli elementi sono già corretti).
- **RT**: verificare il trasporto verso la Ditron (testo diretto su :9100 o via bridge).

Per fermare il server: chiudi la finestra del launcher (o Ctrl+C).
