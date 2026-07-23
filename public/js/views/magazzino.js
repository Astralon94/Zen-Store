import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, oraDa, toast, modal, icon, exportCsv, printHtml } from '../ui.js';

// Giacenze: stock per magazzino, con filtri, valori, carico e rettifiche.
export async function magazzino(root, { setActions }) {
  const canManage = auth.can('magazzino.manage');
  const [reparti, mags] = await Promise.all([api.reparti.list(), api.magazzini.list()]);
  let righe = [];

  const magSel = h('select.input', { style: { maxWidth: '170px' } }, ...mags.map((m) => h('option', { value: m.id }, m.nome + (m.tipo === 'vendita' ? ' (vendita)' : ''))));
  const search = h('input.input', { placeholder: 'Nome, codice o barcode…', style: { maxWidth: '220px' } });
  const repSel = h('select.input', { style: { maxWidth: '150px' } }, h('option', { value: '' }, 'Tutti i reparti'), ...reparti.map((r) => h('option', { value: r.id }, r.nome)));
  const statoSel = h('select.input', { style: { maxWidth: '150px' } }, ...[['', 'Tutte le giacenze'], ['sottoscorta', 'Sotto-scorta'], ['esaurito', 'Esauriti']].map(([v, l]) => h('option', { value: v }, l)));
  const ordSel = h('select.input', { style: { maxWidth: '140px' } }, ...[['descrizione', 'Nome A-Z'], ['giacenza', 'Giacenza'], ['margine', 'Margine']].map(([v, l]) => h('option', { value: v }, l)));
  const countEl = h('span.muted', { style: { fontSize: '12.5px' } });
  const tblWrap = h('div.card');
  [magSel, repSel, statoSel, ordSel].forEach((el) => el.addEventListener('change', load));

  setActions(
    h('button.btn', { onClick: esporta }, icon('doc'), 'Esporta CSV'),
    h('button.btn', { onClick: stampa }, icon('print'), 'Stampa'));
  root.appendChild(h('div.toolbar', {}, h('span.muted', { style: { fontSize: '12.5px' } }, 'Magazzino'), magSel, search, repSel, statoSel, ordSel, h('span.spacer'), countEl));
  root.appendChild(tblWrap);

  const magCorrente = () => mags.find((m) => m.id === Number(magSel.value)) || mags[0];
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 200); });

  async function load() {
    const r = await api.magazzini.giacenze(magSel.value, { search: search.value, reparto_id: repSel.value, stato: statoSel.value, ordina: ordSel.value });
    righe = r.righe;
    const list = righe.slice(0, 400);
    const valCosto = righe.reduce((t, a) => t + a.quantita * (a.prezzo_acquisto || 0), 0);
    countEl.textContent = `${righe.length} articoli · valore a costo € ${euro(valCosto)}` + (righe.length > 400 ? ' (primi 400)' : '');
    clear(tblWrap);
    if (!righe.length) { tblWrap.appendChild(h('div.empty', {}, icon('box'), h('div', {}, 'Nessun articolo con questi filtri'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Articolo'), h('th', {}, 'Reparto'),
        h('th.num', {}, 'Giacenza'), h('th.num', {}, 'Sotto-scorta'), h('th.num', {}, 'Val. costo'), h('th', {}, 'Stato'), h('th', {}))),
      h('tbody', {}, ...list.map((a) => {
        const sotto = a.sotto_scorta > 0 && a.quantita <= a.sotto_scorta;
        return h('tr', {},
          h('td', { style: { fontWeight: '600' } }, a.descrizione, a.codice ? h('span.muted', { style: { fontWeight: '400', marginLeft: '8px', fontSize: '12px' } }, a.codice) : null),
          h('td', {}, a.reparto_nome ? h('span.tag', {}, h('span.dot', { style: { background: a.reparto_colore } }), a.reparto_nome) : '—'),
          h('td.num', { style: { fontWeight: '700', color: sotto ? 'var(--danger)' : 'var(--text)' } }, a.quantita),
          h('td.num.muted', {}, a.sotto_scorta || '—'),
          h('td.num.muted', {}, a.prezzo_acquisto ? '€ ' + euro(a.quantita * a.prezzo_acquisto) : '—'),
          h('td', {}, a.quantita <= 0 ? h('span', { class: 'pill-fiscal pill-prelievo' }, 'Esaurito')
            : (sotto ? h('span', { class: 'pill-fiscal pill-MONOFASE' }, 'Da riordinare')
            : (a.sotto_scorta > 0 ? h('span', { class: 'pill-fiscal pill-op' }, 'OK') : h('span.muted', {}, '—')))),
          h('td.num', {},
            h('button.btn.btn-sm.btn-ghost', { onClick: () => storico(a) }, 'Storico'),
            canManage ? h('button.btn.btn-sm.btn-ghost', { onClick: () => carico(a) }, 'Carico') : null,
            canManage ? h('button.btn.btn-sm.btn-ghost', { onClick: () => scorta(a) }, 'Scorta') : null));
      })),
    ));
  }

  function esporta() {
    exportCsv(`giacenze_${magCorrente().nome}`, ['Articolo', 'Codice', 'Reparto', 'Giacenza', 'Sotto-scorta', 'Prezzo acquisto', 'Valore costo'],
      righe.map((a) => [a.descrizione, a.codice || '', a.reparto_nome || '', a.quantita, a.sotto_scorta || 0, a.prezzo_acquisto || 0, (a.quantita * (a.prezzo_acquisto || 0)).toFixed(2)]));
  }
  function stampa() {
    const val = righe.reduce((t, a) => t + a.quantita * (a.prezzo_acquisto || 0), 0);
    const rows = righe.slice(0, 800).map((a) => `<tr><td>${a.descrizione}</td><td>${a.reparto_nome || ''}</td><td class=n>${a.quantita}</td><td class=n>${a.sotto_scorta || ''}</td><td class=n>€ ${euro(a.quantita * (a.prezzo_acquisto || 0))}</td></tr>`).join('');
    printHtml('Inventario · ' + magCorrente().nome, new Date().toLocaleString('it-IT') + ` · ${righe.length} articoli`,
      `<table><thead><tr><th>Articolo</th><th>Reparto</th><th class=n>Giacenza</th><th class=n>Sotto-scorta</th><th class=n>Val. costo</th></tr></thead><tbody>${rows}</tbody></table><div class=tot>Valore a costo: € ${euro(val)}</div>`);
  }

  const TIPO_MOV = { carico: 'Carico', scarico: 'Scarico', rettifica: 'Rettifica', vendita: 'Vendita', reso: 'Reso', ordine: 'Merce ricevuta', trasferimento: 'Trasferimento', autoconsumo: 'Auto-consumo' };
  async function storico(a) {
    const mov = await api.articoli.movimenti(a.articolo_id);
    modal({
      title: `Movimenti · ${a.descrizione}`,
      body: [mov.length
        ? h('table.tbl', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Data'), h('th', {}, 'Tipo'), h('th.num', {}, 'Q.tà'), h('th.num', {}, 'Giac.'), h('th', {}, 'Rif.'))),
            h('tbody', {}, ...mov.map((m) => h('tr', {},
              h('td.muted', {}, new Date(m.creata_il).toLocaleDateString('it-IT') + ' ' + oraDa(m.creata_il)),
              h('td', {}, TIPO_MOV[m.tipo] || m.tipo),
              h('td.num', { style: { fontWeight: '700', color: m.quantita >= 0 ? 'var(--success)' : 'var(--danger)' } }, (m.quantita >= 0 ? '+' : '') + m.quantita),
              h('td.num.muted', {}, m.giacenza_dopo),
              h('td.muted', {}, m.riferimento || m.causale || '—')))))
        : h('div.empty', {}, 'Nessun movimento registrato')],
      footer: (close) => [h('button.btn.btn-primary', { onClick: close }, 'Chiudi')],
    });
  }

  function carico(a) {
    const q = h('input.input', { type: 'number', step: '1', placeholder: '0', autofocus: true });
    const causale = h('input.input', { placeholder: 'Es. bolla n. 123' });
    modal({
      title: `Carico merce · ${a.descrizione}`,
      body: [
        h('div.muted', { style: { fontSize: '13px' } }, `In ${magCorrente().nome} · giacenza attuale: `, h('b', {}, String(a.quantita))),
        h('div.field', {}, h('label', {}, 'Quantità in ingresso'), q),
        h('div.field', {}, h('label', {}, 'Riferimento (facoltativo)'), causale),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const val = Number(q.value);
          if (!val) return toast('Inserisci una quantità', 'err');
          try { await api.articoli.carico(a.articolo_id, val, causale.value, null, magSel.value); close(); toast('Carico registrato', 'ok'); load(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Carica'),
      ],
    });
  }

  function scorta(a) {
    const gia = h('input.input', { type: 'number', step: '1', value: a.quantita });
    const ss = h('input.input', { type: 'number', step: '1', value: a.sotto_scorta });
    modal({
      title: `Giacenza e scorta · ${a.descrizione}`,
      body: [
        h('div.note-box', {}, `La rettifica corregge la giacenza in ${magCorrente().nome} (es. inventario). La sotto-scorta è la soglia di riordino (globale).`),
        h('div.row', {}, h('div.field', {}, h('label', {}, 'Giacenza (rettifica)'), gia), h('div.field', {}, h('label', {}, 'Sotto-scorta'), ss)),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try { await api.articoli.scorta(a.articolo_id, Number(ss.value) || 0, Number(gia.value) || 0, magSel.value); close(); toast('Aggiornato', 'ok'); load(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Salva'),
      ],
    });
  }

  load();
}
