import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, oraDa, icon } from '../ui.js';

export async function dashboard(root) {
  const s = await api.stats.oggi();

  const stat = (label, value, money) =>
    h('div.card.stat', {},
      h('div.stat-label', {}, label),
      h('div', { class: 'stat-value' + (money ? ' money' : '') }, money ? euro(value) : String(value)));

  root.appendChild(h('div.grid.grid-4', {},
    stat('Incasso di oggi', s.incasso, true),
    stat('Scontrini', s.scontrini),
    stat('Ticket medio', s.ticket_medio, true),
    stat('Reparti attivi oggi', s.per_reparto.length),
  ));

  // Alert sotto-scorta
  const ss = s.sottoscorta || [];
  if (ss.length && auth.can('magazzino.view')) {
    root.appendChild(h('div.alert-box', { style: { marginTop: '16px' } },
      icon('alert'),
      h('div', { style: { flex: '1' } },
        h('div', { style: { fontWeight: '650', marginBottom: '2px' } }, `${ss.length} articoli sotto-scorta`),
        h('div', { style: { fontSize: '12.5px', color: 'var(--text-muted)' } },
          ss.slice(0, 5).map((a) => `${a.descrizione} (${a.giacenza}/${a.sotto_scorta})`).join(' · ') + (ss.length > 5 ? ' …' : ''))),
      h('a.btn.btn-sm', { href: '#/admin/magazzino' }, 'Vai al magazzino')));
  }

  const perReparto = h('div.card', {},
    h('div.card-pad', {}, h('div.section-head', {}, h('h2', {}, 'Incasso per reparto'))),
    s.per_reparto.length
      ? h('div', { style: { padding: '0 18px 18px' } }, ...s.per_reparto.map((r) => {
          const max = Math.max(...s.per_reparto.map((x) => x.totale)) || 1;
          return h('div', { style: { margin: '12px 0' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: '5px' } },
              h('span', { style: { fontWeight: '600', fontSize: '13px' } }, r.reparto),
              h('span', { style: { fontWeight: '700', fontVariantNumeric: 'tabular-nums' } }, '€ ' + euro(r.totale))),
            h('div', { style: { height: '8px', background: 'var(--surface-2)', borderRadius: '6px', overflow: 'hidden' } },
              h('div', { style: { height: '100%', width: (r.totale / max * 100) + '%', background: r.colore, borderRadius: '6px' } })));
        }))
      : h('div.empty', {}, icon('vendite'), h('div', {}, 'Nessuna vendita registrata oggi')),
  );

  const ultime = h('div.card', {},
    h('div.card-pad', {}, h('div.section-head', {}, h('h2', {}, 'Ultime vendite'),
      h('a.btn.btn-sm.btn-ghost', { href: '#/admin/vendite' }, 'Vedi tutte'))),
    s.ultime.length
      ? h('table.tbl', {}, h('tbody', {}, ...s.ultime.map((v) =>
          h('tr', {},
            h('td', { style: { width: '60px' } }, '#' + v.id),
            h('td', {}, oraDa(v.creata_il)),
            h('td', {}, h('span.tag', {}, v.metodo_pagamento)),
            h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(v.totale))))))
      : h('div.empty', {}, 'Ancora niente qui'),
  );

  root.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', marginTop: '16px' } }, perReparto, ultime));
}
