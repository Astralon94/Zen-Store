// Data layer — SQLite nativo di Node (node:sqlite), nessuna dipendenza esterna.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, '..', 'data', 'zenstore.db');
const BACKUP_DIR = join(__dirname, '..', 'data', 'backups');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

// Esegue fn dentro una transazione: commit al ritorno, rollback se lancia.
// Da usare per ogni scrittura multi-statement (vendite, chiusura conti, righe),
// così un errore a metà non lascia dati parziali nel database.
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}

// Backup del database: consolida il WAL e copia il file .db in data/backups/,
// mantenendo solo gli ultimi `keep` backup. Ritorna { file, size }.
export function backupDatabase(keep = 30) {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');
  const dest = join(BACKUP_DIR, `zenstore-${stamp}.db`);
  copyFileSync(DB_PATH, dest);
  // retention
  const files = readdirSync(BACKUP_DIR).filter((f) => /^zenstore-.*\.db$/.test(f)).sort();
  while (files.length > keep) { try { unlinkSync(join(BACKUP_DIR, files.shift())); } catch {} }
  return { file: `zenstore-${stamp}.db`, size: statSync(dest).size };
}
// Elenco dei backup presenti (più recenti prima).
export function listBackups() {
  try {
    return readdirSync(BACKUP_DIR).filter((f) => /^zenstore-.*\.db$/.test(f))
      .map((f) => ({ file: f, size: statSync(join(BACKUP_DIR, f)).size, mtime: statSync(join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
}
export { BACKUP_DIR };

db.exec(`
  CREATE TABLE IF NOT EXISTS utenti (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    UNIQUE NOT NULL,
    nome          TEXT,
    password_hash TEXT    NOT NULL,
    ruolo         TEXT    NOT NULL DEFAULT 'standard',  -- admin | standard
    permessi      TEXT    NOT NULL DEFAULT '[]',        -- JSON array di chiavi permesso
    attivo        INTEGER NOT NULL DEFAULT 1,
    creato_il     TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reparti (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    nome           TEXT    NOT NULL,
    colore         TEXT    NOT NULL DEFAULT '#0d9488',
    natura_fiscale TEXT    NOT NULL DEFAULT 'IVA',
    aliquota_iva   REAL    NOT NULL DEFAULT 22,
    ordinamento    INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS articoli (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    codice      TEXT,
    barcode     TEXT,
    descrizione TEXT    NOT NULL,
    prezzo      REAL    NOT NULL DEFAULT 0,
    giacenza    REAL    NOT NULL DEFAULT 0,
    sotto_scorta REAL   NOT NULL DEFAULT 0,   -- livello di riordino
    reparto_id  INTEGER REFERENCES reparti(id),
    attivo      INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_articoli_barcode ON articoli(barcode);
  CREATE INDEX IF NOT EXISTS idx_articoli_reparto ON articoli(reparto_id);

  CREATE TABLE IF NOT EXISTS vendite (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    creata_il         TEXT    NOT NULL,
    totale            REAL    NOT NULL,
    sconto            REAL    NOT NULL DEFAULT 0,   -- sconto complessivo applicato
    metodo_pagamento  TEXT    NOT NULL DEFAULT 'contanti',
    utente_id         INTEGER REFERENCES utenti(id),
    operatore         TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_vendite_data ON vendite(creata_il);

  CREATE TABLE IF NOT EXISTS vendite_righe (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    vendita_id  INTEGER NOT NULL REFERENCES vendite(id) ON DELETE CASCADE,
    articolo_id INTEGER REFERENCES articoli(id),
    descrizione TEXT    NOT NULL,
    prezzo      REAL    NOT NULL,
    quantita    REAL    NOT NULL,
    sconto      REAL    NOT NULL DEFAULT 0,   -- sconto sulla riga (in €)
    reparto_id  INTEGER
  );

  -- Movimenti di cassa non legati a vendite (fondo cassa): prelievo | versamento
  CREATE TABLE IF NOT EXISTS movimenti_cassa (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    creata_il  TEXT    NOT NULL,
    tipo       TEXT    NOT NULL,              -- prelievo | versamento
    importo    REAL    NOT NULL,
    causale    TEXT,
    utente_id  INTEGER REFERENCES utenti(id),
    operatore  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_movcassa_data ON movimenti_cassa(creata_il);

  -- Chiusure di cassa giornaliere (riepilogo non fiscale)
  CREATE TABLE IF NOT EXISTS chiusure (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    data              TEXT    NOT NULL,        -- giorno di riferimento (YYYY-MM-DD)
    creata_il         TEXT    NOT NULL,
    utente_id         INTEGER REFERENCES utenti(id),
    operatore         TEXT,
    num_scontrini     INTEGER NOT NULL DEFAULT 0,
    totale            REAL    NOT NULL DEFAULT 0,
    tot_contanti      REAL    NOT NULL DEFAULT 0,
    tot_carta         REAL    NOT NULL DEFAULT 0,
    tot_altro         REAL    NOT NULL DEFAULT 0,
    versamenti        REAL    NOT NULL DEFAULT 0,
    prelievi          REAL    NOT NULL DEFAULT 0,
    contante_atteso   REAL    NOT NULL DEFAULT 0,
    contante_contato  REAL    NOT NULL DEFAULT 0,
    differenza        REAL    NOT NULL DEFAULT 0,
    dettaglio         TEXT                     -- JSON con riepilogo per reparto
  );

  CREATE TABLE IF NOT EXISTS clienti (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ragione_sociale TEXT NOT NULL,
    piva TEXT, cf TEXT, indirizzo TEXT, cap TEXT, comune TEXT, prov TEXT,
    telefono TEXT, email TEXT, note TEXT, creato_il TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS fornitori (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ragione_sociale TEXT NOT NULL,
    piva TEXT, cf TEXT, indirizzo TEXT, cap TEXT, comune TEXT, prov TEXT,
    telefono TEXT, email TEXT, note TEXT, creato_il TEXT NOT NULL
  );

  -- Impostazioni azienda (riga singola id=1)
  CREATE TABLE IF NOT EXISTS impostazioni (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    ragione_sociale TEXT, piva TEXT, cf TEXT, indirizzo TEXT, cap TEXT, comune TEXT, prov TEXT,
    telefono TEXT, email TEXT, logo TEXT
  );

  -- Storico movimenti di magazzino
  CREATE TABLE IF NOT EXISTS magazzino_movimenti (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    creata_il TEXT NOT NULL,
    articolo_id INTEGER REFERENCES articoli(id),
    descrizione TEXT,
    tipo TEXT NOT NULL,               -- carico | scarico | rettifica | vendita | reso | ordine
    quantita REAL NOT NULL,           -- positiva=entra, negativa=esce
    giacenza_dopo REAL,
    causale TEXT, riferimento TEXT,
    operatore TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_magmov_art ON magazzino_movimenti(articolo_id);

  -- Codici a barre multipli per articolo
  CREATE TABLE IF NOT EXISTS articoli_barcodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    articolo_id INTEGER NOT NULL REFERENCES articoli(id) ON DELETE CASCADE,
    barcode TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_artbc ON articoli_barcodes(barcode);

  -- Ordini a fornitori
  CREATE TABLE IF NOT EXISTS ordini (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    numero INTEGER, anno INTEGER, data TEXT NOT NULL,
    fornitore_id INTEGER REFERENCES fornitori(id), fornitore_nome TEXT,
    stato TEXT NOT NULL DEFAULT 'bozza',   -- bozza | inviato | ricevuto | parziale
    note TEXT, creata_il TEXT NOT NULL, utente_id INTEGER, operatore TEXT
  );
  CREATE TABLE IF NOT EXISTS ordini_righe (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ordine_id INTEGER NOT NULL REFERENCES ordini(id) ON DELETE CASCADE,
    articolo_id INTEGER REFERENCES articoli(id),
    descrizione TEXT NOT NULL, qta_ordinata REAL NOT NULL DEFAULT 0,
    qta_ricevuta REAL NOT NULL DEFAULT 0, prezzo REAL NOT NULL DEFAULT 0
  );

  -- Documenti di vendita (fattura | ricevuta | preventivo)
  CREATE TABLE IF NOT EXISTS documenti (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tipo TEXT NOT NULL, numero INTEGER, anno INTEGER, data TEXT NOT NULL,
    cliente_id INTEGER REFERENCES clienti(id), cliente_nome TEXT, cliente_piva TEXT,
    imponibile REAL NOT NULL DEFAULT 0, iva REAL NOT NULL DEFAULT 0, totale REAL NOT NULL DEFAULT 0,
    note TEXT, creata_il TEXT NOT NULL, utente_id INTEGER, operatore TEXT
  );
  CREATE TABLE IF NOT EXISTS documenti_righe (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    documento_id INTEGER NOT NULL REFERENCES documenti(id) ON DELETE CASCADE,
    descrizione TEXT NOT NULL, quantita REAL NOT NULL DEFAULT 1,
    prezzo REAL NOT NULL DEFAULT 0, aliquota_iva REAL NOT NULL DEFAULT 22
  );

  -- Credito clienti (sospesi): addebito da vendita a credito, accredito da incasso
  CREATE TABLE IF NOT EXISTS credito_movimenti (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    creata_il TEXT NOT NULL, cliente_id INTEGER NOT NULL REFERENCES clienti(id),
    tipo TEXT NOT NULL,               -- addebito | accredito
    importo REAL NOT NULL, causale TEXT, vendita_id INTEGER, operatore TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_credito_cli ON credito_movimenti(cliente_id);

  -- Multi-magazzino: il magazzino 'vendita' usa articoli.giacenza; i secondari usano 'giacenze'
  CREATE TABLE IF NOT EXISTS magazzini (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    tipo TEXT NOT NULL DEFAULT 'secondario',   -- vendita | secondario
    ordinamento INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS giacenze (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    articolo_id INTEGER NOT NULL REFERENCES articoli(id) ON DELETE CASCADE,
    magazzino_id INTEGER NOT NULL REFERENCES magazzini(id) ON DELETE CASCADE,
    quantita REAL NOT NULL DEFAULT 0,
    UNIQUE(articolo_id, magazzino_id)
  );
  CREATE INDEX IF NOT EXISTS idx_giacenze_art ON giacenze(articolo_id);

  -- Layout personalizzabile della cassa: sezioni (con sotto-sezioni) e pulsanti prodotto
  CREATE TABLE IF NOT EXISTS cassa_sezioni (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL, parent_id INTEGER REFERENCES cassa_sezioni(id) ON DELETE CASCADE,
    ordinamento INTEGER NOT NULL DEFAULT 0, visibile INTEGER NOT NULL DEFAULT 1,
    colore TEXT NOT NULL DEFAULT '#0d9488'
  );
  CREATE TABLE IF NOT EXISTS cassa_pulsanti (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sezione_id INTEGER NOT NULL REFERENCES cassa_sezioni(id) ON DELETE CASCADE,
    articolo_id INTEGER REFERENCES articoli(id) ON DELETE CASCADE,
    ordinamento INTEGER NOT NULL DEFAULT 0, visibile INTEGER NOT NULL DEFAULT 1, etichetta TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_pulsanti_sez ON cassa_pulsanti(sezione_id);

  -- Importazioni massive (bolla/fattura Logista): con storico e possibilità di annullo
  CREATE TABLE IF NOT EXISTS importazioni (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tipo TEXT NOT NULL DEFAULT 'bolla',        -- bolla | fattura | listino
    nome TEXT, magazzino_id INTEGER,
    n_righe INTEGER NOT NULL DEFAULT 0, n_creati INTEGER NOT NULL DEFAULT 0, n_caricati INTEGER NOT NULL DEFAULT 0,
    annullata INTEGER NOT NULL DEFAULT 0,
    creata_il TEXT NOT NULL, utente_id INTEGER, operatore TEXT
  );
  CREATE TABLE IF NOT EXISTS importazioni_righe (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    importazione_id INTEGER NOT NULL REFERENCES importazioni(id) ON DELETE CASCADE,
    codice TEXT, descrizione TEXT, quantita REAL DEFAULT 0, prezzo REAL DEFAULT 0,
    articolo_id INTEGER, creato INTEGER NOT NULL DEFAULT 0, qta_caricata REAL NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_imprighe ON importazioni_righe(importazione_id);

  -- Listini multipli: il listino 'predefinito' usa articoli.prezzo; gli altri sovrascrivono in listini_prezzi
  CREATE TABLE IF NOT EXISTS listini (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL, predefinito INTEGER NOT NULL DEFAULT 0, ordinamento INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS listini_prezzi (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listino_id INTEGER NOT NULL REFERENCES listini(id) ON DELETE CASCADE,
    articolo_id INTEGER NOT NULL REFERENCES articoli(id) ON DELETE CASCADE,
    prezzo REAL NOT NULL DEFAULT 0, UNIQUE(listino_id, articolo_id)
  );

  -- Conti / Tavoli: scontrini parcheggiati e riapribili
  CREATE TABLE IF NOT EXISTS conti (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL, stato TEXT NOT NULL DEFAULT 'aperto',   -- aperto | chiuso
    coperti INTEGER NOT NULL DEFAULT 0,
    creata_il TEXT NOT NULL, chiuso_il TEXT, utente_id INTEGER, operatore TEXT
  );
  CREATE TABLE IF NOT EXISTS conti_righe (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conto_id INTEGER NOT NULL REFERENCES conti(id) ON DELETE CASCADE,
    articolo_id INTEGER, descrizione TEXT NOT NULL, prezzo REAL NOT NULL,
    quantita REAL NOT NULL, sconto REAL NOT NULL DEFAULT 0, reparto_id INTEGER
  );

  -- Comande: stazioni di stampa (cucina, bar, ...) verso stampanti ESC/POS di rete
  CREATE TABLE IF NOT EXISTS comande_stampanti (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    host TEXT,                               -- IP stampante (vuoto = simulatore, non invia)
    port INTEGER NOT NULL DEFAULT 9100,
    attiva INTEGER NOT NULL DEFAULT 1
  );

  -- Movimenti di cassa: pulsanti rapidi personalizzabili (operazioni preconfigurate)
  CREATE TABLE IF NOT EXISTS movimenti_preset (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    categoria TEXT NOT NULL,                 -- versamento|incasso|prelievo|vincita|spesa
    servizio TEXT,
    chiedi_fornitore INTEGER NOT NULL DEFAULT 0,  -- 1 = chiede il fornitore prima dell'importo
    ordinamento INTEGER NOT NULL DEFAULT 0,
    visibile INTEGER NOT NULL DEFAULT 1
  );

  -- Gratta e Vinci: pacchi (mazzette) per serie, con attivazione, resa invenduti e rendicontazione AAMS.
  CREATE TABLE IF NOT EXISTS gratta_pacchi (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serie TEXT,                              -- serie/lotto AAMS del pacco
    descrizione TEXT NOT NULL,               -- nome del gioco/taglio (es. "Il Miliardario 5€")
    prezzo REAL NOT NULL DEFAULT 0,          -- valore facciale del singolo biglietto
    n_biglietti INTEGER NOT NULL DEFAULT 0,  -- biglietti nel pacco
    num_primo TEXT,                          -- primo numero progressivo (opzionale)
    num_ultimo TEXT,                         -- ultimo numero progressivo (opzionale)
    aggio REAL NOT NULL DEFAULT 0,           -- % di aggio/compenso sul venduto
    stato TEXT NOT NULL DEFAULT 'caricato',  -- caricato|attivo|reso|esaurito
    biglietti_venduti INTEGER NOT NULL DEFAULT 0,
    biglietti_resi INTEGER NOT NULL DEFAULT 0,
    attivato_il TEXT,
    reso_il TEXT,
    note TEXT,
    creata_il TEXT,
    operatore TEXT
  );
`);

// Migrazione leggera: aggiunge colonne mancanti a DB creati con versioni precedenti.
function ensureColumn(table, col, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
// Numero di reparto sulla cassa fiscale Ditron (null = mappatura automatica per aliquota/natura).
ensureColumn('reparti', 'ditron_rep', 'ditron_rep INTEGER');
// Stazione comanda a cui inviare le righe di questo reparto (null = nessuna comanda).
ensureColumn('reparti', 'comanda_stampante_id', 'comanda_stampante_id INTEGER');
// Aggio (compenso tabaccaio/rivenditore) in % di default per il reparto — es. tabacchi, valori.
ensureColumn('reparti', 'aggio_default', 'aggio_default REAL NOT NULL DEFAULT 0');
// Aggio in % specifico dell'articolo (0 = usa il default del reparto).
ensureColumn('articoli', 'aggio', 'aggio REAL NOT NULL DEFAULT 0');
// Ordinazione elettronica Logista: data/ora di trasmissione dell'ordine al portale.
ensureColumn('ordini', 'trasmesso_il', 'trasmesso_il TEXT');
// Quantità confermata dal portale Logista (0 = non ancora confermata; usata poi in ricezione).
ensureColumn('ordini_righe', 'qta_confermata', 'qta_confermata REAL NOT NULL DEFAULT 0');
ensureColumn('articoli', 'sotto_scorta', 'sotto_scorta REAL NOT NULL DEFAULT 0');
ensureColumn('articoli', 'prezzo_acquisto', 'prezzo_acquisto REAL NOT NULL DEFAULT 0');
ensureColumn('articoli', 'um', "um TEXT NOT NULL DEFAULT 'pz'");
ensureColumn('articoli', 'fornitore_id', 'fornitore_id INTEGER');
ensureColumn('vendite', 'sconto', 'sconto REAL NOT NULL DEFAULT 0');
ensureColumn('vendite', 'cliente_id', 'cliente_id INTEGER');
ensureColumn('vendite', 'annullata', 'annullata INTEGER NOT NULL DEFAULT 0');
ensureColumn('vendite_righe', 'sconto', 'sconto REAL NOT NULL DEFAULT 0');
ensureColumn('movimenti_cassa', 'categoria', "categoria TEXT NOT NULL DEFAULT 'versamento'"); // versamento|prelievo|incasso|vincita|spesa
ensureColumn('movimenti_cassa', 'servizio', 'servizio TEXT');
ensureColumn('clienti', 'listino_id', 'listino_id INTEGER');
ensureColumn('impostazioni', 'listino_url', 'listino_url TEXT');
ensureColumn('impostazioni', 'cashlogy_attivo', 'cashlogy_attivo INTEGER NOT NULL DEFAULT 0');
ensureColumn('impostazioni', 'cashlogy_modo', "cashlogy_modo TEXT NOT NULL DEFAULT 'simulatore'"); // simulatore | connector
ensureColumn('impostazioni', 'cashlogy_host', "cashlogy_host TEXT NOT NULL DEFAULT '127.0.0.1'");
ensureColumn('impostazioni', 'cashlogy_port', 'cashlogy_port INTEGER NOT NULL DEFAULT 8092');
// Percorso Connector Azkoyen + avvio automatico (valori predefiniti).
ensureColumn('impostazioni', 'cashlogy_connector_path', "cashlogy_connector_path TEXT NOT NULL DEFAULT 'C:\\cashlogy\\cashlogyConnector\\cashlogyConnector.exe'");
ensureColumn('impostazioni', 'cashlogy_autostart', 'cashlogy_autostart INTEGER NOT NULL DEFAULT 1');
// POS Ingenico (valori reali server: scambio file C:\pos, terminale 192.168.1.94:8080)
ensureColumn('impostazioni', 'pos_attivo', 'pos_attivo INTEGER NOT NULL DEFAULT 0');
ensureColumn('impostazioni', 'pos_modo', "pos_modo TEXT NOT NULL DEFAULT 'simulatore'"); // simulatore | filedrop | adapter
ensureColumn('impostazioni', 'pos_host', "pos_host TEXT NOT NULL DEFAULT '127.0.0.1'");
ensureColumn('impostazioni', 'pos_port', 'pos_port INTEGER NOT NULL DEFAULT 10000');
ensureColumn('impostazioni', 'pos_terminal_ip', "pos_terminal_ip TEXT NOT NULL DEFAULT '192.168.1.94'");
ensureColumn('impostazioni', 'pos_terminal_port', 'pos_terminal_port INTEGER NOT NULL DEFAULT 8080');
ensureColumn('impostazioni', 'pos_timeout', 'pos_timeout INTEGER NOT NULL DEFAULT 15');
// POS scambio file (modalità 'filedrop': C:\pos con in.xml/out.xml)
ensureColumn('impostazioni', 'pos_path', "pos_path TEXT NOT NULL DEFAULT 'C:\\pos'");
ensureColumn('impostazioni', 'pos_file_in', "pos_file_in TEXT NOT NULL DEFAULT 'in'");
ensureColumn('impostazioni', 'pos_file_out', "pos_file_out TEXT NOT NULL DEFAULT 'out'");
// Cassa fiscale / RT — reale: DITRON SH101EJ (comandi ECR VEND/CHIUS), Ethernet 192.168.1.4:9100
ensureColumn('impostazioni', 'rt_attivo', 'rt_attivo INTEGER NOT NULL DEFAULT 0');
ensureColumn('impostazioni', 'rt_modo', "rt_modo TEXT NOT NULL DEFAULT 'simulatore'"); // simulatore | ditron | ethernet | rch
ensureColumn('impostazioni', 'rt_host', "rt_host TEXT NOT NULL DEFAULT '192.168.1.4'");
ensureColumn('impostazioni', 'rt_port', 'rt_port INTEGER NOT NULL DEFAULT 9100');
ensureColumn('impostazioni', 'rt_matricola', "rt_matricola TEXT NOT NULL DEFAULT ''");
// Conti/Tavoli: numero tavoli mostrati come tasti touch in cassa (personalizzabile).
ensureColumn('impostazioni', 'num_tavoli', 'num_tavoli INTEGER NOT NULL DEFAULT 20');
// Backup automatico del database
ensureColumn('impostazioni', 'backup_attivo', 'backup_attivo INTEGER NOT NULL DEFAULT 1');
ensureColumn('impostazioni', 'backup_ogni_min', 'backup_ogni_min INTEGER NOT NULL DEFAULT 60');
ensureColumn('impostazioni', 'backup_tieni', 'backup_tieni INTEGER NOT NULL DEFAULT 30');
// Aggiornamento automatico del software: URL del manifest e controllo automatico all'avvio/periodico.
ensureColumn('impostazioni', 'aggiornamento_url', 'aggiornamento_url TEXT');
ensureColumn('impostazioni', 'aggiornamento_auto', 'aggiornamento_auto INTEGER NOT NULL DEFAULT 0');
// Gli aggiornamenti si pubblicano sulla repo principale (Astralon94/Zen-Store): le casse
// configurate sulla vecchia repo zen-store-update vengono ripuntate qui (idempotente).
db.prepare(`UPDATE impostazioni
            SET aggiornamento_url='https://github.com/Astralon94/Zen-Store/releases/latest/download/manifest.json'
            WHERE aggiornamento_url LIKE '%Astralon94/zen-store-update%'`).run();
ensureColumn('conti', 'tavolo', 'tavolo INTEGER'); // numero del tavolo (null = conto con nome)
// Lock ottimistico multi-postazione: incrementata a ogni salvataggio; il PUT che
// dichiara una versione vecchia viene rifiutato invece di sovrascrivere.
ensureColumn('conti', 'versione', 'versione INTEGER NOT NULL DEFAULT 0');
// Listino "Tavoli": prezzi applicati automaticamente ai conti assegnati a un tavolo.
ensureColumn('listini', 'is_tavoli', 'is_tavoli INTEGER NOT NULL DEFAULT 0');
// Garantisce l'esistenza del listino Tavoli (idempotente, anche su DB già popolati).
if (db.prepare('SELECT COUNT(*) AS n FROM listini WHERE is_tavoli=1').get().n === 0
    && db.prepare('SELECT COUNT(*) AS n FROM listini').get().n > 0) {
  db.prepare("INSERT INTO listini (nome, predefinito, is_tavoli, ordinamento) VALUES ('Tavoli', 0, 1, 50)").run();
}

// --- Seed --------------------------------------------------------------------
function seedUtenti() {
  const n = db.prepare('SELECT COUNT(*) AS n FROM utenti').get().n;
  if (n > 0) return;
  // Amministratore iniziale. Password di default: "admin" — DA CAMBIARE al primo accesso.
  db.prepare('INSERT INTO utenti (username, nome, password_hash, ruolo, permessi, creato_il) VALUES (?,?,?,?,?,?)')
    .run('admin', 'Amministratore', hashPassword('admin'), 'admin', '[]', new Date().toISOString());
  // Un operatore di esempio (solo cassa + proprie vendite).
  db.prepare('INSERT INTO utenti (username, nome, password_hash, ruolo, permessi, creato_il) VALUES (?,?,?,?,?,?)')
    .run('cassa', 'Cassiere demo', hashPassword('cassa'), 'standard',
      JSON.stringify(['cassa.use', 'cassa.sconto', 'cassa.credito', 'cassa.autoconsumo', 'cassa.conti', 'cassa.reso', 'cassa.movimenti', 'cassa.chiusura', 'cassa.layout', 'vendite.view.own']), new Date().toISOString());
  console.log('[db] utenti creati — admin/admin (amministratore), cassa/cassa (operatore). CAMBIARE le password.');
}

function seedCatalogo() {
  if (db.prepare('SELECT COUNT(*) AS n FROM reparti').get().n > 0) return;
  const reparti = [
    ['Bar', '#0ea5e9', 'IVA', 10], ['Tabacchi', '#f59e0b', 'MONOFASE', 0],
    ['Gratta e Vinci', '#22c55e', 'NON_RISCOSSA', 0], ['Valori Bollati', '#64748b', 'NON_RISCOSSA', 0],
    ['Ricariche', '#a855f7', 'NON_RISCOSSA', 0], ['Quotidiani', '#ef4444', 'MONOFASE', 4],
    ['Altro', '#0d9488', 'IVA', 22],
  ];
  const insR = db.prepare('INSERT INTO reparti (nome, colore, natura_fiscale, aliquota_iva, ordinamento) VALUES (?,?,?,?,?)');
  const idOf = {};
  reparti.forEach((r, i) => { idOf[r[0]] = insR.run(r[0], r[1], r[2], r[3], i).lastInsertRowid; });

  //         codice, barcode, descrizione, prezzo, reparto, giacenza, sotto_scorta, prezzo_acquisto
  const art = [
    ['CAF01', '80000001', 'Caffè espresso', 1.20, 'Bar', 999, 0, 0.22], ['CAP01', '80000002', 'Cappuccino', 1.60, 'Bar', 999, 0, 0.40],
    ['COR01', '80000003', 'Cornetto', 1.30, 'Bar', 8, 10, 0.45], ['ACQ05', '80000004', 'Acqua 0,5L', 1.00, 'Bar', 300, 24, 0.25],
    ['632', '8000132001', 'Camel Blue - pacchetto', 6.20, 'Tabacchi', 4, 10, 5.58], ['96', '8000133002', 'Chesterfield Original', 6.00, 'Tabacchi', 35, 10, 5.40],
    ['GV05', '', 'Gratta e Vinci 5€', 5.00, 'Gratta e Vinci', 100, 20, 4.60], ['GV10', '', 'Gratta e Vinci 10€', 10.00, 'Gratta e Vinci', 100, 20, 9.20],
    ['MB16', '', 'Marca da bollo 16€', 16.00, 'Valori Bollati', 50, 0, 16.00], ['RIC05', '', 'Ricarica telefonica 5€', 5.00, 'Ricariche', 0, 0, 4.75],
    ['QUO01', '', 'Quotidiano', 1.80, 'Quotidiani', 30, 0, 1.44],
  ];
  const insA = db.prepare('INSERT INTO articoli (codice, barcode, descrizione, prezzo, reparto_id, giacenza, sotto_scorta, prezzo_acquisto) VALUES (?,?,?,?,?,?,?,?)');
  for (const [codice, barcode, desc, prezzo, rep, gia, ss, pa] of art) insA.run(codice, barcode || null, desc, prezzo, idOf[rep], gia, ss, pa);

  const now = new Date().toISOString();
  db.prepare('INSERT INTO fornitori (ragione_sociale, piva, comune, prov, telefono, creato_il) VALUES (?,?,?,?,?,?)')
    .run('Logista Italia S.p.A.', '01234567890', 'Bologna', 'BO', '', now);
  db.prepare('INSERT INTO clienti (ragione_sociale, piva, comune, prov, creato_il) VALUES (?,?,?,?,?)')
    .run('Cliente al banco', '', '', '', now);
  console.log('[db] catalogo demo inserito');
}

function seedImpostazioni() {
  if (db.prepare('SELECT COUNT(*) AS n FROM impostazioni').get().n > 0) return;
  db.prepare(`INSERT INTO impostazioni (id, ragione_sociale, piva, comune, prov, logo) VALUES (1,?,?,?,?,?)`)
    .run('La Mia Tabaccheria', '', '', '', 'Z');
}

function seedMagazzini() {
  if (db.prepare('SELECT COUNT(*) AS n FROM magazzini').get().n > 0) return;
  db.prepare("INSERT INTO magazzini (nome, tipo, ordinamento) VALUES ('Punto Vendita','vendita',0)").run();
  db.prepare("INSERT INTO magazzini (nome, tipo, ordinamento) VALUES ('Deposito','secondario',1)").run();
}

function seedMovimentiPreset() {
  if (db.prepare('SELECT COUNT(*) AS n FROM movimenti_preset').get().n > 0) return;
  const rows = [
    ['Incasso Lotto', 'incasso', 'Lotto', 0],
    ['Incasso Sisal', 'incasso', 'Sisal', 0],
    ['Incasso Bollettini', 'incasso', 'Bollettini', 0],
    ['Versamento fondo cassa', 'versamento', null, 0],
    ['Pagamento vincita', 'vincita', 'Lotto', 0],
    ['Pagamento fornitore', 'spesa', 'Fornitore', 1],
    ['Spesa di gestione', 'spesa', 'Altro', 0],
    ['Prelievo cassa', 'prelievo', null, 0],
  ];
  const ins = db.prepare('INSERT INTO movimenti_preset (label, categoria, servizio, chiedi_fornitore, ordinamento) VALUES (?,?,?,?,?)');
  rows.forEach((r, i) => ins.run(r[0], r[1], r[2], r[3], i));
}

function seedListini() {
  if (db.prepare('SELECT COUNT(*) AS n FROM listini').get().n > 0) return;
  db.prepare("INSERT INTO listini (nome, predefinito, ordinamento) VALUES ('Base', 1, 0)").run();
  db.prepare("INSERT INTO listini (nome, predefinito, is_tavoli, ordinamento) VALUES ('Tavoli', 0, 1, 50)").run();
}

// Layout cassa iniziale: una sezione per reparto, con i primi articoli come pulsanti.
function seedCassaLayout() {
  if (db.prepare('SELECT COUNT(*) AS n FROM cassa_sezioni').get().n > 0) return;
  const reparti = db.prepare('SELECT * FROM reparti ORDER BY ordinamento, nome').all();
  const insSez = db.prepare('INSERT INTO cassa_sezioni (nome, ordinamento, colore) VALUES (?,?,?)');
  const insPul = db.prepare('INSERT INTO cassa_pulsanti (sezione_id, articolo_id, ordinamento) VALUES (?,?,?)');
  reparti.forEach((r, i) => {
    const sid = insSez.run(r.nome, i, r.colore).lastInsertRowid;
    const arts = db.prepare('SELECT id FROM articoli WHERE reparto_id=? AND attivo=1 AND prezzo>0 ORDER BY descrizione LIMIT 18').all(r.id);
    arts.forEach((a, j) => insPul.run(sid, a.id, j));
  });
  console.log('[db] layout cassa iniziale generato dai reparti');
}

seedUtenti();
seedCatalogo();
seedImpostazioni();
seedMagazzini();
seedListini();
seedMovimentiPreset();
seedCassaLayout();

if (process.argv.includes('--reset')) {
  for (const t of ['conti_righe', 'conti', 'listini_prezzi', 'listini', 'importazioni_righe', 'importazioni', 'cassa_pulsanti', 'cassa_sezioni', 'giacenze', 'magazzini', 'credito_movimenti',
    'documenti_righe', 'documenti', 'ordini_righe', 'ordini', 'articoli_barcodes',
    'magazzino_movimenti', 'impostazioni', 'fornitori', 'clienti', 'chiusure', 'movimenti_cassa',
    'vendite_righe', 'vendite', 'articoli', 'reparti', 'utenti']) db.exec(`DROP TABLE IF EXISTS ${t};`);
  console.log('[db] tabelle azzerate — riavvia il server per rigenerare i dati demo.');
}
