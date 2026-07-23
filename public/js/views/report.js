import { api } from '../api.js';
import { h, euro, clear, icon, printHtml } from '../ui.js';

// Report & statistiche dettagliate con filtri (periodo, reparto, operatore, metodo).
export async function report(root, { setActions }) {
  const reparti = await api.reparti.list();
  const oggi = new Date().toISOString().slice(0, 10);

  // Filtri
  const filtri = { da: oggi, a: oggi, reparto_id: '', operatore: '', metodo: '' };
  const daIn = h('input.input', { type: 'date', value: filtri.da, style: { maxWidth: '150px' }, onChange: (e) => { filtri.da = e.target.value; presetSel.value = ''; } });
  const aIn = h('input.input', { type: 'date', value: filtri.a, style: { maxWidth: '150px' }, onChange: (e) => { filtri.a = e.target.value; presetSel.value = ''; } });
  const repSel = h('select.input', { style: { maxWidth: '170px' }, onChange: (e) => { filtri.reparto_id = e.target.value; } },
    h('option', { value: '' }, 'Tutti i reparti'), ...reparti.map((r) => h('option', { value: r.id }, r.nome)));
  const opSel = h('select.input', { style: { maxWidth: '160px' }, onChange: (e) => { filtri.operatore = e.target.value; } }, h('option', { value: '' }, 'Tutti gli operatori'));
  const metSel = h('select.input', { style: { maxWidth: '150px' }, onChange: (e) => { filtri.metodo = e.target.value; } },
    h('option', { value: '' }, 'Tutti i pagamenti'), ...[['contanti', 'Contanti'], ['contanti2', 'Contanti 2'], ['carta', 'Carta'], ['carta_backup', 'Carta Backup'], ['credito', 'Credito'], ['autoconsumo', 'Auto-consumo']].map(([v, l]) => h('option', { value: v }, l)));

  const presetSel = h('select.input', { style: { maxWidth: '150px' } }, ...[
    ['', 'Personalizzato'], ['oggi', 'Oggi'], ['ieri', 'Ieri'], ['7g', 'Ultimi 7 giorni'],
    ['mese', 'Questo mese'], ['mesescorso', 'Mese scorso'], ['anno', "Quest'anno"],
  ].map(([v, l]) => h('option', { value: v }, l)));
  presetSel.value = 'oggi';
  presetSel.addEventListener('change', () => { applicaPreset(presetSel.value); load(); });
  function applicaPreset(p) {
    const d = new Date(oggi + 'T00:00:00'); const fmt = (x) => x.toISOString().slice(0, 10);
    let da = oggi, a = oggi;
    if (p === 'ieri') { const y = new Date(d); y.setDate(y.getDate() - 1); da = a = fmt(y); }
    else if (p === '7g') { const s = new Date(d); s.setDate(s.getDate() - 6); da = fmt(s); }
    else if (p === 'mese') { da = oggi.slice(0, 8) + '01'; }
    else if (p === 'mesescorso') { const s = new Date(d.getFullYear(), d.getMonth() - 1, 1); const e = new Date(d.getFullYear(), d.getMonth(), 0); da = fmt(s); a = fmt(e); }
    else if (p === 'anno') { da = oggi.slice(0, 4) + '-01-01'; }
    filtri.da = da; filtri.a = a; daIn.value = da; aIn.value = a;
  }

  let ultimo = null;
  setActions(presetSel, daIn, aIn, repSel, opSel, metSel, h('button.btn.btn-primary', { onClick: load }, 'Applica'),
    h('button.btn', { onClick: stampa }, icon('print'), 'Stampa'));

  function stampa() {
    if (!ultimo) return;
    const r = ultimo;
    const tbl = (tit, righe) => `<h3 style="font-size:14px;margin:18px 0 4px">${tit}</h3><table><tbody>${righe}</tbody></table>`;
    const kv = (k, v) => `<tr><td>${k}</td><td class=n>${v}</td></tr>`;
    let html = tbl('Riepilogo', kv('Incasso', '€ ' + euro(r.tot.incasso)) + kv('Scontrini', r.tot.scontrini) + kv('Ticket medio', '€ ' + euro(r.tot.ticket_medio)) + kv('Pezzi venduti', Math.round(r.tot.pezzi)) + kv('Margine lordo', '€ ' + euro(r.margine.margine)));
    html += tbl('Per reparto', r.per_reparto.map((x) => kv(x.reparto, '€ ' + euro(x.totale))).join(''));
    html += tbl('Per operatore', r.per_operatore.map((x) => kv(x.operatore, '€ ' + euro(x.totale))).join(''));
    html += tbl('Articoli più venduti', r.top_articoli.map((x) => kv(x.descrizione + ` (${Math.round(x.qta)} pz)`, '€ ' + euro(x.totale))).join(''));
    if (r.riepilogo_iva && r.riepilogo_iva.length) {
      const lab = (x) => x.natura === 'IVA' ? 'IVA ' + (x.aliquota || 0) + '%' : (x.natura === 'NON_RISCOSSA' ? 'Non riscossa' : (x.natura === 'MONOFASE' ? 'Monofase' : x.natura));
      html += tbl('Riepilogo IVA (corrispettivi)', r.riepilogo_iva.map((x) => `<tr><td>${lab(x)}</td><td class=n>imp. € ${euro(x.imponibile)}</td><td class=n>iva € ${euro(x.iva)}</td><td class=n>€ ${euro(x.lordo)}</td></tr>`).join(''));
    }
    if (r.aggi && r.aggi.length) {
      html += tbl('Distinta aggi (tabacchi / valori)', r.aggi.map((x) => `<tr><td>${x.reparto} (${x.aggio_pct || 0}%)</td><td class=n>venduto € ${euro(x.lordo)}</td><td class=n>aggio € ${euro(x.aggio)}</td></tr>`).join('')
        + kv('<b>Totale aggi</b>', '<b>€ ' + euro(r.aggi_tot ? r.aggi_tot.aggio : 0) + '</b>'));
    }
    if (r.pagamenti_fornitori && r.pagamenti_fornitori.length) html += tbl('Pagamenti a fornitori (cassa)', r.pagamenti_fornitori.map((x) => kv(x.fornitore, '€ ' + euro(x.totale))).join(''));
    printHtml('Report vendite', `Dal ${new Date(r.da).toLocaleDateString('it-IT')} al ${new Date(r.a).toLocaleDateString('it-IT')}`, html);
  }
  root.appendChild(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' } }));
  const bodyEl = h('div');
  root.appendChild(bodyEl);

  const stat = (label, value, money) => h('div.card.stat', {}, h('div.stat-label', {}, label), h('div', { class: 'stat-value' + (money ? ' money' : '') }, money ? euro(value) : String(value)));
  const card = (titolo, contenuto, extra) => h('div.card', {}, h('div.card-pad', {}, h('div.section-head', {}, h('h2', {}, titolo), extra || null)), contenuto);
  const barre = (items, key, labelKey, colorKey) => {
    if (!items.length) return h('div.empty', { style: { padding: '24px' } }, 'Nessun dato');
    const max = Math.max(...items.map((x) => Math.abs(x[key])), 1);
    return h('div', { style: { padding: '4px 18px 18px' } }, ...items.map((r) => h('div', { style: { margin: '9px 0' } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: '4px', fontSize: '13px' } },
        h('span', { style: { fontWeight: '600' } }, r[labelKey] || '—'),
        h('span', { style: { fontWeight: '700', fontVariantNumeric: 'tabular-nums' } }, '€ ' + euro(r[key]))),
      h('div', { style: { height: '7px', background: 'var(--surface-2)', borderRadius: '5px', overflow: 'hidden' } },
        h('div', { style: { height: '100%', width: (Math.abs(r[key]) / max * 100) + '%', background: r[colorKey] || 'var(--accent)', borderRadius: '5px' } })))));
  };
  // Grafico a barre verticali (andamento giornaliero / orario)
  const colonne = (items, key, labelKey) => {
    if (!items.length) return h('div.empty', { style: { padding: '24px' } }, 'Nessun dato');
    const max = Math.max(...items.map((x) => x[key]), 1);
    return h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '4px', height: '160px', padding: '18px', overflowX: 'auto' } },
      ...items.map((r) => h('div', { style: { flex: '1', minWidth: '18px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' } },
        h('div', { title: '€ ' + euro(r[key]), style: { width: '100%', height: (r[key] / max * 120) + 'px', minHeight: '2px', background: 'var(--accent)', borderRadius: '4px 4px 0 0' } }),
        h('div', { style: { fontSize: '10px', color: 'var(--text-muted)', whiteSpace: 'nowrap' } }, r[labelKey]))));
  };

  async function load() {
    bodyEl.appendChild(h('div.muted', { style: { padding: '8px' } }, 'Caricamento…'));
    const [r, mag] = await Promise.all([api.report.vendite(filtri), api.report.magazzino()]);
    ultimo = r;
    // popola operatori una volta
    if (opSel.children.length <= 1 && r.operatori) r.operatori.forEach((o) => opSel.appendChild(h('option', { value: o }, o)));
    clear(bodyEl);

    // KPI
    bodyEl.appendChild(h('div.grid.grid-4', {},
      stat('Incasso', r.tot.incasso, true), stat('Scontrini', r.tot.scontrini),
      stat('Ticket medio', r.tot.ticket_medio, true), stat('Margine lordo', r.margine.margine, true)));
    bodyEl.appendChild(h('div.grid.grid-4', { style: { marginTop: '16px' } },
      stat('Pezzi venduti', Math.round(r.tot.pezzi)), stat('Pezzi/scontrino', r.tot.pezzi_medi.toFixed(1)),
      stat('Sconti applicati', r.tot.sconti, true), stat('Costo del venduto', r.margine.costo, true)));

    // Andamento
    bodyEl.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', marginTop: '16px' } },
      card('Andamento giornaliero', colonne(r.giornaliero.map((g) => ({ ...g, giornoBreve: g.giorno.slice(8) + '/' + g.giorno.slice(5, 7) })), 'totale', 'giornoBreve')),
      card('Distribuzione oraria', colonne(r.orario.map((o) => ({ ...o, oraL: o.ora + 'h' })), 'totale', 'oraL'))));

    // Reparto / operatore
    bodyEl.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', marginTop: '16px' } },
      card('Incasso per reparto', barre(r.per_reparto, 'totale', 'reparto', 'colore')),
      card('Per operatore', barre(r.per_operatore, 'totale', 'operatore'))));

    // Pagamenti / natura fiscale
    bodyEl.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', marginTop: '16px' } },
      card('Per metodo di pagamento', tabellina(r.per_pagamento, 'metodo_pagamento', ['n', 'totale'])),
      card('Per natura fiscale', barre(r.per_natura, 'totale', 'natura'))));

    // Riepilogo IVA / corrispettivi
    const iva = r.riepilogo_iva || [];
    const totImp = iva.reduce((s, x) => s + x.imponibile, 0), totIva = iva.reduce((s, x) => s + x.iva, 0), totLordo = iva.reduce((s, x) => s + x.lordo, 0);
    const ivaLabel = (x) => x.natura === 'IVA' ? (x.aliquota ? 'IVA ' + x.aliquota + '%' : 'IVA 0%') : (x.natura === 'NON_RISCOSSA' ? 'Non riscossa' : (x.natura === 'MONOFASE' ? 'Monofase' : x.natura));
    bodyEl.appendChild(h('div', { style: { marginTop: '16px' } },
      card('Riepilogo IVA (corrispettivi)', iva.length
        ? h('table.tbl', {},
            h('thead', {}, h('tr', {}, h('th', {}, 'Aliquota / Natura'), h('th.num', {}, 'Imponibile'), h('th.num', {}, 'IVA'), h('th.num', {}, 'Corrispettivo'))),
            h('tbody', {}, ...iva.map((x) => h('tr', {},
              h('td', { style: { fontWeight: '600' } }, ivaLabel(x)),
              h('td.num.muted', {}, '€ ' + euro(x.imponibile)),
              h('td.num.muted', {}, '€ ' + euro(x.iva)),
              h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(x.lordo)))),
            h('tr', { style: { borderTop: '2px solid var(--border-strong)' } },
              h('td', { style: { fontWeight: '750' } }, 'Totale'),
              h('td.num', { style: { fontWeight: '750' } }, '€ ' + euro(totImp)),
              h('td.num', { style: { fontWeight: '750' } }, '€ ' + euro(totIva)),
              h('td.num', { style: { fontWeight: '750' } }, '€ ' + euro(totLordo)))))
        : h('div.empty', { style: { padding: '24px' } }, 'Nessun corrispettivo nel periodo'))));

    // Distinta aggi (compensi tabaccaio/rivenditore su tabacchi e valori)
    const aggi = r.aggi || [];
    bodyEl.appendChild(h('div', { style: { marginTop: '16px' } },
      card('Distinta aggi (tabacchi / valori)', aggi.length
        ? h('table.tbl', {},
            h('thead', {}, h('tr', {}, h('th', {}, 'Reparto'), h('th.num', {}, 'Aggio %'), h('th.num', {}, 'Pezzi'), h('th.num', {}, 'Venduto'), h('th.num', {}, 'Aggio maturato'))),
            h('tbody', {}, ...aggi.map((x) => h('tr', {},
              h('td', {}, h('span.tag', {}, h('span.dot', { style: { background: x.colore } }), x.reparto)),
              h('td.num.muted', {}, (x.aggio_pct || 0) + '%'),
              h('td.num.muted', {}, Math.round(x.pezzi)),
              h('td.num.muted', {}, '€ ' + euro(x.lordo)),
              h('td.num', { style: { fontWeight: '700', color: 'var(--success)' } }, '€ ' + euro(x.aggio)))),
            h('tr', { style: { borderTop: '2px solid var(--border-strong)' } },
              h('td', { style: { fontWeight: '750' } }, 'Totale'),
              h('td', {}), h('td', {}),
              h('td.num', { style: { fontWeight: '750' } }, '€ ' + euro(r.aggi_tot ? r.aggi_tot.lordo : 0)),
              h('td.num', { style: { fontWeight: '750', color: 'var(--success)' } }, '€ ' + euro(r.aggi_tot ? r.aggi_tot.aggio : 0)))))
        : h('div.empty', { style: { padding: '24px' } }, 'Nessun aggio nel periodo (imposta l\'aggio % su reparti o articoli tabacchi/valori)'))));

    // Top articoli / margine per reparto
    bodyEl.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', marginTop: '16px' } },
      card('Articoli più venduti', r.top_articoli.length
        ? h('table.tbl', {}, h('tbody', {}, ...r.top_articoli.map((a) => h('tr', {},
            h('td', {}, a.descrizione), h('td.num.muted', {}, Math.round(a.qta) + ' pz'), h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(a.totale))))))
        : h('div.empty', { style: { padding: '24px' } }, 'Nessun dato')),
      card('Margine per reparto', barre(r.margine_reparto, 'margine', 'reparto', 'colore'))));

    // Report specifici: servizi (incassi/vincite/spese) e acquisti per fornitore
    bodyEl.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', marginTop: '16px' } },
      card('Servizi di cassa', (r.servizi && r.servizi.length)
        ? h('table.tbl', {}, h('tbody', {}, ...r.servizi.map((s) => h('tr', {},
            h('td', { style: { textTransform: 'capitalize' } }, s.categoria), h('td.muted', {}, s.servizio), h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(s.totale))))))
        : h('div.empty', { style: { padding: '24px' } }, 'Nessun movimento di servizio')),
      card('Acquisti per fornitore (ordini)', (r.acquisti_fornitori && r.acquisti_fornitori.length)
        ? barre(r.acquisti_fornitori, 'totale', 'fornitore')
        : h('div.empty', { style: { padding: '24px' } }, 'Nessun acquisto nel periodo'))));

    // Pagamenti a fornitori dai movimenti di cassa (uscite per fornitore)
    bodyEl.appendChild(h('div', { style: { marginTop: '16px' } },
      card('Pagamenti a fornitori (cassa)', (r.pagamenti_fornitori && r.pagamenti_fornitori.length)
        ? h('table.tbl', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Fornitore'), h('th.num', {}, 'N. pagamenti'), h('th.num', {}, 'Totale pagato'))),
            h('tbody', {}, ...r.pagamenti_fornitori.map((x) => h('tr', {},
              h('td', { style: { fontWeight: '600' } }, x.fornitore),
              h('td.num.muted', {}, x.n),
              h('td.num', { style: { fontWeight: '700', color: 'var(--danger)' } }, '€ ' + euro(x.totale))))))
        : h('div.empty', { style: { padding: '24px' } }, 'Nessun pagamento a fornitori nel periodo'))));

    // Movimenti cassa / credito / magazzino
    bodyEl.appendChild(h('div.grid.grid-3', { style: { marginTop: '16px' } },
      card('Movimenti di cassa', rigaKV([['Versamenti', r.cassa.versamenti], ['Prelievi', r.cassa.prelievi]])),
      card('Credito clienti', rigaKV([['Nuovi sospesi', r.credito.addebiti], ['Incassi sospesi', r.credito.accrediti]])),
      card('Valorizzazione magazzino', rigaKV([['A costo', mag.costo], ['A vendita', mag.vendita], ['Margine potenziale', mag.vendita - mag.costo]]))));
  }

  function tabellina(items, labelKey, cols) {
    if (!items.length) return h('div.empty', { style: { padding: '24px' } }, 'Nessun dato');
    return h('table.tbl', {}, h('tbody', {}, ...items.map((r) => h('tr', {},
      h('td', { style: { fontWeight: '600' } }, r[labelKey]),
      h('td.num.muted', {}, r.n + ' scontr.'),
      h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(r.totale))))));
  }
  function rigaKV(pairs) {
    return h('div', { style: { padding: '4px 18px 18px' } }, ...pairs.map(([k, v]) =>
      h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border)' } },
        h('span.muted', {}, k), h('span', { style: { fontWeight: '700' } }, '€ ' + euro(v)))));
  }

  applicaPreset('oggi'); load();
}
