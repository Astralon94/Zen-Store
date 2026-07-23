// =============================================================================
//  Integrazione CashLogy (cassa automatica Azkoyen)
// -----------------------------------------------------------------------------
//  Architettura: la cassa (browser) parla con questo servizio via API; il
//  servizio dialoga con il CashLogy Connector (middleware Azkoyen sul PC
//  collegato alla macchina) tramite socket TCP.
//
//    Cassa (web)  →  Zen-Store API  →  [TCP]  →  CashLogy Connector  →  hardware
//
//  Due modalità (impostazioni azienda):
//   - 'simulatore' : nessun hardware; l'incasso è simulato (per demo/test).
//   - 'connector'  : socket TCP verso il Connector reale (host:porta).
//
//  Il protocollo del Connector (formato #LETTERA#campi#, importi in centesimi) è
//  ricostruito dai dati reali del server (CashLogy2.dll + filelog8admission.txt) ed è
//  documentato nel transport in fondo al file. NB: il resto lo eroga la macchina
//  automaticamente durante l'admission — NON si invia una seconda erogazione.
// =============================================================================
import net from 'node:net';
import { spawn } from 'node:child_process';
import { db } from './db.js';

const EUR = (c) => (c / 100);          // centesimi → euro
const CENT = (e) => Math.round(e * 100);
const sessions = new Map();            // id -> sessione di pagamento
let seq = 1;
let connectorLanciato = false;
const TIMEOUT_INCASSO_MS = 180000;     // 3 min: oltre, l'incasso viene annullato (evita blocchi)

// Chiude e rimuove una sessione (annullando l'incasso sulla macchina se ancora in corso).
function chiudiSessione(s, statoFinale, motivo) {
  if (!s) return;
  if (s._timer) { clearTimeout(s._timer); s._timer = null; }
  if (s.modo === 'connector' && s._sock && !s._sock.destroyed) {
    try { if (s.stato === 'attesa') s._sock.write(CMD_CANCEL + '\r\n'); s._sock.end(); } catch {}
  }
  if (statoFinale) s.stato = statoFinale;
  if (motivo) s.errore = motivo;
  setTimeout(() => sessions.delete(s.id), 15000);
}

export function config() {
  const s = db.prepare('SELECT * FROM impostazioni WHERE id=1').get() || {};
  return {
    attivo: !!s.cashlogy_attivo,
    modo: s.cashlogy_modo || 'simulatore',
    host: s.cashlogy_host || '127.0.0.1',                                 // default 127.0.0.1
    port: Number(s.cashlogy_port) || 8092,                                // default 8092
    connectorPath: s.cashlogy_connector_path || 'C:\\cashlogy\\cashlogyConnector\\cashlogyConnector.exe',
    autostart: s.cashlogy_autostart === undefined ? true : !!s.cashlogy_autostart,
  };
}

// Lancia cashlogyConnector.exe che "accende" la macchina (evento "--- Connector Start ---").
function avviaConnector(c) {
  if (connectorLanciato || !c.autostart || process.platform !== 'win32' || !c.connectorPath) return;
  try {
    const p = spawn(c.connectorPath, [], { detached: true, stdio: 'ignore', windowsHide: true });
    p.unref(); connectorLanciato = true;
  } catch (e) { /* il connector potrebbe essere già avviato */ }
}

const pub = (s) => ({ sessione: s.id, importo: s.importo, versato: s.versato, resto: s.resto, stato: s.stato, modo: s.modo, errore: s.errore || null });

// --- Avvio pagamento ---------------------------------------------------------
export async function avviaPagamento(importo) {
  const c = config();
  const imp = Math.round((Number(importo) || 0) * 100) / 100;
  if (imp <= 0) return { stato: 'errore', errore: 'Importo non valido' };
  const id = 'cl' + (seq++);
  const s = { id, importo: imp, versato: 0, resto: 0, stato: 'attesa', modo: c.modo, creata: Date.now() };
  sessions.set(id, s);
  // Timeout di sicurezza: se l'incasso non si completa (o il cassiere abbandona), si annulla.
  s._timer = setTimeout(() => { if (s.stato === 'attesa') chiudiSessione(s, 'errore', 'Timeout incasso — operazione annullata'); }, TIMEOUT_INCASSO_MS);
  if (c.modo === 'connector') {
    try { await connectorAvvia(s, c); } catch (e) { connectorLanciato = false; chiudiSessione(s, 'errore', 'Connector non raggiungibile: ' + e.message); }
  }
  return pub(s);
}

export function stato(id) {
  const s = sessions.get(id);
  return s ? pub(s) : { stato: 'sconosciuto' };
}

// Simulazione inserimento contante (solo modalità simulatore)
export function simulaVersamento(id, importo) {
  const s = sessions.get(id);
  if (!s || s.modo !== 'simulatore') return { error: 'Sessione non valida' };
  if (s.stato !== 'attesa') return pub(s);
  s.versato = Math.round((s.versato + Number(importo)) * 100) / 100;
  if (s.versato >= s.importo) { s.stato = 'incassato'; s.resto = Math.round((s.versato - s.importo) * 100) / 100; }
  return pub(s);
}

// Conferma: chiude la sessione. Nel connector reale il resto è GIÀ stato erogato dalla
// macchina durante l'admission (risposta #WR:LEVEL#): qui NON si eroga di nuovo.
export async function conferma(id) {
  const s = sessions.get(id);
  if (!s) return { error: 'Sessione non valida' };
  if (s._timer) { clearTimeout(s._timer); s._timer = null; }
  if (s.modo === 'connector' && s._sock && !s._sock.destroyed) { try { s._sock.end(); } catch {} }
  s.stato = 'completato';
  const out = pub(s);
  setTimeout(() => sessions.delete(id), 30000);
  return out;
}

// Annulla: restituisce il contante inserito
export async function annulla(id) {
  const s = sessions.get(id);
  if (!s) return { ok: true };
  chiudiSessione(s, 'annullato');
  return pub(s);
}

// Erogazione diretta (reso / rimborso)
export async function eroga(importo) {
  const c = config();
  if (c.modo === 'simulatore') return { ok: true, erogato: Number(importo), simulato: true };
  try { await connectorEroga(c, CENT(importo)); return { ok: true, erogato: Number(importo) }; }
  catch (e) { return { ok: false, error: e.message }; }
}

// Test connessione al Connector.
// `over` permette di provare i valori NON ancora salvati (dal form Impostazioni).
export async function test(over = {}) {
  const c = { ...config(), ...over };
  if (c.modo === 'simulatore') return { ok: true, modo: 'simulatore' };
  avviaConnector(c); // lancia il connector se non è già attivo (win32)
  await new Promise((r) => setTimeout(r, 400));
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 2500 });
    let buf = ''; let done = false;
    const fin = (r) => { if (!done) { done = true; try { sock.end(); } catch {} resolve(r); } };
    sock.on('connect', () => { sock.write(CMD_INIT + '\r\n'); });   // #I# = accende/inizializza la macchina
    sock.on('data', (d) => { buf += d; });
    sock.on('timeout', () => { sock.destroy(); fin({ ok: false, error: 'Timeout di connessione a ' + c.host + ':' + c.port }); });
    sock.on('error', (e) => fin({ ok: false, error: e.message }));
    // dà tempo alla macchina di accendersi e di rispondere all'init
    setTimeout(() => {
      const er = buf.match(/ER:(BUSY|BAD_DATA|CLAIM|GENERIC|ILLEGAL)/i);
      if (er) fin({ ok: false, error: 'Connesso ma la macchina ha risposto ' + er[0] });
      else fin({ ok: true, modo: 'connector', host: c.host, port: c.port, init: true });
    }, 1500);
  });
}

// --- Transport TCP verso il CashLogy Connector (Azkoyen) ---------------------
//  Protocollo REALE ricostruito da CashLogy2.dll + log del server
//  (log/filelog8admission.txt). Formato messaggi: #LETTERA#campi#… (importi in CENTESIMI).
//  COMANDI (verso il connector):
//    #I#                                         Initialize — ACCENDE/inizializza la macchina
//    #C#00001#1#<cent>#0#0#0#0#0#1#0#0#          StartAdmission — incassa <cent> (la macchina
//                                                dà il resto DA SOLA e lo riporta in risposta)
//    #P#<cent>#1#1#0#                            GiveCoins — erogazione MANUALE (reso/rimborso)
//    #S#1#                                       CheckState   ·   #K#1#  Cancel
//  RISPOSTE (dal connector):
//    #WR:LEVEL#<versato>#<resto>#0#0#            incasso completato (resto GIÀ EROGATO)
//    #WR:CANCEL#…                                annullato alla macchina
//    ER:BUSY | ER:BAD_DATA | ER:CLAIM | ER:GENERIC | ER:ILLEGAL
//  NB IMPORTANTE: il resto lo eroga la macchina durante l'admission (conferma dai log:
//  2960 admission, 2792 #WR:LEVEL, solo 128 #P# isolati = erogazioni manuali). Quindi NON
//  si invia GiveCoins per il resto (raddoppierebbe l'erogazione). #P# solo per resi.
//  Da verificare in collaudo: il terminatore sul filo (qui \r\n) — se il connector non
//  risponde, si prova senza terminatore o con \r soltanto.
const CMD_INIT = '#I#';
const cmdAdmission = (cent) => `#C#00001#1#${cent}#0#0#0#0#0#1#0#0#`;
const cmdGiveCoins = (cent) => `#P#${cent}#1#1#0#`;
const CMD_CANCEL = '#K#1#';
function apriSocket(c) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: c.host, port: c.port, timeout: 4000 });
    sock.setEncoding('utf8');
    sock.once('connect', () => resolve(sock));
    sock.once('timeout', () => { sock.destroy(); connectorLanciato = false; reject(new Error('timeout di connessione')); });
    sock.once('error', (e) => { connectorLanciato = false; reject(e); });
  });
}
// Invia un comando e attende la risposta del Connector (#WR:…# / ER:…) o un timeout.
function inviaEAttendi(sock, riga, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false; let buf = '';
    const fin = (r) => { if (!done) { done = true; sock.removeListener('data', onData); resolve(r); } };
    const onData = (d) => { buf += d; if (/#WR:\w+#|ER:\w+/i.test(buf)) fin(buf.trim()); };
    sock.on('data', onData);
    sock.write(riga + '\r\n');
    setTimeout(() => fin(buf.trim() || null), timeoutMs);
  });
}
async function connectorAvvia(s, c) {
  avviaConnector(c);                          // lancia il connector se serve (win32)
  const sock = await apriSocket(c);           // Open Connection ->
  s._sock = sock;
  let buf = '';
  sock.on('data', (d) => {
    buf += d;
    if (s.stato !== 'attesa') return;
    const er = buf.match(/ER:(BUSY|BAD_DATA|CLAIM|GENERIC|ILLEGAL)/i);
    if (er) { chiudiSessione(s, 'errore', 'CashLogy ' + er[0]); return; }
    if (/#WR:CANCEL#/i.test(buf)) { chiudiSessione(s, 'annullato', 'Operazione annullata alla macchina'); return; }
    // incasso completato: #WR:LEVEL#<versato>#<resto>#…  (il resto è GIÀ stato erogato)
    const lv = buf.match(/#WR:LEVEL#(\d+)#(\d+)#/i);
    if (lv) {
      s.versato = EUR(Number(lv[1]));
      s.resto = EUR(Number(lv[2]));
      s.stato = 'incassato';
      if (s._timer) { clearTimeout(s._timer); s._timer = null; }
    }
  });
  sock.on('close', () => { if (s.stato === 'attesa') { s.stato = 'errore'; s.errore = 'Connessione chiusa'; } });
  sock.write(CMD_INIT + '\r\n');                          // accende/inizializza la macchina
  sock.write(cmdAdmission(CENT(s.importo)) + '\r\n');      // StartAdmission (importo in centesimi)
}
// Erogazione MANUALE di contante (reso / rimborso). Apre una connessione dedicata,
// inizializza e invia GiveCoins (#P#). Usato SOLO per i resi, mai per il resto di un incasso.
async function connectorEroga(c, cents) {
  const sk = await apriSocket(c);
  try {
    sk.write(CMD_INIT + '\r\n');
    const risp = await inviaEAttendi(sk, cmdGiveCoins(cents));
    if (risp && /ER:\w+/i.test(risp)) throw new Error(risp.match(/ER:\w+/i)[0]);
    return risp;
  } finally { try { sk.end(); } catch {} }
}
