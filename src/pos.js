// =============================================================================
//  Integrazione POS Nexi/Ingenico (pagamento con carta)
// -----------------------------------------------------------------------------
//  Config del POS (da pos/config.ini + pos/MobilePosAdapter.log):
//    - Terminale REALE: PAX D200 (DEVICE_TYPE_PAX_D200), terminalId 12080001
//    - Bridge: Nexi/Numia MobilePosAdapter (MPos.ConnectionLayer), .NET service
//      con "CommandServer" TCP su 127.0.0.1:10000 (app ↔ adapter)
//    - Adapter ↔ terminale: WiFi 192.168.1.62/.67 : 8080 (o Bluetooth), timeout 15s
//
//    Cassa (web) → Zen-Store API → [TCP 127.0.0.1:10000] → MobilePosAdapter → PAX D200
//
//  Protocollo REALE osservato nel log dell'adapter (pagamento):
//    richiesta:  terminalId=12080001, amount=<centesimi>, cashbackAmount=0,
//                idTrx=<progressivo>, payTechFilter=FC80
//    esito:      paymentResult=00000001 + approvalCode → RESULT_TRANSACTION_PERFORMED
//                paymentResult=00000000 (approvalCode vuoto) → RESULT_ABORTED_BY_USER
//  NB: il *framing sul filo* verso il CommandServer:10000 è il Connection Layer
//  proprietario Nexi/Numia (l'adapter lo interpreta): non è un template statico.
//  Per l'integrazione reale si riusa il MobilePosAdapter (come il connector CashLogy)
//  e si allinea il framing con lo SDK Nexi o una cattura su :10000.
//
//  IMPORTANTE — PC SERVER in produzione (vedi docs/INTEGRAZIONE-HARDWARE.md):
//  terminale INGENICO (TerminalID 02554628) via MobilePosAdapter + TPos.Ingenico.dll,
//  con scambio A FILE nella cartella C:\pos (POS_Config.xml: LegacyXmlEnabled=SI):
//    1. il gestionale scrive  C:\pos\in.xml   (RequestCommand=RequestPayment,
//       RequestAmount=<centesimi>, RequestCode) — anche cmd.txt/stato.txt/server_ready.txt
//    2. l'adapter esegue la transazione col terminale (TCP 192.168.1.94:8080)
//    3. il gestionale legge  C:\pos\out.xml  (PayResponse: Success, Amount, AuthCode,
//       PAN, DateTime, TransactionType, Receipt, ReceiptPrinted, errorMsg...)
//  Path nativamente reimplementabile (scrivi in.xml, attendi out.xml) → modalità
//  'filedrop' consigliata. Nomi ROOT esatti: da confermare con un in.xml/out.xml reali.
//
//  Modalità: 'simulatore' (senza hardware) | 'filedrop' (scambio file C:\pos, INGENICO —
//  raccomandata sul server) | 'adapter' (TCP diretto al CommandServer del MobilePosAdapter).
// =============================================================================
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';

const sessions = new Map();
let seq = 1;

export function config() {
  const s = db.prepare('SELECT * FROM impostazioni WHERE id=1').get() || {};
  return {
    attivo: !!s.pos_attivo,
    modo: s.pos_modo || 'simulatore',
    host: s.pos_host || '127.0.0.1',           // adapter CommandServer
    port: Number(s.pos_port) || 10000,
    terminalIp: s.pos_terminal_ip || '192.168.1.94',
    terminalPort: Number(s.pos_terminal_port) || 8080,
    timeout: Number(s.pos_timeout) || 15,
    // Scambio file (modalità 'filedrop'): cartella e nomi base (senza estensione .xml).
    cartella: s.pos_path || 'C:\\pos',
    fileIn: s.pos_file_in || 'in',
    fileOut: s.pos_file_out || 'out',
  };
}

const pub = (s) => ({ sessione: s.id, importo: s.importo, stato: s.stato, esito: s.esito || null, auth: s.auth || null, errore: s.errore || null, modo: s.modo });

function chiudiSessione(s, stato, motivo) {
  if (!s) return;
  if (s._timer) { clearTimeout(s._timer); s._timer = null; }
  if (s._poll) { clearInterval(s._poll); s._poll = null; }
  if (s.modo === 'filedrop' && s._files) { for (const f of [s._files.inPath, s._files.outPath]) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {} } }
  if (s.modo === 'adapter' && s._sock && !s._sock.destroyed) { try { s._sock.end(); } catch {} }
  if (stato) s.stato = stato; if (motivo) s.errore = motivo;
  setTimeout(() => sessions.delete(s.id), 15000);
}

// Avvia un pagamento con carta.
export async function avviaPagamento(importo) {
  const c = config();
  const imp = Math.round((Number(importo) || 0) * 100) / 100;
  if (imp <= 0) return { stato: 'errore', errore: 'Importo non valido' };
  const id = 'pos' + (seq++);
  const s = { id, importo: imp, stato: 'attesa', modo: c.modo, creata: Date.now() };
  sessions.set(id, s);
  s._timer = setTimeout(() => { if (s.stato === 'attesa') chiudiSessione(s, 'errore', 'Timeout POS — transazione annullata'); }, (c.timeout + 45) * 1000);
  if (c.modo === 'adapter') {
    try { await adapterAvvia(s, c); } catch (e) { chiudiSessione(s, 'errore', 'Adapter non raggiungibile: ' + e.message); }
  } else if (c.modo === 'filedrop') {
    try { filedropAvvia(s, c); } catch (e) { chiudiSessione(s, 'errore', 'Scambio file POS fallito: ' + e.message); }
  }
  return pub(s);
}

export function stato(id) { const s = sessions.get(id); return s ? pub(s) : { stato: 'sconosciuto' }; }

// Simula l'esito (solo simulatore): 'approvato' | 'rifiutato'
export function simulaEsito(id, esito) {
  const s = sessions.get(id);
  if (!s || s.modo !== 'simulatore') return { error: 'Sessione non valida' };
  if (s._timer) { clearTimeout(s._timer); s._timer = null; }
  s.stato = esito === 'rifiutato' ? 'rifiutato' : 'approvato';
  s.esito = s.stato;
  setTimeout(() => sessions.delete(id), 15000);
  return pub(s);
}

export async function annulla(id) { const s = sessions.get(id); if (!s) return { ok: true }; chiudiSessione(s, 'annullato'); return pub(s); }

export async function test(over = {}) {
  const c = { ...config(), ...over };
  if (c.modo === 'simulatore') return { ok: true, modo: 'simulatore' };
  if (c.modo === 'filedrop') {
    // Verifica che la cartella di scambio esista e sia scrivibile.
    try {
      if (!fs.existsSync(c.cartella)) return { ok: false, error: 'Cartella non trovata: ' + c.cartella };
      const probe = path.join(c.cartella, '.zenstore_test');
      fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe);
      const ready = fs.existsSync(path.join(c.cartella, 'server_ready.txt'));
      return { ok: true, modo: 'filedrop', cartella: c.cartella, ready };
    } catch (e) { return { ok: false, error: 'Cartella non scrivibile (' + c.cartella + '): ' + e.message }; }
  }
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 2500 });
    sock.on('connect', () => { sock.end(); resolve({ ok: true, modo: 'adapter', host: c.host, port: c.port }); });
    sock.on('timeout', () => { sock.destroy(); resolve({ ok: false, error: 'Timeout verso adapter ' + c.host + ':' + c.port }); });
    sock.on('error', (e) => resolve({ ok: false, error: e.message }));
  });
}

// --- Transport verso MobilePosAdapter (CommandServer TCP) --------------------
//  Protocollo a righe (da confermare col Command Server del MobilePosAdapter):
//    PAYMENT <centesimi>     avvia una transazione con carta
//    ABORT                   annulla la transazione in corso
//  Eventi/esiti attesi:
//    APPROVED [<auth>]       transazione approvata
//    DECLINED / ER:<msg>     transazione rifiutata/errore
function adapterAvvia(s, c) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 4000 });
    sock.setEncoding('utf8');
    s._sock = sock;
    let buf = '';
    sock.once('connect', () => { sock.write(`PAYMENT ${Math.round(s.importo * 100)}\r\n`); resolve(); });
    sock.once('timeout', () => { sock.destroy(); reject(new Error('timeout')); });
    sock.once('error', reject);
    sock.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim().toUpperCase(); buf = buf.slice(i + 1); if (!line) continue;
        if (line.startsWith('APPROVED') || line.includes('APPROVED')) { s.stato = 'approvato'; s.esito = 'approvato'; if (s._timer) clearTimeout(s._timer); }
        else if (line.startsWith('DECLINED') || line.startsWith('ER:') || line.includes('DECLINED')) { s.stato = 'rifiutato'; s.esito = 'rifiutato'; s.errore = line; if (s._timer) clearTimeout(s._timer); }
      }
    });
    sock.on('close', () => { if (s.stato === 'attesa') chiudiSessione(s, 'errore', 'Connessione adapter chiusa'); });
  });
}

// --- Transport SCAMBIO FILE (INGENICO via C:\pos) -----------------------------
//  Schema ricostruito da TPos.dll/TPos.Ingenico.dll + SDK RTS DoremiPos
//  (vedi docs/INTEGRAZIONE-HARDWARE.md):
//    1. scrive  <cartella>\<fileIn>.xml   (scrittura atomica: .tmp poi rename)
//    2. attende <cartella>\<fileOut>.xml  (l'adapter Ingenico lo crea a fine transazione)
//    3. legge l'esito: Success/ESITO_TRANSAZ=00 → approvato; AuthCode; errorMsg
//  I nomi ROOT/tag esatti dell'XML vanno riconfermati con un out.xml reale (basso rischio).
function costruisciInXml(s) {
  const cent = Math.round(s.importo * 100);
  return `<?xml version="1.0" encoding="utf-8"?>\n`
    + `<Request>\n`
    + `  <RequestCommand>RequestPayment</RequestCommand>\n`
    + `  <RequestAmount>${cent}</RequestAmount>\n`
    + `  <RequestCode>${s.id}</RequestCode>\n`
    + `</Request>\n`;
}
// Interpreta l'out.xml (XML TPos oppure formato testo DoremiPos ESITO_TRANSAZ=..).
function interpretaEsito(txt) {
  const g = (re) => { const m = txt.match(re); return m ? String(m[1]).trim() : ''; };
  const successTag = /<Success>\s*(true|1|ok|si)\s*<\/Success>/i.test(txt);
  const esitoTx = g(/ESITO_TRANSAZ\s*[=>:]\s*0*([0-9]+)/i);          // '00' → '0'
  const esitoCmd = /ESITO_COMANDO\s*[=>:]\s*(ok|si)/i.test(txt);
  const auth = g(/<AuthCode>([^<]*)<\/AuthCode>/i) || g(/Codice\s*Giallo\D*([0-9]+)/i);
  const err = g(/<errorMsg>([^<]*)<\/errorMsg>/i) || g(/ERROR_DESCRIZ\s*[=>:]\s*([^\r\n<]+)/i);
  const approvato = successTag || esitoTx === '0' || (esitoCmd && !err) || (!!auth && !err);
  return { approvato, auth, err };
}
function filedropAvvia(s, c) {
  const inPath = path.join(c.cartella, c.fileIn + '.xml');
  const outPath = path.join(c.cartella, c.fileOut + '.xml');
  s._files = { inPath, outPath };
  // pulizia di un eventuale out.xml stantio prima di iniziare
  try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
  // scrittura atomica: scrive .tmp e rinomina (in.xml.tmp -> in.xml)
  const tmp = inPath + '.tmp';
  fs.writeFileSync(tmp, costruisciInXml(s), 'utf8');
  fs.renameSync(tmp, inPath);
  // polling dell'esito
  s._poll = setInterval(() => {
    if (s.stato !== 'attesa') { clearInterval(s._poll); s._poll = null; return; }
    let txt;
    try { if (!fs.existsSync(outPath)) return; txt = fs.readFileSync(outPath, 'utf8'); }
    catch { return; } // file in scrittura: riprova al prossimo giro
    if (!txt || !txt.trim()) return;
    clearInterval(s._poll); s._poll = null;
    if (s._timer) { clearTimeout(s._timer); s._timer = null; }
    const r = interpretaEsito(txt);
    s.stato = r.approvato ? 'approvato' : 'rifiutato';
    s.esito = s.stato; s.auth = r.auth || null;
    if (!r.approvato) s.errore = r.err || 'Transazione non approvata';
    // consuma i file di scambio
    for (const f of [outPath, inPath]) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {} }
  }, 500);
}
