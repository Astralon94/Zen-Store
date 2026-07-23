import { api } from './api.js';
import { auth } from './auth.js';
import { h } from './ui.js';
import { renderLogin } from './login.js';
import { renderShell } from './shell.js';
import { dashboard } from './views/dashboard.js';
import { cassa } from './views/cassa.js';
import { articoli } from './views/articoli.js';
import { reparti } from './views/reparti.js';
import { vendite } from './views/vendite.js';
import { utenti } from './views/utenti.js';
import { movimentiCassa } from './views/movimenti-cassa.js';
import { chiusura } from './views/chiusura.js';
import { chiusure } from './views/chiusure.js';
import { magazzino } from './views/magazzino.js';
import { magazzini } from './views/magazzini.js';
import { importazioni } from './views/importazioni.js';
import { listini } from './views/listini.js';
import { conti } from './views/conti.js';
import { gratta } from './views/gratta.js';
import { anagrafiche } from './views/anagrafiche.js';
import { ordini } from './views/ordini.js';
import { documenti } from './views/documenti.js';
import { sospesi } from './views/sospesi.js';
import { report } from './views/report.js';
import { impostazioni } from './views/impostazioni.js';

// Definizione rotte: area, permesso richiesto, titolo, vista, opzioni.
const ROUTES = {
  cassa:            { area: 'operativo', perm: 'cassa.use',        title: 'Cassa',          sub: 'Vendita al banco',          view: cassa, full: true },
  conti:            { area: 'operativo', perm: 'cassa.conti',      title: 'Conti / Tavoli', sub: 'Scontrini aperti',          view: conti },
  'movimenti-cassa':{ area: 'operativo', perm: 'cassa.movimenti',  title: 'Movimenti cassa', sub: 'Prelievi, versamenti e servizi', view: movimentiCassa },
  chiusura:         { area: 'operativo', perm: 'cassa.chiusura',   title: 'Chiusura cassa', sub: 'Riepilogo e conteggio',     view: chiusura },
  'le-mie-vendite': { area: 'operativo', perm: 'vendite.view.own', title: 'Le mie vendite', sub: 'Scontrini di oggi',         view: vendite, opts: { scope: 'own' } },
  dashboard:        { area: 'admin', perm: 'dashboard.view',   title: 'Dashboard',   sub: 'Riepilogo di oggi',          view: dashboard },
  articoli:         { area: 'admin', perm: 'articoli.view',    title: 'Articoli',    sub: 'Catalogo prodotti',          view: articoli },
  importazioni:     { area: 'admin', perm: 'articoli.import',  title: 'Importazioni', sub: 'Bolle e fatture Logista',   view: importazioni },
  magazzino:        { area: 'admin', perm: 'magazzino.view',   title: 'Giacenze',    sub: 'Giacenze, valori e movimenti', view: magazzino },
  magazzini:        { area: 'admin', perm: 'magazzino.view',   title: 'Depositi',    sub: 'Magazzini secondari e trasferimenti', view: magazzini },
  ordini:           { area: 'admin', perm: 'ordini.view',      title: 'Ordini',      sub: 'Ordini a fornitore',         view: ordini },
  reparti:          { area: 'admin', perm: 'reparti.view',     title: 'Reparti',     sub: 'Categorie e natura fiscale', view: reparti },
  listini:          { area: 'admin', perm: 'listini.view',     title: 'Listini',     sub: 'Listini prezzi e aggiornamento Logista', view: listini },
  gratta:           { area: 'admin', perm: 'gratta.manage',    title: 'Gratta e Vinci', sub: 'Carichi e vincite',       view: gratta },
  vendite:          { area: 'admin', perm: 'vendite.view.all', title: 'Vendite',     sub: 'Storico scontrini',          view: vendite, opts: { scope: 'all' } },
  documenti:        { area: 'admin', perm: 'documenti.view',   title: 'Documenti',   sub: 'Fatture, ricevute, preventivi', view: documenti },
  sospesi:          { area: 'admin', perm: 'sospesi.manage',   title: 'Sospesi',     sub: 'Credito clienti',            view: sospesi },
  report:           { area: 'admin', perm: 'report.view',      title: 'Report',      sub: 'Statistiche e margini',      view: report },
  chiusure:         { area: 'admin', perm: 'chiusure.view.all', title: 'Chiusure',   sub: 'Storico chiusure di cassa',  view: chiusure },
  anagrafiche:      { area: 'admin', perm: 'anagrafiche.view', title: 'Anagrafiche', sub: 'Clienti e fornitori',        view: anagrafiche },
  impostazioni:     { area: 'admin', perm: 'impostazioni.manage', title: 'Impostazioni', sub: 'Dati azienda',           view: impostazioni },
  utenti:           { area: 'admin', perm: 'utenti.manage',    title: 'Utenti',      sub: 'Accessi e permessi',         view: utenti },
};

const root = document.getElementById('root');

function primaRottaDi(area) {
  const nav = (auth.meta?.nav || []).filter((n) => n.area === area && auth.can(n.perm));
  return nav[0]?.key || null;
}
function areaDiDefault() {
  return auth.aree.includes('operativo') ? 'operativo' : (auth.aree[0] || null);
}

// Naviga a una rotta (o alla prima disponibile dell'area).
function goto(area, key) {
  if (!area) area = areaDiDefault();
  if (!key) key = primaRottaDi(area);
  if (!area || !key) { location.hash = ''; return; }
  location.hash = `#/${area}/${key}`;
}

async function renderRoute() {
  const seg = location.hash.replace(/^#\//, '').split('/').filter(Boolean); // [area, key]
  const [area, key] = seg;

  const route = ROUTES[key];
  if (!route || route.area !== area || !auth.can(route.perm)) {
    const fallbackArea = auth.aree.includes(area) ? area : areaDiDefault();
    return goto(fallbackArea, null);
  }

  const shell = renderShell(root, { routes: ROUTES, current: key, area, onNavigate: (a, k) => goto(a, k) });
  shell.titleEl.textContent = route.title;
  shell.subEl.textContent = route.sub;

  let mount = shell.viewEl;
  if (!route.full) { mount = h('div.content'); shell.viewEl.appendChild(mount); }
  try {
    await route.view(mount, { setActions: shell.setActions, ...(route.opts || {}) });
  } catch (err) {
    shell.viewEl.appendChild(h('div.content', {}, h('div.empty', {}, 'Errore: ' + err.message)));
  }
}

async function boot() {
  if (!auth.token) return renderLogin(root, boot);
  try {
    const [{ utente }, meta] = await Promise.all([api.auth.me(), api.meta.permessi()]);
    auth.user = utente; auth.meta = meta;
  } catch {
    auth.clear();
    return renderLogin(root, boot);
  }
  window.addEventListener('hashchange', renderRoute);
  if (!location.hash) goto(null, null);
  else renderRoute();
}

boot();
