import { api } from './api.js';
import { auth } from './auth.js';
import { h, icon, clear, toast, modal } from './ui.js';

// Etichette delle due aree (fallback se il meta non è caricato).
const AREA_LABEL = { operativo: 'Cassa', admin: 'Amministrazione' };

// Costruisce la shell (sidebar + topbar) per l'area corrente e monta la vista.
// routes: mappa key -> definizione rotta. current: key rotta attiva. area: area attiva.
export function renderShell(root, { routes, current, area, onNavigate }) {
  clear(root);
  const nav = (auth.meta?.nav || []).filter((n) => n.area === area && auth.can(n.perm));
  const areeDisponibili = auth.aree;

  document.body.setAttribute('data-area', area);

  // --- sidebar ---
  const navEl = h('nav.nav', {}, ...nav.map((n) =>
    h('a.nav-item' + (n.key === current ? '.active' : ''), { href: `#/${area}/${n.key}` }, icon(n.icon), n.label)));

  const areaSwitch = areeDisponibili.length > 1
    ? h('button.area-switch', { onClick: () => {
        const other = areeDisponibili.find((a) => a !== area);
        onNavigate(other, null);
      } }, icon('swap'), h('span', {}, 'Vai a ', h('b', {}, AREA_LABEL[areeDisponibili.find((a) => a !== area)] || '')))
    : null;

  // Cambio turno: prominente nell'area operativa.
  const cambioTurno = area === 'operativo'
    ? h('button.area-switch.turno-switch', { onClick: cambiaUtente }, icon('utenti'), h('span', {}, 'Cambia utente ', h('b', {}, '(cambio turno)')))
    : null;

  const sidebar = h('aside.sidebar', {},
    h('div.brand', {},
      h('div.brand-mark', {}, 'Z'),
      h('div', {}, h('div.brand-name', {}, 'Zen-Store'),
        h('div.brand-sub', {}, AREA_LABEL[area] || area))),
    navEl,
    h('div.side-foot', {}, cambioTurno, areaSwitch, userBox()));

  // --- topbar + area vista ---
  const titleEl = h('h1', {}, '');
  const subEl = h('div.sub', {}, '');
  const actionsEl = h('div', { id: 'topbar-actions' });
  const viewEl = h('div', { id: 'view' });
  const topbar = h('header.topbar', {}, h('div', {}, titleEl, subEl), actionsEl);
  const main = h('main.main', {}, topbar, viewEl);

  root.appendChild(h('div.app', {}, sidebar, main));

  return {
    titleEl, subEl, actionsEl, viewEl,
    setActions: (...els) => { const bar = clear(actionsEl); els.flat().forEach((e) => e && bar.appendChild(e)); },
  };
}

function userBox() {
  const u = auth.user;
  return h('div.userbox', {},
    h('div.userbox-info', {},
      h('div.avatar', {}, (u.nome || u.username || '?').slice(0, 1).toUpperCase()),
      h('div', { style: { minWidth: 0 } },
        h('div.userbox-name', {}, u.nome || u.username),
        h('div.userbox-role', {}, u.ruolo === 'admin' ? 'Amministratore' : 'Operatore'))),
    h('div.userbox-actions', {},
      h('button.btn.btn-sm.btn-ghost', { title: 'Cambia utente', onClick: cambiaUtente }, icon('utenti')),
      h('button.btn.btn-sm.btn-ghost', { title: 'Cambia password', onClick: cambioPassword }, icon('key')),
      h('button.btn.btn-sm.btn-ghost', { title: 'Esci', onClick: logout }, icon('logout'))));
}

// Cambio utente rapido (cambio turno): login diretto senza passare dal logout.
function cambiaUtente() {
  const username = h('input.input', { placeholder: 'Username', autofocus: true, autocomplete: 'off' });
  const password = h('input.input', { type: 'password', placeholder: 'Password' });
  async function esegui(close) {
    if (!username.value.trim()) return toast('Inserisci username', 'err');
    try {
      const { token, utente } = await api.auth.login(username.value.trim(), password.value);
      auth.token = token; auth.user = utente;
      close(); toast('Turno di ' + (utente.nome || utente.username), 'ok');
      location.hash = ''; location.reload();
    } catch (e) { toast(e.message, 'err'); }
  }
  const m = modal({
    title: 'Cambio utente / turno',
    body: [
      h('div.note-box', {}, 'Accedi con un altro operatore per il cambio turno. Le vendite e i movimenti saranno registrati a suo nome.'),
      h('div.field', {}, h('label', {}, 'Username'), username),
      h('div.field', {}, h('label', {}, 'Password'), password),
    ],
    footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'), h('button.btn.btn-primary', { onClick: () => esegui(close) }, 'Entra')],
  });
  [username, password].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') esegui(m.close); }));
}

function cambioPassword() {
  const attuale = h('input.input', { type: 'password', placeholder: 'Password attuale' });
  const nuova = h('input.input', { type: 'password', placeholder: 'Nuova password' });
  modal({
    title: 'Cambia la tua password',
    body: [
      h('div.field', {}, h('label', {}, 'Password attuale'), attuale),
      h('div.field', {}, h('label', {}, 'Nuova password'), nuova),
    ],
    footer: (close) => [
      h('button.btn', { onClick: close }, 'Annulla'),
      h('button.btn.btn-primary', { onClick: async () => {
        try { await api.auth.changePassword(attuale.value, nuova.value); close(); toast('Password aggiornata', 'ok'); }
        catch (e) { toast(e.message, 'err'); }
      } }, 'Salva'),
    ],
  });
}

async function logout() {
  try { await api.auth.logout(); } catch {}
  auth.clear();
  location.hash = '';
  location.reload();
}
