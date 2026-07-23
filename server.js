// Server HTTP minimale — zero dipendenze (solo core Node).
// Serve la SPA statica in /public ed espone una REST API in /api con autenticazione
// e guardie sui permessi (definiti in src/permissions.js — unica fonte di verità).
import { createServer } from 'node:http';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, tx, backupDatabase, listBackups, BACKUP_DIR } from './src/db.js';
import { hashPassword, verifyPassword, createSession, getSession, destroySession, destroySessionsOfUser } from './src/auth.js';
import { PERMISSIONS, NAV, AREE, RUOLI, hasPermission, hasAny, areeFor, assegnabili } from './src/permissions.js';
import * as cashlogy from './src/cashlogy.js';
import * as pos from './src/pos.js';
import * as fiscale from './src/fiscale.js';
import * as comande from './src/comande.js';
import * as updater from './src/updater.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dirname, 'public');
const PORT = process.env.PORT || 4321;
// Codice di uscita che chiede al launcher di riavviare (per applicare un aggiornamento).
const EXIT_RESTART = 42;
// Cache dell'ultimo controllo aggiornamenti (per il banner in UI, senza richiamare la rete ogni volta).
let ultimoCheck = { corrente: updater.currentVersion(__dirname), disponibile: false, controllato_il: null };

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const json = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
});
const nowISO = () => new Date().toISOString();
const todayStr = () => new Date().toISOString().slice(0, 10);

// Backup automatico periodico del database (intervallo/ritenzione da impostazioni).
let backupTimer = null;
function programmaBackup() {
  if (backupTimer) { clearInterval(backupTimer); backupTimer = null; }
  const imp = db.prepare('SELECT backup_attivo, backup_ogni_min, backup_tieni FROM impostazioni WHERE id=1').get() || {};
  if (!imp.backup_attivo) return;
  const min = Math.max(5, Number(imp.backup_ogni_min) || 60);
  const keep = Number(imp.backup_tieni) || 30;
  backupTimer = setInterval(() => { try { backupDatabase(keep); } catch {} }, min * 60000);
  if (backupTimer.unref) backupTimer.unref();
}

// Controllo automatico degli aggiornamenti (all'avvio e ogni 12 ore) se configurato.
let updateTimer = null;
async function controllaAggiornamenti() {
  const imp = db.prepare('SELECT aggiornamento_url, aggiornamento_auto FROM impostazioni WHERE id=1').get() || {};
  if (!imp.aggiornamento_auto || !imp.aggiornamento_url) return;
  try {
    const r = await updater.checkUpdate(imp.aggiornamento_url, __dirname);
    ultimoCheck = { ...r, controllato_il: nowISO() };
    if (r.disponibile) console.log(`[update] disponibile la versione ${r.ultima} (attuale ${r.corrente})`);
  } catch (e) { /* rete non disponibile: riprova al prossimo giro */ }
}
function programmaAggiornamenti() {
  if (updateTimer) { clearInterval(updateTimer); updateTimer = null; }
  const imp = db.prepare('SELECT aggiornamento_auto FROM impostazioni WHERE id=1').get() || {};
  if (!imp.aggiornamento_auto) return;
  controllaAggiornamenti();
  updateTimer = setInterval(controllaAggiornamenti, 12 * 60 * 60 * 1000);
  if (updateTimer.unref) updateTimer.unref();
}

// Attività della cassa: conti/tavoli aperti e vendite recentissime. Usata per non
// riavviare il server (installazione aggiornamenti) mentre qualcuno sta lavorando.
function attivitaCassa(minuti = 10) {
  const conti = db.prepare("SELECT COUNT(*) n FROM conti WHERE stato='aperto'").get().n;
  const ultima = db.prepare('SELECT MAX(creata_il) t FROM vendite').get().t;
  let minutiFa = null;
  if (ultima) {
    const ms = Date.now() - new Date(ultima).getTime();
    if (Number.isFinite(ms) && ms >= 0) minutiFa = Math.floor(ms / 60000);
  }
  return { conti_aperti: conti, ultima_vendita_minuti: minutiFa, attiva: conti > 0 || (minutiFa != null && minutiFa < minuti) };
}

// Categoria di pagamento per il conteggio cassa (il reso è un rimborso in contanti).
const categoriaPagamento = (m) => (m === 'contanti' || m === 'contanti2' || m === 'reso' ? 'contanti' : (m === 'carta' || m === 'carta_backup' ? 'carta' : 'altro'));
// Reparto Ditron: '' / null → null (mappatura automatica); altrimenti intero (0 è valido).
const repDitron = (v) => { if (v === '' || v === null || v === undefined) return null; const n = Number(v); return Number.isInteger(n) ? n : null; };
// Prezzo effettivo corrente di un articolo per un listino: override di listini_prezzi
// se il listino esiste e non è il predefinito, altrimenti il prezzo base dell'articolo.
// null se l'articolo non esiste. Rispecchia prezzoDi()/caricaListino() della cassa.
function prezzoCorrente(articoloId, listinoId) {
  const a = db.prepare('SELECT prezzo FROM articoli WHERE id=?').get(articoloId);
  if (!a) return null;
  if (listinoId) {
    const l = db.prepare('SELECT predefinito FROM listini WHERE id=?').get(listinoId);
    if (l && !l.predefinito) {
      const o = db.prepare('SELECT prezzo FROM listini_prezzi WHERE listino_id=? AND articolo_id=?').get(listinoId, articoloId);
      if (o) return o.prezzo;
    }
  }
  return a.prezzo;
}

// Filtro "vendite reali" per i ricavi: esclude auto-consumo e vendite stornate (il reso resta, come negativo).
const RICAVI = "metodo_pagamento <> 'autoconsumo' AND annullata = 0";
const RICAVI_V = "v.metodo_pagamento <> 'autoconsumo' AND v.annullata = 0";

// Calcola il riepilogo di cassa di una giornata (usato da riepilogo e chiusura).
// operatore opzionale → chiusura/riepilogo per singolo operatore (cambio turno).
function calcolaRiepilogo(date, operatore) {
  const opV = operatore ? ' AND operatore = ?' : '';
  const opVJoin = operatore ? ' AND v.operatore = ?' : '';
  const pOp = operatore ? [operatore] : [];
  const vend = db.prepare(`SELECT metodo_pagamento, totale FROM vendite WHERE substr(creata_il,1,10)=? AND ${RICAVI}${opV}`).all(date, ...pOp);
  let tot_contanti = 0, tot_carta = 0, tot_altro = 0;
  for (const v of vend) {
    const c = categoriaPagamento(v.metodo_pagamento);
    if (c === 'contanti') tot_contanti += v.totale; else if (c === 'carta') tot_carta += v.totale; else tot_altro += v.totale;
  }
  const totale = tot_contanti + tot_carta + tot_altro;
  const mov = db.prepare(`SELECT categoria, COALESCE(SUM(importo),0) tot FROM movimenti_cassa WHERE substr(creata_il,1,10)=?${opV} GROUP BY categoria`).all(date, ...pOp);
  const byCat = (c) => mov.find((m) => m.categoria === c)?.tot || 0;
  const versamenti = byCat('versamento'), incassi = byCat('incasso');
  const prelievi = byCat('prelievo'), vincite = byCat('vincita'), spese = byCat('spesa');
  const perReparto = db.prepare(`
    SELECT COALESCE(r.nome,'—') reparto, COALESCE(r.colore,'#94a3b8') colore,
           SUM(vr.prezzo*vr.quantita - vr.sconto) totale
    FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN reparti r ON r.id=vr.reparto_id
    WHERE substr(v.creata_il,1,10)=? AND ${RICAVI_V}${opVJoin} GROUP BY r.id ORDER BY totale DESC`).all(date, ...pOp);
  return {
    data: date, operatore: operatore || null, num_scontrini: vend.length, totale,
    tot_contanti, tot_carta, tot_altro,
    versamenti, incassi, prelievi, vincite, spese,
    contante_atteso: tot_contanti + versamenti + incassi - prelievi - vincite - spese,
    per_reparto: perReparto,
  };
}

// Registra un movimento di magazzino applicando la variazione di giacenza.
function logMagazzino(articolo_id, tipo, quantita, causale, riferimento, operatore) {
  if (!articolo_id) return;
  const a = db.prepare('SELECT descrizione, giacenza FROM articoli WHERE id=?').get(articolo_id);
  if (!a) return;
  db.prepare('INSERT INTO magazzino_movimenti (creata_il, articolo_id, descrizione, tipo, quantita, giacenza_dopo, causale, riferimento, operatore) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(nowISO(), articolo_id, a.descrizione, tipo, quantita, a.giacenza, causale || null, riferimento || null, operatore || null);
}
const annoCorrente = () => new Date().getFullYear();

// Variazione giacenza in un magazzino: il 'vendita' usa articoli.giacenza, i secondari 'giacenze'.
function adjGiacenza(articolo_id, magazzino_id, delta) {
  const m = db.prepare('SELECT tipo FROM magazzini WHERE id=?').get(magazzino_id);
  if (!m) return;
  if (m.tipo === 'vendita') db.prepare('UPDATE articoli SET giacenza = giacenza + ? WHERE id=?').run(delta, articolo_id);
  else db.prepare(`INSERT INTO giacenze (articolo_id, magazzino_id, quantita) VALUES (?,?,?)
    ON CONFLICT(articolo_id, magazzino_id) DO UPDATE SET quantita = quantita + ?`).run(articolo_id, magazzino_id, delta, delta);
}

// Serializza un utente per il client (mai la password).
function utentePubblico(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, nome: u.nome, ruolo: u.ruolo,
    permessi: JSON.parse(u.permessi || '[]'), attivo: !!u.attivo,
    aree: areeFor({ ruolo: u.ruolo, permessi: JSON.parse(u.permessi || '[]') }) };
}
function utenteCorrente(req) {
  const auth = req.headers['authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : (req.headers['x-token'] || '');
  const s = getSession(token);
  if (!s) return null;
  const u = db.prepare('SELECT * FROM utenti WHERE id=? AND attivo=1').get(s.userId);
  if (!u) return null;
  return { row: u, pub: utentePubblico(u), token };
}

// --- API --------------------------------------------------------------------
async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const [, resource, id, sub] = parts;
  const method = req.method;

  // ---- AUTENTICAZIONE (pubblico) ----
  if (resource === 'auth' && id === 'login' && method === 'POST') {
    const b = await readBody(req);
    const u = db.prepare('SELECT * FROM utenti WHERE username=? AND attivo=1').get(String(b.username || '').trim());
    if (!u || !verifyPassword(b.password || '', u.password_hash)) return json(res, 401, { error: 'Credenziali non valide' });
    const token = createSession(u.id);
    return json(res, 200, { token, utente: utentePubblico(u) });
  }

  // Da qui in poi serve essere autenticati.
  const me = utenteCorrente(req);
  if (!me) return json(res, 401, { error: 'Non autenticato' });
  const user = me.pub;
  const need = (key) => hasPermission(user, key);
  const forbid = () => json(res, 403, { error: 'Permesso negato' });

  if (resource === 'auth') {
    if (id === 'me' && method === 'GET') return json(res, 200, { utente: user });
    if (id === 'logout' && method === 'POST') { destroySession(me.token); return json(res, 200, { ok: true }); }
    if (id === 'password' && method === 'POST') { // cambio password proprio
      const b = await readBody(req);
      if (!verifyPassword(b.attuale || '', me.row.password_hash)) return json(res, 400, { error: 'Password attuale errata' });
      if (!b.nuova || String(b.nuova).length < 4) return json(res, 400, { error: 'La nuova password è troppo corta' });
      db.prepare('UPDATE utenti SET password_hash=? WHERE id=?').run(hashPassword(b.nuova), me.row.id);
      return json(res, 200, { ok: true });
    }
  }

  // ---- REGISTRO PERMESSI (per la UI) ----
  if (resource === 'meta' && id === 'permessi' && method === 'GET') {
    return json(res, 200, { permessi: PERMISSIONS, assegnabili: assegnabili(), nav: NAV, aree: AREE, ruoli: RUOLI });
  }

  // ---- REPARTI ----
  if (resource === 'reparti') {
    if (method === 'GET') {
      if (!hasAny(user, ['reparti.view', 'cassa.use'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM reparti ORDER BY ordinamento, nome').all());
    }
    if (method === 'POST') {
      if (!need('reparti.manage')) return forbid();
      const b = await readBody(req);
      const r = db.prepare('INSERT INTO reparti (nome, colore, natura_fiscale, aliquota_iva, ditron_rep, comanda_stampante_id, aggio_default, ordinamento) VALUES (?,?,?,?,?,?,?,?)')
        .run(b.nome || 'Nuovo reparto', b.colore || '#0d9488', b.natura_fiscale || 'IVA', Number(b.aliquota_iva) || 0, repDitron(b.ditron_rep), repDitron(b.comanda_stampante_id), Number(b.aggio_default) || 0, Number(b.ordinamento) || 0);
      return json(res, 201, db.prepare('SELECT * FROM reparti WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'PUT' && id) {
      if (!need('reparti.manage')) return forbid();
      const b = await readBody(req);
      db.prepare('UPDATE reparti SET nome=?, colore=?, natura_fiscale=?, aliquota_iva=?, ditron_rep=?, comanda_stampante_id=?, aggio_default=? WHERE id=?')
        .run(b.nome, b.colore, b.natura_fiscale, Number(b.aliquota_iva) || 0, repDitron(b.ditron_rep), repDitron(b.comanda_stampante_id), Number(b.aggio_default) || 0, Number(id));
      return json(res, 200, db.prepare('SELECT * FROM reparti WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      if (!need('reparti.manage')) return forbid();
      const used = db.prepare('SELECT COUNT(*) n FROM articoli WHERE reparto_id=?').get(Number(id)).n;
      if (used > 0) return json(res, 409, { error: `Reparto usato da ${used} articoli.` });
      db.prepare('DELETE FROM reparti WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- ARTICOLI ----
  if (resource === 'articoli') {
    // Lettura consentita a chi consulta il catalogo, il magazzino o usa la cassa.
    const canRead = hasAny(user, ['articoli.view', 'magazzino.view', 'cassa.use']);
    // Carico merce nel magazzino scelto (default = punto vendita): POST /api/articoli/:id/carico
    if (method === 'POST' && sub === 'carico') {
      if (!need('magazzino.manage')) return forbid();
      const b = await readBody(req);
      const q = Number(b.quantita) || 0;
      const mid = b.magazzino_id ? Number(b.magazzino_id) : (db.prepare("SELECT id FROM magazzini WHERE tipo='vendita' LIMIT 1").get() || {}).id;
      if (mid) adjGiacenza(Number(id), mid, q);
      else db.prepare('UPDATE articoli SET giacenza = giacenza + ? WHERE id=?').run(q, Number(id));
      logMagazzino(Number(id), 'carico', q, b.causale, b.riferimento, user.nome || user.username);
      return json(res, 200, db.prepare('SELECT * FROM articoli WHERE id=?').get(Number(id)));
    }
    // Sotto-scorta (globale) + rettifica giacenza del magazzino scelto: PUT /api/articoli/:id/scorta
    if (method === 'PUT' && sub === 'scorta') {
      if (!need('magazzino.manage')) return forbid();
      const b = await readBody(req);
      db.prepare('UPDATE articoli SET sotto_scorta = ? WHERE id=?').run(Number(b.sotto_scorta) || 0, Number(id));
      const mag = b.magazzino_id ? db.prepare('SELECT * FROM magazzini WHERE id=?').get(Number(b.magazzino_id)) : db.prepare("SELECT * FROM magazzini WHERE tipo='vendita' LIMIT 1").get();
      const nuova = Number(b.giacenza) || 0;
      const prima = mag && mag.tipo === 'vendita'
        ? (db.prepare('SELECT giacenza q FROM articoli WHERE id=?').get(Number(id)) || {}).q
        : (db.prepare('SELECT quantita q FROM giacenze WHERE articolo_id=? AND magazzino_id=?').get(Number(id), mag ? mag.id : 0) || {}).q || 0;
      if (mag && nuova !== prima) {
        adjGiacenza(Number(id), mag.id, nuova - prima);
        logMagazzino(Number(id), 'rettifica', nuova - prima, 'Rettifica inventario · ' + mag.nome, null, user.nome || user.username);
      }
      return json(res, 200, db.prepare('SELECT * FROM articoli WHERE id=?').get(Number(id)));
    }
    // Storico movimenti di magazzino dell'articolo
    if (method === 'GET' && sub === 'movimenti') {
      if (!hasAny(user, ['magazzino.view', 'articoli.view'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM magazzino_movimenti WHERE articolo_id=? ORDER BY id DESC LIMIT 100').all(Number(id)));
    }
    // Codici a barre multipli: GET / POST / DELETE /api/articoli/:id/barcodes
    if (sub === 'barcodes') {
      if (method === 'GET') {
        if (!canRead) return forbid();
        return json(res, 200, db.prepare('SELECT * FROM articoli_barcodes WHERE articolo_id=?').all(Number(id)));
      }
      if (!need('articoli.manage')) return forbid();
      if (method === 'POST') {
        const b = await readBody(req);
        const code = String(b.barcode || '').trim();
        if (!code) return json(res, 400, { error: 'Barcode vuoto' });
        db.prepare('INSERT INTO articoli_barcodes (articolo_id, barcode) VALUES (?,?)').run(Number(id), code);
        return json(res, 201, db.prepare('SELECT * FROM articoli_barcodes WHERE articolo_id=?').all(Number(id)));
      }
      if (method === 'DELETE') {
        const b = await readBody(req);
        db.prepare('DELETE FROM articoli_barcodes WHERE id=? AND articolo_id=?').run(Number(b.bc_id), Number(id));
        return json(res, 200, db.prepare('SELECT * FROM articoli_barcodes WHERE articolo_id=?').all(Number(id)));
      }
    }
    if (method === 'GET' && id === 'lookup') {
      if (!canRead) return forbid();
      const code = url.searchParams.get('code') || '';
      const row = db.prepare(`SELECT a.*, r.nome reparto_nome, r.colore reparto_colore
        FROM articoli a LEFT JOIN reparti r ON r.id=a.reparto_id
        WHERE a.attivo=1 AND (a.barcode=? OR a.codice=? OR a.id IN (SELECT articolo_id FROM articoli_barcodes WHERE barcode=?)) LIMIT 1`).get(code, code, code);
      return row ? json(res, 200, row) : json(res, 404, { error: 'Articolo non trovato' });
    }
    if (method === 'GET') {
      if (!canRead) return forbid();
      let sql = `SELECT a.*, r.nome AS reparto_nome, r.colore AS reparto_colore, f.ragione_sociale AS fornitore_nome,
                 (a.prezzo - a.prezzo_acquisto) AS margine
                 FROM articoli a LEFT JOIN reparti r ON r.id = a.reparto_id LEFT JOIN fornitori f ON f.id = a.fornitore_id WHERE 1=1`;
      const p = [];
      const g = (k) => url.searchParams.get(k);
      if (g('reparto_id')) { sql += ' AND a.reparto_id = ?'; p.push(Number(g('reparto_id'))); }
      if (g('fornitore_id')) { sql += ' AND a.fornitore_id = ?'; p.push(Number(g('fornitore_id'))); }
      if (g('search')) { sql += ' AND (a.descrizione LIKE ? OR a.codice LIKE ? OR a.barcode LIKE ?)'; const s = `%${g('search')}%`; p.push(s, s, s); }
      if (g('attivo') === '1') sql += ' AND a.attivo = 1';
      if (g('attivo') === '0') sql += ' AND a.attivo = 0';
      if (g('sottoscorta') === '1') sql += ' AND a.sotto_scorta > 0 AND a.giacenza <= a.sotto_scorta';
      if (g('esaurito') === '1') sql += ' AND a.giacenza <= 0';
      if (g('con_barcode') === '1') sql += ' AND (a.barcode IS NOT NULL AND a.barcode <> \'\')';
      if (g('con_barcode') === '0') sql += ' AND (a.barcode IS NULL OR a.barcode = \'\')';
      const ord = { descrizione: 'a.descrizione', prezzo: 'a.prezzo', giacenza: 'a.giacenza', margine: 'margine', codice: 'a.codice' }[g('ordina')] || 'a.descrizione';
      const dir = g('dir') === 'desc' ? 'DESC' : 'ASC';
      sql += ` ORDER BY ${ord} ${dir}`;
      return json(res, 200, db.prepare(sql).all(...p));
    }
    if (method === 'POST') {
      if (!need('articoli.manage')) return forbid();
      const b = await readBody(req);
      const r = db.prepare('INSERT INTO articoli (codice, barcode, descrizione, prezzo, prezzo_acquisto, um, giacenza, sotto_scorta, reparto_id, fornitore_id, aggio, attivo) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)')
        .run(b.codice || null, b.barcode || null, b.descrizione || 'Nuovo articolo', Number(b.prezzo) || 0, Number(b.prezzo_acquisto) || 0, b.um || 'pz', Number(b.giacenza) || 0, Number(b.sotto_scorta) || 0, b.reparto_id || null, b.fornitore_id || null, Number(b.aggio) || 0);
      return json(res, 201, db.prepare('SELECT * FROM articoli WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'PUT' && id) {
      if (!need('articoli.manage')) return forbid();
      const b = await readBody(req);
      db.prepare('UPDATE articoli SET codice=?, barcode=?, descrizione=?, prezzo=?, prezzo_acquisto=?, um=?, giacenza=?, sotto_scorta=?, reparto_id=?, fornitore_id=?, aggio=?, attivo=? WHERE id=?')
        .run(b.codice || null, b.barcode || null, b.descrizione, Number(b.prezzo) || 0, Number(b.prezzo_acquisto) || 0, b.um || 'pz', Number(b.giacenza) || 0, Number(b.sotto_scorta) || 0, b.reparto_id || null, b.fornitore_id || null, Number(b.aggio) || 0, b.attivo ? 1 : 0, Number(id));
      return json(res, 200, db.prepare('SELECT * FROM articoli WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      if (!need('articoli.manage')) return forbid();
      const aid = Number(id);
      // Articolo con storico (vendite, conti aperti, ordini): si disattiva, non si
      // elimina — l'eliminazione romperebbe i riferimenti o cancellerebbe lo storico.
      const usato = db.prepare(`SELECT EXISTS(SELECT 1 FROM vendite_righe WHERE articolo_id=?)
        + EXISTS(SELECT 1 FROM conti_righe WHERE articolo_id=?)
        + EXISTS(SELECT 1 FROM ordini_righe WHERE articolo_id=?)
        + EXISTS(SELECT 1 FROM magazzino_movimenti WHERE articolo_id=?) usato`).get(aid, aid, aid, aid).usato;
      if (usato) {
        db.prepare('UPDATE articoli SET attivo=0 WHERE id=?').run(aid);
        return json(res, 200, { ok: true, disattivato: true });
      }
      db.prepare('DELETE FROM articoli WHERE id=?').run(aid);
      return json(res, 200, { ok: true });
    }
  }

  // ---- IMPORT articoli/prezzi da CSV (tracciato tipo bolla Logista) ----
  if (resource === 'import' && id === 'articoli' && method === 'POST') {
    if (!need('articoli.import')) return forbid();
    const b = await readBody(req);
    const repDefault = b.reparto_id || null;
    const righe = String(b.csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let creati = 0, aggiornati = 0, ignorati = 0;
    const upd = db.prepare('UPDATE articoli SET descrizione=?, prezzo=? WHERE codice=?');
    const ins = db.prepare('INSERT INTO articoli (codice, descrizione, prezzo, reparto_id, giacenza, attivo) VALUES (?,?,?,?,0,1)');
    const find = db.prepare('SELECT id FROM articoli WHERE codice=?');
    for (const riga of righe) {
      const c = riga.split(/[;,]/);
      const codice = (c[0] || '').trim();
      const desc = (c[1] || '').trim();
      const prezzo = parseFloat(String(c[4] ?? c[c.length - 1] ?? '').replace(',', '.'));
      if (!codice || !desc || Number.isNaN(prezzo)) { ignorati++; continue; }
      if (find.get(codice)) { upd.run(desc, prezzo, codice); aggiornati++; }
      else { ins.run(codice, desc, prezzo, repDefault); creati++; }
    }
    return json(res, 200, { creati, aggiornati, ignorati, totale: righe.length });
  }

  // ---- VENDITE ----
  if (resource === 'vendite') {
    if (method === 'POST' && !id) {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      const righe = Array.isArray(b.righe) ? b.righe : [];
      if (!righe.length) return json(res, 400, { error: 'Carrello vuoto' });
      const scontoTotale = Math.max(0, Number(b.sconto_totale) || 0);
      // Sconti (di riga o sul totale) richiedono il permesso dedicato.
      const conSconto = scontoTotale > 0 || righe.some((r) => (Number(r.sconto) || 0) > 0);
      if (conSconto && !need('cassa.sconto')) return forbid();

      let totale = 0, scontoRighe = 0;
      const calc = righe.map((r) => {
        const lordo = Number(r.prezzo) * Number(r.quantita);
        const sc = Math.min(lordo, Math.max(0, Number(r.sconto) || 0));
        scontoRighe += sc; totale += lordo - sc;
        return { ...r, _sconto: sc };
      });
      totale = Math.max(0, totale - scontoTotale);
      const scontoComplessivo = scontoRighe + scontoTotale;

      // Guardia prezzi multi-postazione: se la cassa dichiara il listino usato, i
      // prezzi delle righe con articolo devono corrispondere al listino corrente.
      // In caso contrario si rifiuta con i prezzi giusti, così la cassa si riallinea
      // (mai registrare una vendita a un prezzo diverso da quello mostrato/incassato).
      if (b.listino_id !== undefined) {
        const prezzi = {};
        for (const r of righe) {
          if (!r.articolo_id) continue;
          const p = prezzoCorrente(Number(r.articolo_id), b.listino_id ? Number(b.listino_id) : null);
          if (p != null && Math.abs(p - Number(r.prezzo)) > 0.005) prezzi[r.articolo_id] = p;
        }
        if (Object.keys(prezzi).length) return json(res, 409, { error: 'Listino aggiornato da un\'altra postazione: prezzi ricalcolati, ricontrolla il totale e riprova', prezzi });
      }

      // Metodo di pagamento: contanti | carta | credito | autoconsumo
      const metodo = b.metodo_pagamento || 'contanti';
      let clienteId = b.cliente_id ? Number(b.cliente_id) : null;
      if (metodo === 'credito') {
        if (!need('cassa.credito')) return forbid();
        if (!clienteId || !db.prepare('SELECT 1 FROM clienti WHERE id=?').get(clienteId)) return json(res, 400, { error: 'Seleziona un cliente per la vendita a credito' });
      }
      if (metodo === 'autoconsumo' && !need('cassa.autoconsumo')) return forbid();
      if (metodo === 'reso' && !need('cassa.reso')) return forbid();
      const isAutoconsumo = metodo === 'autoconsumo';
      const isReso = metodo === 'reso';
      // Il reso è un rimborso: totale negativo e il magazzino viene ripristinato.
      if (isReso) totale = -totale;

      const op = user.nome || user.username;
      // Tutta la scrittura in transazione: o la vendita entra completa (testata,
      // righe, magazzino, credito) o non entra affatto.
      const vid = tx(() => {
        const vid = db.prepare('INSERT INTO vendite (creata_il, totale, sconto, metodo_pagamento, cliente_id, utente_id, operatore) VALUES (?,?,?,?,?,?,?)')
          .run(nowISO(), totale, scontoComplessivo, metodo, clienteId, user.id, op).lastInsertRowid;
        const insR = db.prepare('INSERT INTO vendite_righe (vendita_id, articolo_id, descrizione, prezzo, quantita, sconto, reparto_id) VALUES (?,?,?,?,?,?,?)');
        const scala = db.prepare('UPDATE articoli SET giacenza = giacenza + ? WHERE id=?');
        const artEsiste = db.prepare('SELECT 1 FROM articoli WHERE id=?');
        for (const r of calc) {
          // L'articolo può essere stato eliminato da un'altra postazione dopo che la
          // cassa ha caricato la griglia: la riga resta valida (descrizione+prezzo),
          // ma senza riferimento e senza movimento di magazzino.
          const aid = r.articolo_id && artEsiste.get(r.articolo_id) ? r.articolo_id : null;
          insR.run(vid, aid, r.descrizione, Number(r.prezzo), Number(r.quantita), r._sconto, r.reparto_id || null);
          if (aid) {
            const delta = isReso ? Number(r.quantita) : -Number(r.quantita); // reso rimette a magazzino
            scala.run(delta, aid);
            const tipo = isReso ? 'reso' : (isAutoconsumo ? 'autoconsumo' : 'vendita');
            logMagazzino(aid, tipo, delta, null, `${isReso ? 'Reso' : isAutoconsumo ? 'Auto-consumo' : 'Vendita'} #${vid}`, op);
          }
        }
        if (metodo === 'credito') {
          db.prepare('INSERT INTO credito_movimenti (creata_il, cliente_id, tipo, importo, causale, vendita_id, operatore) VALUES (?,?,?,?,?,?,?)')
            .run(nowISO(), clienteId, 'addebito', totale, 'Vendita a credito', vid, op);
        }
        return vid;
      });
      return json(res, 201, { id: vid, totale });
    }
    if (method === 'GET' && id) {
      const v = db.prepare('SELECT * FROM vendite WHERE id=?').get(Number(id));
      if (!v) return json(res, 404, { error: 'non trovata' });
      // Un operatore può vedere solo le proprie, se non ha il permesso globale.
      if (v.utente_id !== user.id && !need('vendite.view.all')) return forbid();
      if (v.utente_id === user.id && !hasAny(user, ['vendite.view.own', 'vendite.view.all'])) return forbid();
      v.righe = db.prepare('SELECT * FROM vendite_righe WHERE vendita_id=?').all(Number(id));
      return json(res, 200, v);
    }
    // Storno: annulla una vendita e ripristina il magazzino.
    if (method === 'POST' && id && sub === 'storna') {
      if (!need('vendite.storna')) return forbid();
      const v = db.prepare('SELECT * FROM vendite WHERE id=?').get(Number(id));
      if (!v) return json(res, 404, { error: 'Vendita non trovata' });
      if (v.annullata) return json(res, 409, { error: 'Vendita già stornata' });
      const righe = db.prepare('SELECT * FROM vendite_righe WHERE vendita_id=?').all(Number(id));
      const op = user.nome || user.username;
      for (const r of righe) {
        if (r.articolo_id) {
          db.prepare('UPDATE articoli SET giacenza = giacenza + ? WHERE id=?').run(Number(r.quantita), r.articolo_id);
          logMagazzino(r.articolo_id, 'reso', Number(r.quantita), 'Storno vendita #' + id, null, op);
        }
      }
      // Se era a credito, storna anche il sospeso.
      if (v.metodo_pagamento === 'credito' && v.cliente_id) {
        db.prepare('INSERT INTO credito_movimenti (creata_il, cliente_id, tipo, importo, causale, vendita_id, operatore) VALUES (?,?,?,?,?,?,?)')
          .run(nowISO(), v.cliente_id, 'accredito', v.totale, 'Storno vendita #' + id, Number(id), op);
      }
      db.prepare('UPDATE vendite SET annullata=1 WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
    if (method === 'GET') {
      const scope = url.searchParams.get('scope') || 'own';
      const date = url.searchParams.get('date') || todayStr();
      const oper = url.searchParams.get('operatore') || '';
      if (scope === 'all') {
        if (!need('vendite.view.all')) return forbid();
        if (oper) return json(res, 200, db.prepare("SELECT * FROM vendite WHERE substr(creata_il,1,10)=? AND operatore=? ORDER BY id DESC").all(date, oper));
        return json(res, 200, db.prepare("SELECT * FROM vendite WHERE substr(creata_il,1,10)=? ORDER BY id DESC").all(date));
      }
      if (!need('vendite.view.own')) return forbid();
      return json(res, 200, db.prepare("SELECT * FROM vendite WHERE substr(creata_il,1,10)=? AND utente_id=? ORDER BY id DESC").all(date, user.id));
    }
  }

  // ---- STATS ----
  if (resource === 'stats' && id === 'oggi' && method === 'GET') {
    if (!need('dashboard.view')) return forbid();
    const d = todayStr();
    const agg = db.prepare(`SELECT COUNT(*) scontrini, COALESCE(SUM(totale),0) incasso FROM vendite WHERE substr(creata_il,1,10)=? AND ${RICAVI}`).get(d);
    const perReparto = db.prepare(`
      SELECT COALESCE(r.nome,'—') reparto, COALESCE(r.colore,'#94a3b8') colore, SUM(vr.prezzo*vr.quantita) totale
      FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN reparti r ON r.id=vr.reparto_id
      WHERE substr(v.creata_il,1,10)=? AND ${RICAVI_V} GROUP BY r.id ORDER BY totale DESC`).all(d);
    const ultime = db.prepare(`SELECT * FROM vendite WHERE substr(creata_il,1,10)=? AND ${RICAVI} ORDER BY id DESC LIMIT 8`).all(d);
    const sottoscorta = db.prepare(`SELECT a.id, a.descrizione, a.giacenza, a.sotto_scorta, r.nome reparto_nome
      FROM articoli a LEFT JOIN reparti r ON r.id=a.reparto_id
      WHERE a.attivo=1 AND a.sotto_scorta > 0 AND a.giacenza <= a.sotto_scorta ORDER BY (a.giacenza - a.sotto_scorta) LIMIT 20`).all();
    return json(res, 200, { incasso: agg.incasso, scontrini: agg.scontrini,
      ticket_medio: agg.scontrini ? agg.incasso / agg.scontrini : 0, per_reparto: perReparto, ultime, sottoscorta });
  }

  // ---- MOVIMENTI DI CASSA (prelievi/versamenti + servizi: incassi/vincite/spese) ----
  if (resource === 'movimenti-cassa') {
    if (!need('cassa.movimenti')) return forbid();
    if (method === 'POST') {
      const b = await readBody(req);
      const CAT = ['versamento', 'prelievo', 'incasso', 'vincita', 'spesa'];
      const categoria = CAT.includes(b.categoria) ? b.categoria : (b.tipo === 'prelievo' ? 'prelievo' : 'versamento');
      // tipo mantiene entra/esce per compatibilità col conteggio contante
      const esce = categoria === 'prelievo' || categoria === 'vincita' || categoria === 'spesa';
      const importo = Math.abs(Number(b.importo) || 0);
      if (!importo) return json(res, 400, { error: 'Importo non valido' });
      const r = db.prepare('INSERT INTO movimenti_cassa (creata_il, tipo, categoria, servizio, importo, causale, utente_id, operatore) VALUES (?,?,?,?,?,?,?,?)')
        .run(nowISO(), esce ? 'prelievo' : 'versamento', categoria, (b.servizio || '').trim() || null, importo, (b.causale || '').trim(), user.id, user.nome || user.username);
      return json(res, 201, db.prepare('SELECT * FROM movimenti_cassa WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'GET') {
      const date = url.searchParams.get('date') || todayStr();
      return json(res, 200, db.prepare("SELECT * FROM movimenti_cassa WHERE substr(creata_il,1,10)=? ORDER BY id DESC").all(date));
    }
  }

  // ---- MOVIMENTI: pulsanti rapidi personalizzabili ----
  if (resource === 'movimenti-preset') {
    if (method === 'GET') {
      if (!hasAny(user, ['cassa.movimenti', 'cassa.layout'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM movimenti_preset ORDER BY ordinamento, id').all());
    }
    if (!need('cassa.layout')) return forbid();   // creare/modificare = personalizzare
    const CATP = ['versamento', 'incasso', 'prelievo', 'vincita', 'spesa'];
    if (method === 'POST') {
      const b = await readBody(req);
      const ord = db.prepare('SELECT COALESCE(MAX(ordinamento),-1)+1 AS n FROM movimenti_preset').get().n;
      const r = db.prepare('INSERT INTO movimenti_preset (label, categoria, servizio, chiedi_fornitore, ordinamento, visibile) VALUES (?,?,?,?,?,1)')
        .run((b.label || '').trim() || 'Operazione', CATP.includes(b.categoria) ? b.categoria : 'versamento', (b.servizio || '').trim() || null, b.chiedi_fornitore ? 1 : 0, ord);
      return json(res, 201, db.prepare('SELECT * FROM movimenti_preset WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      const cur = db.prepare('SELECT * FROM movimenti_preset WHERE id=?').get(Number(id));
      if (!cur) return json(res, 404, { error: 'non trovato' });
      db.prepare('UPDATE movimenti_preset SET label=?, categoria=?, servizio=?, chiedi_fornitore=?, ordinamento=?, visibile=? WHERE id=?').run(
        b.label !== undefined ? (String(b.label).trim() || cur.label) : cur.label,
        b.categoria !== undefined && CATP.includes(b.categoria) ? b.categoria : cur.categoria,
        b.servizio !== undefined ? ((b.servizio || '').trim() || null) : cur.servizio,
        b.chiedi_fornitore !== undefined ? (b.chiedi_fornitore ? 1 : 0) : cur.chiedi_fornitore,
        b.ordinamento !== undefined ? Number(b.ordinamento) : cur.ordinamento,
        b.visibile !== undefined ? (b.visibile ? 1 : 0) : cur.visibile,
        Number(id));
      return json(res, 200, db.prepare('SELECT * FROM movimenti_preset WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      db.prepare('DELETE FROM movimenti_preset WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- RIEPILOGO DI CASSA (per la chiusura, opz. per operatore) ----
  if (resource === 'cassa' && id === 'riepilogo' && method === 'GET') {
    if (!hasAny(user, ['cassa.chiusura', 'chiusure.view.all'])) return forbid();
    const date = url.searchParams.get('date') || todayStr();
    const rp = calcolaRiepilogo(date, url.searchParams.get('operatore') || '');
    rp.operatori = db.prepare("SELECT DISTINCT operatore FROM vendite WHERE substr(creata_il,1,10)=? AND operatore IS NOT NULL ORDER BY operatore").all(date).map((r) => r.operatore);
    return json(res, 200, rp);
  }

  // ---- CHIUSURE DI CASSA ----
  if (resource === 'chiusure') {
    if (method === 'POST') {
      if (!need('cassa.chiusura')) return forbid();
      const b = await readBody(req);
      const date = b.data || todayStr();
      const rp = calcolaRiepilogo(date, b.operatore || '');
      const contato = Number(b.contante_contato) || 0;
      const r = db.prepare(`INSERT INTO chiusure
        (data, creata_il, utente_id, operatore, num_scontrini, totale, tot_contanti, tot_carta, tot_altro,
         versamenti, prelievi, contante_atteso, contante_contato, differenza, dettaglio)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        date, nowISO(), user.id, b.operatore || user.nome || user.username, rp.num_scontrini, rp.totale,
        rp.tot_contanti, rp.tot_carta, rp.tot_altro, rp.versamenti, rp.prelievi, rp.contante_atteso,
        contato, contato - rp.contante_atteso, JSON.stringify(rp.per_reparto));
      return json(res, 201, db.prepare('SELECT * FROM chiusure WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'GET' && id) {
      if (!hasAny(user, ['chiusure.view.all', 'cassa.chiusura'])) return forbid();
      const c = db.prepare('SELECT * FROM chiusure WHERE id=?').get(Number(id));
      if (!c) return json(res, 404, { error: 'non trovata' });
      c.per_reparto = JSON.parse(c.dettaglio || '[]');
      return json(res, 200, c);
    }
    if (method === 'GET') {
      if (!need('chiusure.view.all')) return forbid();
      const date = url.searchParams.get('date');
      const rows = date
        ? db.prepare('SELECT * FROM chiusure WHERE data=? ORDER BY id DESC').all(date)
        : db.prepare('SELECT * FROM chiusure ORDER BY id DESC LIMIT 100').all();
      return json(res, 200, rows);
    }
  }

  // ---- ANAGRAFICHE (clienti / fornitori) ----
  if (resource === 'clienti' || resource === 'fornitori') {
    const tabella = resource; // nome tabella = nome risorsa
    if (method === 'GET') {
      if (!hasAny(user, ['anagrafiche.view', 'anagrafiche.manage'])) return forbid();
      const search = url.searchParams.get('search');
      if (search) return json(res, 200, db.prepare(`SELECT * FROM ${tabella} WHERE ragione_sociale LIKE ? OR piva LIKE ? ORDER BY ragione_sociale`).all(`%${search}%`, `%${search}%`));
      return json(res, 200, db.prepare(`SELECT * FROM ${tabella} ORDER BY ragione_sociale`).all());
    }
    if (!need('anagrafiche.manage')) return forbid();
    const campi = ['ragione_sociale', 'piva', 'cf', 'indirizzo', 'cap', 'comune', 'prov', 'telefono', 'email', 'note'];
    if (method === 'POST') {
      const b = await readBody(req);
      if (!String(b.ragione_sociale || '').trim()) return json(res, 400, { error: 'Ragione sociale obbligatoria' });
      const vals = campi.map((c) => b[c] ?? null);
      const r = db.prepare(`INSERT INTO ${tabella} (${campi.join(',')}, creato_il) VALUES (${campi.map(() => '?').join(',')}, ?)`).run(...vals, nowISO());
      return json(res, 201, db.prepare(`SELECT * FROM ${tabella} WHERE id=?`).get(r.lastInsertRowid));
    }
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      const vals = campi.map((c) => b[c] ?? null);
      db.prepare(`UPDATE ${tabella} SET ${campi.map((c) => c + '=?').join(', ')} WHERE id=?`).run(...vals, Number(id));
      return json(res, 200, db.prepare(`SELECT * FROM ${tabella} WHERE id=?`).get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      db.prepare(`DELETE FROM ${tabella} WHERE id=?`).run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- IMPOSTAZIONI AZIENDA ----
  if (resource === 'impostazioni') {
    if (method === 'GET') {
      if (!need('impostazioni.manage')) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM impostazioni WHERE id=1').get() || {});
    }
    if (method === 'PUT') {
      if (!need('impostazioni.manage')) return forbid();
      const b = await readBody(req);
      const campi = ['ragione_sociale', 'piva', 'cf', 'indirizzo', 'cap', 'comune', 'prov', 'telefono', 'email', 'logo', 'listino_url',
        'cashlogy_attivo', 'cashlogy_modo', 'cashlogy_host', 'cashlogy_port', 'cashlogy_connector_path', 'cashlogy_autostart',
        'pos_attivo', 'pos_modo', 'pos_host', 'pos_port', 'pos_terminal_ip', 'pos_terminal_port', 'pos_timeout',
        'pos_path', 'pos_file_in', 'pos_file_out',
        'rt_attivo', 'rt_modo', 'rt_host', 'rt_port', 'rt_matricola', 'num_tavoli',
        'backup_attivo', 'backup_ogni_min', 'backup_tieni', 'aggiornamento_url', 'aggiornamento_auto'];
      db.prepare(`UPDATE impostazioni SET ${campi.map((c) => c + '=?').join(', ')} WHERE id=1`).run(...campi.map((c) => b[c] ?? null));
      programmaBackup();   // riapplica l'intervallo se cambiato
      programmaAggiornamenti(); // riapplica il controllo automatico se cambiato
      return json(res, 200, db.prepare('SELECT * FROM impostazioni WHERE id=1').get());
    }
  }

  // ---- AGGIORNAMENTO SOFTWARE ----
  if (resource === 'aggiornamenti') {
    if (!need('impostazioni.manage')) return forbid();
    const imp = db.prepare('SELECT aggiornamento_url, aggiornamento_auto FROM impostazioni WHERE id=1').get() || {};
    // Stato corrente (versione + ultimo controllo in cache)
    if (method === 'GET') {
      return json(res, 200, { ...ultimoCheck, url_configurato: !!imp.aggiornamento_url, auto: !!imp.aggiornamento_auto, attivita: attivitaCassa() });
    }
    // Controlla ora (interroga il manifest)
    if (method === 'POST' && id === 'controlla') {
      try {
        const r = await updater.checkUpdate(imp.aggiornamento_url, __dirname);
        ultimoCheck = { ...r, controllato_il: nowISO() };
        return json(res, 200, ultimoCheck);
      } catch (e) { return json(res, 502, { error: 'Controllo fallito: ' + e.message }); }
    }
    // Scarica e installa l'aggiornamento, poi riavvia il server (il launcher lo rilancia).
    if (method === 'POST' && id === 'installa') {
      const b = await readBody(req);
      // Il riavvio butta giù tutte le postazioni (sessioni in memoria, operazioni in
      // corso): se la cassa risulta attiva serve la conferma esplicita (forza).
      const att = attivitaCassa();
      if (att.attiva && !b.forza) {
        return json(res, 409, { error: 'Cassa attiva: installazione sospesa in attesa di conferma', attivita: att });
      }
      try {
        const chk = await updater.checkUpdate(imp.aggiornamento_url, __dirname);
        if (!chk.disponibile) return json(res, 409, { error: 'Nessun aggiornamento disponibile' });
        if (!chk.download_url) return json(res, 400, { error: 'Il manifest non indica il pacchetto (url)' });
        const stamp = nowISO().replace(/[:.]/g, '-');
        const rep = await updater.installaAggiornamento(chk.download_url, { appDir: __dirname, dataDir: join(__dirname, 'data'), stamp });
        // backup del database prima del riavvio, poi riavvio differito per far tornare la risposta
        try { backupDatabase(); } catch {}
        setTimeout(() => process.exit(EXIT_RESTART), 800);
        return json(res, 200, { ok: true, ...rep, riavvio: true });
      } catch (e) { return json(res, 500, { error: 'Installazione fallita: ' + e.message }); }
    }
  }

  // ---- BACKUP DATABASE ----
  if (resource === 'backup') {
    if (!need('impostazioni.manage')) return forbid();
    if (method === 'POST') {
      try { const imp = db.prepare('SELECT backup_tieni FROM impostazioni WHERE id=1').get() || {}; return json(res, 200, { ok: true, ...backupDatabase(Number(imp.backup_tieni) || 30) }); }
      catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (method === 'GET' && id === 'download' && sub) {
      if (!/^zenstore-[\w-]+\.db$/.test(sub)) return json(res, 400, { error: 'nome non valido' });
      try {
        const buf = await readFile(join(BACKUP_DIR, sub));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${sub}"` });
        return res.end(buf);
      } catch { return json(res, 404, { error: 'backup non trovato' }); }
    }
    if (method === 'GET') return json(res, 200, listBackups());
  }

  // ---- ORDINI A FORNITORI ----
  if (resource === 'ordini') {
    // Proposta di riordino dagli articoli sotto-scorta
    if (method === 'GET' && id === 'proposta') {
      if (!need('ordini.manage')) return forbid();
      const rows = db.prepare(`SELECT a.id articolo_id, a.descrizione, a.giacenza, a.sotto_scorta, a.prezzo_acquisto, a.fornitore_id,
        f.ragione_sociale fornitore_nome FROM articoli a LEFT JOIN fornitori f ON f.id=a.fornitore_id
        WHERE a.attivo=1 AND a.sotto_scorta>0 AND a.giacenza<=a.sotto_scorta ORDER BY f.ragione_sociale, a.descrizione`).all();
      return json(res, 200, rows);
    }
    if (method === 'GET' && id) {
      if (!hasAny(user, ['ordini.view', 'ordini.manage'])) return forbid();
      const o = db.prepare('SELECT * FROM ordini WHERE id=?').get(Number(id));
      if (!o) return json(res, 404, { error: 'non trovato' });
      o.righe = db.prepare('SELECT * FROM ordini_righe WHERE ordine_id=?').all(Number(id));
      return json(res, 200, o);
    }
    if (method === 'GET') {
      if (!hasAny(user, ['ordini.view', 'ordini.manage'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM ordini ORDER BY id DESC LIMIT 200').all());
    }
    // Ordinazione elettronica Logista: genera il file d'ordine da caricare sul portale
    // (una riga per prodotto: codice AAMS ; descrizione ; quantità) e segna l'ordine come inviato.
    if (method === 'POST' && sub === 'logista' && id) {
      if (!need('ordini.manage')) return forbid();
      const o = db.prepare('SELECT * FROM ordini WHERE id=?').get(Number(id));
      if (!o) return json(res, 404, { error: 'non trovato' });
      const righe = db.prepare(`SELECT orr.descrizione, orr.qta_ordinata, a.codice
        FROM ordini_righe orr LEFT JOIN articoli a ON a.id=orr.articolo_id WHERE orr.ordine_id=?`).all(Number(id));
      const testo = righe.map((r) => [r.codice || '', r.descrizione || '', String(r.qta_ordinata)].join(';')).join('\r\n');
      const nome = `ordine_logista_${o.anno}_${String(o.numero).padStart(4, '0')}.txt`;
      db.prepare('UPDATE ordini SET trasmesso_il=?, stato=CASE WHEN stato=? THEN ? ELSE stato END WHERE id=?')
        .run(nowISO(), 'bozza', 'inviato', Number(id));
      return json(res, 200, { testo, nome, righe: righe.length });
    }
    // Importa la conferma d'ordine restituita dal portale Logista:
    // codice ; descrizione ; qta_confermata ; prezzo — aggiorna le righe e segna l'ordine come confermato.
    if (method === 'POST' && sub === 'logista-conferma' && id) {
      if (!need('ordini.manage')) return forbid();
      const o = db.prepare('SELECT * FROM ordini WHERE id=?').get(Number(id));
      if (!o) return json(res, 404, { error: 'non trovato' });
      const b = await readBody(req);
      const linee = String(b.testo || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const righe = db.prepare('SELECT orr.*, a.codice FROM ordini_righe orr LEFT JOIN articoli a ON a.id=orr.articolo_id WHERE orr.ordine_id=?').all(Number(id));
      const updRiga = db.prepare('UPDATE ordini_righe SET qta_confermata=?, prezzo=? WHERE id=?');
      const num = (x) => { const n = parseFloat(String(x || '').replace(',', '.')); return Number.isNaN(n) ? 0 : n; };
      let confermate = 0, nonTrovate = 0;
      for (const l of linee) {
        // solo ; e tab come separatori: la virgola è il separatore decimale dei prezzi
        const c = l.split(/[;\t]/);
        const codice = (c[0] || '').trim(); const desc = (c[1] || '').trim();
        const qta = num(c[2]); const prezzo = num(c[3]);
        // match per codice AAMS, altrimenti per descrizione
        const r = righe.find((x) => codice && x.codice && x.codice === codice)
          || righe.find((x) => desc && (x.descrizione || '').toLowerCase() === desc.toLowerCase());
        if (r) { updRiga.run(qta, prezzo > 0 ? prezzo : r.prezzo, r.id); confermate++; }
        else nonTrovate++;
      }
      db.prepare('UPDATE ordini SET stato=? WHERE id=?').run('confermato', Number(id));
      return json(res, 200, { ok: true, confermate, nonTrovate, righe: linee.length });
    }
    if (method === 'POST' && sub === 'ricevi') {
      // Registra la merce ricevuta: aggiorna qta_ricevuta e carica il magazzino
      if (!need('ordini.manage')) return forbid();
      const b = await readBody(req);
      const ric = b.ricevute || {}; // { ordineRigaId: qta }
      const righe = db.prepare('SELECT * FROM ordini_righe WHERE ordine_id=?').all(Number(id));
      const op = user.nome || user.username;
      let tutteComplete = true;
      for (const r of righe) {
        const q = Number(ric[r.id]) || 0;
        if (q > 0 && r.articolo_id) {
          db.prepare('UPDATE ordini_righe SET qta_ricevuta = qta_ricevuta + ? WHERE id=?').run(q, r.id);
          db.prepare('UPDATE articoli SET giacenza = giacenza + ? WHERE id=?').run(q, r.articolo_id);
          logMagazzino(r.articolo_id, 'ordine', q, 'Merce ricevuta', 'Ordine #' + id, op);
        }
        const agg = db.prepare('SELECT qta_ordinata, qta_ricevuta, qta_confermata FROM ordini_righe WHERE id=?').get(r.id);
        // se il portale ha confermato una quantità, il riferimento per la completezza è quella
        const atteso = agg.qta_confermata > 0 ? agg.qta_confermata : agg.qta_ordinata;
        if (agg.qta_ricevuta < atteso) tutteComplete = false;
      }
      db.prepare('UPDATE ordini SET stato=? WHERE id=?').run(tutteComplete ? 'ricevuto' : 'parziale', Number(id));
      return json(res, 200, db.prepare('SELECT * FROM ordini WHERE id=?').get(Number(id)));
    }
    if (method === 'PUT' && id && sub === 'stato') {
      if (!need('ordini.manage')) return forbid();
      const b = await readBody(req);
      db.prepare('UPDATE ordini SET stato=? WHERE id=?').run(String(b.stato || 'bozza'), Number(id));
      return json(res, 200, db.prepare('SELECT * FROM ordini WHERE id=?').get(Number(id)));
    }
    if (method === 'POST') {
      if (!need('ordini.manage')) return forbid();
      const b = await readBody(req);
      const righe = Array.isArray(b.righe) ? b.righe.filter((r) => Number(r.qta_ordinata) > 0) : [];
      if (!righe.length) return json(res, 400, { error: 'Aggiungi almeno una riga' });
      const anno = annoCorrente();
      const numero = (db.prepare('SELECT MAX(numero) m FROM ordini WHERE anno=?').get(anno).m || 0) + 1;
      const forn = b.fornitore_id ? db.prepare('SELECT ragione_sociale FROM fornitori WHERE id=?').get(Number(b.fornitore_id)) : null;
      const oid = db.prepare('INSERT INTO ordini (numero, anno, data, fornitore_id, fornitore_nome, stato, note, creata_il, utente_id, operatore) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(numero, anno, b.data || todayStr(), b.fornitore_id || null, forn ? forn.ragione_sociale : (b.fornitore_nome || null), b.stato || 'inviato', b.note || null, nowISO(), user.id, user.nome || user.username).lastInsertRowid;
      const ins = db.prepare('INSERT INTO ordini_righe (ordine_id, articolo_id, descrizione, qta_ordinata, prezzo) VALUES (?,?,?,?,?)');
      for (const r of righe) ins.run(oid, r.articolo_id || null, r.descrizione, Number(r.qta_ordinata), Number(r.prezzo) || 0);
      return json(res, 201, db.prepare('SELECT * FROM ordini WHERE id=?').get(oid));
    }
    if (method === 'DELETE' && id) {
      if (!need('ordini.manage')) return forbid();
      db.prepare('DELETE FROM ordini WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- GRATTA E VINCI: pacchi per serie (attivazione, resa invenduti, rendicontazione AAMS) ----
  if (resource === 'gratta-pacchi') {
    if (!need('gratta.manage')) return forbid();
    // Rendicontazione AAMS del periodo (in base alla data di attivazione)
    if (method === 'GET' && id === 'report') {
      const da = url.searchParams.get('da') || todayStr().slice(0, 8) + '01';
      const a = url.searchParams.get('a') || todayStr();
      const per_gioco = db.prepare(`SELECT descrizione, prezzo,
          COUNT(*) pacchi, SUM(n_biglietti) attivati,
          SUM(biglietti_venduti) venduti, SUM(biglietti_resi) resi,
          SUM(biglietti_venduti*prezzo) valore_venduto,
          SUM(biglietti_venduti*prezzo*aggio/100.0) aggio
        FROM gratta_pacchi WHERE attivato_il IS NOT NULL AND substr(attivato_il,1,10) BETWEEN ? AND ?
        GROUP BY descrizione, prezzo ORDER BY valore_venduto DESC`).all(da, a);
      const tot = per_gioco.reduce((s, x) => ({
        attivati: s.attivati + (x.attivati || 0), venduti: s.venduti + (x.venduti || 0), resi: s.resi + (x.resi || 0),
        valore_venduto: s.valore_venduto + (x.valore_venduto || 0), aggio: s.aggio + (x.aggio || 0),
      }), { attivati: 0, venduti: 0, resi: 0, valore_venduto: 0, aggio: 0 });
      return json(res, 200, { da, a, per_gioco, tot });
    }
    if (method === 'GET') {
      const stato = url.searchParams.get('stato');
      let sql = 'SELECT * FROM gratta_pacchi'; const p = [];
      if (stato) { sql += ' WHERE stato=?'; p.push(stato); }
      sql += " ORDER BY CASE stato WHEN 'attivo' THEN 0 WHEN 'caricato' THEN 1 ELSE 2 END, id DESC";
      return json(res, 200, db.prepare(sql).all(...p));
    }
    if (method === 'POST' && id === undefined) {
      const b = await readBody(req);
      if (!b.descrizione) return json(res, 400, { error: 'Indica il gioco/taglio' });
      const r = db.prepare(`INSERT INTO gratta_pacchi (serie, descrizione, prezzo, n_biglietti, num_primo, num_ultimo, aggio, stato, creata_il, operatore)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
        b.serie || null, b.descrizione, Number(b.prezzo) || 0, Number(b.n_biglietti) || 0,
        b.num_primo || null, b.num_ultimo || null, Number(b.aggio) || 0,
        b.attiva ? 'attivo' : 'caricato', nowISO(), user.nome || user.username);
      if (b.attiva) db.prepare('UPDATE gratta_pacchi SET attivato_il=? WHERE id=?').run(nowISO(), r.lastInsertRowid);
      return json(res, 201, db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'POST' && sub === 'attiva' && id) {
      const pk = db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(Number(id));
      if (!pk) return json(res, 404, { error: 'non trovato' });
      db.prepare("UPDATE gratta_pacchi SET stato='attivo', attivato_il=COALESCE(attivato_il, ?) WHERE id=?").run(nowISO(), Number(id));
      return json(res, 200, db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(Number(id)));
    }
    if (method === 'POST' && sub === 'resa' && id) {
      const b = await readBody(req);
      const pk = db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(Number(id));
      if (!pk) return json(res, 404, { error: 'non trovato' });
      // resi = biglietti non venduti restituiti; i venduti restano quelli registrati
      const resi = b.biglietti_resi != null ? Number(b.biglietti_resi) : Math.max(0, pk.n_biglietti - pk.biglietti_venduti);
      db.prepare("UPDATE gratta_pacchi SET stato='reso', biglietti_resi=?, reso_il=? WHERE id=?").run(resi, nowISO(), Number(id));
      return json(res, 200, db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(Number(id)));
    }
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      const pk = db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(Number(id));
      if (!pk) return json(res, 404, { error: 'non trovato' });
      const venduti = b.biglietti_venduti != null ? Math.max(0, Math.min(Number(b.biglietti_venduti), pk.n_biglietti)) : pk.biglietti_venduti;
      // se venduti raggiunge il totale, il pacco è esaurito (se non già reso)
      const stato = (pk.stato !== 'reso' && venduti >= pk.n_biglietti && pk.n_biglietti > 0) ? 'esaurito' : pk.stato;
      db.prepare('UPDATE gratta_pacchi SET biglietti_venduti=?, note=?, stato=? WHERE id=?')
        .run(venduti, b.note != null ? b.note : pk.note, stato, Number(id));
      return json(res, 200, db.prepare('SELECT * FROM gratta_pacchi WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      db.prepare('DELETE FROM gratta_pacchi WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- DOCUMENTI (fatture / ricevute / preventivi) ----
  if (resource === 'documenti') {
    if (method === 'GET' && id) {
      if (!hasAny(user, ['documenti.view', 'documenti.manage'])) return forbid();
      const d = db.prepare('SELECT * FROM documenti WHERE id=?').get(Number(id));
      if (!d) return json(res, 404, { error: 'non trovato' });
      d.righe = db.prepare('SELECT * FROM documenti_righe WHERE documento_id=?').all(Number(id));
      d.azienda = db.prepare('SELECT * FROM impostazioni WHERE id=1').get() || {};
      return json(res, 200, d);
    }
    if (method === 'GET') {
      if (!hasAny(user, ['documenti.view', 'documenti.manage'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM documenti ORDER BY id DESC LIMIT 200').all());
    }
    if (method === 'POST') {
      if (!need('documenti.manage')) return forbid();
      const b = await readBody(req);
      const tipo = ['fattura', 'ricevuta', 'preventivo'].includes(b.tipo) ? b.tipo : 'ricevuta';
      const righe = Array.isArray(b.righe) ? b.righe.filter((r) => String(r.descrizione || '').trim()) : [];
      if (!righe.length) return json(res, 400, { error: 'Aggiungi almeno una riga' });
      const anno = annoCorrente();
      const numero = (db.prepare('SELECT MAX(numero) m FROM documenti WHERE tipo=? AND anno=?').get(tipo, anno).m || 0) + 1;
      let imponibile = 0, iva = 0;
      const calc = righe.map((r) => {
        const imp = Number(r.prezzo) * Number(r.quantita);
        const al = Number(r.aliquota_iva) || 0;
        imponibile += imp; iva += imp * al / 100;
        return { ...r, imp };
      });
      const cli = b.cliente_id ? db.prepare('SELECT * FROM clienti WHERE id=?').get(Number(b.cliente_id)) : null;
      const did = db.prepare(`INSERT INTO documenti (tipo, numero, anno, data, cliente_id, cliente_nome, cliente_piva, imponibile, iva, totale, note, creata_il, utente_id, operatore)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        tipo, numero, anno, b.data || todayStr(), cli ? cli.id : null, cli ? cli.ragione_sociale : (b.cliente_nome || null), cli ? cli.piva : (b.cliente_piva || null),
        imponibile, iva, imponibile + iva, b.note || null, nowISO(), user.id, user.nome || user.username).lastInsertRowid;
      const ins = db.prepare('INSERT INTO documenti_righe (documento_id, descrizione, quantita, prezzo, aliquota_iva) VALUES (?,?,?,?,?)');
      for (const r of calc) ins.run(did, r.descrizione, Number(r.quantita), Number(r.prezzo), Number(r.aliquota_iva) || 0);
      return json(res, 201, db.prepare('SELECT * FROM documenti WHERE id=?').get(did));
    }
    if (method === 'DELETE' && id) {
      if (!need('documenti.manage')) return forbid();
      db.prepare('DELETE FROM documenti WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- SOSPESI / CREDITO CLIENTI ----
  if (resource === 'sospesi') {
    if (!need('sospesi.manage')) return forbid();
    if (method === 'GET' && id === 'cliente') {
      const cid = Number(url.searchParams.get('cliente_id'));
      return json(res, 200, db.prepare('SELECT * FROM credito_movimenti WHERE cliente_id=? ORDER BY id DESC').all(cid));
    }
    if (method === 'GET') {
      // Saldi per cliente (solo con saldo != 0)
      const rows = db.prepare(`SELECT c.id cliente_id, c.ragione_sociale,
        COALESCE(SUM(CASE WHEN m.tipo='addebito' THEN m.importo ELSE -m.importo END),0) saldo
        FROM clienti c JOIN credito_movimenti m ON m.cliente_id=c.id
        GROUP BY c.id HAVING ABS(saldo) > 0.005 ORDER BY saldo DESC`).all();
      return json(res, 200, rows);
    }
    if (method === 'POST' && sub === 'incasso') {
      const b = await readBody(req);
      const cid = Number(b.cliente_id), imp = Math.abs(Number(b.importo) || 0);
      if (!cid || !imp) return json(res, 400, { error: 'Cliente e importo obbligatori' });
      db.prepare('INSERT INTO credito_movimenti (creata_il, cliente_id, tipo, importo, causale, operatore) VALUES (?,?,?,?,?,?)')
        .run(nowISO(), cid, 'accredito', imp, b.causale || 'Incasso sospeso', user.nome || user.username);
      return json(res, 201, { ok: true });
    }
  }

  // ---- REPORT / STATISTICHE ----
  if (resource === 'report') {
    if (!need('report.view')) return forbid();
    if (id === 'magazzino' && method === 'GET') {
      const val = db.prepare(`SELECT COALESCE(SUM(giacenza*prezzo_acquisto),0) costo, COALESCE(SUM(giacenza*prezzo),0) vendita,
        COUNT(*) articoli, COALESCE(SUM(CASE WHEN sotto_scorta>0 AND giacenza<=sotto_scorta THEN 1 ELSE 0 END),0) sottoscorta FROM articoli WHERE attivo=1`).get();
      return json(res, 200, val);
    }
    if (method === 'GET') {
      const da = url.searchParams.get('da') || todayStr();
      const a = url.searchParams.get('a') || todayStr();
      const fOperatore = url.searchParams.get('operatore') || '';
      const fMetodo = url.searchParams.get('metodo') || '';
      const fReparto = url.searchParams.get('reparto_id') || '';

      // Filtro a livello vendita (periodo + operatore + metodo). Esclusi auto-consumo e vendite stornate.
      let vWhere = `substr(v.creata_il,1,10) BETWEEN ? AND ? AND ${RICAVI_V}`; const vP = [da, a];
      if (fOperatore) { vWhere += ' AND v.operatore = ?'; vP.push(fOperatore); }
      if (fMetodo) { vWhere += ' AND v.metodo_pagamento = ?'; vP.push(fMetodo); }
      // Filtro a livello riga (aggiunge il reparto)
      let rWhere = vWhere; const rP = [...vP];
      if (fReparto) { rWhere += ' AND vr.reparto_id = ?'; rP.push(Number(fReparto)); }

      const q = (sql, params) => db.prepare(sql).all(...params);
      const q1 = (sql, params) => db.prepare(sql).get(...params);
      const NET = '(vr.prezzo*vr.quantita - vr.sconto)';

      // KPI: se filtro reparto, l'incasso è quello delle righe del reparto; altrimenti dalle vendite
      const totV = q1(`SELECT COUNT(*) scontrini, COALESCE(SUM(v.totale),0) incasso, COALESCE(SUM(v.sconto),0) sconti FROM vendite v WHERE ${vWhere}`, vP);
      const totR = q1(`SELECT COUNT(DISTINCT v.id) scontrini, COALESCE(SUM(${NET}),0) incasso, COALESCE(SUM(vr.quantita),0) pezzi
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id WHERE ${rWhere}`, rP);
      const scontrini = fReparto ? totR.scontrini : totV.scontrini;
      const incasso = fReparto ? totR.incasso : totV.incasso;
      const tot = { scontrini, incasso, sconti: totV.sconti, pezzi: totR.pezzi,
        ticket_medio: scontrini ? incasso / scontrini : 0, pezzi_medi: scontrini ? totR.pezzi / scontrini : 0 };

      const per_reparto = q(`SELECT COALESCE(r.nome,'—') reparto, COALESCE(r.colore,'#94a3b8') colore, COUNT(*) n, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN reparti r ON r.id=vr.reparto_id
        WHERE ${rWhere} GROUP BY r.id ORDER BY totale DESC`, rP);
      const per_operatore = q(`SELECT COALESCE(v.operatore,'—') operatore, COUNT(DISTINCT v.id) scontrini, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id WHERE ${rWhere} GROUP BY v.operatore ORDER BY totale DESC`, rP);
      const per_pagamento = q(`SELECT v.metodo_pagamento, COUNT(DISTINCT v.id) n, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id WHERE ${rWhere} GROUP BY v.metodo_pagamento ORDER BY totale DESC`, rP);
      const per_natura = q(`SELECT COALESCE(r.natura_fiscale,'—') natura, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN reparti r ON r.id=vr.reparto_id
        WHERE ${rWhere} GROUP BY r.natura_fiscale ORDER BY totale DESC`, rP);
      const top_articoli = q(`SELECT vr.descrizione, SUM(vr.quantita) qta, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id WHERE ${rWhere}
        GROUP BY vr.descrizione ORDER BY totale DESC LIMIT 12`, rP);
      const giornaliero = q(`SELECT substr(v.creata_il,1,10) giorno, COUNT(DISTINCT v.id) scontrini, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id WHERE ${rWhere} GROUP BY giorno ORDER BY giorno`, rP);
      const orario = q(`SELECT substr(v.creata_il,12,2) ora, SUM(${NET}) totale
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id WHERE ${rWhere} GROUP BY ora ORDER BY ora`, rP);
      const margine = q1(`SELECT COALESCE(SUM((vr.prezzo - COALESCE(a.prezzo_acquisto,0))*vr.quantita - vr.sconto),0) margine,
        COALESCE(SUM(COALESCE(a.prezzo_acquisto,0)*vr.quantita),0) costo
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN articoli a ON a.id=vr.articolo_id WHERE ${rWhere}`, rP);
      const margine_reparto = q(`SELECT COALESCE(r.nome,'—') reparto, COALESCE(r.colore,'#94a3b8') colore,
        SUM((vr.prezzo - COALESCE(a.prezzo_acquisto,0))*vr.quantita - vr.sconto) margine
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN articoli a ON a.id=vr.articolo_id LEFT JOIN reparti r ON r.id=vr.reparto_id
        WHERE ${rWhere} GROUP BY r.id ORDER BY margine DESC`, rP);
      const cassa = q1(`SELECT COALESCE(SUM(CASE WHEN categoria='versamento' THEN importo ELSE 0 END),0) versamenti,
        COALESCE(SUM(CASE WHEN categoria='prelievo' THEN importo ELSE 0 END),0) prelievi
        FROM movimenti_cassa WHERE substr(creata_il,1,10) BETWEEN ? AND ?`, [da, a]);
      const credito = q1(`SELECT COALESCE(SUM(CASE WHEN tipo='addebito' THEN importo ELSE 0 END),0) addebiti,
        COALESCE(SUM(CASE WHEN tipo='accredito' THEN importo ELSE 0 END),0) accrediti
        FROM credito_movimenti WHERE substr(creata_il,1,10) BETWEEN ? AND ?`, [da, a]);
      const operatori = q(`SELECT DISTINCT operatore FROM vendite WHERE operatore IS NOT NULL ORDER BY operatore`, []).map((r) => r.operatore);
      // Report specifici: servizi di cassa (incassi/vincite/spese) e acquisti per fornitore
      const servizi = q(`SELECT categoria, COALESCE(servizio,'—') servizio, COUNT(*) n, COALESCE(SUM(importo),0) totale
        FROM movimenti_cassa WHERE substr(creata_il,1,10) BETWEEN ? AND ? AND categoria IN ('incasso','vincita','spesa')
        GROUP BY categoria, servizio ORDER BY totale DESC`, [da, a]);
      const acquisti_fornitori = q(`SELECT COALESCE(f.ragione_sociale,'—') fornitore, SUM(orr.qta_ricevuta*orr.prezzo) totale
        FROM ordini o JOIN ordini_righe orr ON orr.ordine_id=o.id LEFT JOIN fornitori f ON f.id=o.fornitore_id
        WHERE substr(o.data,1,10) BETWEEN ? AND ? AND orr.qta_ricevuta>0 GROUP BY o.fornitore_id HAVING totale>0 ORDER BY totale DESC`, [da, a]);
      // Pagamenti a fornitori dai movimenti di cassa (uscite 'spesa' con fornitore indicato in servizio)
      const pagamenti_fornitori = q(`SELECT COALESCE(NULLIF(servizio,''),'(non indicato)') fornitore, COUNT(*) n, COALESCE(SUM(importo),0) totale
        FROM movimenti_cassa WHERE substr(creata_il,1,10) BETWEEN ? AND ? AND categoria='spesa'
        GROUP BY servizio ORDER BY totale DESC`, [da, a]);
      // Riepilogo IVA / corrispettivi: imponibile + IVA per aliquota/natura (scorporo dal lordo)
      const iva_raw = q(`SELECT COALESCE(r.natura_fiscale,'IVA') natura, COALESCE(r.aliquota_iva,0) aliquota, SUM(${NET}) lordo
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id LEFT JOIN reparti r ON r.id=vr.reparto_id
        WHERE ${rWhere} GROUP BY r.natura_fiscale, r.aliquota_iva ORDER BY r.aliquota_iva DESC`, rP);
      const riepilogo_iva = iva_raw.map((x) => {
        const conIva = x.natura === 'IVA' && x.aliquota > 0;
        const imponibile = conIva ? x.lordo / (1 + x.aliquota / 100) : x.lordo;
        return { natura: x.natura, aliquota: x.aliquota, imponibile, iva: x.lordo - imponibile, lordo: x.lordo };
      });

      // Aggi (compensi tabaccaio/rivenditore): per ogni riga, aggio% = articolo.aggio se >0, altrimenti reparto.aggio_default.
      // Distinta AAMS: quanto ha maturato la rivendita su tabacchi/valori con aggio impostato.
      const AGGIO = 'COALESCE(NULLIF(a.aggio,0), r.aggio_default, 0)';
      const aggi = q(`SELECT COALESCE(r.nome,'—') reparto, COALESCE(r.colore,'#94a3b8') colore,
        MAX(${AGGIO}) aggio_pct, SUM(${NET}) lordo, SUM(vr.quantita) pezzi,
        SUM(${NET} * ${AGGIO} / 100.0) aggio
        FROM vendite v JOIN vendite_righe vr ON vr.vendita_id=v.id
        LEFT JOIN articoli a ON a.id=vr.articolo_id LEFT JOIN reparti r ON r.id=vr.reparto_id
        WHERE ${rWhere} AND ${AGGIO} > 0 GROUP BY r.id HAVING aggio <> 0 ORDER BY aggio DESC`, rP);
      const aggi_tot = aggi.reduce((s, x) => ({ lordo: s.lordo + x.lordo, aggio: s.aggio + x.aggio }), { lordo: 0, aggio: 0 });

      return json(res, 200, { da, a, filtri: { operatore: fOperatore, metodo: fMetodo, reparto_id: fReparto },
        tot, per_reparto, per_operatore, per_pagamento, per_natura, top_articoli, giornaliero, orario,
        margine, margine_reparto, cassa, credito, operatori, servizi, acquisti_fornitori, pagamenti_fornitori, riepilogo_iva,
        aggi, aggi_tot });
    }
  }

  // ---- IMPORTAZIONI LOGISTA (bolla/fattura) con storico e annullo ----
  if (resource === 'importazioni') {
    if (method === 'GET' && id) {
      if (!need('articoli.import')) return forbid();
      const imp = db.prepare('SELECT * FROM importazioni WHERE id=?').get(Number(id));
      if (!imp) return json(res, 404, { error: 'non trovata' });
      imp.righe = db.prepare('SELECT * FROM importazioni_righe WHERE importazione_id=? ORDER BY id').all(Number(id));
      return json(res, 200, imp);
    }
    if (method === 'GET') {
      if (!need('articoli.import')) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM importazioni ORDER BY id DESC LIMIT 200').all());
    }
    if (method === 'POST' && sub === 'annulla' && id) {
      if (!need('articoli.import')) return forbid();
      const imp = db.prepare('SELECT * FROM importazioni WHERE id=?').get(Number(id));
      if (!imp) return json(res, 404, { error: 'non trovata' });
      if (imp.annullata) return json(res, 409, { error: 'Importazione già annullata' });
      const righe = db.prepare('SELECT * FROM importazioni_righe WHERE importazione_id=?').all(Number(id));
      const magId = imp.magazzino_id || (db.prepare("SELECT id FROM magazzini WHERE tipo='vendita' LIMIT 1").get() || {}).id;
      const op = user.nome || user.username;
      let stornati = 0, eliminati = 0;
      for (const r of righe) {
        if (!r.articolo_id) continue;
        const usato = r.creato ? db.prepare('SELECT 1 FROM vendite_righe WHERE articolo_id=? LIMIT 1').get(r.articolo_id) : null;
        if (r.creato && !usato) {
          // Articolo creato dall'import e mai venduto: rimosso completamente (con i suoi movimenti/giacenze).
          db.prepare('DELETE FROM magazzino_movimenti WHERE articolo_id=?').run(r.articolo_id);
          db.prepare('DELETE FROM articoli WHERE id=?').run(r.articolo_id);
          eliminati++;
        } else if (r.qta_caricata) {
          // Articolo preesistente (o creato ma già venduto): si storna solo la quantità caricata.
          adjGiacenza(r.articolo_id, magId, -r.qta_caricata);
          logMagazzino(r.articolo_id, 'rettifica', -r.qta_caricata, 'Annullo importazione #' + id, null, op);
          stornati++;
        }
      }
      db.prepare('UPDATE importazioni SET annullata=1 WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true, stornati, articoli_eliminati: eliminati });
    }
    if (method === 'POST') {
      if (!need('articoli.import')) return forbid();
      const b = await readBody(req);
      const tipo = ['bolla', 'fattura', 'listino'].includes(b.tipo) ? b.tipo : 'bolla';
      const creaMancanti = b.crea_mancanti !== false;
      const magId = b.magazzino_id ? Number(b.magazzino_id) : (db.prepare("SELECT id FROM magazzini WHERE tipo='vendita' LIMIT 1").get() || {}).id;
      const righe = String(b.testo || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (!righe.length) return json(res, 400, { error: 'Nessuna riga da importare' });

      const impId = db.prepare('INSERT INTO importazioni (tipo, nome, magazzino_id, creata_il, utente_id, operatore) VALUES (?,?,?,?,?,?)')
        .run(tipo, b.nome || `Import ${tipo}`, magId, nowISO(), user.id, user.nome || user.username).lastInsertRowid;
      const findByCod = db.prepare('SELECT id, descrizione FROM articoli WHERE codice=?');
      const insArt = db.prepare('INSERT INTO articoli (codice, descrizione, prezzo, giacenza, reparto_id, attivo) VALUES (?,?,?,0,?,1)');
      const insRiga = db.prepare('INSERT INTO importazioni_righe (importazione_id, codice, descrizione, quantita, prezzo, articolo_id, creato, qta_caricata) VALUES (?,?,?,?,?,?,?,?)');
      const op = user.nome || user.username;
      let nCreati = 0, nCaricati = 0;
      for (const riga of righe) {
        const c = riga.split(/[;,\t]/);
        const codice = (c[0] || '').trim();
        const descrizione = (c[1] || '').trim();
        const nums = c.slice(2).map((x) => parseFloat(String(x).replace(',', '.'))).filter((x) => !Number.isNaN(x));
        const quantita = nums.length ? nums[nums.length - 1] : 0;
        const prezzo = nums.length > 1 ? nums[0] : 0;
        if (!codice && !descrizione) continue;
        let art = codice ? findByCod.get(codice) : null;
        let creato = 0, articoloId = art ? art.id : null;
        if (!art && creaMancanti && descrizione) {
          articoloId = insArt.run(codice || null, descrizione, prezzo || 0, b.reparto_id || null).lastInsertRowid;
          creato = 1; nCreati++;
        }
        let caricata = 0;
        if (articoloId && quantita > 0) { adjGiacenza(articoloId, magId, quantita); logMagazzino(articoloId, 'carico', quantita, `Import ${tipo} #${impId}`, null, op); caricata = quantita; nCaricati++; }
        insRiga.run(impId, codice || null, descrizione, quantita, prezzo, articoloId, creato, caricata);
      }
      db.prepare('UPDATE importazioni SET n_righe=?, n_creati=?, n_caricati=? WHERE id=?').run(righe.length, nCreati, nCaricati, impId);
      return json(res, 201, db.prepare('SELECT * FROM importazioni WHERE id=?').get(impId));
    }
  }

  // ---- MAGAZZINI (multi-magazzino + trasferimenti) ----
  if (resource === 'magazzini') {
    if (method === 'GET' && !id) {
      if (!hasAny(user, ['magazzino.view', 'magazzino.manage'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM magazzini ORDER BY tipo DESC, ordinamento, id').all());
    }
    // Giacenze di un magazzino (per trasferimenti e vista Giacenze). Ricerca per nome/codice/barcode.
    if (method === 'GET' && id === 'giacenze') {
      if (!hasAny(user, ['magazzino.view', 'magazzino.manage'])) return forbid();
      const mid = Number(url.searchParams.get('magazzino_id'));
      const mag = db.prepare('SELECT * FROM magazzini WHERE id=?').get(mid);
      if (!mag) return json(res, 404, { error: 'Magazzino non trovato' });
      const g = (k) => url.searchParams.get(k);
      const search = g('search');
      const qtaExpr = mag.tipo === 'vendita' ? 'a.giacenza' : 'COALESCE(gg.quantita,0)';
      const joinG = mag.tipo === 'vendita' ? '' : 'LEFT JOIN giacenze gg ON gg.articolo_id=a.id AND gg.magazzino_id=?';
      let sql = `SELECT a.id articolo_id, a.descrizione, a.codice, a.barcode, a.prezzo, a.prezzo_acquisto, a.sotto_scorta,
        ${qtaExpr} quantita, a.reparto_id, r.nome reparto_nome, r.colore reparto_colore
        FROM articoli a LEFT JOIN reparti r ON r.id=a.reparto_id ${joinG} WHERE a.attivo=1`;
      const p = mag.tipo === 'vendita' ? [] : [mid];
      if (search) {
        sql += ` AND (a.descrizione LIKE ? OR a.codice LIKE ? OR a.barcode LIKE ?
          OR a.id IN (SELECT articolo_id FROM articoli_barcodes WHERE barcode LIKE ?))`;
        const s = `%${search}%`; p.push(s, s, s, s);
      }
      if (g('reparto_id')) { sql += ' AND a.reparto_id=?'; p.push(Number(g('reparto_id'))); }
      if (g('stato') === 'sottoscorta') sql += ` AND a.sotto_scorta>0 AND ${qtaExpr}<=a.sotto_scorta`;
      if (g('stato') === 'esaurito') sql += ` AND ${qtaExpr}<=0`;
      const ord = { descrizione: 'a.descrizione', giacenza: 'quantita', margine: '(a.prezzo-a.prezzo_acquisto)' }[g('ordina')] || 'a.descrizione';
      sql += ` ORDER BY ${ord} LIMIT 500`;
      return json(res, 200, { magazzino: mag, righe: db.prepare(sql).all(...p) });
    }
    // Trasferimento fra magazzini
    if (method === 'POST' && id === 'trasferimento') {
      if (!need('magazzino.manage')) return forbid();
      const b = await readBody(req);
      const mda = db.prepare('SELECT * FROM magazzini WHERE id=?').get(Number(b.da_id));
      const maa = db.prepare('SELECT * FROM magazzini WHERE id=?').get(Number(b.a_id));
      if (!mda || !maa || mda.id === maa.id) return json(res, 400, { error: 'Seleziona magazzino di origine e destinazione diversi' });
      const righe = (Array.isArray(b.righe) ? b.righe : []).filter((r) => Number(r.quantita) > 0 && r.articolo_id);
      if (!righe.length) return json(res, 400, { error: 'Nessuna quantità da trasferire' });
      const op = user.nome || user.username;
      for (const r of righe) {
        const q = Number(r.quantita), aid = Number(r.articolo_id);
        adjGiacenza(aid, mda.id, -q);
        adjGiacenza(aid, maa.id, q);
        const art = db.prepare('SELECT descrizione, giacenza FROM articoli WHERE id=?').get(aid);
        db.prepare('INSERT INTO magazzino_movimenti (creata_il, articolo_id, descrizione, tipo, quantita, giacenza_dopo, causale, operatore) VALUES (?,?,?,?,?,?,?,?)')
          .run(nowISO(), aid, art ? art.descrizione : '', 'trasferimento', q, art ? art.giacenza : null, `${mda.nome} → ${maa.nome}`, op);
      }
      return json(res, 200, { ok: true, spostate: righe.length });
    }
    if (method === 'POST') {
      if (!need('magazzini.manage')) return forbid();
      const b = await readBody(req);
      const n = (db.prepare('SELECT MAX(ordinamento) m FROM magazzini').get().m || 0) + 1;
      const mid = db.prepare("INSERT INTO magazzini (nome, tipo, ordinamento) VALUES (?, 'secondario', ?)").run(b.nome || 'Nuovo magazzino', n).lastInsertRowid;
      return json(res, 201, db.prepare('SELECT * FROM magazzini WHERE id=?').get(mid));
    }
    if (method === 'PUT' && id) {
      if (!need('magazzini.manage')) return forbid();
      const b = await readBody(req);
      db.prepare('UPDATE magazzini SET nome=? WHERE id=?').run(b.nome, Number(id));
      return json(res, 200, db.prepare('SELECT * FROM magazzini WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      if (!need('magazzini.manage')) return forbid();
      const mag = db.prepare('SELECT * FROM magazzini WHERE id=?').get(Number(id));
      if (mag && mag.tipo === 'vendita') return json(res, 409, { error: 'Il magazzino di vendita non è eliminabile' });
      db.prepare('DELETE FROM magazzini WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- LAYOUT CASSA (sezioni + pulsanti personalizzabili) ----
  if (resource === 'cassa' && id === 'layout' && method === 'GET') {
    if (!need('cassa.use')) return forbid();
    const all = url.searchParams.get('all') === '1'; // editor: include nascosti
    if (all && !need('cassa.layout')) return forbid(); // solo chi personalizza la cassa vede gli elementi nascosti
    let sezioni = db.prepare('SELECT * FROM cassa_sezioni ORDER BY ordinamento, id').all();
    let pulsanti = db.prepare(`SELECT p.*, a.descrizione, a.prezzo, a.codice, a.barcode, a.reparto_id, r.colore reparto_colore
      FROM cassa_pulsanti p LEFT JOIN articoli a ON a.id=p.articolo_id LEFT JOIN reparti r ON r.id=a.reparto_id
      WHERE a.id IS NOT NULL ORDER BY p.ordinamento, p.id`).all();
    if (!all) { sezioni = sezioni.filter((s) => s.visibile); pulsanti = pulsanti.filter((p) => p.visibile); }
    return json(res, 200, { sezioni, pulsanti });
  }
  if (resource === 'cassa' && id === 'sezioni') {
    if (!need('cassa.layout')) return forbid();
    if (method === 'POST') {
      const b = await readBody(req);
      const n = (db.prepare('SELECT MAX(ordinamento) m FROM cassa_sezioni').get().m || 0) + 1;
      const sid = db.prepare('INSERT INTO cassa_sezioni (nome, parent_id, ordinamento, colore) VALUES (?,?,?,?)')
        .run(b.nome || 'Nuova sezione', b.parent_id || null, n, b.colore || '#0d9488').lastInsertRowid;
      return json(res, 201, db.prepare('SELECT * FROM cassa_sezioni WHERE id=?').get(sid));
    }
    if (method === 'PUT' && !sub) { // riordino: { ordine:[id,...] }
      const b = await readBody(req);
      (b.ordine || []).forEach((sezId, i) => db.prepare('UPDATE cassa_sezioni SET ordinamento=? WHERE id=?').run(i, Number(sezId)));
      return json(res, 200, { ok: true });
    }
    if (method === 'PUT' && sub) {
      const b = await readBody(req);
      const cur = db.prepare('SELECT * FROM cassa_sezioni WHERE id=?').get(Number(sub));
      if (!cur) return json(res, 404, { error: 'Sezione non trovata' });
      db.prepare('UPDATE cassa_sezioni SET nome=?, colore=?, visibile=?, parent_id=? WHERE id=?')
        .run(b.nome ?? cur.nome, b.colore ?? cur.colore, b.visibile === undefined ? cur.visibile : (b.visibile ? 1 : 0), b.parent_id === undefined ? cur.parent_id : (b.parent_id || null), Number(sub));
      return json(res, 200, db.prepare('SELECT * FROM cassa_sezioni WHERE id=?').get(Number(sub)));
    }
    if (method === 'DELETE' && sub) {
      db.prepare('DELETE FROM cassa_sezioni WHERE id=?').run(Number(sub));
      return json(res, 200, { ok: true });
    }
  }
  if (resource === 'cassa' && id === 'pulsanti') {
    if (!need('cassa.layout')) return forbid();
    if (method === 'POST') { // aggiunge articoli a una sezione: { sezione_id, articolo_ids:[] }
      const b = await readBody(req);
      const sez = Number(b.sezione_id);
      if (!db.prepare('SELECT 1 FROM cassa_sezioni WHERE id=?').get(sez)) return json(res, 400, { error: 'Sezione non valida' });
      let n = (db.prepare('SELECT MAX(ordinamento) m FROM cassa_pulsanti WHERE sezione_id=?').get(sez).m || 0);
      const ins = db.prepare('INSERT INTO cassa_pulsanti (sezione_id, articolo_id, ordinamento) VALUES (?,?,?)');
      for (const aid of (b.articolo_ids || [])) ins.run(sez, Number(aid), ++n);
      return json(res, 201, { ok: true });
    }
    if (method === 'PUT' && !sub) { // riordino/spostamento: { ordine:[{id,sezione_id}] }
      const b = await readBody(req);
      (b.ordine || []).forEach((it, i) => db.prepare('UPDATE cassa_pulsanti SET ordinamento=?, sezione_id=? WHERE id=?').run(i, Number(it.sezione_id), Number(it.id)));
      return json(res, 200, { ok: true });
    }
    if (method === 'PUT' && sub) {
      const b = await readBody(req);
      const cur = db.prepare('SELECT * FROM cassa_pulsanti WHERE id=?').get(Number(sub));
      if (!cur) return json(res, 404, { error: 'Pulsante non trovato' });
      db.prepare('UPDATE cassa_pulsanti SET visibile=?, etichetta=? WHERE id=?')
        .run(b.visibile === undefined ? cur.visibile : (b.visibile ? 1 : 0), b.etichetta ?? cur.etichetta, Number(sub));
      return json(res, 200, db.prepare('SELECT * FROM cassa_pulsanti WHERE id=?').get(Number(sub)));
    }
    if (method === 'DELETE' && sub) {
      db.prepare('DELETE FROM cassa_pulsanti WHERE id=?').run(Number(sub));
      return json(res, 200, { ok: true });
    }
  }

  // ---- LISTINI MULTIPLI ----
  if (resource === 'listini') {
    // Aggiornamento listino Logista: da URL configurato o testo incollato (aggiorna i prezzi base)
    if (id === 'aggiorna-logista' && method === 'POST') {
      if (!need('listini.manage')) return forbid();
      const b = await readBody(req);
      const imp = db.prepare('SELECT listino_url FROM impostazioni WHERE id=1').get() || {};
      let testo = b.testo || '';
      if (!testo && imp.listino_url) {
        try { const resp = await fetch(imp.listino_url); if (!resp.ok) throw new Error('HTTP ' + resp.status); testo = await resp.text(); }
        catch (e) { return json(res, 502, { error: 'Download listino fallito: ' + e.message }); }
      }
      if (!testo.trim()) return json(res, 400, { error: 'Nessun listino: configura un URL in Impostazioni o incolla il testo' });
      const righe = testo.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const impId = db.prepare('INSERT INTO importazioni (tipo, nome, creata_il, utente_id, operatore) VALUES (?,?,?,?,?)')
        .run('listino', b.nome || 'Aggiornamento listino', nowISO(), user.id, user.nome || user.username).lastInsertRowid;
      const findByCod = db.prepare('SELECT id FROM articoli WHERE codice=?');
      const updPrezzo = db.prepare('UPDATE articoli SET prezzo=? WHERE id=?');
      const insRiga = db.prepare('INSERT INTO importazioni_righe (importazione_id, codice, descrizione, prezzo, articolo_id) VALUES (?,?,?,?,?)');
      let aggiornati = 0;
      for (const riga of righe) {
        const c = riga.split(/[;,\t]/);
        const codice = (c[0] || '').trim(); const desc = (c[1] || '').trim();
        const nums = c.slice(2).map((x) => parseFloat(String(x).replace(',', '.'))).filter((x) => !Number.isNaN(x));
        const prezzo = nums.length ? nums[0] : 0;
        const art = codice ? findByCod.get(codice) : null;
        if (art && prezzo > 0) { updPrezzo.run(prezzo, art.id); aggiornati++; }
        insRiga.run(impId, codice || null, desc, prezzo, art ? art.id : null);
      }
      db.prepare('UPDATE importazioni SET n_righe=?, n_caricati=? WHERE id=?').run(righe.length, aggiornati, impId);
      return json(res, 200, { ok: true, aggiornati, righe: righe.length });
    }
    if (method === 'GET' && id && sub === 'prezzi') {
      if (!hasAny(user, ['listini.view', 'listini.manage'])) return forbid();
      const lis = db.prepare('SELECT * FROM listini WHERE id=?').get(Number(id));
      if (!lis) return json(res, 404, { error: 'non trovato' });
      const search = url.searchParams.get('search');
      let sql = `SELECT a.id articolo_id, a.descrizione, a.codice, a.prezzo prezzo_base, lp.prezzo prezzo_listino
        FROM articoli a LEFT JOIN listini_prezzi lp ON lp.articolo_id=a.id AND lp.listino_id=? WHERE a.attivo=1`;
      const p = [Number(id)];
      if (search) { sql += ' AND (a.descrizione LIKE ? OR a.codice LIKE ?)'; p.push(`%${search}%`, `%${search}%`); }
      sql += ' ORDER BY a.descrizione LIMIT 400';
      return json(res, 200, { listino: lis, righe: db.prepare(sql).all(...p) });
    }
    // Prezzi effettivi correnti per un elenco di articoli su un listino: la cassa
    // li usa per riallineare il carrello prima dell'incasso (guardia prezzi stantii).
    if (method === 'POST' && id === 'prezzi-correnti') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      const ids = (Array.isArray(b.articolo_ids) ? b.articolo_ids : []).map(Number).filter(Number.isInteger);
      const out = {};
      for (const aid of ids) {
        const p = prezzoCorrente(aid, b.listino_id ? Number(b.listino_id) : null);
        if (p != null) out[aid] = p;
      }
      return json(res, 200, out);
    }
    // Mappa override per la cassa: { articolo_id: prezzo }
    if (method === 'GET' && id && sub === 'mappa') {
      if (!need('cassa.use')) return forbid();
      const rows = db.prepare('SELECT articolo_id, prezzo FROM listini_prezzi WHERE listino_id=?').all(Number(id));
      return json(res, 200, Object.fromEntries(rows.map((r) => [r.articolo_id, r.prezzo])));
    }
    if (method === 'GET') {
      if (!hasAny(user, ['listini.view', 'listini.manage', 'cassa.use'])) return forbid();
      return json(res, 200, db.prepare('SELECT * FROM listini ORDER BY predefinito DESC, ordinamento, nome').all());
    }
    if (method === 'PUT' && id && sub === 'prezzo') {
      if (!need('listini.manage')) return forbid();
      const b = await readBody(req);
      const lis = db.prepare('SELECT * FROM listini WHERE id=?').get(Number(id));
      const aid = Number(b.articolo_id); const prezzo = Number(b.prezzo) || 0;
      if (lis && lis.predefinito) { db.prepare('UPDATE articoli SET prezzo=? WHERE id=?').run(prezzo, aid); }
      else if (!prezzo) { db.prepare('DELETE FROM listini_prezzi WHERE listino_id=? AND articolo_id=?').run(Number(id), aid); }
      else db.prepare(`INSERT INTO listini_prezzi (listino_id, articolo_id, prezzo) VALUES (?,?,?)
        ON CONFLICT(listino_id, articolo_id) DO UPDATE SET prezzo=?`).run(Number(id), aid, prezzo, prezzo);
      return json(res, 200, { ok: true });
    }
    if (method === 'POST') {
      if (!need('listini.manage')) return forbid();
      const b = await readBody(req);
      const r = db.prepare('INSERT INTO listini (nome, ordinamento) VALUES (?, ?)').run(b.nome || 'Nuovo listino', 0);
      return json(res, 201, db.prepare('SELECT * FROM listini WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'PUT' && id) {
      if (!need('listini.manage')) return forbid();
      const b = await readBody(req);
      db.prepare('UPDATE listini SET nome=? WHERE id=?').run(b.nome, Number(id));
      return json(res, 200, db.prepare('SELECT * FROM listini WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      if (!need('listini.manage')) return forbid();
      const lis = db.prepare('SELECT * FROM listini WHERE id=?').get(Number(id));
      if (lis && lis.predefinito) return json(res, 409, { error: 'Il listino base non è eliminabile' });
      if (lis && lis.is_tavoli) return json(res, 409, { error: 'Il listino Tavoli non è eliminabile' });
      db.prepare('DELETE FROM listini WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- CONTI / TAVOLI ----
  if (resource === 'conti') {
    if (!need('cassa.conti')) return forbid();
    const salvaRighe = (contoId, righe) => {
      db.prepare('DELETE FROM conti_righe WHERE conto_id=?').run(contoId);
      const ins = db.prepare('INSERT INTO conti_righe (conto_id, articolo_id, descrizione, prezzo, quantita, sconto, reparto_id) VALUES (?,?,?,?,?,?,?)');
      const artEsiste = db.prepare('SELECT 1 FROM articoli WHERE id=?');
      // Articoli eliminati da un'altra postazione: la riga resta (descrizione+prezzo) senza riferimento.
      for (const r of (righe || [])) ins.run(contoId, r.articolo_id && artEsiste.get(r.articolo_id) ? r.articolo_id : null, r.descrizione, Number(r.prezzo), Number(r.quantita), Number(r.sconto) || 0, r.reparto_id || null);
    };
    // Guardia multi-postazione: il conto deve esistere ed essere ancora aperto.
    const contoAperto = (cid) => {
      const c = db.prepare('SELECT id, stato FROM conti WHERE id=?').get(Number(cid));
      if (!c) return { err: [404, 'Conto inesistente (eliminato da un\'altra postazione?)'] };
      if (c.stato !== 'aperto') return { err: [409, 'Conto già chiuso da un\'altra postazione'] };
      return { c };
    };
    // Configurazione tavoli + occupazione, per la griglia touch in cassa.
    if (method === 'GET' && id === 'tavoli') {
      const imp = db.prepare('SELECT num_tavoli FROM impostazioni WHERE id=1').get() || {};
      const lt = db.prepare('SELECT id FROM listini WHERE is_tavoli=1 ORDER BY id LIMIT 1').get();
      const rows = db.prepare(`SELECT c.id conto_id, c.tavolo, c.nome, c.operatore,
        COALESCE((SELECT SUM(prezzo*quantita - sconto) FROM conti_righe WHERE conto_id=c.id),0) totale,
        (SELECT COUNT(*) FROM conti_righe WHERE conto_id=c.id) n_righe
        FROM conti c WHERE c.stato='aperto' AND c.tavolo IS NOT NULL`).all();
      const occupati = {};
      for (const r of rows) occupati[r.tavolo] = { conto_id: r.conto_id, nome: r.nome, totale: r.totale, n_righe: r.n_righe, operatore: r.operatore };
      return json(res, 200, { num_tavoli: Number(imp.num_tavoli) || 20, listino_tavoli_id: lt ? lt.id : null, occupati });
    }
    if (method === 'GET' && id) {
      const c = db.prepare('SELECT * FROM conti WHERE id=?').get(Number(id));
      if (!c) return json(res, 404, { error: 'non trovato' });
      c.righe = db.prepare('SELECT * FROM conti_righe WHERE conto_id=?').all(Number(id));
      return json(res, 200, c);
    }
    if (method === 'GET') {
      const rows = db.prepare(`SELECT c.*, COALESCE((SELECT SUM(prezzo*quantita - sconto) FROM conti_righe WHERE conto_id=c.id),0) totale,
        (SELECT COUNT(*) FROM conti_righe WHERE conto_id=c.id) n_righe FROM conti c WHERE c.stato='aperto' ORDER BY c.id DESC`).all();
      return json(res, 200, rows);
    }
    if (method === 'POST' && !id) {
      const b = await readBody(req);
      const tavolo = b.tavolo != null && b.tavolo !== '' ? Number(b.tavolo) : null;
      // Un solo conto aperto per tavolo.
      if (tavolo != null) {
        const esiste = db.prepare("SELECT id FROM conti WHERE stato='aperto' AND tavolo=?").get(tavolo);
        if (esiste) return json(res, 409, { error: 'Tavolo già aperto', conto_id: esiste.id });
      }
      const cid = tx(() => {
        const cid = db.prepare('INSERT INTO conti (nome, coperti, tavolo, creata_il, utente_id, operatore) VALUES (?,?,?,?,?,?)')
          .run(b.nome || 'Conto', Number(b.coperti) || 0, tavolo, nowISO(), user.id, user.nome || user.username).lastInsertRowid;
        salvaRighe(cid, b.righe);
        return cid;
      });
      return json(res, 201, db.prepare('SELECT * FROM conti WHERE id=?').get(cid));
    }
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      const g = contoAperto(id);
      if (g.err) return json(res, g.err[0], { error: g.err[1] });
      // Lock ottimistico: se il client dichiara la versione che aveva letto, il
      // salvataggio passa solo se nessun'altra postazione ha modificato nel frattempo.
      const nuovaVersione = tx(() => {
        const cond = b.versione !== undefined ? ' AND versione=?' : '';
        const args = [b.nome, Number(b.coperti) || 0];
        let sql;
        if (b.tavolo !== undefined) {
          sql = 'UPDATE conti SET nome=?, coperti=?, tavolo=?, versione=versione+1 WHERE id=?' + cond;
          args.push(b.tavolo != null && b.tavolo !== '' ? Number(b.tavolo) : null);
        } else {
          sql = 'UPDATE conti SET nome=?, coperti=?, versione=versione+1 WHERE id=?' + cond;
        }
        args.push(Number(id));
        if (b.versione !== undefined) args.push(Number(b.versione));
        if (!db.prepare(sql).run(...args).changes) return null; // versione superata
        if (Array.isArray(b.righe)) salvaRighe(Number(id), b.righe);
        return db.prepare('SELECT versione FROM conti WHERE id=?').get(Number(id)).versione;
      });
      if (nuovaVersione === null) return json(res, 409, { error: 'Conto modificato da un\'altra postazione: riprendilo per vedere la versione aggiornata' });
      return json(res, 200, { ok: true, versione: nuovaVersione });
    }
    // Chiusura conto → genera la vendita e segna il conto chiuso
    if (method === 'POST' && id && sub === 'chiudi') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      const g = contoAperto(id);
      if (g.err) return json(res, g.err[0], { error: g.err[1] });
      const righe = db.prepare('SELECT * FROM conti_righe WHERE conto_id=?').all(Number(id));
      if (!righe.length) return json(res, 400, { error: 'Conto vuoto' });
      const scontoTot = Math.max(0, Number(b.sconto_totale) || 0);
      let totale = righe.reduce((s, r) => s + r.prezzo * r.quantita - r.sconto, 0);
      totale = Math.max(0, totale - scontoTot);
      const op = user.nome || user.username;
      // In transazione, con ricontrollo dello stato DENTRO la transazione: due
      // chiusure simultanee dello stesso conto non possono generare due vendite.
      let esito;
      try {
        esito = tx(() => {
          // Con la versione dichiarata dal client, la chiusura passa solo se il conto
          // non è stato modificato da altri dopo l'ultima lettura/salvataggio.
          const upd = b.versione !== undefined
            ? db.prepare("UPDATE conti SET stato='chiuso', chiuso_il=? WHERE id=? AND stato='aperto' AND versione=?").run(nowISO(), Number(id), Number(b.versione))
            : db.prepare("UPDATE conti SET stato='chiuso', chiuso_il=? WHERE id=? AND stato='aperto'").run(nowISO(), Number(id));
          if (!upd.changes) return null; // chiuso o modificato nel frattempo da un'altra postazione
          const vid = db.prepare('INSERT INTO vendite (creata_il, totale, sconto, metodo_pagamento, utente_id, operatore) VALUES (?,?,?,?,?,?)')
            .run(nowISO(), totale, scontoTot, b.metodo_pagamento || 'contanti', user.id, op).lastInsertRowid;
          const insR = db.prepare('INSERT INTO vendite_righe (vendita_id, articolo_id, descrizione, prezzo, quantita, sconto, reparto_id) VALUES (?,?,?,?,?,?,?)');
          const artEsiste = db.prepare('SELECT 1 FROM articoli WHERE id=?');
          for (const r of righe) {
            const aid = r.articolo_id && artEsiste.get(r.articolo_id) ? r.articolo_id : null;
            insR.run(vid, aid, r.descrizione, r.prezzo, r.quantita, r.sconto, r.reparto_id);
            if (aid) { db.prepare('UPDATE articoli SET giacenza=giacenza-? WHERE id=?').run(r.quantita, aid); logMagazzino(aid, 'vendita', -r.quantita, null, 'Vendita #' + vid, op); }
          }
          return { id: vid, totale };
        });
      } catch (e) { return json(res, 500, { error: 'Chiusura fallita: ' + e.message }); }
      if (!esito) {
        const dopo = db.prepare('SELECT stato FROM conti WHERE id=?').get(Number(id));
        return json(res, 409, { error: dopo && dopo.stato === 'aperto'
          ? 'Conto modificato da un\'altra postazione: riprendilo e riprova'
          : 'Conto già chiuso da un\'altra postazione' });
      }
      return json(res, 200, esito);
    }
    if (method === 'DELETE' && id) {
      db.prepare('DELETE FROM conti WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- CASHLOGY (cassa automatica) ----
  if (resource === 'cashlogy') {
    if (id === 'config' && method === 'GET') {
      if (!need('cassa.use')) return forbid();
      const c = cashlogy.config();
      return json(res, 200, { attivo: c.attivo, modo: c.modo });
    }
    if (id === 'test' && method === 'GET') {
      if (!need('impostazioni.manage')) return forbid();
      const q = url.searchParams, over = {};
      if (q.has('modo')) over.modo = q.get('modo');
      if (q.has('host')) over.host = q.get('host');
      if (q.has('port')) over.port = Number(q.get('port'));
      if (q.has('connector_path')) over.connectorPath = q.get('connector_path');
      if (q.has('autostart')) over.autostart = q.get('autostart') === '1' || q.get('autostart') === 'true';
      return json(res, 200, await cashlogy.test(over));
    }
    if (id === 'paga' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await cashlogy.avviaPagamento(Number(b.importo) || 0));
    }
    if (id === 'stato' && method === 'GET') {
      if (!need('cassa.use')) return forbid();
      return json(res, 200, cashlogy.stato(url.searchParams.get('s')));
    }
    if (id === 'simula' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, cashlogy.simulaVersamento(b.s, Number(b.importo) || 0));
    }
    if (id === 'conferma' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await cashlogy.conferma(b.s));
    }
    if (id === 'annulla' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await cashlogy.annulla(b.s));
    }
    if (id === 'eroga' && method === 'POST') {
      if (!need('cassa.reso')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await cashlogy.eroga(Number(b.importo) || 0));
    }
  }

  // ---- POS (pagamento con carta, Nexi/Ingenico via MobilePosAdapter) ----
  if (resource === 'pos') {
    if (id === 'config' && method === 'GET') {
      if (!need('cassa.use')) return forbid();
      const c = pos.config();
      return json(res, 200, { attivo: c.attivo, modo: c.modo });
    }
    if (id === 'test' && method === 'GET') {
      if (!need('impostazioni.manage')) return forbid();
      const q = url.searchParams, over = {};
      if (q.has('modo')) over.modo = q.get('modo');
      if (q.has('host')) over.host = q.get('host');
      if (q.has('port')) over.port = Number(q.get('port'));
      if (q.has('path')) over.cartella = q.get('path');
      return json(res, 200, await pos.test(over));
    }
    if (id === 'paga' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await pos.avviaPagamento(Number(b.importo) || 0));
    }
    if (id === 'stato' && method === 'GET') {
      if (!need('cassa.use')) return forbid();
      return json(res, 200, pos.stato(url.searchParams.get('s')));
    }
    if (id === 'simula' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, pos.simulaEsito(b.s, b.esito));
    }
    if (id === 'annulla' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await pos.annulla(b.s));
    }
  }

  // ---- CASSA FISCALE / RT (documento commerciale) ----
  if (resource === 'fiscale') {
    if (id === 'config' && method === 'GET') {
      if (!need('cassa.use')) return forbid();
      const c = fiscale.config();
      return json(res, 200, { attivo: c.attivo, modo: c.modo });
    }
    if (id === 'test' && method === 'GET') {
      if (!need('impostazioni.manage')) return forbid();
      const q = url.searchParams, over = {};
      if (q.has('modo')) over.modo = q.get('modo');
      if (q.has('host')) over.host = q.get('host');
      if (q.has('port')) over.port = Number(q.get('port'));
      return json(res, 200, await fiscale.test(over));
    }
    if (id === 'emetti' && method === 'POST') {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      return json(res, 200, await fiscale.emetti(Number(b.vendita_id) || 0));
    }
    if (id === 'chiusura-z' && method === 'POST') {
      if (!need('cassa.chiusura')) return forbid();
      return json(res, 200, await fiscale.chiusuraZ());
    }
  }

  // ---- COMANDE (invio ticket cucina/bar) ----
  if (resource === 'comande') {
    if (method === 'POST' && !id) {
      if (!need('cassa.use')) return forbid();
      const b = await readBody(req);
      const ora = new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
      return json(res, 200, await comande.inviaComande({ tavolo: b.tavolo, righe: b.righe || [], operatore: user.nome || user.username, ora }));
    }
  }

  // ---- STAMPANTI COMANDA (stazioni cucina/bar) ----
  if (resource === 'comande-stampanti') {
    if (method === 'GET') {
      if (!hasAny(user, ['cassa.use', 'cassa.layout', 'reparti.view'])) return forbid();
      return json(res, 200, comande.stampanti());
    }
    if (!need('cassa.layout')) return forbid();   // gestione = personalizzazione
    if (method === 'POST') {
      const b = await readBody(req);
      const r = db.prepare('INSERT INTO comande_stampanti (nome, host, port, attiva) VALUES (?,?,?,1)')
        .run((b.nome || '').trim() || 'Stazione', (b.host || '').trim() || null, Number(b.port) || 9100);
      return json(res, 201, db.prepare('SELECT * FROM comande_stampanti WHERE id=?').get(r.lastInsertRowid));
    }
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      const cur = db.prepare('SELECT * FROM comande_stampanti WHERE id=?').get(Number(id));
      if (!cur) return json(res, 404, { error: 'non trovata' });
      db.prepare('UPDATE comande_stampanti SET nome=?, host=?, port=?, attiva=? WHERE id=?').run(
        b.nome !== undefined ? (String(b.nome).trim() || cur.nome) : cur.nome,
        b.host !== undefined ? ((b.host || '').trim() || null) : cur.host,
        b.port !== undefined ? (Number(b.port) || 9100) : cur.port,
        b.attiva !== undefined ? (b.attiva ? 1 : 0) : cur.attiva, Number(id));
      return json(res, 200, db.prepare('SELECT * FROM comande_stampanti WHERE id=?').get(Number(id)));
    }
    if (method === 'DELETE' && id) {
      db.prepare('UPDATE reparti SET comanda_stampante_id=NULL WHERE comanda_stampante_id=?').run(Number(id));
      db.prepare('DELETE FROM comande_stampanti WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  // ---- UTENTI (solo admin: utenti.manage) ----
  if (resource === 'utenti') {
    if (!need('utenti.manage')) return forbid();
    if (method === 'GET') return json(res, 200, db.prepare('SELECT * FROM utenti ORDER BY ruolo, username').all().map(utentePubblico));
    if (method === 'POST') {
      const b = await readBody(req);
      const username = String(b.username || '').trim();
      if (!username || !b.password) return json(res, 400, { error: 'Username e password obbligatori' });
      if (db.prepare('SELECT 1 FROM utenti WHERE username=?').get(username)) return json(res, 409, { error: 'Username già esistente' });
      const ruolo = b.ruolo === 'admin' ? 'admin' : 'standard';
      const permessi = ruolo === 'admin' ? '[]' : JSON.stringify(sanitizzaPermessi(b.permessi));
      const r = db.prepare('INSERT INTO utenti (username, nome, password_hash, ruolo, permessi, attivo, creato_il) VALUES (?,?,?,?,?,1,?)')
        .run(username, b.nome || '', hashPassword(b.password), ruolo, permessi, nowISO());
      return json(res, 201, utentePubblico(db.prepare('SELECT * FROM utenti WHERE id=?').get(r.lastInsertRowid)));
    }
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      const target = db.prepare('SELECT * FROM utenti WHERE id=?').get(Number(id));
      if (!target) return json(res, 404, { error: 'Utente non trovato' });
      const ruolo = b.ruolo === 'admin' ? 'admin' : 'standard';
      // Non lasciare il sistema senza amministratori.
      if (target.ruolo === 'admin' && ruolo !== 'admin') {
        const nAdmin = db.prepare("SELECT COUNT(*) n FROM utenti WHERE ruolo='admin' AND attivo=1").get().n;
        if (nAdmin <= 1) return json(res, 409, { error: 'Deve restare almeno un amministratore' });
      }
      const permessi = ruolo === 'admin' ? '[]' : JSON.stringify(sanitizzaPermessi(b.permessi));
      db.prepare('UPDATE utenti SET nome=?, ruolo=?, permessi=?, attivo=? WHERE id=?')
        .run(b.nome ?? target.nome, ruolo, permessi, b.attivo === false ? 0 : 1, Number(id));
      if (b.password) db.prepare('UPDATE utenti SET password_hash=? WHERE id=?').run(hashPassword(b.password), Number(id));
      destroySessionsOfUser(Number(id)); // i permessi cambiati richiedono nuovo login
      return json(res, 200, utentePubblico(db.prepare('SELECT * FROM utenti WHERE id=?').get(Number(id))));
    }
    if (method === 'DELETE' && id) {
      if (Number(id) === user.id) return json(res, 409, { error: 'Non puoi eliminare te stesso' });
      const target = db.prepare('SELECT * FROM utenti WHERE id=?').get(Number(id));
      if (target && target.ruolo === 'admin') {
        const nAdmin = db.prepare("SELECT COUNT(*) n FROM utenti WHERE ruolo='admin' AND attivo=1").get().n;
        if (nAdmin <= 1) return json(res, 409, { error: 'Deve restare almeno un amministratore' });
      }
      destroySessionsOfUser(Number(id));
      db.prepare('DELETE FROM utenti WHERE id=?').run(Number(id));
      return json(res, 200, { ok: true });
    }
  }

  return json(res, 404, { error: 'endpoint non trovato' });
}

// Accetta solo chiavi di permesso reali e assegnabili (mai adminOnly).
function sanitizzaPermessi(list) {
  const valide = new Set(assegnabili().map((p) => p.key));
  return (Array.isArray(list) ? list : []).filter((k) => valide.has(k));
}

// --- static -----------------------------------------------------------------
async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = normalize(join(PUBLIC, rel));
  if (!filePath.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    try { const html = await readFile(join(PUBLIC, 'index.html')); res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(html); }
    catch { res.writeHead(404); res.end('Not found'); }
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return await serveStatic(req, res, url);
  } catch (err) {
    console.error(err);
    json(res, 500, { error: 'Errore interno', detail: String(err.message || err) });
  }
}).listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address);
  console.log(`\n  Zen-Store — gestionale cassa`);
  console.log(`  ▸ Su questo PC:      http://localhost:${PORT}`);
  for (const ip of lan) console.log(`  ▸ Dai client in rete: http://${ip}:${PORT}`);
  console.log(`  ▸ Accessi demo: admin/admin (amministratore) · cassa/cassa (operatore)`);
  console.log(`\n  Per fermare il server: chiudi questa finestra (o premi Ctrl+C).\n`);
  programmaBackup();   // avvia il backup automatico periodico
  programmaAggiornamenti();   // avvia il controllo automatico degli aggiornamenti
  // Apertura automatica del browser (solo quando avviato dai launcher: OPEN=1).
  if (process.env.OPEN === '1') {
    const url = `http://localhost:${PORT}`;
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    import('node:child_process').then(({ spawn }) => { try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); } catch {} });
  }
});
