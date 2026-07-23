import { api } from '../api.js';
import { h, euro, clear, oraDa, toast, modal, icon, exportCsv } from '../ui.js';

// Sospesi: saldi a credito dei clienti, con incasso e storico movimenti.
export async function sospesi(root, { setActions } = {}) {
  const totEl = h('div.grid.grid-4', { style: { marginBottom: '16px' } });
  const tblWrap = h('div.card');
  let lastList = [];
  if (setActions) setActions(h('button.btn', { onClick: () => exportCsv('sospesi', ['Cliente', 'Saldo'], lastList.map((c) => [c.ragione_sociale, c.saldo])) }, icon('doc'), 'Esporta CSV'));
  root.appendChild(totEl);
  root.appendChild(tblWrap);

  async function load() {
    const list = await api.sospesi.list();
    lastList = list;
    const totale = list.reduce((s, c) => s + c.saldo, 0);
    clear(totEl);
    totEl.appendChild(h('div.card.stat', {}, h('div.stat-label', {}, 'Clienti con sospeso'), h('div.stat-value', {}, String(list.length))));
    totEl.appendChild(h('div.card.stat', {}, h('div.stat-label', {}, 'Totale a credito'), h('div.stat-value.money', {}, euro(totale))));

    clear(tblWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('credito'), h('div', {}, 'Nessun sospeso aperto'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Cliente'), h('th.num', {}, 'Saldo'), h('th', {}))),
      h('tbody', {}, ...list.map((c) => h('tr', {},
        h('td', { style: { fontWeight: '600' } }, c.ragione_sociale),
        h('td.num', { style: { fontWeight: '700', color: c.saldo > 0 ? 'var(--danger)' : 'var(--success)' } }, '€ ' + euro(c.saldo)),
        h('td.num', {},
          h('button.btn.btn-sm.btn-ghost', { onClick: () => storico(c) }, 'Storico'),
          c.saldo > 0 ? h('button.btn.btn-sm.btn-primary', { onClick: () => incassa(c) }, 'Incassa') : null)))),
    ));
  }

  async function storico(c) {
    const mov = await api.sospesi.movimenti(c.cliente_id);
    modal({
      title: `Sospeso · ${c.ragione_sociale}`,
      body: [h('table.tbl', {}, h('tbody', {}, ...mov.map((m) => h('tr', {},
        h('td.muted', {}, new Date(m.creata_il).toLocaleDateString('it-IT') + ' ' + oraDa(m.creata_il)),
        h('td', {}, m.causale || m.tipo),
        h('td.num', { style: { fontWeight: '700', color: m.tipo === 'addebito' ? 'var(--danger)' : 'var(--success)' } },
          (m.tipo === 'addebito' ? '+' : '−') + ' € ' + euro(m.importo)))))) ],
      footer: (close) => [h('button.btn.btn-primary', { onClick: close }, 'Chiudi')],
    });
  }

  function incassa(c) {
    const imp = h('input.input', { type: 'number', step: '0.01', value: c.saldo.toFixed(2) });
    modal({
      title: `Incassa sospeso · ${c.ragione_sociale}`,
      body: [
        h('div.muted', { style: { fontSize: '13px' } }, 'Saldo attuale: ', h('b', {}, '€ ' + euro(c.saldo))),
        h('div.field', {}, h('label', {}, 'Importo incassato'), imp),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try { await api.sospesi.incassa(c.cliente_id, Number(imp.value), 'Incasso sospeso'); close(); toast('Incasso registrato', 'ok'); load(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Registra incasso'),
      ],
    });
  }

  load();
}
