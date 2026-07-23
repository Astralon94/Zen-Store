import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, oraDa, toast, icon, exportCsv, keypad, modal, confirmDialog, pager, righePerPagina, onResizeWhileMounted } from '../ui.js';

const CAT = {
  versamento: { label: 'Versamento', segno: '+', pill: 'pill-op' },
  incasso: { label: 'Incasso servizio', segno: '+', pill: 'pill-IVA' },
  prelievo: { label: 'Prelievo', segno: '−', pill: 'pill-prelievo' },
  vincita: { label: 'Vincita pagata', segno: '−', pill: 'pill-MONOFASE' },
  spesa: { label: 'Spesa di gestione', segno: '−', pill: 'pill-prelievo' },
};
const ESCE = (cat) => cat === 'prelievo' || cat === 'vincita' || cat === 'spesa';

export async function movimentiCassa(root, { setActions } = {}) {
  const canManage = auth.can('cassa.layout');
  let lastMov = [];
  let presets = [];
  let fornitori = [];
  let page = 0;
  let editMode = false;
  const riepilogoEl = h('div.grid.grid-3', { style: { marginBottom: '16px' } });
  const presetGrid = h('div.preset-grid');
  const sezioneHead = h('h2', {}, 'Operazioni rapide');
  const lista = h('div.card');
  const pagerWrap = h('div');

  root.appendChild(riepilogoEl);
  root.appendChild(h('div.card.card-pad', { style: { marginBottom: '16px' } },
    h('div.section-head', {}, sezioneHead), presetGrid));
  root.appendChild(lista);
  root.appendChild(pagerWrap);
  onResizeWhileMounted(lista, renderLista);

  [presets, fornitori] = await Promise.all([
    api.movimentiPreset.list().catch(() => []),
    api.anagrafiche.list('fornitori').catch(() => []),   // per la selezione rapida fornitore
  ]);

  const azioni = [h('button.btn', { onClick: () => exportCsv('movimenti_cassa', ['Ora', 'Categoria', 'Servizio', 'Causale', 'Operatore', 'Importo'],
    lastMov.map((m) => [oraDa(m.creata_il), (CAT[m.categoria] || {}).label || m.categoria, m.servizio || '', m.causale || '', m.operatore || '', m.importo])) }, icon('doc'), 'Esporta CSV')];
  if (canManage) {
    const persBtn = h('button.btn', { onClick: () => { editMode = !editMode; persBtn.classList.toggle('btn-primary', editMode); sezioneHead.textContent = editMode ? 'Operazioni rapide — personalizza' : 'Operazioni rapide'; renderPresets(); } }, icon('edit'), 'Personalizza');
    azioni.unshift(persBtn);
  }
  if (setActions) setActions(...azioni);

  // --- pulsanti rapidi (personalizzabili) ---
  function renderPresets() {
    clear(presetGrid);
    (editMode ? presets : presets.filter((p) => p.visibile)).forEach((p) => {
      const out = ESCE(p.categoria);
      if (editMode) {
        presetGrid.appendChild(h('div.preset-edit' + (out ? '.preset-out' : '.preset-in'), {},
          h('span.preset-ico', {}, icon(out ? 'transfer' : 'cashflow')),
          h('span', { style: { flex: '1', fontWeight: '650', fontSize: '14px' } }, p.label, p.chiedi_fornitore ? h('span.preset-tag', { style: { marginLeft: '8px' } }, 'fornitore') : null),
          h('button.icon-btn', { title: 'Su', onClick: () => spostaPreset(p, -1) }, '↑'),
          h('button.icon-btn', { title: 'Giù', onClick: () => spostaPreset(p, 1) }, '↓'),
          h('button.btn.btn-sm.btn-ghost', { onClick: () => editorPreset(p) }, 'Modifica'),
          h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => eliminaPreset(p) }, 'Elimina')));
      } else {
        presetGrid.appendChild(h('button.preset-btn' + (out ? '.preset-out' : '.preset-in'), { onClick: () => apri(p) },
          h('span.preset-ico', {}, icon(out ? 'transfer' : 'cashflow')),
          h('span', {}, p.label),
          h('span.preset-tag', {}, p.chiedi_fornitore ? 'fornitore' : (out ? 'esce' : 'entra'))));
      }
    });
    if (editMode) presetGrid.appendChild(h('button.preset-btn.preset-add', { onClick: () => editorPreset() }, icon('plus'), 'Nuova operazione'));
  }
  async function reloadPresets() { presets = await api.movimentiPreset.list().catch(() => presets); renderPresets(); }

  async function spostaPreset(p, dir) {
    const ord = [...presets].sort((a, b) => a.ordinamento - b.ordinamento);
    const i = ord.findIndex((x) => x.id === p.id); const j = i + dir;
    if (j < 0 || j >= ord.length) return;
    try { await api.movimentiPreset.update(ord[i].id, { ordinamento: ord[j].ordinamento }); await api.movimentiPreset.update(ord[j].id, { ordinamento: ord[i].ordinamento }); await reloadPresets(); }
    catch (e) { toast(e.message, 'err'); }
  }
  function eliminaPreset(p) {
    confirmDialog(`Eliminare il pulsante "${p.label}"?`, async () => {
      try { await api.movimentiPreset.remove(p.id); toast('Eliminato', 'ok'); await reloadPresets(); } catch (e) { toast(e.message, 'err'); }
    });
  }
  function editorPreset(p = null) {
    const label = h('input.input', { value: p?.label || '' });
    const categoria = h('select.input', {}, ...Object.keys(CAT).map((c) => h('option', { value: c, selected: (p?.categoria || 'incasso') === c ? 'selected' : null }, CAT[c].label + (ESCE(c) ? ' (esce)' : ' (entra)'))));
    const servizio = h('input.input', { value: p?.servizio || '', placeholder: 'es. Lotto, Fornitore (facoltativo)' });
    const chiedi = h('input', { type: 'checkbox', checked: p?.chiedi_fornitore ? 'checked' : null });
    modal({
      title: p ? 'Modifica operazione' : 'Nuova operazione',
      body: [
        h('div.field', {}, h('label', {}, 'Etichetta pulsante'), label),
        h('div.row', {}, h('div.field', {}, h('label', {}, 'Categoria'), categoria), h('div.field', {}, h('label', {}, 'Servizio'), servizio)),
        h('label.perm-row', { style: { padding: '6px 0' } }, chiedi, h('span', {}, 'Chiedi il fornitore prima dell\'importo (per i pagamenti fornitore)')),
      ],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const body = { label: label.value.trim(), categoria: categoria.value, servizio: servizio.value.trim(), chiedi_fornitore: chiedi.checked ? 1 : 0 };
          if (!body.label) return toast('Inserisci l\'etichetta', 'err');
          try { if (p) await api.movimentiPreset.update(p.id, body); else await api.movimentiPreset.create(body); close(); await reloadPresets(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Salva')],
    });
  }

  // --- registrazione movimento ---
  function apri(p) {
    if (p.chiedi_fornitore) return scegliFornitore(p);
    apriImporto(p, null);
  }
  function apriImporto(p, fornitore) {
    const out = ESCE(p.categoria);
    keypad({
      title: p.label + (fornitore ? ' · ' + fornitore : ''),
      sottotitolo: out ? 'Esce dalla cassa' : 'Entra in cassa',
      coloreConferma: out ? 'btn-primary' : 'btn-success',
      labelConferma: 'Registra',
      onConfirm: async (val) => {
        try { await api.movimentiCassa.create({ categoria: p.categoria, servizio: fornitore || p.servizio, importo: val, causale: p.label }); toast('Movimento registrato', 'ok'); load(); }
        catch (e) { toast(e.message, 'err'); }
      },
    });
  }
  // Selezione rapida del fornitore (per i pagamenti fornitore), poi l'importo.
  function scegliFornitore(p) {
    const search = h('input.input', { placeholder: 'Cerca fornitore…', autofocus: true });
    const grid = h('div.forn-grid');
    const nuovo = h('input.input', { placeholder: 'Nome fornitore non in elenco' });
    const render = (q) => {
      clear(grid);
      const list = fornitori.filter((f) => !q || (f.ragione_sociale || '').toLowerCase().includes(q.toLowerCase())).slice(0, 40);
      if (!list.length) { grid.appendChild(h('div.muted', { style: { fontSize: '13px', padding: '6px' } }, fornitori.length ? 'Nessun fornitore trovato' : 'Nessun fornitore in anagrafica — scrivi il nome sotto')); return; }
      list.forEach((f) => grid.appendChild(h('button.forn-btn', { onClick: () => { m.close(); apriImporto(p, f.ragione_sociale); } }, f.ragione_sociale)));
    };
    render('');
    search.addEventListener('input', (e) => render(e.target.value));
    const m = modal({
      title: p.label,
      body: [h('div.note-box', {}, 'Scegli il fornitore (tocco rapido) o scrivine uno nuovo, poi inserisci l\'importo.'), search, grid,
        h('div.field', { style: { marginTop: '10px' } }, h('label', {}, 'Fornitore non in elenco'), nuovo)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: () => { const n = nuovo.value.trim(); if (!n) return toast('Scegli o scrivi un fornitore', 'err'); m.close(); apriImporto(p, n); } }, 'Continua')],
    });
  }
  renderPresets();

  async function load() {
    const mov = await api.movimentiCassa.list();
    lastMov = mov;
    const sum = (cats) => mov.filter((m) => cats.includes(m.categoria)).reduce((s, m) => s + m.importo, 0);
    const entrate = sum(['versamento', 'incasso']);
    const uscite = sum(['prelievo', 'vincita', 'spesa']);

    clear(riepilogoEl);
    riepilogoEl.appendChild(h('div.card.stat', {}, h('div.stat-label', {}, 'Entrate (versamenti + incassi)'), h('div.stat-value.money', {}, euro(entrate))));
    riepilogoEl.appendChild(h('div.card.stat', {}, h('div.stat-label', {}, 'Uscite (prelievi + vincite + spese)'), h('div.stat-value.money', {}, euro(uscite))));
    riepilogoEl.appendChild(h('div.card.stat', {}, h('div.stat-label', {}, 'Saldo movimenti'), h('div.stat-value.money', {}, euro(entrate - uscite))));

    renderLista();
  }

  function renderLista() {
    clear(lista); clear(pagerWrap);
    if (!lastMov.length) { lista.appendChild(h('div.empty', {}, icon('cashflow'), h('div', {}, 'Nessun movimento oggi'))); return; }
    const size = righePerPagina(lista);
    const pages = Math.max(1, Math.ceil(lastMov.length / size));
    page = Math.min(Math.max(0, page), pages - 1);
    const pagina = lastMov.slice(page * size, page * size + size);
    lista.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Ora'), h('th', {}, 'Categoria'), h('th', {}, 'Servizio'), h('th', {}, 'Causale'), h('th', {}, 'Operatore'), h('th.num', {}, 'Importo'))),
      h('tbody', {}, ...pagina.map((m) => {
        const c = CAT[m.categoria] || { label: m.categoria, segno: '', pill: 'pill-op' };
        return h('tr', {},
          h('td', {}, oraDa(m.creata_il)),
          h('td', {}, h('span', { class: 'pill-fiscal ' + c.pill }, c.label)),
          h('td.muted', {}, m.servizio || '—'),
          h('td', {}, m.causale || '—'),
          h('td.muted', {}, m.operatore || '—'),
          h('td.num', { style: { fontWeight: '700', color: c.segno === '+' ? 'var(--success)' : 'var(--danger)' } }, c.segno + ' € ' + euro(m.importo)));
      }))));
    const pg = pager(page, pages, (p) => { page = p; renderLista(); });
    if (pg) pagerWrap.appendChild(pg);
  }

  load();
}
