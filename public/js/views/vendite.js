import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, oraDa, modal, confirmDialog, toast, icon, exportCsv, printHtml, pager, righePerPagina, onResizeWhileMounted } from '../ui.js';

// scope: 'own' (le mie vendite) | 'all' (tutte). Passato dalla rotta.
export async function vendite(root, { setActions, scope = 'all' }) {
  const oggi = new Date().toISOString().slice(0, 10);
  const dateInput = h('input.input', { type: 'date', value: oggi, style: { maxWidth: '160px' } });
  const operSel = (scope === 'all') ? h('select.input', { style: { maxWidth: '170px' } }, h('option', { value: '' }, 'Tutti gli operatori')) : null;
  const totWrap = h('div');
  const tblWrap = h('div.card');
  const pagerWrap = h('div');
  let lastList = [];
  let page = 0;

  setActions(dateInput, operSel,
    h('button.btn', { onClick: esporta }, icon('doc'), 'CSV'),
    h('button.btn', { onClick: stampa }, icon('print'), 'Stampa'));
  root.appendChild(totWrap);
  root.appendChild(tblWrap);
  root.appendChild(pagerWrap);
  dateInput.addEventListener('change', () => { page = 0; load(); });
  if (operSel) operSel.addEventListener('change', () => { page = 0; render(); });
  onResizeWhileMounted(tblWrap, render);

  function esporta() {
    const l = filtrata();
    exportCsv(`vendite_${dateInput.value}`, ['N.', 'Ora', 'Operatore', 'Pagamento', 'Totale'],
      l.map((v) => [v.id, oraDa(v.creata_il), v.operatore || '', v.metodo_pagamento, v.totale]));
  }
  function stampa() {
    const l = filtrata();
    const tot = l.reduce((s, v) => s + v.totale, 0);
    const rows = l.map((v) => `<tr><td>#${v.id}</td><td>${oraDa(v.creata_il)}</td><td>${v.operatore || ''}</td><td>${v.metodo_pagamento}</td><td class=n>€ ${euro(v.totale)}</td></tr>`).join('');
    printHtml('Vendite del ' + new Date(dateInput.value).toLocaleDateString('it-IT') + (operSel && operSel.value ? ' · ' + operSel.value : ''), `${l.length} scontrini`,
      `<table><thead><tr><th>N.</th><th>Ora</th><th>Operatore</th><th>Pagamento</th><th class=n>Totale</th></tr></thead><tbody>${rows}</tbody></table><div class=tot>Totale: € ${euro(tot)}</div>`);
  }

  async function load() {
    const list = await api.vendite.list(scope, dateInput.value);
    lastList = list;
    if (operSel) {
      const sel = operSel.value;
      const ops = [...new Set(list.map((v) => v.operatore).filter(Boolean))].sort();
      clear(operSel); operSel.appendChild(h('option', { value: '' }, 'Tutti gli operatori'));
      ops.forEach((o) => operSel.appendChild(h('option', { value: o, selected: o === sel ? 'selected' : null }, o)));
    }
    render();
  }

  function filtrata() { return (operSel && operSel.value) ? lastList.filter((v) => v.operatore === operSel.value) : lastList; }

  function render() {
    const list = filtrata();
    const tot = list.reduce((s, v) => s + v.totale, 0);
    clear(totWrap);
    totWrap.appendChild(h('div.grid.grid-4', { style: { marginBottom: '16px' } },
      h('div.card.stat', {}, h('div.stat-label', {}, 'Scontrini'), h('div.stat-value', {}, String(list.length))),
      h('div.card.stat', {}, h('div.stat-label', {}, 'Totale incassato'), h('div.stat-value.money', {}, euro(tot))),
    ));

    clear(tblWrap); clear(pagerWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('vendite'), h('div', {}, 'Nessuna vendita in questa data'))); return; }
    const size = righePerPagina(tblWrap);
    const pages = Math.max(1, Math.ceil(list.length / size));
    page = Math.min(Math.max(0, page), pages - 1);
    const pagina = list.slice(page * size, page * size + size);
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'N.'), h('th', {}, 'Ora'),
        scope === 'all' ? h('th', {}, 'Operatore') : null,
        h('th', {}, 'Pagamento'), h('th.num', {}, 'Totale'), h('th', {}))),
      h('tbody', {}, ...pagina.map((v) => h('tr', { style: v.annullata ? { opacity: '.5' } : {} },
        h('td', { style: { fontWeight: '600' } }, '#' + v.id, v.annullata ? h('span.pill-fiscal.pill-prelievo', { style: { marginLeft: '8px' } }, 'stornata') : null),
        h('td', {}, oraDa(v.creata_il)),
        scope === 'all' ? h('td.muted', {}, v.operatore || '—') : null,
        h('td', {}, h('span.tag', {}, v.metodo_pagamento)),
        h('td.num', { style: { fontWeight: '700', color: v.totale < 0 ? 'var(--danger)' : 'var(--text)' } }, '€ ' + euro(v.totale)),
        h('td.num', {},
          h('button.btn.btn-sm.btn-ghost', { onClick: () => dettaglio(v.id) }, 'Dettaglio'),
          (scope === 'all' && !v.annullata && v.totale >= 0 && auth.can('vendite.storna')) ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => storna(v) }, 'Storna') : null)))),
    ));
    const pg = pager(page, pages, (p) => { page = p; render(); });
    if (pg) pagerWrap.appendChild(pg);
  }

  function storna(v) {
    confirmDialog(`Stornare la vendita #${v.id} (€ ${euro(v.totale)})? Il magazzino verrà ripristinato.`, async () => {
      try { await api.vendite.storna(v.id); toast('Vendita stornata', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    });
  }

  async function dettaglio(id) {
    const v = await api.vendite.get(id);
    modal({
      title: `Scontrino #${v.id} · ${oraDa(v.creata_il)}`,
      body: [
        h('table.tbl', {}, h('tbody', {}, ...v.righe.map((r) => h('tr', {},
          h('td', {}, r.descrizione, r.sconto > 0 ? h('span.cl-sconto-badge', {}, '−€ ' + euro(r.sconto)) : null),
          h('td.num.muted', {}, r.quantita + ' × € ' + euro(r.prezzo)),
          h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(r.prezzo * r.quantita - (r.sconto || 0))))))),
        v.sconto > 0 ? h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '10px 6px 0', color: 'var(--danger)' } },
          h('span', {}, 'Sconto'), h('span', { style: { fontWeight: '700' } }, '−€ ' + euro(v.sconto))) : null,
        h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '14px 6px 0', borderTop: '1px solid var(--border)', marginTop: '6px' } },
          h('span', { style: { fontWeight: '700', fontSize: '16px' } }, 'Totale'),
          h('span', { style: { fontWeight: '750', fontSize: '18px' } }, '€ ' + euro(v.totale))),
        h('div.muted', { style: { fontSize: '12px', textAlign: 'center' } }, 'Pagamento: ' + v.metodo_pagamento + (v.operatore ? ' · Operatore: ' + v.operatore : '')),
      ],
      footer: (close) => [h('button.btn.btn-primary', { onClick: close }, 'Chiudi')],
    });
  }

  load();
}
