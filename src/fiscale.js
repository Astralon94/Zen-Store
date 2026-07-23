// =============================================================================
//  Integrazione Cassa fiscale / Registratore Telematico (RT)
// -----------------------------------------------------------------------------
//  Due strade possibili per pilotare l'RT:
//
//  A) Driver "classici" per marca (ActiveX): FISCntrl.ocx (Custom/Ditron/Olivetti —
//     metodi Fisc_Apertura / Totalizzatore_Vendita / Pagamento / Fisc_Chiusura) e
//     RCHGlobe.ocx (RCH — BeginFiscalReceipt / Payment / EndFiscalReceipt).
//     Trasporto: seriale 9600,n,8,1 XON/XOFF (CassaEthernet=0) oppure Ethernet
//     TCP:9100 (IP 192.168.1.1, 2ª 192.168.1.100). Rotolo 80mm.
//
//  B) Strada MODERNA "VNE" (helper .NET VneCash.exe / DitronCash.exe + amdeslib.dll):
//     HTTP POST JSON (application/json, Newtonsoft) verso un bridge locale
//       http://<ipvne>:8085/gestionale/vendite   (ipvne=127.0.0.1)
//       http://<ipvne>:8085/gestionale/lastProgressivo
//     Operazioni: scontrino_get → scontrino_execute → commit_scontrino →
//                 esito_scontrino (polling); annulla_scontrino, pendenti_scontrino,
//                 pagamento, apertura_porta.
//     Chiavi riga JSON: Descrizione, Quantita, prezzo, importo, codicereparto,
//                       codiceiva, Pagamento, Totale.
//     (e-fattura via FreeInvoice webapp.freeinvoice.it/api/v1/ — modulo separato.)
//
//  Il framing/comandi esatti di (A) sono nei driver ActiveX per-marca; lo schema JSON
//  completo di (B) è costruito a runtime da amdeslib. Per l'integrazione reale conviene
//  riusare gli helper VneCash/DitronCash o il bridge locale :8085.
//
//  PC SERVER REALE (vedi docs/INTEGRAZIONE-HARDWARE.md): RT = DITRON SH101EJ, pilotata
//  dal driver FISCntrl.ocx con comandi ECR testuali su porta logica 1 (seriale),
//  VNE disabilitato. Sequenza reale (dai log):
//    apertura:  MODELLO=[8] | PORTALOGICA=[1]
//    riga:      VEND REP=<reparto>,PRE=<prezzo>,DES='<descrizione>'   → RESULT=[OK.]
//    chiusura:  CHIUS T=1 (contanti, con DARE/PREZZO per il resto) | T=2 (carta/bancomat)
//
//  Emette il "documento commerciale" per ogni vendita. Modalità:
//    'simulatore' : produce il documento (anteprima stampabile), nessun hardware
//    'ethernet'   : invia i comandi all'RT via TCP:9100 (sequenza da confermare per marca)
//    'rch'        : invia l'XML al server fiscale RCH/VNE (host RCH)
// =============================================================================
import net from 'node:net';
import { db } from './db.js';

let progressivo = 0; // numero documento commerciale (simulatore) progressivo di sessione

// Etichetta pagamento riportata sul documento commerciale.
const PAG_LABEL = { contanti: 'Contanti', contanti2: 'Contanti', carta: 'Carta', carta_backup: 'Bancomat', credito: 'Non riscosso', reso: 'Reso/Rimborso', autoconsumo: 'Autoconsumo' };

export function config() {
  const s = db.prepare('SELECT * FROM impostazioni WHERE id=1').get() || {};
  return {
    attivo: !!s.rt_attivo,
    modo: s.rt_modo || 'simulatore',            // simulatore | ethernet | rch
    host: s.rt_host || '192.168.1.1',
    port: Number(s.rt_port) || 9100,
    matricola: s.rt_matricola || '',
  };
}

// Costruisce il documento commerciale da una vendita registrata.
function costruisciDocumento(venditaId) {
  const v = db.prepare('SELECT * FROM vendite WHERE id=?').get(Number(venditaId));
  if (!v) return null;
  const righe = db.prepare(`SELECT vr.*, r.nome reparto_nome, r.natura_fiscale, r.aliquota_iva, r.ditron_rep
    FROM vendite_righe vr LEFT JOIN reparti r ON r.id=vr.reparto_id WHERE vr.vendita_id=?`).all(Number(venditaId));
  const azienda = db.prepare('SELECT * FROM impostazioni WHERE id=1').get() || {};
  // Riepilogo per natura/aliquota
  const riepilogo = {};
  for (const r of righe) {
    const key = (r.natura_fiscale || 'IVA') + '|' + (r.aliquota_iva || 0);
    riepilogo[key] = (riepilogo[key] || 0) + (r.prezzo * r.quantita - (r.sconto || 0));
  }
  return {
    numero: ++progressivo,
    data: v.creata_il,
    matricola: config().matricola,
    operatore: v.operatore,
    metodo_pagamento: v.metodo_pagamento,
    pagamento_label: PAG_LABEL[v.metodo_pagamento] || v.metodo_pagamento,
    totale: v.totale,
    righe: righe.map((r) => ({ descrizione: r.descrizione, quantita: r.quantita, prezzo: r.prezzo, sconto: r.sconto || 0,
      importo: r.prezzo * r.quantita - (r.sconto || 0), natura: r.natura_fiscale || 'IVA', aliquota: r.aliquota_iva || 0,
      ditron_rep: r.ditron_rep })),
    riepilogo_iva: Object.entries(riepilogo).map(([k, tot]) => ({ natura: k.split('|')[0], aliquota: Number(k.split('|')[1]), totale: tot })),
    azienda: { ragione_sociale: azienda.ragione_sociale, piva: azienda.piva, indirizzo: azienda.indirizzo, comune: azienda.comune },
  };
}

// Emette il documento commerciale per una vendita.
export async function emetti(venditaId) {
  const c = config();
  const doc = costruisciDocumento(venditaId);
  if (!doc) return { ok: false, error: 'Vendita non trovata' };
  if (c.modo === 'simulatore') return { ok: true, documento: doc, simulato: true };
  try {
    if (c.modo === 'ditron' || c.modo === 'ethernet') {
      const seq = costruisciDitron(doc);
      if (seq.error) return { ok: false, error: seq.error, documento: doc };
      await inviaDitron(c, seq.lines);
      doc.ecr = seq.lines;                 // sequenza ECR inviata (ispezionabile)
    } else if (c.modo === 'rch') {
      await inviaRCH(c, doc);
    }
    return { ok: true, documento: doc };
  } catch (e) { return { ok: false, error: e.message, documento: doc }; }
}

// Reparto Ditron — taratura reale del server (per aliquota/natura del reparto):
//   0 = non riscossa (valori bollati, lotto, gratta e vinci)
//   1 = IVA 10% (bar)   ·   2 = tabacchi (monofase/esente, 0%)   ·   3 = IVA 22% (generico)
function ditronRep(aliquota, natura) {
  const n = (natura || '').toUpperCase();
  if (n.includes('NON_RISC') || n.includes('NON RISC')) return 0;   // valori/lotto/gratta e vinci
  if (n.includes('MONOF') || n.includes('ESENT')) return 2;         // tabacchi lavorati
  const a = Number(aliquota) || 0;
  if (a === 10) return 1;
  if (a === 22) return 3;
  if (a === 0) return 2;
  return 3;                                                         // altre aliquote → reparto IVA generico
}
// Descrizione ammessa dalla Ditron: no apostrofi, "TOTALE" è parola riservata, max ~40.
function pulisciDes(s) {
  return String(s || '').toUpperCase().replace(/'/g, ' ').replace(/TOTALE/g, 'TOTAL.').replace(/[\r\n\t]/g, ' ').trim().slice(0, 40);
}
// Comandi ECR aggiuntivi Ditron — righe VEND e CHIUS sono confermati dai log; i token
// di APERTURA RESO e AZZERAMENTO Z sono da confermare col manuale Ditron SH101EJ in
// collaudo (una riga da cambiare qui se il modello usa una sigla diversa).
const CMD_RESO_APRI = 'RESO';    // apre il documento commerciale di reso merce
const CMD_CHIUSURA_Z = 'AZ';     // azzeramento/chiusura fiscale Z giornaliera (config: azzeramentoDitronZip=Breve)

// Righe di vendita (VEND) da un documento — condivise tra scontrino e reso.
function righeVend(doc) {
  return doc.righe.map((r) => {
    const q = Number(r.quantita) || 1;
    const preUnit = r.importo / q;   // prezzo unitario NETTO così il totale combacia
    const rep = (r.ditron_rep !== null && r.ditron_rep !== undefined) ? r.ditron_rep : ditronRep(r.aliquota, r.natura);
    return `VEND REP=${rep},QTY=${q},PRE=${preUnit.toFixed(2)},DES='${pulisciDes(r.descrizione)}'`;
  });
}
// Costruisce la sequenza di comandi ECR Ditron per lo scontrino o il reso.
function costruisciDitron(doc) {
  if (doc.metodo_pagamento === 'autoconsumo') return { error: 'Auto-consumo: nessun documento fiscale' };
  if (doc.metodo_pagamento === 'reso') {
    // Documento commerciale di RESO merce (rimborso, contanti): apertura reso + righe + chiusura.
    return { lines: [CMD_RESO_APRI, ...righeVend(doc), 'CHIUS T=1'], reso: true };
  }
  const carta = doc.metodo_pagamento === 'carta' || doc.metodo_pagamento === 'carta_backup';
  return { lines: [...righeVend(doc), `CHIUS T=${carta ? 2 : 1}`] };   // T=1 contanti, T=2 carta
}

// Chiusura fiscale Z / azzeramento giornaliero sull'RT.
export async function chiusuraZ() {
  const c = config();
  if (c.modo === 'simulatore') return { ok: true, simulato: true, messaggio: 'Chiusura Z simulata (nessun azzeramento reale eseguito).' };
  if (c.modo !== 'ditron' && c.modo !== 'ethernet') return { ok: false, error: 'La chiusura Z è disponibile solo in modalità Ditron.' };
  try {
    const r = await inviaDitron(c, [CMD_CHIUSURA_Z]);
    return { ok: true, comando: CMD_CHIUSURA_Z, risposta: (r && r.risposta) ? String(r.risposta).trim() : '' };
  } catch (e) { return { ok: false, error: e.message }; }
}

export async function test(over = {}) {
  const c = { ...config(), ...over };
  if (c.modo === 'simulatore') return { ok: true, modo: 'simulatore' };
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 2500 });
    sock.on('connect', () => { sock.end(); resolve({ ok: true, modo: c.modo, host: c.host, port: c.port }); });
    sock.on('timeout', () => { sock.destroy(); resolve({ ok: false, error: 'Timeout verso RT ' + c.host + ':' + c.port }); });
    sock.on('error', (e) => resolve({ ok: false, error: e.message }));
  });
}

// --- Transport RT DITRON (comandi ECR VEND/CHIUS via TCP) ---------------------
//  Comandi confermati (log reali + doc pubblica WinEcrCom, vedi docs/INTEGRAZIONE-HARDWARE.md):
//    VEND REP=<n>,QTY=<n>,PRE=<prezzo>,DES='<descr>'   → riga di vendita
//    CHIUS T=1 (contanti) | T=2 (carta)                → chiusura scontrino
//  I comandi testuali sono l'API del driver CoEcrCom/WinEcrCom; sul filo verso la Ditron
//  può servire un framing/bridge (CoEcrCom.ocx o Com2IPDes.exe). L'invio TCP grezzo qui
//  va verificato in collaudo: se la Ditron su :9100 non accetta il testo puro, si
//  interpone il bridge. La sequenza è comunque quella corretta (esposta in documento.ecr).
function inviaDitron(c, lines) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 5000 });
    let risposta = '';
    sock.setEncoding('latin1');
    sock.once('connect', () => {
      // un comando alla volta, terminato da CR (come richiede il protocollo ECR)
      sock.write(lines.join('\r') + '\r');
      setTimeout(() => { sock.end(); resolve({ risposta }); }, 1200);
    });
    sock.on('data', (d) => { risposta += d; });
    sock.once('timeout', () => { sock.destroy(); reject(new Error('Timeout RT Ditron ' + c.host + ':' + c.port)); });
    sock.once('error', reject);
  });
}

// --- Transport RT via RCH/VNE (XML) ------------------------------------------
function inviaRCH(c, doc) {
  return new Promise((resolve, reject) => {
    const righe = doc.righe.map((r) => `<row description="${xmlesc(r.descrizione)}" qty="${r.quantita}" amount="${(r.prezzo).toFixed(2)}" vat="${r.aliquota}"/>`).join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?><Service><printerCommand><printFiscalReceipt>${righe}<payment amount="${doc.totale.toFixed(2)}" type="${doc.pagamento_label}"/></printFiscalReceipt></printerCommand></Service>`;
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 4000 });
    sock.once('connect', () => { sock.write(xml + '\r\n'); setTimeout(() => { sock.end(); resolve(); }, 800); });
    sock.once('timeout', () => { sock.destroy(); reject(new Error('timeout RT/RCH')); });
    sock.once('error', reject);
  });
}
const xmlesc = (s) => String(s || '').replace(/[<>&"]/g, (m) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[m]));
