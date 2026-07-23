import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, toast, modal, confirmDialog, icon, exportCsv } from '../ui.js';

export async function articoli(root, { setActions }) {
  const [reparti, fornitori] = await Promise.all([api.reparti.list(), api.anagrafiche.list('fornitori').catch(() => [])]);
  const canManage = auth.can('articoli.manage');
  const canImport = auth.can('articoli.import');
  let lastList = [];

  const tblWrap = h('div.card');
  const countEl = h('span.muted', { style: { fontSize: '12.5px' } });
  const search = h('input.input', { placeholder: 'Cerca articolo, codice o barcode…', style: { maxWidth: '260px' } });
  const f = {
    reparto_id: h('select.input', { style: { maxWidth: '160px' } }, h('option', { value: '' }, 'Tutti i reparti'), ...reparti.map((r) => h('option', { value: r.id }, r.nome))),
    fornitore_id: h('select.input', { style: { maxWidth: '160px' } }, h('option', { value: '' }, 'Tutti i fornitori'), ...fornitori.map((r) => h('option', { value: r.id }, r.ragione_sociale))),
    stato: h('select.input', { style: { maxWidth: '140px' } }, h('option', { value: '' }, 'Tutti'), h('option', { value: 'attivo' }, 'Solo attivi'), h('option', { value: 'nonattivo' }, 'Non attivi'),
      h('option', { value: 'sottoscorta' }, 'Sotto-scorta'), h('option', { value: 'esaurito' }, 'Esauriti')),
    ordina: h('select.input', { style: { maxWidth: '150px' } }, ...[['descrizione', 'Nome A-Z'], ['prezzo', 'Prezzo'], ['giacenza', 'Giacenza'], ['margine', 'Margine']].map(([v, l]) => h('option', { value: v }, l))),
  };
  Object.values(f).forEach((el) => el.addEventListener('change', load));

  setActions(
    h('button.btn', { onClick: esporta }, icon('doc'), 'Esporta CSV'),
    canImport ? h('button.btn', { onClick: importa }, icon('box'), 'Importa CSV') : null,
    canManage ? h('button.btn.btn-primary', { onClick: () => editor() }, icon('plus'), 'Nuovo articolo') : null,
  );

  function esporta() {
    exportCsv('articoli', ['Descrizione', 'Codice', 'Barcode', 'Reparto', 'Fornitore', 'Prezzo acquisto', 'Prezzo vendita', 'Margine', 'Giacenza', 'Attivo'],
      lastList.map((a) => [a.descrizione, a.codice || '', a.barcode || '', a.reparto_nome || '', a.fornitore_nome || '', a.prezzo_acquisto || 0, a.prezzo, (a.prezzo - (a.prezzo_acquisto || 0)).toFixed(2), a.giacenza, a.attivo ? 'sì' : 'no']));
  }

  root.appendChild(h('div.toolbar', {}, search, f.reparto_id, f.fornitore_id, f.stato, f.ordina, h('span.spacer'), countEl));
  root.appendChild(tblWrap);

  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 200); });

  function filtri() {
    const s = f.stato.value;
    return {
      search: search.value, reparto_id: f.reparto_id.value, fornitore_id: f.fornitore_id.value,
      ordina: f.ordina.value,
      attivo: s === 'attivo' ? '1' : (s === 'nonattivo' ? '0' : ''),
      sottoscorta: s === 'sottoscorta' ? '1' : '', esaurito: s === 'esaurito' ? '1' : '',
    };
  }

  const MAX = 400;
  async function load() {
    const full = await api.articoli.list(filtri());
    lastList = full;
    const list = full.slice(0, MAX);
    countEl.textContent = `${full.length} articoli` + (full.length > MAX ? ` (primi ${MAX})` : '');
    clear(tblWrap);
    if (!full.length) { tblWrap.appendChild(h('div.empty', {}, icon('box'), h('div', {}, 'Nessun articolo con questi filtri'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {},
        h('th', {}, 'Descrizione'), h('th', {}, 'Reparto'), h('th', {}, 'Fornitore'),
        h('th.num', {}, 'Acquisto'), h('th.num', {}, 'Vendita'), h('th.num', {}, 'Margine'), h('th.num', {}, 'Giac.'), h('th', {}))),
      h('tbody', {}, ...list.map((a) => {
        const marg = a.prezzo - (a.prezzo_acquisto || 0);
        const pct = a.prezzo ? (marg / a.prezzo * 100) : 0;
        return h('tr', { style: a.attivo ? {} : { opacity: '.5' } },
          h('td', { style: { fontWeight: '600' } }, a.descrizione, a.codice ? h('span.muted', { style: { fontWeight: '400', marginLeft: '8px', fontSize: '12px' } }, a.codice) : null,
            a.attivo ? null : h('span.pill-fiscal.pill-prelievo', { style: { marginLeft: '8px' } }, 'non attivo')),
          h('td', {}, a.reparto_nome ? h('span.tag', {}, h('span.dot', { style: { background: a.reparto_colore } }), a.reparto_nome) : '—'),
          h('td.muted', {}, a.fornitore_nome || '—'),
          h('td.num.muted', {}, a.prezzo_acquisto ? '€ ' + euro(a.prezzo_acquisto) : '—'),
          h('td.num', { style: { fontWeight: '700' } }, '€ ' + euro(a.prezzo)),
          h('td.num', { style: { color: marg > 0 ? 'var(--success)' : 'var(--text-muted)' } }, a.prezzo_acquisto ? `€ ${euro(marg)} (${pct.toFixed(0)}%)` : '—'),
          h('td.num', { style: { fontWeight: '600', color: (a.sotto_scorta > 0 && a.giacenza <= a.sotto_scorta) ? 'var(--danger)' : 'var(--text)' } }, a.giacenza),
          h('td.num', {},
            canManage ? h('button.btn.btn-sm.btn-ghost', { onClick: () => editor(a) }, 'Modifica') : null,
            canManage ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(a) }, 'Elimina') : h('span.muted', {}, '—')));
      })),
    ));
  }

  function del(a) {
    confirmDialog(`Eliminare "${a.descrizione}"?`, async () => {
      const r = await api.articoli.remove(a.id);
      toast(r && r.disattivato ? 'Articolo con storico: disattivato (non eliminato)' : 'Articolo eliminato', 'ok');
      load();
    });
  }

  function editor(a = null) {
    const f = {
      descrizione: h('input.input', { value: a?.descrizione || '' }),
      prezzo: h('input.input', { type: 'number', step: '0.01', value: a?.prezzo ?? '' }),
      prezzo_acquisto: h('input.input', { type: 'number', step: '0.01', value: a?.prezzo_acquisto ?? 0 }),
      um: h('input.input', { value: a?.um || 'pz', style: { maxWidth: '90px' } }),
      codice: h('input.input', { value: a?.codice || '' }),
      barcode: h('input.input', { value: a?.barcode || '' }),
      giacenza: h('input.input', { type: 'number', step: '1', value: a?.giacenza ?? 0 }),
      sotto_scorta: h('input.input', { type: 'number', step: '1', value: a?.sotto_scorta ?? 0 }),
      aggio: h('input.input', { type: 'number', step: '0.01', min: '0', value: a?.aggio ?? 0 }),
      reparto_id: h('select.input', {}, h('option', { value: '' }, '—'),
        ...reparti.map((r) => h('option', { value: r.id, selected: a?.reparto_id === r.id ? 'selected' : null }, r.nome))),
      fornitore_id: h('select.input', {}, h('option', { value: '' }, '—'),
        ...fornitori.map((r) => h('option', { value: r.id, selected: a?.fornitore_id === r.id ? 'selected' : null }, r.ragione_sociale))),
    };
    const margineEl = h('div.muted', { style: { fontSize: '12.5px' } });
    const updMargine = () => {
      const m = (Number(f.prezzo.value) || 0) - (Number(f.prezzo_acquisto.value) || 0);
      const pct = Number(f.prezzo.value) ? (m / Number(f.prezzo.value) * 100) : 0;
      margineEl.textContent = `Margine: € ${euro(m)} (${pct.toFixed(1)}%)`;
    };
    f.prezzo.addEventListener('input', updMargine); f.prezzo_acquisto.addEventListener('input', updMargine); updMargine();

    const field = (lbl, el) => h('div.field', {}, h('label', {}, lbl), el);
    modal({
      title: a ? 'Modifica articolo' : 'Nuovo articolo',
      body: [
        field('Descrizione', f.descrizione),
        h('div.row', {}, field('Prezzo vendita (€)', f.prezzo), field('Prezzo acquisto (€)', f.prezzo_acquisto), field('U.M.', f.um)),
        margineEl,
        h('div.row', {}, field('Reparto', f.reparto_id), field('Fornitore', f.fornitore_id)),
        h('div.row', {}, field('Codice', f.codice), field('Barcode principale', f.barcode)),
        h('div.row', {}, field('Giacenza', f.giacenza), field('Sotto-scorta', f.sotto_scorta), field('Aggio % (0 = usa reparto)', f.aggio)),
        a ? barcodeManager(a) : null,
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const body = {
            descrizione: f.descrizione.value.trim(), prezzo: f.prezzo.value, prezzo_acquisto: f.prezzo_acquisto.value, um: f.um.value.trim() || 'pz',
            codice: f.codice.value.trim(), barcode: f.barcode.value.trim(),
            giacenza: f.giacenza.value, sotto_scorta: f.sotto_scorta.value, aggio: f.aggio.value,
            reparto_id: f.reparto_id.value || null, fornitore_id: f.fornitore_id.value || null, attivo: 1,
          };
          if (!body.descrizione) return toast('Inserisci la descrizione', 'err');
          try {
            if (a) await api.articoli.update(a.id, body); else await api.articoli.create(body);
            close(); toast('Salvato', 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Salva'),
      ],
    });
  }

  // Gestione codici a barre aggiuntivi (solo su articolo esistente)
  function barcodeManager(a) {
    const box = h('div');
    const input = h('input.input', { placeholder: 'Codice a barre aggiuntivo', style: { flex: '1' } });
    async function render() {
      const list = await api.articoli.barcodes(a.id);
      clear(box);
      box.appendChild(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' } },
        ...(list.length ? list.map((bc) => h('span.tag', {}, bc.barcode,
          h('button.btn.btn-sm.btn-danger-ghost', { style: { padding: '0 4px' }, onClick: async () => { await api.articoli.delBarcode(a.id, bc.id); render(); } }, '×')))
          : [h('span.muted', { style: { fontSize: '12.5px' } }, 'Nessun codice aggiuntivo')])));
    }
    render();
    return h('div.field', {}, h('label', {}, 'Codici a barre aggiuntivi'), box,
      h('div', { style: { display: 'flex', gap: '8px' } }, input,
        h('button.btn.btn-sm', { onClick: async () => { if (!input.value.trim()) return; await api.articoli.addBarcode(a.id, input.value.trim()); input.value = ''; render(); } }, 'Aggiungi')));
  }

  function importa() {
    const csv = h('textarea.input', { rows: 8, placeholder: 'codice;descrizione;;;prezzo\n632;Camel Blue;;;6,20' });
    const rep = h('select.input', {}, h('option', { value: '' }, 'Nessun reparto'),
      ...reparti.map((r) => h('option', { value: r.id }, r.nome)));
    modal({
      title: 'Importa articoli da CSV',
      body: [
        h('div.note-box', {}, 'Tracciato tipo bolla Logista: una riga per articolo, campi separati da ";" o ",". Il prezzo è l\'ultimo valore. Gli esistenti (stesso codice) vengono aggiornati.'),
        h('div.field', {}, h('label', {}, 'Righe CSV'), csv),
        h('div.field', {}, h('label', {}, 'Reparto per i nuovi articoli'), rep),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try {
            const r = await api.articoli.importCsv(csv.value, rep.value || null);
            close(); toast(`Import: ${r.creati} nuovi, ${r.aggiornati} aggiornati, ${r.ignorati} ignorati`, 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Importa'),
      ],
    });
  }

  load();
}
