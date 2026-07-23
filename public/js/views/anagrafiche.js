import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, clear, toast, modal, confirmDialog, icon } from '../ui.js';

const CAMPI = [
  ['ragione_sociale', 'Ragione sociale / Nome'], ['piva', 'Partita IVA'], ['cf', 'Codice fiscale'],
  ['indirizzo', 'Indirizzo'], ['cap', 'CAP'], ['comune', 'Comune'], ['prov', 'Prov.'],
  ['telefono', 'Telefono'], ['email', 'Email'], ['note', 'Note'],
];

// Anagrafiche clienti/fornitori con due schede (area amministrativa).
export async function anagrafiche(root, { setActions }) {
  const canManage = auth.can('anagrafiche.manage');
  let tipo = 'clienti';
  let ricerca = '';

  const tabs = h('div.chips', {});
  const search = h('input.input', { placeholder: 'Cerca…', style: { maxWidth: '280px' } });
  const tblWrap = h('div.card');

  function renderTabs() {
    clear(tabs);
    [['clienti', 'Clienti'], ['fornitori', 'Fornitori']].forEach(([k, label]) =>
      tabs.appendChild(h('div.chip' + (tipo === k ? '.active' : ''), { onClick: () => { tipo = k; ricerca = ''; search.value = ''; renderTabs(); actions(); load(); } }, label)));
  }
  function actions() {
    if (canManage) setActions(h('button.btn.btn-primary', { onClick: () => editor() }, icon('plus'), 'Nuovo ' + (tipo === 'clienti' ? 'cliente' : 'fornitore')));
  }

  root.appendChild(h('div.toolbar', {}, tabs, search));
  root.appendChild(tblWrap);

  let timer;
  search.addEventListener('input', (e) => { ricerca = e.target.value; clearTimeout(timer); timer = setTimeout(load, 180); });

  async function load() {
    const list = await api.anagrafiche.list(tipo, ricerca);
    clear(tblWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('contacts'), h('div', {}, 'Nessuna anagrafica'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Ragione sociale'), h('th', {}, 'P.IVA'), h('th', {}, 'Comune'), h('th', {}, 'Telefono'), canManage ? h('th', {}) : null)),
      h('tbody', {}, ...list.map((r) => h('tr', {},
        h('td', { style: { fontWeight: '600' } }, r.ragione_sociale),
        h('td.muted', {}, r.piva || '—'),
        h('td.muted', {}, [r.comune, r.prov].filter(Boolean).join(' ') || '—'),
        h('td.muted', {}, r.telefono || '—'),
        canManage ? h('td.num', {},
          h('button.btn.btn-sm.btn-ghost', { onClick: () => editor(r) }, 'Modifica'),
          h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(r) }, 'Elimina')) : null))),
    ));
  }

  function del(r) {
    confirmDialog(`Eliminare "${r.ragione_sociale}"?`, async () => {
      try { await api.anagrafiche.remove(tipo, r.id); toast('Eliminato', 'ok'); load(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  function editor(r = null) {
    const f = {};
    for (const [k] of CAMPI) f[k] = h('input.input', { value: r?.[k] || '' });
    const field = (k, lbl) => h('div.field', {}, h('label', {}, lbl), f[k]);
    modal({
      title: r ? 'Modifica anagrafica' : ('Nuovo ' + (tipo === 'clienti' ? 'cliente' : 'fornitore')),
      body: [
        field('ragione_sociale', 'Ragione sociale / Nome'),
        h('div.row', {}, field('piva', 'Partita IVA'), field('cf', 'Codice fiscale')),
        field('indirizzo', 'Indirizzo'),
        h('div.row', {}, field('cap', 'CAP'), field('comune', 'Comune'), field('prov', 'Prov.')),
        h('div.row', {}, field('telefono', 'Telefono'), field('email', 'Email')),
        field('note', 'Note'),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const body = {}; for (const [k] of CAMPI) body[k] = f[k].value.trim();
          if (!body.ragione_sociale) return toast('Inserisci la ragione sociale', 'err');
          try {
            if (r) await api.anagrafiche.update(tipo, r.id, body); else await api.anagrafiche.create(tipo, body);
            close(); toast('Salvato', 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Salva'),
      ],
    });
  }

  renderTabs(); actions(); load();
}
