// =============================================================================
//  ZEN-STORE · CATALOGO PERMESSI — UNICA FONTE DI VERITÀ
// -----------------------------------------------------------------------------
//  Questo file è il registro centrale di TUTTI i permessi, le aree e le voci di
//  navigazione dell'applicazione. È usato dal backend (guardie API) e servito
//  al frontend (gating dei menu e schermata permessi utente).
//
//  ⚠️  Quando si aggiunge una nuova funzione all'app si aggiorna QUI:
//      1) si aggiunge il/i permesso/i in PERMISSIONS
//      2) si aggiunge la voce in NAV (se ha una schermata)
//      3) si applica la guardia nell'endpoint in server.js
//  Questa manutenzione è affidata all'agente dedicato "permissions-guardian".
//
//  Regole d'oro:
//   - Gli utenti con ruolo 'admin' hanno SEMPRE tutti i permessi.
//   - I permessi con adminOnly:true valgono solo per gli admin (non assegnabili).
//   - I permessi standard sono "particellari": assegnabili singolarmente.
// =============================================================================

export const RUOLI = { admin: 'Amministratore', standard: 'Operatore' };

// Le due macro-aree dell'applicazione.
export const AREE = {
  operativo: { label: 'Cassa',            descr: 'Operatività quotidiana del cassiere' },
  admin:     { label: 'Amministrazione',  descr: 'Configurazione e gestione' },
};

// Catalogo permessi (particellari). group serve solo a raggrupparli nella UI.
export const PERMISSIONS = [
  // --- Area operativa ---
  { key: 'cassa.use',        area: 'operativo', group: 'Cassa',    label: 'Usare la cassa e registrare vendite' },
  { key: 'cassa.sconto',     area: 'operativo', group: 'Cassa',    label: 'Applicare sconti in cassa' },
  { key: 'cassa.credito',    area: 'operativo', group: 'Cassa',    label: 'Vendere a credito (sospeso sul conto cliente)' },
  { key: 'cassa.autoconsumo', area: 'operativo', group: 'Cassa',   label: 'Registrare auto-consumo (scarico interno senza vendita)' },
  { key: 'cassa.conti',      area: 'operativo', group: 'Cassa',    label: 'Gestire conti / tavoli aperti' },
  { key: 'cassa.reso',       area: 'operativo', group: 'Cassa',    label: 'Effettuare resi e rimborsi in cassa' },
  { key: 'cassa.movimenti',  area: 'operativo', group: 'Cassa',    label: 'Registrare movimenti di cassa (prelievi, versamenti, servizi)' },
  { key: 'cassa.chiusura',   area: 'operativo', group: 'Cassa',    label: 'Eseguire la chiusura di cassa' },
  { key: 'cassa.layout',     area: 'operativo', group: 'Cassa',    label: 'Personalizzare la vista cassa (sezioni e pulsanti)' },
  { key: 'vendite.view.own', area: 'operativo', group: 'Cassa',    label: 'Vedere le proprie vendite' },

  // --- Area amministrativa ---
  { key: 'dashboard.view',   area: 'admin', group: 'Riepiloghi',   label: 'Vedere la dashboard' },
  { key: 'vendite.view.all', area: 'admin', group: 'Riepiloghi',   label: 'Vedere tutte le vendite' },
  { key: 'vendite.storna',   area: 'admin', group: 'Riepiloghi',   label: 'Stornare (annullare) una vendita' },
  { key: 'chiusure.view.all',area: 'admin', group: 'Riepiloghi',   label: 'Vedere lo storico delle chiusure' },
  { key: 'report.view',      area: 'admin', group: 'Riepiloghi',   label: 'Vedere report e statistiche' },
  { key: 'articoli.view',    area: 'admin', group: 'Catalogo',     label: 'Consultare gli articoli' },
  { key: 'articoli.manage',  area: 'admin', group: 'Catalogo',     label: 'Creare / modificare / eliminare articoli' },
  { key: 'articoli.import',  area: 'admin', group: 'Catalogo',     label: 'Importare articoli e bolle/fatture Logista' },
  { key: 'reparti.view',     area: 'admin', group: 'Catalogo',     label: 'Consultare i reparti' },
  { key: 'reparti.manage',   area: 'admin', group: 'Catalogo',     label: 'Creare / modificare / eliminare reparti' },
  { key: 'listini.view',     area: 'admin', group: 'Catalogo',     label: 'Consultare i listini prezzi' },
  { key: 'listini.manage',   area: 'admin', group: 'Catalogo',     label: 'Gestire listini multipli e aggiornamento Logista' },
  { key: 'gratta.manage',    area: 'admin', group: 'Catalogo',     label: 'Gestire il Gratta e Vinci (carichi e vincite)' },
  { key: 'magazzino.view',   area: 'admin', group: 'Magazzino',    label: 'Consultare magazzino, giacenze e movimenti' },
  { key: 'magazzino.manage', area: 'admin', group: 'Magazzino',    label: 'Carico merce, rettifiche, sotto-scorta e trasferimenti' },
  { key: 'magazzini.manage', area: 'admin', group: 'Magazzino',    label: 'Creare e gestire i magazzini secondari' },
  { key: 'ordini.view',      area: 'admin', group: 'Acquisti',     label: 'Consultare gli ordini a fornitore' },
  { key: 'ordini.manage',    area: 'admin', group: 'Acquisti',     label: 'Creare ordini e registrare la merce ricevuta' },
  { key: 'documenti.view',   area: 'admin', group: 'Documenti',    label: 'Consultare i documenti (fatture/ricevute)' },
  { key: 'documenti.manage', area: 'admin', group: 'Documenti',    label: 'Emettere ed eliminare documenti' },
  { key: 'sospesi.manage',   area: 'admin', group: 'Documenti',    label: 'Gestire i sospesi e incassare il credito clienti' },
  { key: 'anagrafiche.view', area: 'admin', group: 'Anagrafiche',  label: 'Consultare clienti e fornitori' },
  { key: 'anagrafiche.manage', area: 'admin', group: 'Anagrafiche', label: 'Gestire clienti e fornitori' },
  { key: 'impostazioni.manage', area: 'admin', group: 'Configurazione', label: 'Gestire le impostazioni azienda' },
  { key: 'utenti.manage',    area: 'admin', group: 'Configurazione', label: 'Gestire utenti e permessi', adminOnly: true },
];

// Voci di navigazione: ognuna appartiene a un'area e richiede un permesso.
export const NAV = [
  // operativo
  { key: 'cassa',           area: 'operativo', icon: 'cassa',    label: 'Cassa',              perm: 'cassa.use', full: true },
  { key: 'conti',           area: 'operativo', icon: 'contacts', label: 'Conti / Tavoli',     perm: 'cassa.conti' },
  { key: 'movimenti-cassa', area: 'operativo', icon: 'cashflow', label: 'Movimenti cassa',    perm: 'cassa.movimenti' },
  { key: 'chiusura',        area: 'operativo', icon: 'lock',     label: 'Chiusura cassa',     perm: 'cassa.chiusura' },
  { key: 'le-mie-vendite',  area: 'operativo', icon: 'vendite',  label: 'Le mie vendite',     perm: 'vendite.view.own', scope: 'own' },
  // admin
  { key: 'dashboard',   area: 'admin', icon: 'dashboard', label: 'Dashboard',   perm: 'dashboard.view' },
  { key: 'articoli',    area: 'admin', icon: 'articoli',  label: 'Articoli',    perm: 'articoli.view' },
  { key: 'importazioni', area: 'admin', icon: 'box',      label: 'Importazioni', perm: 'articoli.import' },
  { key: 'magazzino',   area: 'admin', icon: 'box',       label: 'Giacenze',    perm: 'magazzino.view' },
  { key: 'magazzini',   area: 'admin', icon: 'warehouse', label: 'Depositi',    perm: 'magazzino.view' },
  { key: 'ordini',      area: 'admin', icon: 'ordini',    label: 'Ordini',      perm: 'ordini.view' },
  { key: 'reparti',     area: 'admin', icon: 'reparti',   label: 'Reparti',     perm: 'reparti.view' },
  { key: 'listini',     area: 'admin', icon: 'tag',       label: 'Listini',     perm: 'listini.view' },
  { key: 'gratta',      area: 'admin', icon: 'tag',       label: 'Gratta e Vinci', perm: 'gratta.manage' },
  { key: 'vendite',     area: 'admin', icon: 'vendite',   label: 'Vendite',     perm: 'vendite.view.all', scope: 'all' },
  { key: 'documenti',   area: 'admin', icon: 'doc',       label: 'Documenti',   perm: 'documenti.view' },
  { key: 'sospesi',     area: 'admin', icon: 'credito',   label: 'Sospesi',     perm: 'sospesi.manage' },
  { key: 'report',      area: 'admin', icon: 'report',    label: 'Report',      perm: 'report.view' },
  { key: 'chiusure',    area: 'admin', icon: 'lock',      label: 'Chiusure',    perm: 'chiusure.view.all' },
  { key: 'anagrafiche', area: 'admin', icon: 'contacts',  label: 'Anagrafiche', perm: 'anagrafiche.view' },
  { key: 'impostazioni', area: 'admin', icon: 'settings', label: 'Impostazioni', perm: 'impostazioni.manage' },
  { key: 'utenti',      area: 'admin', icon: 'utenti',    label: 'Utenti',      perm: 'utenti.manage' },
];

const PERM_INDEX = new Map(PERMISSIONS.map((p) => [p.key, p]));

// Un utente possiede un permesso? Gli admin hanno tutto; adminOnly solo agli admin.
export function hasPermission(user, key) {
  if (!user) return false;
  if (user.ruolo === 'admin') return true;
  const p = PERM_INDEX.get(key);
  if (p && p.adminOnly) return false;
  return Array.isArray(user.permessi) && user.permessi.includes(key);
}

// Verifica che almeno uno dei permessi sia posseduto.
export function hasAny(user, keys) {
  return keys.some((k) => hasPermission(user, k));
}

// Aree accessibili all'utente (in base ai permessi che ha).
export function areeFor(user) {
  const out = [];
  for (const area of Object.keys(AREE)) {
    const perms = PERMISSIONS.filter((p) => p.area === area).map((p) => p.key);
    if (hasAny(user, perms)) out.push(area);
  }
  return out;
}

// Permessi realmente assegnabili a un operatore standard (esclude gli adminOnly).
export function assegnabili() {
  return PERMISSIONS.filter((p) => !p.adminOnly);
}
