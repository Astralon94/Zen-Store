import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, toast, modal, confirmDialog, icon } from '../ui.js';

const TIPO_LABEL = { fattura: 'Fattura', ricevuta: 'Ricevuta', preventivo: 'Preventivo' };

export async function documenti(root, { setActions }) {
  const canManage = auth.can('documenti.manage');
  const tblWrap = h('div.card');
  if (canManage) setActions(h('button.btn.btn-primary', { onClick: () => editor() }, icon('plus'), 'Nuovo documento'));
  root.appendChild(tblWrap);

  async function load() {
    const list = await api.documenti.list();
    clear(tblWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('doc'), h('div', {}, 'Nessun documento'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Tipo'), h('th', {}, 'Numero'), h('th', {}, 'Data'), h('th', {}, 'Cliente'), h('th.num', {}, 'Totale'), h('th', {}))),
      h('tbody', {}, ...list.map((d) => h('tr', {},
        h('td', {}, h('span.tag', {}, TIPO_LABEL[d.tipo] || d.tipo)),
        h('td', { style: { fontWeight: '600' } }, `${d.numero}/${d.anno}`),
        h('td.muted', {}, new Date(d.data).toLocaleDateString('it-IT')),
        h('td', {}, d.cliente_nome || '—'),
        h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(d.totale)),
        h('td.num', {},
          h('button.btn.btn-sm.btn-ghost', { onClick: () => stampa(d.id) }, icon('print'), 'Stampa'),
          canManage ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(d) }, 'Elimina') : null)))),
    ));
  }

  function del(d) {
    confirmDialog(`Eliminare ${TIPO_LABEL[d.tipo]} ${d.numero}/${d.anno}?`, async () => {
      try { await api.documenti.remove(d.id); toast('Documento eliminato', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    });
  }

  async function stampa(id) {
    const d = await api.documenti.get(id);
    const az = d.azienda || {};
    const w = window.open('', '_blank', 'width=800,height=900');
    const righe = d.righe.map((r) => `<tr><td>${r.descrizione}</td><td class=n>${r.quantita}</td><td class=n>€ ${euro(r.prezzo)}</td><td class=n>${r.aliquota_iva}%</td><td class=n>€ ${euro(r.prezzo * r.quantita)}</td></tr>`).join('');
    w.document.write(`<!doctype html><html><head><meta charset=utf-8><title>${TIPO_LABEL[d.tipo]} ${d.numero}/${d.anno}</title>
      <style>body{font-family:-apple-system,Arial,sans-serif;color:#16181d;padding:40px;max-width:720px;margin:auto}
      h1{font-size:20px;margin:0 0 4px}.muted{color:#71767f;font-size:13px}.hdr{display:flex;justify-content:space-between;margin-bottom:30px}
      table{width:100%;border-collapse:collapse;margin-top:20px}th,td{text-align:left;padding:8px;border-bottom:1px solid #e7e9ee;font-size:13px}
      .n{text-align:right}.tot{margin-top:18px;text-align:right}.tot div{margin:3px 0}.big{font-size:18px;font-weight:700}
      @media print{.noprint{display:none}}</style></head><body>
      <div class=hdr><div><h1>${az.ragione_sociale || 'Azienda'}</h1><div class=muted>${az.indirizzo || ''} ${az.cap || ''} ${az.comune || ''} ${az.prov || ''}</div>
      <div class=muted>${az.piva ? 'P.IVA ' + az.piva : ''} ${az.telefono || ''}</div></div>
      <div style="text-align:right"><h1>${TIPO_LABEL[d.tipo]}</h1><div class=muted>N. ${d.numero}/${d.anno}</div><div class=muted>${new Date(d.data).toLocaleDateString('it-IT')}</div></div></div>
      <div><b>Cliente:</b> ${d.cliente_nome || '—'} ${d.cliente_piva ? '· P.IVA ' + d.cliente_piva : ''}</div>
      <table><thead><tr><th>Descrizione</th><th class=n>Q.tà</th><th class=n>Prezzo</th><th class=n>IVA</th><th class=n>Importo</th></tr></thead><tbody>${righe}</tbody></table>
      <div class=tot><div class=muted>Imponibile: € ${euro(d.imponibile)}</div><div class=muted>IVA: € ${euro(d.iva)}</div><div class=big>Totale: € ${euro(d.totale)}</div></div>
      ${d.note ? '<p class=muted>' + d.note + '</p>' : ''}
      <div class=noprint style="margin-top:30px"><button onclick="print()">Stampa</button></div></body></html>`);
    w.document.close();
  }

  async function editor() {
    const clienti = await api.anagrafiche.list('clienti');
    const tipo = h('select.input', {}, ...Object.entries(TIPO_LABEL).map(([k, v]) => h('option', { value: k }, v)));
    const cliSel = h('select.input', {}, h('option', { value: '' }, '— Cliente —'),
      ...clienti.map((c) => h('option', { value: c.id }, c.ragione_sociale)));
    const note = h('input.input', { placeholder: 'Note (facoltative)' });
    const righe = [];
    const righeBox = h('div');

    function renderRighe() {
      clear(righeBox);
      righe.forEach((r, i) => righeBox.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--border)' } },
        h('input.input', { value: r.descrizione, placeholder: 'Descrizione', style: { flex: '2' }, onInput: (e) => { r.descrizione = e.target.value; } }),
        h('input.input', { type: 'number', step: '1', value: r.quantita, style: { maxWidth: '64px' }, title: 'Q.tà', onInput: (e) => { r.quantita = Number(e.target.value) || 0; upd(); } }),
        h('input.input', { type: 'number', step: '0.01', value: r.prezzo, style: { maxWidth: '84px' }, title: 'Prezzo', onInput: (e) => { r.prezzo = Number(e.target.value) || 0; upd(); } }),
        h('input.input', { type: 'number', step: '1', value: r.aliquota_iva, style: { maxWidth: '64px' }, title: 'IVA%', onInput: (e) => { r.aliquota_iva = Number(e.target.value) || 0; upd(); } }),
        h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => { righe.splice(i, 1); renderRighe(); } }, '×'))));
      upd();
    }
    const totEl = h('div', { style: { textAlign: 'right', fontWeight: '700', marginTop: '8px' } });
    function upd() {
      let imp = 0, iva = 0;
      righe.forEach((r) => { const x = r.prezzo * r.quantita; imp += x; iva += x * r.aliquota_iva / 100; });
      totEl.textContent = `Imponibile € ${euro(imp)} · IVA € ${euro(iva)} · Totale € ${euro(imp + iva)}`;
    }

    modal({
      title: 'Nuovo documento',
      body: [
        h('div.row', {}, h('div.field', {}, h('label', {}, 'Tipo'), tipo), h('div.field', {}, h('label', {}, 'Cliente'), cliSel)),
        h('div.field', {}, h('label', {}, 'Righe'), righeBox),
        h('button.btn.btn-sm', { onClick: () => { righe.push({ descrizione: '', quantita: 1, prezzo: 0, aliquota_iva: 22 }); renderRighe(); } }, icon('plus'), 'Aggiungi riga'),
        totEl,
        h('div.field', {}, h('label', {}, 'Note'), note),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const valide = righe.filter((r) => r.descrizione.trim());
          if (!valide.length) return toast('Aggiungi almeno una riga', 'err');
          try {
            await api.documenti.create({ tipo: tipo.value, cliente_id: cliSel.value || null, note: note.value, righe: valide });
            close(); toast('Documento emesso', 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Emetti'),
      ],
    });
    righe.push({ descrizione: '', quantita: 1, prezzo: 0, aliquota_iva: 22 }); renderRighe();
  }

  load();
}
