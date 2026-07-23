// =============================================================================
//  Comande da cucina/bar — stampa dei ticket di preparazione su stampanti ESC/POS
// -----------------------------------------------------------------------------
//  Ogni reparto può essere associato a una "stazione" (comande_stampanti): quando
//  si invia la comanda, le righe vengono raggruppate per stazione e stampate su
//  ciascuna stampante (Epson TM-T70 di rete, ESC/POS su TCP:9100).
//  Stazione senza host = simulatore (ritorna il testo, non invia nulla).
// =============================================================================
import net from 'node:net';
import { db } from './db.js';

const ESC = '\x1b', GS = '\x1d';

// Costruisce il ticket ESC/POS della comanda per una stazione.
function costruisciTicket(titolo, sottotitolo, righe) {
  let t = ESC + '@';                       // init
  t += ESC + 'a' + '\x01';                 // allinea al centro
  t += ESC + '!' + '\x30' + titolo + '\n'; // titolo doppia altezza/larghezza
  t += ESC + '!' + '\x00';
  t += sottotitolo + '\n';
  t += ESC + 'a' + '\x00';                 // allinea a sinistra
  t += '--------------------------------\n';
  t += ESC + '!' + '\x10';                 // testo doppia altezza per le righe
  for (const r of righe) {
    const q = Number(r.quantita) || 1;
    t += (q > 1 ? q + ' x ' : '') + String(r.descrizione || '').toUpperCase() + '\n';
  }
  t += ESC + '!' + '\x00';
  t += '--------------------------------\n\n\n';
  t += GS + 'V' + '\x00';                   // taglio carta
  return t;
}

function inviaTcp(host, port, data) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port: port || 9100, timeout: 4000 });
    sock.once('connect', () => { sock.write(data, 'latin1'); setTimeout(() => { try { sock.end(); } catch {} resolve(); }, 400); });
    sock.once('timeout', () => { sock.destroy(); reject(new Error('timeout ' + host + ':' + port)); });
    sock.once('error', reject);
  });
}

export function stampanti() { return db.prepare('SELECT * FROM comande_stampanti ORDER BY id').all(); }

// Invia le comande: raggruppa le righe per stazione (reparto→stampante) e stampa.
export async function inviaComande({ tavolo, operatore, righe, ora }) {
  const repToStation = {};
  for (const r of db.prepare('SELECT id, comanda_stampante_id FROM reparti').all()) repToStation[r.id] = r.comanda_stampante_id;
  const stazioni = db.prepare('SELECT * FROM comande_stampanti WHERE attiva=1').all();
  const perStazione = {};
  for (const r of (righe || [])) {
    const sid = repToStation[r.reparto_id];
    if (!sid) continue;                     // reparto senza comanda → ignorato
    (perStazione[sid] = perStazione[sid] || []).push(r);
  }
  const risultati = [];
  for (const st of stazioni) {
    const rr = perStazione[st.id];
    if (!rr || !rr.length) continue;
    const titolo = tavolo != null && tavolo !== '' ? 'TAVOLO ' + tavolo : 'COMANDA';
    const sub = st.nome + (ora ? ' · ' + ora : '') + (operatore ? ' · ' + operatore : '');
    const ticket = costruisciTicket(titolo, sub, rr);
    if (!st.host) { risultati.push({ stazione: st.nome, ok: true, simulato: true, righe: rr.length, testo: ticket.replace(/[\x00-\x1f]/g, '') }); continue; }
    try { await inviaTcp(st.host, st.port, ticket); risultati.push({ stazione: st.nome, ok: true, righe: rr.length }); }
    catch (e) { risultati.push({ stazione: st.nome, ok: false, errore: e.message, righe: rr.length }); }
  }
  if (!risultati.length) return { ok: false, error: 'Nessun reparto delle righe è associato a una stazione comanda' };
  return { ok: risultati.every((r) => r.ok), stazioni: risultati };
}
