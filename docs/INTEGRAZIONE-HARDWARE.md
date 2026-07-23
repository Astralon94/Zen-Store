# Integrazione hardware — riferimento tecnico

Estratto dall'archivio reale del **PC server** (30GB) + binari/log/config/DB.
Identità esercizio: **P.IVA 06254570655**, codiceid 97392, install `c:\tbb-des`,
PC server **192.168.1.50** (gestionale preesistente).

---

## 1. POS — pagamento con carta (INGENICO via file-drop)

**Marca: Ingenico** (`[datipos] CheckIngenico=SI, Pax=NO`). Sul PC **client** era invece
un PAX D200 via Nexi MobilePosAdapter TCP: l'app supporta entrambi. Sul **server** è Ingenico.

**Architettura (quella attiva):** il gestionale NON parla TCP col terminale, ma
scambia **file XML** con `MobilePosAdapter`/`TPos.Ingenico.dll` nella cartella `C:\pos`
(`LegacyXmlEnabled=SI`). L'adapter poi parla col terminale via TCP `192.168.1.94:8080`.

```
Gestionale → scrive C:\pos\in.xml → [MobilePosAdapter + TPos.Ingenico.dll] → TCP 192.168.1.94:8080 → Ingenico
Gestionale ← legge  C:\pos\out.xml ←──────────────────────────────────────────────────────────────┘
```

**Config reale (`pos/POS_Config.xml`):**
| Chiave | Valore |
|---|---|
| TerminalID | `02554628` |
| NetworkAddress (adapter↔terminale) | `192.168.1.94:8080` |
| ConnectionTimeout / GTConnectionTimeout | 5 / 90 s |
| PrintReceiptOnPOS | true |
| PathScambio / PathLog | `C:\pos` |
| FileIn / FileOut | `in` / `out`  → `in.xml` / `out.xml` |
| CommandFile / StatusFile / ReadyFile | `cmd.txt` / `stato.txt` / `server_ready.txt` |
| CustomerReceiptFile | `pos_cliente.txt` |
| LegacyXmlEnabled | `SI` |

Firewall server: `192.168.1.50 → 192.168.1.94:8080` (regola creata, ESITO=OK).
Importi sempre in **centesimi** (es. `00000700` = 7,00 €).

**Schema XML (dai backing-field di `TPos.dll` / `TPos.Ingenico.dll`, .NET XmlSerializer):**

- **in.xml (richiesta)** — elementi: `RequestCommand`, `RequestAmount` (centesimi), `RequestCode`.
- **out.xml (risposta, classe `PayResponse`)** — elementi: `Success`, `Amount`, `AuthCode`,
  `PAN`, `DateTime`, `TransactionType`, `Invoice`, `Receipt`, `ReceiptPrinted`,
  `ResultsSummary`, `RequestCommand`, `RequestCode`, `AdditionalInfo`, `TerminalID`,
  `errorId` / `errorMsg` / `errorUrl`.
- **Comandi (`RequestCommand`)**: `RequestPayment`, `RequestFastPayment`,
  `RequestExtendedPayment`, `RequestChargeback`, `RequestCheckCard`, `RequestClosure`,
  `RequestReprint`, `RequestResend`, `RequestStatus`, `RequestTotals`, `RequestOperation`.
- Secondo provider disponibile (non installato): **`TPos.SMAC`**.

Esiti nei log: `transazione OK` / `Rifiutata` / `Annullata`.

> ⚠️ Da confermare con una **cattura live** di un `in.xml`/`out.xml` reali: i nomi ROOT
> esatti e l'eventuale wrapping. Gli elementi sopra sono certi (backing-field delle classi
> serializzate). Sorgente originale DLL: `E:\Lavoro\ProgettiVBNet\ingenicoTech\`.

---

## 2. Cassa fiscale / RT — DITRON SH101EJ (comandi ECR)

**Modello: Ditron SH101EJ** (`[PROTOCOLLO] XonXoff=DITRONSH101EJ`, `azzeramentoDitronZip=Breve`).
Pilotata dal driver **`FISCntrl.ocx`** con **comandi ECR testuali** (dialetto Ditron/Custom),
NON via JSON VNE (disabilitato: `CASSAVNE=0`).

Config: `[cassafiscale] CassaEthernet=1, TxtIP=192.168.1.4:9100` (2ª `192.168.1.100:9100`),
ma i log live mostrano l'apertura su **porta logica 1 (seriale)** — l'Ethernet è configurato
ma l'uso effettivo è su `PORT=1`.

**Sequenza reale (dai log `filelog2026.txt`, wrapper `ECRCMD`):**
```
Apertura:  MODELLO=[8] | PORTALOGICA=[1] | OPZIONI=[PORT=1]   → RIS OPEN=[0]
Riga:      VEND REP=1,PRE=80.60,DES='CORRISPETTIVO 20 6 26'    → RESULT=[OK.]
Riga:      VEND REP=1,PRE=1.50,DES='BISCOTTO AMARENA GRANDE'
Chiusura:  CHIUS T=2         (T=1 = contanti, con DARE=[..] PREZZO=[..] per il resto;
                              T=2 = pagamento elettronico/bancomat)
```
Reso fiscale (documento commerciale di reso merce):
```
RESO                                        (apertura documento reso — token DA CONFERMARE col manuale SH101EJ)
VEND REP=<n>,QTY=<n>,PRE=<prezzo>,DES='...'
CHIUS T=1                                    (rimborso in contanti)
```
Chiusura fiscale Z / azzeramento giornaliero:
```
AZ                                           (azzeramento Z — token DA CONFERMARE; il negozio usa "Breve")
```
NB: `VEND` e `CHIUS` sono confermati dai log; i token `RESO` e `AZ` sono ipotesi documentate
(non presenti nei log catturati) da verificare sulla Ditron reale — in caso, si cambia
una costante in `src/fiscale.js` (CMD_RESO_APRI / CMD_CHIUSURA_Z).

Ogni comando: esito `RIS=[0] RESULT=[OK.]`. Matricola reale **nel dispositivo**
(ini = `00000`). Progressivo scontrino app: 1519.

Chiusure Z: emesse direttamente dalla Ditron (`CHIUS`), non salvate come file.

---

## 3. Cassa automatica — CashLogy (Azkoyen)

`CASSACashLogy=1`, connector TCP `127.0.0.1:8092` (`NumeroPORTCASHLOGY`).
**Protocollo REALE** (da CashLogy2.dll + log `filelog8admission.txt`, importi in CENTESIMI):

Comandi (→ connector):
```
#I#                                   Initialize — ACCENDE/inizializza la macchina
#C#00001#1#<cent>#0#0#0#0#0#1#0#0#    StartAdmission — incassa <cent>
#P#<cent>#1#1#0#                       GiveCoins — erogazione MANUALE (solo resi)
#S#1#   CheckState        #K#1#   Cancel
```
Risposte (← connector):
```
#WR:LEVEL#<versato>#<resto>#0#0#       incasso completato (es. 2000/220 = versato €20, resto €2,20)
#WR:CANCEL#…                           annullato alla macchina
ER:BUSY | ER:BAD_DATA | ER:CLAIM | ER:GENERIC | ER:ILLEGAL
```
⚠️ **Il resto lo eroga la macchina durante l'admission** (dai log: 2960 admission → 2792
`#WR:LEVEL`, solo 128 `#P#` isolati = erogazioni/resi manuali). Quindi NON si invia `#P#`
per il resto (raddoppierebbe l'erogazione). `#P#` solo per i resi.
Da verificare in collaudo: il terminatore sul filo (Zen-Store usa `\r\n`).

---

## 4. Stampanti

- **Comande**: 5× **Epson TM-T70** (driver APD / `Serverstampa.exe`).
  - Zen-Store: `src/comande.js` invia ticket **ESC/POS** su **TCP:9100**. Ogni reparto è
    associato a una "stazione" (Impostazioni → Stampanti comande); le righe vengono
    raggruppate per stazione e stampate. Stazione senza IP = simulatore. NB: se le TM-T70
    sono installate come stampanti Windows (APD) e non hanno la porta di rete 9100, va
    abilitata la stampa raw di rete sul dispositivo (o usare un bridge).
- **Conto / preconto**: **Aclas** (rotolo 80mm).

## 5. Altri servizi

- **Logista** tabacchi: `https://webt.logistaitalia.it`
- **Sitrade CI**: `c:\sitrade\CiWatcher`, `c:\sitrade\ci`
- e-fattura: **FreeInvoice** (`webapp.freeinvoice.it/api/v1/`)
- club logista: **AM Distributori** (`amclub.amdistributori.it`)
- display cliente: **Kube**

---

## 6. Modello dati (dal DB di origine Access `.mdb`, 5 schemi reali)

- **DB principale** (`.mdb`): `movimenti` (venduto ~88k righe), `tabacchi` (~4.9k anagrafica
  fiscale), `articoli` (bar/generico), `codiciabarre`, `Anagrafica`, `prestito`.
- `ordini.mdb` (ordini AAMS), `fatture.mdb` (B2B), `touchcassa.mdb` (layout tasti touch).

**Codifiche reali:**
- **reparto fiscale → IVA** (verificato sul DB di origine, tabella `tabacchi`/`movimenti`):
  `0 = non riscossa` (valori bollati, lotto, gratta e vinci — 0%),
  `1 = 10%` (bar), `2 = tabacchi` (monofase/esente — 0%), `3 = 22%` (generico/accessori);
  reparti negativi (−1/−2/−3) = movimenti tecnici (resi/sconti/aggi), non di vendita.
- **modo (pagamento)** in `movimenti`: `0 = contante`, `1 = bancomat/carta`, `3/12/13` residuali.
- **tipoprodotto** (natura fiscale, codice ×100): `550` = tabacchi lavorati (dominante),
  `900/3400/3600` = reparto 10%, `2600` = 22%, `4000` = gelato, `999/0` = generici.
- **listino**: `1` standard (99%); `2`/`3` = listini multipli / prezzo al tavolo (poco usati).
- **numeroconto** + **concoperto** = conti/tavoli. **documento**: `sc`=scontrino, `carO`=carico ordine, `reso`, `aggi`.

**Da allineare in Zen-Store:**
1. `reparto ↔ IVA` come tabella di dominio (+ reparti tecnici negativi).
2. Lookup `tipoprodotto` (natura fiscale) per distinguere tabacchi/valori/lotto da bar/gelato.
3. Giacenze tabacchi per-anno (kg vs pezzi: `pesostecca`, `unitaminima`, `qtakg`/`qtapezzi`).
4. Catalogo unico tabacchi (fiscali) + articoli (liberi) con flag natura fiscale.

---

## 7. Come integrare in Zen-Store (riepilogo operativo)

| Dispositivo | Modo consigliato | Cosa implementare |
|---|---|---|
| **POS Ingenico** | file-drop `C:\pos` (LegacyXml) | scrivere `in.xml` (RequestPayment + RequestAmount cent), attendere `out.xml` (Success/AuthCode). Riusa MobilePosAdapter già installato. |
| **RT Ditron SH101EJ** | comandi ECR via driver/porta seriale | `VEND REP,PRE,DES` per riga + `CHIUS T=1|2`. Serve un ponte al driver Ditron (o COM). |
| **CashLogy** | connector TCP 8092 | già fatto. |

Tag XML `in.xml`/`out.xml` e comandi ECR: **quasi al 100%**; per la certezza finale servono
un `in.xml`/`out.xml` reali (POS) — 30 secondi di cattura sul server durante una transazione.

---

## 8. Conferme da fonti pubbliche (ricerca web, lug 2026)

Il vendor dei moduli hardware del gestionale preesistente è **RTS Engineering** (San Lazzaro di Savena) —
la stessa azienda che pubblica il driver Ditron e l'SDK Ingenico. Questo ha permesso di
confermare pubblicamente entrambi i protocolli.

### RT Ditron — CONFERMATO
Il protocollo è lo standard **Ditron/Custom "WinEcrCom"** (= `CoEcrCom.ocx` del gestionale preesistente),
documentato da Danea e in forum sviluppatori. Comandi confermati:
`VEND REP=<n>,QTY=<n>,PRE=<prezzo>,DES='<descr>'` · `CHIUS T=<tipo>` · `NOFIS` (non fiscale)
· `SELEZ` · `PREP` (prog. reparto) · `LEGGI` · `VIS` (display) · `CHIPC`. Risultato `OK`/errore.
`T=1`=contanti, `T=2`=carta/elettronico (dai log reali). Vincolo: la descrizione non può
contenere la parola riservata "TOTALE". Tabella `T=` completa nel manuale vendor `WINECRCOM.DOC`.

### POS Ingenico — semantica CONFERMATA via SDK RTS "DoremiPos"
L'SDK pubblico **RTS DoremiPos "per POS Ingenico (scambio importo)"** usa lo stesso schema
a file del gestionale preesistente (predecessore in `.TXT`; la variante usata è XML). Mappa 1:1:

| DoremiPos (`SRINPF.TXT`/`SROUTF.TXT`) | Gestionale (`in.xml`/`out.xml`) | Significato |
|---|---|---|
| `TIPO_COMANDO = POS_PAGAME,A<imp>,P<n>;` | `RequestCommand=RequestPayment`, `RequestAmount` | richiesta pagamento + importo |
| `ESITO_COMANDO = OK` | `Success` | comando accettato |
| `ESITO_TRANSAZ = 00` (00 = approvata) | (esito transazione) | risultato pagamento |
| `Codice Giallo` = 00155617 | `AuthCode` | codice autorizzazione |
| `DATAORA_TRANS = yyyymmdd_hhmmss` | `DateTime` | data/ora |
| `ERROR_DESCRIZ` / `EXERR_DESCRIZ` | `errorMsg` | descrizione errore |
| (scontrino) | `Receipt`, `PAN`, `STAN`, `TerminalID` | dati scontrino/carta |

Importo in **centesimi**. Acquirer: **SETEFI/Nexi**. Terminale Verifone/Ingenico.
→ Confidenza ora ALTA: due fonti indipendenti (backing-field delle DLL + SDK DoremiPos)
concordano. Resta da confermare solo il nome del tag ROOT dell'XML con una cattura live.

Fonti: help.danea.it (Protocollo DITRON/WinEcrCom), it.comp.lang.delphi (EcrCmd), rtseng.it
(SDK DoremiPos Ingenico), ecr.ditron.eu, ingenico.com.
