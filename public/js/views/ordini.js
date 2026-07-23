import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, oraDa, toast, modal, confirmDialog, icon, downloadText } from '../ui.js';

const STATO_PILL = { bozza: 'pill-op', inviato: 'pill-IVA', confermato: 'pill-NON_RISCOSSA', parziale: 'pill-MONOFASE', ricevuto: 'pill-op' };

export async function ordini(root, { setActions }) {
  const canManage = auth.can('ordini.manage');
  const tblWrap = h('div.card');
  if (canManage) setActions(
    h('button.btn', { onClick: proposta }, icon('alert'), 'Proposta riordino'),
    h('button.btn.btn-primary', { onClick: () => editor() }, icon('plus'), 'Nuovo ordine'));
  root.appendChild(tblWrap);

  async function load() {
    const list = await api.ordini.list();
    clear(tblWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('ordini'), h('div', {}, 'Nessun ordine'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'N.'), h('th', {}, 'Data'), h('th', {}, 'Fornitore'), h('th', {}, 'Stato'), h('th', {}))),
      h('tbody', {}, ...list.map((o) => h('tr', {},
        h('td', { style: { fontWeight: '600' } }, `${o.numero}/${o.anno}`),
        h('td.muted', {}, new Date(o.data).toLocaleDateString('it-IT')),
        h('td', {}, o.fornitore_nome || '—'),
        h('td', {}, h('span', { class: 'pill-fiscal ' + (STATO_PILL[o.stato] || 'pill-op') }, o.stato)),
        h('td.num', {},
          h('button.btn.btn-sm.btn-ghost', { onClick: () => apri(o.id) }, 'Apri'),
          canManage ? h('button.btn.btn-sm.btn-ghost', { title: 'Genera il file d\'ordine per il portale Logista', onClick: () => esportaLogista(o) }, 'Invia Logista') : null,
          canManage ? h('button.btn.btn-sm.btn-ghost', { title: 'Importa la conferma d\'ordine dal portale Logista', onClick: () => importaConferma(o) }, 'Conferma') : null,
          canManage && o.stato !== 'ricevuto' ? h('button.btn.btn-sm.btn-ghost', { onClick: () => ricevi(o.id) }, 'Ricevi') : null,
          canManage ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(o) }, 'Elimina') : null)))),
    ));
  }

  function del(o) {
    confirmDialog(`Eliminare l'ordine ${o.numero}/${o.anno}?`, async () => {
      try { await api.ordini.remove(o.id); toast('Ordine eliminato', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    });
  }

  async function apri(id) {
    const o = await api.ordini.get(id);
    modal({
      title: `Ordine ${o.numero}/${o.anno} · ${o.fornitore_nome || '—'}`,
      body: [
        h('div.muted', { style: { fontSize: '12.5px' } }, 'Stato: ' + o.stato + ' · ' + new Date(o.data).toLocaleDateString('it-IT')),
        h('table.tbl', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Articolo'), h('th.num', {}, 'Ordinato'), h('th.num', {}, 'Confermato'), h('th.num', {}, 'Ricevuto'))),
          h('tbody', {}, ...o.righe.map((r) => h('tr', {},
            h('td', {}, r.descrizione),
            h('td.num', {}, r.qta_ordinata),
            h('td.num.muted', {}, r.qta_confermata > 0 ? r.qta_confermata : '—'),
            h('td.num', { style: { color: r.qta_ricevuta >= (r.qta_confermata > 0 ? r.qta_confermata : r.qta_ordinata) ? 'var(--success)' : 'var(--text-muted)' } }, r.qta_ricevuta))))),
      ],
      footer: (close) => [h('button.btn.btn-primary', { onClick: close }, 'Chiudi')],
    });
  }

  async function esportaLogista(o) {
    try {
      const r = await api.ordini.logistaExport(o.id);
      if (!r.righe) return toast('Ordine senza righe', 'err');
      downloadText(r.nome, r.testo);
      toast(`File d'ordine generato (${r.righe} righe) · carica su portale Logista`, 'ok');
      load();
    } catch (e) { toast(e.message, 'err'); }
  }

  function importaConferma(o) {
    const ta = h('textarea.input', { rows: '8', placeholder: 'codice;descrizione;qta confermata;prezzo', style: { fontFamily: 'monospace', fontSize: '12.5px', width: '100%' } });
    const file = h('input', { type: 'file', accept: '.txt,.csv', onChange: (e) => {
      const f = e.target.files[0]; if (!f) return;
      const rd = new FileReader(); rd.onload = () => { ta.value = rd.result; }; rd.readAsText(f);
    } });
    modal({
      title: `Conferma Logista · Ordine ${o.numero}/${o.anno}`,
      body: [
        h('div.note-box', {}, 'Incolla o carica il file di conferma restituito dal portale Logista. Formato: codice ; descrizione ; quantità confermata ; prezzo. Le righe vengono abbinate per codice AAMS (o descrizione).'),
        file,
        h('div.field', { style: { marginTop: '10px' } }, h('label', {}, 'Testo conferma'), ta),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          if (!ta.value.trim()) return toast('Incolla o carica il file di conferma', 'err');
          try {
            const r = await api.ordini.logistaConferma(o.id, ta.value);
            close();
            toast(`Conferma importata: ${r.confermate} righe` + (r.nonTrovate ? `, ${r.nonTrovate} non abbinate` : ''), 'ok');
            load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Importa conferma'),
      ],
    });
  }

  async function ricevi(id) {
    const o = await api.ordini.get(id);
    const inputs = {};
    modal({
      title: `Ricevi merce · Ordine ${o.numero}/${o.anno}`,
      body: [
        h('div.note-box', {}, 'Indica le quantità arrivate: verranno caricate a magazzino e registrate nello storico.'),
        h('table.tbl', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Articolo'), h('th.num', {}, 'Residuo'), h('th.num', {}, 'Ricevi ora'))),
          h('tbody', {}, ...o.righe.map((r) => {
            const residuo = r.qta_ordinata - r.qta_ricevuta;
            inputs[r.id] = h('input.input', { type: 'number', step: '1', value: residuo > 0 ? residuo : 0, style: { maxWidth: '90px', textAlign: 'right' } });
            return h('tr', {}, h('td', {}, r.descrizione), h('td.num.muted', {}, residuo), h('td.num', {}, inputs[r.id]));
          }))),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const ric = {}; for (const [rid, el] of Object.entries(inputs)) ric[rid] = Number(el.value) || 0;
          try { await api.ordini.ricevi(id, ric); close(); toast('Merce caricata a magazzino', 'ok'); load(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Conferma ricezione'),
      ],
    });
  }

  async function proposta() {
    const list = await api.ordini.proposta();
    if (!list.length) return toast('Nessun articolo sotto-scorta', 'ok');
    editor(list.map((a) => ({ articolo_id: a.articolo_id, descrizione: a.descrizione, qta_ordinata: Math.max(1, (a.sotto_scorta - a.giacenza) || 1), prezzo: a.prezzo_acquisto })), list[0]?.fornitore_id);
  }

  async function editor(righeIniziali = [], fornitoreId = null) {
    const [fornitori, articoli] = await Promise.all([api.anagrafiche.list('fornitori'), api.articoli.list()]);
    const fornSel = h('select.input', {}, h('option', { value: '' }, '— Fornitore —'),
      ...fornitori.map((f) => h('option', { value: f.id, selected: f.id === fornitoreId ? 'selected' : null }, f.ragione_sociale)));
    const righe = righeIniziali.slice();
    const righeBox = h('div');

    const artSel = h('select.input', {}, h('option', { value: '' }, 'Aggiungi articolo…'),
      ...articoli.map((a) => h('option', { value: a.id, 'data-desc': a.descrizione, 'data-pa': a.prezzo_acquisto }, a.descrizione)));
    artSel.addEventListener('change', () => {
      const a = articoli.find((x) => x.id === Number(artSel.value));
      if (a) { righe.push({ articolo_id: a.id, descrizione: a.descrizione, qta_ordinata: 1, prezzo: a.prezzo_acquisto }); artSel.value = ''; renderRighe(); }
    });

    function renderRighe() {
      clear(righeBox);
      if (!righe.length) { righeBox.appendChild(h('div.muted', { style: { fontSize: '13px', padding: '8px 0' } }, 'Nessuna riga.')); return; }
      righe.forEach((r, i) => righeBox.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 0', borderBottom: '1px solid var(--border)' } },
        h('span', { style: { flex: '1', fontSize: '13.5px', fontWeight: '600' } }, r.descrizione),
        h('input.input', { type: 'number', step: '1', value: r.qta_ordinata, style: { maxWidth: '80px', textAlign: 'right' }, onInput: (e) => { r.qta_ordinata = Number(e.target.value) || 0; } }),
        h('input.input', { type: 'number', step: '0.01', value: r.prezzo, style: { maxWidth: '90px', textAlign: 'right' }, onInput: (e) => { r.prezzo = Number(e.target.value) || 0; } }),
        h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => { righe.splice(i, 1); renderRighe(); } }, '×'))));
    }
    renderRighe();

    modal({
      title: 'Nuovo ordine a fornitore',
      body: [
        h('div.field', {}, h('label', {}, 'Fornitore'), fornSel),
        h('div.field', {}, h('label', {}, 'Righe (quantità · prezzo acquisto)'), righeBox),
        artSel,
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try {
            await api.ordini.create({ fornitore_id: fornSel.value || null, righe });
            close(); toast('Ordine creato', 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Crea ordine'),
      ],
    });
  }

  load();
}
