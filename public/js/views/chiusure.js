import { api } from '../api.js';
import { h, euro, clear, oraDa, modal, icon } from '../ui.js';

// Storico delle chiusure di cassa (area amministrativa).
export async function chiusure(root) {
  const tblWrap = h('div.card');
  root.appendChild(tblWrap);

  const dataDa = (iso) => new Date(iso).toLocaleDateString('it-IT');
  const diffColor = (d) => Math.abs(d) < 0.005 ? 'var(--success)' : (d > 0 ? 'var(--warning)' : 'var(--danger)');

  async function load() {
    const list = await api.chiusure.list();
    clear(tblWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('lock'), h('div', {}, 'Nessuna chiusura registrata'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Data'), h('th', {}, 'Operatore'), h('th.num', {}, 'Scontrini'),
        h('th.num', {}, 'Totale'), h('th.num', {}, 'Atteso'), h('th.num', {}, 'Contato'), h('th.num', {}, 'Diff.'), h('th', {}))),
      h('tbody', {}, ...list.map((c) => h('tr', {},
        h('td', { style: { fontWeight: '600' } }, dataDa(c.data)),
        h('td.muted', {}, c.operatore || '—'),
        h('td.num', {}, c.num_scontrini),
        h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(c.totale)),
        h('td.num.muted', {}, '€ ' + euro(c.contante_atteso)),
        h('td.num.muted', {}, '€ ' + euro(c.contante_contato)),
        h('td.num', { style: { fontWeight: '700', color: diffColor(c.differenza) } }, '€ ' + euro(c.differenza)),
        h('td.num', {}, h('button.btn.btn-sm.btn-ghost', { onClick: () => dettaglio(c.id) }, 'Dettaglio'))))),
    ));
  }

  async function dettaglio(id) {
    const c = await api.chiusure.get(id);
    const riga = (l, v, strong) => h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--border)' } },
      h('span', { style: { color: strong ? 'var(--text)' : 'var(--text-muted)', fontWeight: strong ? '700' : '500' } }, l),
      h('span', { style: { fontWeight: '700' } }, '€ ' + euro(v)));
    modal({
      title: `Chiusura #${c.id} · ${dataDa(c.data)} ${oraDa(c.creata_il)}`,
      body: [
        h('div.muted', { style: { fontSize: '12.5px' } }, 'Operatore: ' + (c.operatore || '—')),
        riga('Contanti', c.tot_contanti), riga('Carta', c.tot_carta), riga('Altro', c.tot_altro),
        riga('Totale incassato', c.totale, true),
        riga('Versamenti', c.versamenti), riga('Prelievi', c.prelievi),
        riga('Contante atteso', c.contante_atteso, true),
        riga('Contante contato', c.contante_contato, true),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '10px 0 0' } },
          h('span', { style: { fontWeight: '700' } }, 'Differenza'),
          h('span', { style: { fontWeight: '750', color: diffColor(c.differenza) } }, '€ ' + euro(c.differenza))),
      ],
      footer: (close) => [h('button.btn.btn-primary', { onClick: close }, 'Chiudi')],
    });
  }

  load();
}
