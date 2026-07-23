import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, toast, modal, confirmDialog, icon, printHtml, printPreconto } from '../ui.js';

// Listener di resize per la paginazione: uno solo, sostituito ad ogni apertura della cassa.
let cassaResize = null, cassaResizeTimer = null;

export async function cassa(root) {
  const canSconto = auth.can('cassa.sconto');
  const canCredito = auth.can('cassa.credito');
  const canAutoconsumo = auth.can('cassa.autoconsumo');
  const canLayout = auth.can('cassa.layout');
  const canConti = auth.can('cassa.conti');
  const canReso = auth.can('cassa.reso');
  const clienti = canCredito ? await api.anagrafiche.list('clienti').catch(() => []) : [];
  let [articoliAll, listiniList, cl, posCfg, rtCfg, tavCfg] = await Promise.all([ // eslint-disable-line prefer-const -- tavCfg viene riassegnato
    api.articoli.list(), api.listini.list().catch(() => []),
    api.cashlogy.config().catch(() => ({ attivo: false })),
    api.pos.config().catch(() => ({ attivo: false })),
    api.fiscale.config().catch(() => ({ attivo: false })),
    canConti ? api.conti.tavoli().catch(() => ({ num_tavoli: 20, listino_tavoli_id: null, occupati: {} })) : Promise.resolve({ num_tavoli: 20, listino_tavoli_id: null, occupati: {} }),
  ]);
  let layout = await api.cassaLayout.get(canLayout);

  let editMode = false;
  let currentTop = null, currentSub = null, ricerca = '', currentPage = 0;
  let scontoTotale = 0;
  const carrello = [];
  let dragId = null; // id pulsante trascinato
  let contoId = null, resoMode = false;
  let prezziMap = {}; // override listino attivo: { articolo_id: prezzo }
  const selezionabili = listiniList.filter((l) => !l.is_tavoli); // il listino Tavoli non è scelto a mano
  let listinoAttivo = (selezionabili.find((l) => l.predefinito) || selezionabili[0] || {}).id;
  let tavoloAttivo = null;   // numero del tavolo del conto attivo (null = nessun tavolo)
  let contoCoperti = 0;
  let contoVersione = 0;   // versione del conto per il lock ottimistico multi-postazione
  let persistTimer = null;   // salvataggio automatico (debounced) del conto/tavolo aperto
  // prezzo effettivo secondo il listino attivo
  const prezzoDi = (articolo_id, base) => (prezziMap[articolo_id] != null ? prezziMap[articolo_id] : base);
  const baseOf = (articolo_id, fallback) => { const a = articoliAll.find((x) => x.id === articolo_id); return a ? a.prezzo : fallback; };

  // --- struttura ---
  const editBar = h('div.edit-bar');
  const chips = h('div.chips');           // selettore sezioni: dropdown (vendita) o chip (modifica)
  const sezPanel = h('div.sez-panel');    // "tenda" con l'elenco sezioni
  const subChips = h('div.chips.subchips');
  const prodGrid = h('div.prod-grid');
  const pager = h('div.prod-pager');      // cambio pagina prodotti (niente scroll)
  const searchInput = h('input.input', { placeholder: 'Cerca o scansiona barcode…' });
  const cartLines = h('div.cart-lines');
  const scontoRow = h('div.cart-sconto');
  const totalEl = h('span.val', {}, euro(0));
  const incassaBtn = h('button.btn.btn-success', { style: { width: '100%', padding: '14px', fontSize: '15px' }, disabled: true }, 'Incassa');
  const personalizzaBtn = canLayout ? h('button.btn.btn-sm.btn-ghost', { onClick: toggleEdit }, icon('edit'), 'Personalizza') : null;
  const cartTitle = h('h2', {}, 'Scontrino');
  const listinoSel = (selezionabili.length > 1) ? h('select.input', { style: { maxWidth: '130px', padding: '5px 8px', fontSize: '12.5px' } },
    ...selezionabili.map((l) => h('option', { value: l.id, selected: l.id === listinoAttivo ? 'selected' : null }, l.nome))) : null;
  if (listinoSel) listinoSel.addEventListener('change', async () => { listinoAttivo = Number(listinoSel.value); await caricaListino(); renderProds(); renderCart(); });
  const tavoloBadge = h('span.tag.tag-tavolo', { style: { display: 'none' } }, 'Prezzi tavolo');
  const resoBtn = canReso ? h('button.btn.btn-sm.btn-ghost', { onClick: toggleReso }, icon('transfer'), 'Reso') : null;
  const contoBtn = canConti ? h('button.btn.btn-sm.btn-ghost', { onClick: apriTavoli }, icon('contacts'), 'Tavoli') : null;
  const lasciaBtn = canConti ? h('button.btn.btn-sm.btn-ghost', { style: { display: 'none' }, onClick: lasciaConto }, icon('logout'), 'Lascia tavolo') : null;
  const precontoBtn = h('button.btn.btn-sm.btn-ghost', { onClick: stampaPreconto }, icon('print'), 'Preconto');
  const comandaBtn = canConti ? h('button.btn.btn-sm.btn-ghost', { onClick: inviaComanda }, icon('print'), 'Comanda') : null;

  const catalog = h('div.pos-catalog', {},
    h('div.pos-search', {}, searchInput,
      h('button.btn', { onClick: () => { searchInput.value = ''; ricerca = ''; currentPage = 0; renderProds(); searchInput.focus(); } }, 'Pulisci')),
    editBar, chips, subChips, prodGrid, pager);
  const cart = h('div.cart', {},
    h('div.cart-head', {}, cartTitle,
      h('div', { style: { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' } }, tavoloBadge, listinoSel, contoBtn, lasciaBtn, comandaBtn, precontoBtn, resoBtn, personalizzaBtn, h('button.btn.btn-sm.btn-ghost', { onClick: svuota }, 'Svuota'))),
    cartLines,
    h('div.cart-foot', {}, scontoRow, h('div.cart-total', {}, h('span.lbl', {}, 'Totale'), totalEl),
      h('div.cart-actions', {}, incassaBtn)));
  root.appendChild(h('div.pos', {}, catalog, cart));

  // --- helper layout ---
  const topSez = () => layout.sezioni.filter((s) => !s.parent_id && (editMode || s.visibile));
  const subSez = (pid) => layout.sezioni.filter((s) => s.parent_id === pid && (editMode || s.visibile));
  const pulsOf = (sid) => layout.pulsanti.filter((p) => p.sezione_id === sid && (editMode || p.visibile));
  const activeSez = () => currentSub || currentTop;
  async function reload() { layout = await api.cassaLayout.get(canLayout); renderAll(); }

  // --- chips sezioni ---
  // Selettore sezioni: in vendita è un menù a TENDINA (occupa una riga); in modifica
  // torna a chip trascinabili (per riordinare/spostare prodotti).
  function renderChips() {
    clear(chips);
    if (editMode) {
      chips.className = 'chips';
      for (const s of topSez()) {
        const chip = h('div.chip' + (currentTop === s.id ? '.active' : '') + (s.visibile ? '' : '.hidden-sez'), {
          onClick: () => { currentTop = s.id; currentSub = null; ricerca = ''; searchInput.value = ''; currentPage = 0; renderAll(); },
        }, h('span.dot', { style: { background: s.colore } }), s.nome);
        chip.setAttribute('draggable', 'true');
        chip.addEventListener('dragstart', (e) => { e.dataTransfer.setData('sez', s.id); });
        chip.addEventListener('dragover', (e) => e.preventDefault());
        chip.addEventListener('drop', (e) => {
          e.preventDefault();
          const movedSez = e.dataTransfer.getData('sez');
          if (movedSez) return riordinaSez(Number(movedSez), s.id);
          if (dragId) muoviPulsante(dragId, s.id);
        });
        chips.appendChild(chip);
      }
      chips.appendChild(h('div.chip.chip-add', { onClick: aggiungiSezione }, icon('plus'), 'Sezione'));
      return;
    }
    // --- vendita: pulsante a tendina + pannello ---
    chips.className = 'chips sez-dd';
    const active = layout.sezioni.find((s) => s.id === currentTop);
    chips.appendChild(h('button.sez-dd-btn', { onClick: (e) => { e.stopPropagation(); sezPanel.classList.toggle('open'); } },
      active ? h('span.dot', { style: { background: active.colore } }) : null,
      h('span.sez-dd-name', {}, active ? active.nome : 'Scegli sezione'),
      h('span.sez-caret')));
    clear(sezPanel);
    for (const s of topSez()) {
      sezPanel.appendChild(h('div.sez-opt' + (currentTop === s.id ? '.active' : ''), {
        onClick: () => { currentTop = s.id; currentSub = null; ricerca = ''; searchInput.value = ''; currentPage = 0; sezPanel.classList.remove('open'); renderAll(); },
      }, h('span.dot', { style: { background: s.colore } }), s.nome));
    }
    chips.appendChild(sezPanel);
  }
  function renderSub() {
    clear(subChips);
    subChips.style.display = 'none';
    if (!currentTop) return;
    const subs = subSez(currentTop);
    if (!subs.length && !editMode) return;
    subChips.style.display = 'flex';
    subChips.appendChild(h('div.chip.chip-sm' + (!currentSub ? '.active' : ''), { onClick: () => { currentSub = null; currentPage = 0; renderAll(); } }, 'Principale'));
    for (const s of subs) subChips.appendChild(h('div.chip.chip-sm' + (currentSub === s.id ? '.active' : ''), { onClick: () => { currentSub = s.id; currentPage = 0; renderAll(); } }, s.nome));
    if (editMode && currentTop) subChips.appendChild(h('div.chip.chip-sm.chip-add', { onClick: () => aggiungiSezione(currentTop) }, icon('plus'), 'Sotto-sezione'));
  }

  // --- edit bar (azioni sezione attiva) ---
  function renderEditBar() {
    clear(editBar);
    if (!editMode) { editBar.style.display = 'none'; return; }
    editBar.style.display = 'flex';
    const s = layout.sezioni.find((x) => x.id === activeSez());
    editBar.appendChild(h('button.btn.btn-sm.btn-primary', { onClick: () => aggiungiProdotti(activeSez()) }, icon('plus'), 'Prodotti'));
    if (s) {
      editBar.appendChild(h('button.btn.btn-sm', { onClick: () => rinominaSez(s) }, 'Rinomina'));
      editBar.appendChild(h('input', { type: 'color', value: s.colore, title: 'Colore', style: { width: '34px', height: '32px', border: 'none', background: 'none', cursor: 'pointer' }, onChange: async (e) => { await api.cassaLayout.updSezione(s.id, { colore: e.target.value }); reload(); } }));
      editBar.appendChild(h('button.btn.btn-sm.btn-ghost', { onClick: async () => { await api.cassaLayout.updSezione(s.id, { visibile: !s.visibile }); reload(); } }, icon(s.visibile ? 'eye' : 'eyeoff'), s.visibile ? 'Visibile' : 'Nascosta'));
      editBar.appendChild(h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => eliminaSez(s) }, 'Elimina sezione'));
    }
    editBar.appendChild(h('span.spacer'));
    editBar.appendChild(h('span.muted', { style: { fontSize: '12px' } }, 'Trascina i prodotti per riordinarli o spostarli sulle sezioni'));
  }

  // --- prodotti / tiles (paginati: la schermata sta in una pagina, niente scroll) ---
  // Calcola quante colonne/righe entrano nell'area disponibile → prodotti per pagina.
  function pageCapacity() {
    const w = prodGrid.clientWidth || 700;
    const hh = prodGrid.clientHeight || 420;
    const minTile = 146, tileH = 96, gap = 12;
    const cols = Math.max(2, Math.floor((w + gap) / (minTile + gap)));
    const rows = Math.max(1, Math.floor((hh + gap) / (tileH + gap)));
    return { cols, size: Math.max(cols, cols * rows) };
  }
  function renderProds() {
    clear(prodGrid); clear(pager);
    let data, makeTile;
    if (ricerca) { // ricerca globale su tutti gli articoli
      data = articoliAll.filter((a) => a.attivo !== 0 &&
        (a.descrizione + ' ' + (a.codice || '') + ' ' + (a.barcode || '')).toLowerCase().includes(ricerca.toLowerCase()));
      if (!data.length) { prodGrid.appendChild(h('div.empty', {}, 'Nessun articolo')); return; }
      makeTile = tileArticolo;
    } else {
      const sid = activeSez();
      if (!sid) { prodGrid.appendChild(h('div.empty', {}, topSez().length ? 'Seleziona una sezione' : 'Nessuna sezione. Cerca un prodotto o personalizza la cassa.')); return; }
      data = pulsOf(sid);
      if (!data.length) { prodGrid.appendChild(h('div.empty', {}, editMode ? 'Sezione vuota — aggiungi prodotti' : 'Sezione vuota')); return; }
      makeTile = tilePulsante;
    }
    const { cols, size } = pageCapacity();
    prodGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    const pages = Math.max(1, Math.ceil(data.length / size));
    currentPage = Math.min(Math.max(0, currentPage), pages - 1);
    data.slice(currentPage * size, currentPage * size + size).forEach((d) => prodGrid.appendChild(makeTile(d)));
    renderPager(pages);
  }
  function renderPager(pages) {
    clear(pager);
    if (pages <= 1) { pager.style.display = 'none'; return; }
    pager.style.display = 'flex';
    pager.appendChild(h('button.btn.btn-sm.btn-ghost', { disabled: currentPage === 0 ? 'disabled' : null, onClick: () => { if (currentPage > 0) { currentPage--; renderProds(); } } }, '‹ Prec.'));
    pager.appendChild(h('span.pager-info', {}, `Pagina ${currentPage + 1} di ${pages}`));
    pager.appendChild(h('button.btn.btn-sm.btn-ghost', { disabled: currentPage >= pages - 1 ? 'disabled' : null, onClick: () => { if (currentPage < pages - 1) { currentPage++; renderProds(); } } }, 'Succ. ›'));
  }
  function tileArticolo(a) {
    const pr = prezzoDi(a.id, a.prezzo);
    return h('button.prod', { onClick: () => aggiungi({ articolo_id: a.id, descrizione: a.descrizione, prezzo: pr, reparto_id: a.reparto_id }) },
      h('div', {}, h('div.p-rep', { style: { background: a.reparto_colore || '#cbd5e1' } }), h('div.p-name', { style: { marginTop: '8px' } }, a.descrizione)),
      h('div.p-price', {}, '€ ' + euro(pr)));
  }
  function tilePulsante(p) {
    const pr = prezzoDi(p.articolo_id, p.prezzo);
    const tile = h('button.prod' + (p.visibile ? '' : '.tile-hidden'), {
      onClick: () => { if (editMode) return; aggiungi({ articolo_id: p.articolo_id, descrizione: p.descrizione, prezzo: pr, reparto_id: p.reparto_id }); },
    }, h('div', {}, h('div.p-rep', { style: { background: p.reparto_colore || '#cbd5e1' } }), h('div.p-name', { style: { marginTop: '8px' } }, p.etichetta || p.descrizione)),
      h('div.p-price', {}, '€ ' + euro(pr)));
    if (editMode) {
      tile.setAttribute('draggable', 'true');
      tile.addEventListener('dragstart', () => { dragId = p.id; tile.classList.add('dragging'); });
      tile.addEventListener('dragend', () => { dragId = null; tile.classList.remove('dragging'); });
      tile.addEventListener('dragover', (e) => e.preventDefault());
      tile.addEventListener('drop', (e) => { e.preventDefault(); if (dragId && dragId !== p.id) riordinaPuls(dragId, p.id); });
      tile.appendChild(h('div.tile-tools', {},
        h('span', { title: p.visibile ? 'Nascondi' : 'Mostra', onClick: async (e) => { e.stopPropagation(); await api.cassaLayout.updPulsante(p.id, { visibile: !p.visibile }); reload(); } }, icon(p.visibile ? 'eye' : 'eyeoff')),
        h('span', { title: 'Rimuovi', onClick: async (e) => { e.stopPropagation(); await api.cassaLayout.delPulsante(p.id); reload(); } }, '×')));
    }
    return tile;
  }

  // --- azioni editor ---
  function toggleEdit() { editMode = !editMode; personalizzaBtn.classList.toggle('btn-primary', editMode); personalizzaBtn.lastChild.textContent = editMode ? 'Fine' : 'Personalizza'; renderAll(); }
  function aggiungiSezione(parent = null) {
    const nome = h('input.input', { placeholder: parent ? 'Nome sotto-sezione' : 'Nome sezione' });
    modal({ title: parent ? 'Nuova sotto-sezione' : 'Nuova sezione', body: [h('div.field', {}, h('label', {}, 'Nome'), nome)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => { if (!nome.value.trim()) return; await api.cassaLayout.addSezione({ nome: nome.value.trim(), parent_id: parent }); close(); reload(); } }, 'Crea')] });
  }
  function rinominaSez(s) {
    const nome = h('input.input', { value: s.nome });
    modal({ title: 'Rinomina sezione', body: [h('div.field', {}, h('label', {}, 'Nome'), nome)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => { await api.cassaLayout.updSezione(s.id, { nome: nome.value.trim() }); close(); reload(); } }, 'Salva')] });
  }
  function eliminaSez(s) {
    confirmDialog(`Eliminare la sezione "${s.nome}" e i suoi pulsanti?`, async () => { await api.cassaLayout.delSezione(s.id); if (currentTop === s.id) { currentTop = null; currentSub = null; } if (currentSub === s.id) currentSub = null; reload(); });
  }
  function aggiungiProdotti(sezId) {
    if (!sezId) return toast('Seleziona prima una sezione', 'err');
    const sel = new Set();
    const search = h('input.input', { placeholder: 'Cerca articoli…', autofocus: true });
    const lista = h('div', { style: { maxHeight: '340px', overflow: 'auto', marginTop: '10px' } });
    function render(term) {
      clear(lista);
      const res = articoliAll.filter((a) => a.attivo !== 0 && (a.descrizione + ' ' + (a.codice || '')).toLowerCase().includes((term || '').toLowerCase())).slice(0, 60);
      res.forEach((a) => {
        const cb = h('input', { type: 'checkbox', checked: sel.has(a.id) ? 'checked' : null });
        cb.addEventListener('change', () => { cb.checked ? sel.add(a.id) : sel.delete(a.id); });
        lista.appendChild(h('label.perm-row', {}, cb, h('span', {}, a.descrizione), h('span.perm-key', {}, '€ ' + euro(a.prezzo))));
      });
      if (!res.length) lista.appendChild(h('div.muted', { style: { padding: '10px' } }, 'Nessun risultato'));
    }
    let t; search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => render(search.value), 150); });
    render('');
    modal({ title: 'Aggiungi prodotti alla sezione', body: [search, lista],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => { if (!sel.size) return toast('Seleziona almeno un articolo', 'err'); await api.cassaLayout.addPulsanti(sezId, [...sel]); close(); reload(); } }, `Aggiungi (${sel.size || ''})`)] });
  }
  async function riordinaSez(movedId, targetId) {
    const top = topSez().map((s) => s.id).filter((x) => x !== movedId);
    const idx = top.indexOf(targetId); top.splice(idx, 0, movedId);
    await api.cassaLayout.ordinaSezioni(top); reload();
  }
  async function riordinaPuls(movedId, targetId) {
    const sid = activeSez();
    const ids = pulsOf(sid).map((p) => p.id).filter((x) => x !== movedId);
    const idx = ids.indexOf(targetId); ids.splice(idx, 0, movedId);
    await api.cassaLayout.ordinaPulsanti(ids.map((id, i) => ({ id, sezione_id: sid }))); reload();
  }
  async function muoviPulsante(pid, sezId) {
    const dest = pulsOf(sezId).map((p) => p.id); dest.push(pid);
    await api.cassaLayout.ordinaPulsanti(dest.map((id) => ({ id, sezione_id: sezId }))); dragId = null; reload();
  }

  function renderAll() { renderEditBar(); renderChips(); renderSub(); renderProds(); }

  // --- carrello (invariato) ---
  function aggiungi(a) {
    const ex = carrello.find((r) => r.articolo_id === a.articolo_id);
    if (ex) ex.quantita += 1; else carrello.push({ ...a, quantita: 1, sconto: 0 });
    renderCart();
  }
  function setQty(riga, q) { riga.quantita = q; if (riga.quantita <= 0) carrello.splice(carrello.indexOf(riga), 1); renderCart(); }
  // Svuota il carrello. Con un conto/tavolo attivo chiede conferma: lo svuotamento
  // viene salvato sul server e cancella gli articoli dal conto.
  function svuota() {
    const azzera = () => { carrello.length = 0; scontoTotale = 0; renderCart(); };
    if (contoId && carrello.length) {
      const cosa = tavoloAttivo != null ? 'del Tavolo ' + tavoloAttivo : '"' + cartTitle.textContent.replace(/^Conto: /, '') + '"';
      confirmDialog('Svuotare il conto ' + cosa + '? Gli articoli verranno rimossi anche dal conto salvato.', azzera);
    } else azzera();
  }
  // Preconto: stampa non fiscale del carrello corrente (per il cliente, prima del pagamento).
  function stampaPreconto() {
    if (!carrello.length) return toast('Carrello vuoto', 'err');
    printPreconto({ titolo: tavoloAttivo != null ? 'Tavolo ' + tavoloAttivo : cartTitle.textContent, righe: carrello, totale: totaleAttuale() });
  }
  // Comanda: invia le righe alle stampanti di cucina/bar (raggruppate per stazione del reparto).
  async function inviaComanda() {
    if (!carrello.length) return toast('Carrello vuoto', 'err');
    try {
      const r = await api.comande.invia({ tavolo: tavoloAttivo, righe: carrello.map((x) => ({ descrizione: x.descrizione, quantita: x.quantita, reparto_id: x.reparto_id })) });
      if (!r.ok && r.error) return toast(r.error, 'err');
      const ko = (r.stazioni || []).filter((s) => !s.ok);
      if (ko.length) toast('Comanda: errore su ' + ko.map((s) => s.stazione).join(', '), 'err');
      else toast('Comanda inviata → ' + (r.stazioni || []).map((s) => s.stazione + (s.simulato ? ' (sim)' : '')).join(', '), 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }
  function chiediSconto(lordo, scontoAttuale, onApply) {
    const perc = h('input.input', { type: 'number', step: '1', placeholder: '%' });
    const eur = h('input.input', { type: 'number', step: '0.01', placeholder: '€', value: scontoAttuale || '' });
    perc.addEventListener('input', () => { eur.value = (lordo * (Number(perc.value) || 0) / 100).toFixed(2); });
    modal({ title: 'Sconto', body: [h('div.muted', { style: { fontSize: '13px' } }, 'Riferimento: ', h('b', {}, '€ ' + euro(lordo))),
        h('div.row', {}, h('div.field', {}, h('label', {}, 'Sconto %'), perc), h('div.field', {}, h('label', {}, 'Sconto €'), eur))],
      footer: (close) => [h('button.btn', { onClick: () => { onApply(0); close(); } }, 'Rimuovi'),
        h('button.btn.btn-primary', { onClick: () => { onApply(Math.min(lordo, Math.max(0, Number(eur.value) || 0))); close(); } }, 'Applica')] });
  }
  function renderCart() {
    clear(cartLines);
    if (!carrello.length) cartLines.appendChild(h('div.empty', { style: { padding: '60px 20px' } }, icon('cassa'), h('div', {}, 'Aggiungi articoli')));
    for (const r of carrello) {
      const lordo = r.prezzo * r.quantita, netto = lordo - (r.sconto || 0);
      cartLines.appendChild(h('div.cline', {},
        h('div.cl-name', {}, r.descrizione, r.sconto > 0 ? h('span.cl-sconto-badge', {}, '−€ ' + euro(r.sconto)) : null),
        h('div.cl-price', {}, r.sconto > 0 ? h('span', {}, h('span.cl-strike', {}, '€ ' + euro(lordo)), ' € ' + euro(netto)) : '€ ' + euro(lordo)),
        h('div.cl-ctrl', {}, h('div.qty', {}, h('button', { onClick: () => setQty(r, r.quantita - 1) }, '−'), h('span', {}, r.quantita), h('button', { onClick: () => setQty(r, r.quantita + 1) }, '+')),
          h('span.muted', { style: { fontSize: '12px' } }, '€ ' + euro(r.prezzo) + ' cad.'), h('span.spacer'),
          canSconto ? h('button.btn.btn-sm.btn-ghost', { onClick: () => chiediSconto(lordo, r.sconto, (v) => { r.sconto = v; renderCart(); }) }, icon('tag')) : null,
          h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => setQty(r, 0) }, 'Rimuovi'))));
    }
    const subtotale = carrello.reduce((s, r) => s + r.prezzo * r.quantita - (r.sconto || 0), 0);
    scontoTotale = Math.min(scontoTotale, subtotale);
    const totale = Math.max(0, subtotale - scontoTotale);
    const scontoTot = carrello.reduce((s, r) => s + (r.sconto || 0), 0) + scontoTotale;
    clear(scontoRow);
    if (canSconto && carrello.length) scontoRow.appendChild(h('button.btn.btn-sm.btn-ghost', { onClick: () => chiediSconto(subtotale, scontoTotale, (v) => { scontoTotale = v; renderCart(); }) }, icon('tag'), scontoTotale > 0 ? 'Sconto totale € ' + euro(scontoTotale) : 'Sconto sul totale'));
    if (scontoTot > 0) scontoRow.appendChild(h('span.cart-sconto-val', {}, 'Sconto applicato: −€ ' + euro(scontoTot)));
    totalEl.textContent = euro(totale); incassaBtn.disabled = carrello.length === 0;
    schedulaPersist(); // se un conto/tavolo è aperto, salva le modifiche
  }

  // Listino: carica gli override del listino attivo (base = nessun override).
  async function caricaListino() {
    const l = listiniList.find((x) => x.id === listinoAttivo);
    prezziMap = (l && !l.predefinito) ? await api.listini.mappa(listinoAttivo).catch(() => ({})) : {};
  }

  // Modalità reso: il carrello diventa un rimborso.
  function toggleReso() {
    resoMode = !resoMode;
    resoBtn.classList.toggle('btn-primary', resoMode);
    cartTitle.textContent = resoMode ? 'RESO / Rimborso' : (contoId ? cartTitle.textContent : 'Scontrino');
    incassaBtn.classList.toggle('btn-success', !resoMode);
    incassaBtn.textContent = resoMode ? 'Rimborsa' : 'Incassa';
    incassaBtn.style.background = resoMode ? 'var(--danger)' : '';
    incassaBtn.style.borderColor = resoMode ? 'var(--danger)' : '';
  }

  // Aggiorna la barra (badge "Prezzi tavolo" vs selettore listino) in base al conto attivo.
  function aggiornaBarraConto() {
    if (listinoSel) listinoSel.style.display = tavoloAttivo != null ? 'none' : '';
    if (tavoloBadge) tavoloBadge.style.display = tavoloAttivo != null ? '' : 'none';
    if (contoBtn) contoBtn.classList.toggle('btn-primary', contoId != null);
    if (lasciaBtn) {
      lasciaBtn.style.display = contoId != null ? '' : 'none';
      clear(lasciaBtn);
      lasciaBtn.appendChild(icon('logout'));
      lasciaBtn.appendChild(document.createTextNode(tavoloAttivo != null ? 'Lascia tavolo' : 'Lascia conto'));
    }
  }

  // Sgancia il tavolo/conto dalla cassa: resta aperto sul server con le righe correnti,
  // la cassa torna allo scontrino normale.
  async function lasciaConto() {
    if (!contoId) return;
    const nome = tavoloAttivo != null ? ('Tavolo ' + tavoloAttivo) : cartTitle.textContent.replace(/^Conto: /, '');
    await persistiConto();
    await resetCassa();
    toast(nome + ' lasciato aperto — cassa libera', 'ok');
    searchInput.focus();
  }

  // Carica un conto/tavolo (già letto dal server) nel carrello della cassa.
  function caricaContoInCassa(c) {
    carrello.length = 0; scontoTotale = 0;
    c.righe.forEach((r) => carrello.push({ articolo_id: r.articolo_id, descrizione: r.descrizione, prezzo: r.prezzo, quantita: r.quantita, sconto: r.sconto || 0, reparto_id: r.reparto_id }));
    contoId = c.id; tavoloAttivo = c.tavolo != null ? c.tavolo : null; contoCoperti = c.coperti || 0; contoVersione = c.versione || 0;
    cartTitle.textContent = c.tavolo != null ? ('Tavolo ' + c.tavolo) : ('Conto: ' + c.nome);
  }

  // Salva il conto/tavolo aperto con le righe correnti. Se il salvataggio fallisce
  // (es. conto eliminato o chiuso da un'altra postazione) avvisa l'operatore una volta.
  let persistErrAvvisato = false;
  async function persistiConto() {
    clearTimeout(persistTimer);
    if (!contoId) return;
    const nome = tavoloAttivo != null ? ('Tavolo ' + tavoloAttivo) : cartTitle.textContent.replace(/^Conto: /, '');
    try {
      const r = await api.conti.update(contoId, { nome, coperti: contoCoperti, tavolo: tavoloAttivo, versione: contoVersione, righe: carrello });
      if (r && r.versione !== undefined) contoVersione = r.versione;
      persistErrAvvisato = false;
      return true;
    } catch (e) {
      if (!persistErrAvvisato) { persistErrAvvisato = true; toast('Salvataggio del conto non riuscito: ' + e.message, 'err'); }
      return false;
    }
  }
  // Salvataggio automatico ritardato mentre si modifica un conto/tavolo aperto.
  function schedulaPersist() {
    if (!contoId) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => persistiConto(), 700);
  }

  // Griglia touch dei tavoli: liberi/occupati, apertura o ripresa rapida.
  async function apriTavoli() {
    try { const t = await api.conti.tavoli(); Object.assign(tavCfg, t); } catch {}
    const N = Math.max(1, tavCfg.num_tavoli || 20);
    const grid = h('div.tavoli-grid');
    for (let n = 1; n <= N; n++) {
      const occ = tavCfg.occupati[n];
      grid.appendChild(h('button.tavolo-btn' + (occ ? '.occupato' : '') + (tavoloAttivo === n ? '.attivo' : ''),
        { onClick: () => { m.close(); scegliTavolo(n); } },
        h('span.tav-num', {}, String(n)),
        occ ? h('span.tav-tot', {}, '€ ' + euro(occ.totale)) : h('span.tav-free', {}, 'libero')));
    }
    const m = modal({ title: 'Tavoli', body: [
      h('div.note-box', { style: { marginBottom: '10px' } }, 'Tocca un tavolo per aprirlo o riprenderlo. Ai tavoli i prezzi del listino ', h('b', {}, 'Tavoli'), ' sono applicati automaticamente.'),
      grid,
      h('div', { style: { marginTop: '12px', textAlign: 'center' } }, h('button.btn.btn-sm.btn-ghost', { onClick: () => { m.close(); salvaContoNominato(); } }, icon('plus'), 'Conto con nome…'))],
      footer: (close) => [h('button.btn', { onClick: close }, 'Chiudi')] });
  }

  async function scegliTavolo(n) {
    const occ = tavCfg.occupati[n];
    // Occupato → riprendi. Anche il proprio tavolo attivo: ricarica dal server,
    // utile per riallinearsi dopo un conflitto con un'altra postazione.
    if (occ) return riprendiTavolo(occ.conto_id);
    return nuovoTavolo(n);                                  // libero → apri
  }

  async function nuovoTavolo(n) {
    const venivaDaConto = contoId != null;
    await persistiConto();                                 // salva il conto attivo precedente
    // Se stavo già su un tavolo/conto, il nuovo tavolo parte vuoto (niente travaso di righe).
    // Se invece avevo un carrello "libero", lo assegno a questo tavolo.
    if (venivaDaConto) { carrello.length = 0; scontoTotale = 0; }
    if (tavCfg.listino_tavoli_id) { listinoAttivo = tavCfg.listino_tavoli_id; await caricaListino(); }
    // riprezza le righe assegnate ai prezzi del tavolo
    carrello.forEach((r) => { if (r.articolo_id != null) r.prezzo = prezzoDi(r.articolo_id, baseOf(r.articolo_id, r.prezzo)); });
    try {
      const c = await api.conti.create({ nome: 'Tavolo ' + n, tavolo: n, coperti: 0, righe: carrello });
      contoId = c.id; tavoloAttivo = n; contoCoperti = 0; contoVersione = c.versione || 0; cartTitle.textContent = 'Tavolo ' + n;
      tavCfg = await api.conti.tavoli().catch(() => tavCfg);
      aggiornaBarraConto(); renderProds(); renderCart();
      toast('Tavolo ' + n + ' aperto', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }

  async function riprendiTavolo(contoId2) {
    await persistiConto();
    try {
      const c = await api.conti.get(contoId2);
      caricaContoInCassa(c);
      if (c.tavolo != null && tavCfg.listino_tavoli_id) { listinoAttivo = tavCfg.listino_tavoli_id; await caricaListino(); }
      aggiornaBarraConto(); renderProds(); renderCart();
      toast('Tavolo ' + (c.tavolo != null ? c.tavolo : '') + ' ripreso', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }

  // Conto "con nome" (non legato a un tavolo): usa il listino corrente.
  function salvaContoNominato() {
    if (!carrello.length) return toast('Carrello vuoto', 'err');
    const nome = h('input.input', { value: 'Conto', autofocus: true });
    const coperti = h('input.input', { type: 'number', step: '1', value: 0 });
    modal({ title: 'Conto con nome', body: [
      h('div.row', {}, h('div.field', {}, h('label', {}, 'Nome conto'), nome), h('div.field', {}, h('label', {}, 'Coperti'), coperti))],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try { await api.conti.create({ nome: nome.value.trim() || 'Conto', coperti: Number(coperti.value) || 0, righe: carrello }); close(); toast('Conto salvato', 'ok'); resetCassa(); searchInput.focus(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Salva conto')] });
  }

  async function resetCassa() {
    clearTimeout(persistTimer);
    carrello.length = 0; scontoTotale = 0; contoId = null; tavoloAttivo = null; contoCoperti = 0; contoVersione = 0;
    if (resoMode) toggleReso();
    cartTitle.textContent = 'Scontrino';
    // ripristina il listino predefinito (i prezzi tavolo valgono solo dentro un tavolo)
    listinoAttivo = (selezionabili.find((l) => l.predefinito) || selezionabili[0] || {}).id;
    await caricaListino();
    aggiornaBarraConto(); renderProds(); renderCart();
  }
  const totaleAttuale = () => Math.max(0, carrello.reduce((s, r) => s + r.prezzo * r.quantita - (r.sconto || 0), 0) - scontoTotale);

  // Riallinea i prezzi del carrello (e della griglia) al listino corrente sul server.
  // Usato prima dell'incasso di scontrini diretti/resi: se l'ufficio ha cambiato i
  // prezzi, il totale si aggiorna PRIMA di incassare. True se qualcosa è cambiato.
  async function aggiornaPrezziCarrello() {
    const ids = [...new Set(carrello.filter((r) => r.articolo_id != null).map((r) => r.articolo_id))];
    if (!ids.length) return false;
    let prezzi;
    try { prezzi = await api.listini.prezziCorrenti(listinoAttivo, ids); }
    catch { return false; } // offline/errore: la guardia lato server resta come rete di sicurezza
    let cambiati = false;
    for (const r of carrello) {
      const p = r.articolo_id != null ? prezzi[r.articolo_id] : undefined;
      if (p != null && Math.abs(p - r.prezzo) > 0.005) { r.prezzo = p; cambiati = true; }
    }
    if (cambiati) { for (const [aid, p] of Object.entries(prezzi)) prezziMap[aid] = p; renderProds(); renderCart(); }
    return cambiati;
  }

  // Se l'errore di una vendita è il conflitto prezzi del server (409 con mappa),
  // riallinea carrello e griglia e ritorna true (il chiamante chiude il pagamento).
  function prezziDaErrore(e) {
    const prezzi = e && e.data && e.data.prezzi;
    if (!prezzi) return false;
    for (const r of carrello) if (r.articolo_id != null && prezzi[r.articolo_id] != null) r.prezzo = prezzi[r.articolo_id];
    for (const [aid, p] of Object.entries(prezzi)) prezziMap[aid] = p;
    renderProds(); renderCart();
    return true;
  }

  // Dialogo CashLogy: incasso automatico con erogazione del resto.
  // `registra` deve creare la vendita e restituirla (throw su errore): la vendita
  // viene registrata PRIMA di erogare il resto, così se fallisce il contante resta
  // trattenuto dalla macchina e non si consegna resto senza vendita.
  async function pagaCashLogy(importo, registra) {
    let ses;
    try { ses = await api.cashlogy.paga(importo); } catch (e) { return toast('CashLogy: ' + e.message, 'err'); }
    if (ses.stato === 'errore') return toast('CashLogy: ' + (ses.errore || 'errore'), 'err');
    const dovuto = h('div.cl-row', {}, h('span', {}, 'Da incassare'), h('b', {}, '€ ' + euro(importo)));
    const versatoEl = h('b', {}, '€ 0,00');
    const restoEl = h('b', { style: { color: 'var(--success)' } }, '€ 0,00');
    const statoEl = h('div.cl-stato', {}, 'In attesa dell\'inserimento…');
    const azioni = h('div.cl-azioni');
    const foot = h('div', { style: { display: 'flex', gap: '10px', marginTop: '8px' } });
    const m = modal({
      title: 'Cassa automatica CashLogy' + (ses.modo === 'simulatore' ? ' (simulatore)' : ''),
      body: [dovuto, h('div.cl-row', {}, h('span', {}, 'Versato'), versatoEl), h('div.cl-row', {}, h('span', {}, 'Resto'), restoEl), statoEl, azioni, foot],
      footer: (close) => [h('button.btn', { onClick: () => { api.cashlogy.annulla(ses.sessione).catch(() => {}); close(); toast('Pagamento annullato — contante restituito', 'err'); } }, 'Annulla / restituisci')],
    });
    let concluso = false;
    const aggiorna = (s) => {
      versatoEl.textContent = '€ ' + euro(s.versato || 0);
      restoEl.textContent = '€ ' + euro(s.resto || 0);
      if (s.stato === 'errore') { statoEl.textContent = 'Errore: ' + (s.errore || 'operazione fallita'); statoEl.style.color = 'var(--danger)'; return; }
      if (s.stato === 'incassato' && !concluso) {
        concluso = true;
        statoEl.textContent = 'Incasso completato' + (s.resto > 0 ? ` — resto € ${euro(s.resto)} erogato dalla macchina` : '');
        statoEl.style.color = 'var(--success)';
        clear(azioni); clear(foot);
        foot.appendChild(h('button.btn.btn-success', { style: { width: '100%', padding: '12px' }, onClick: async (e) => {
          e.target.disabled = true;
          // Il resto è già stato erogato dalla macchina durante l'incasso: qui si registra
          // solo la vendita e si chiude la sessione (conferma NON eroga di nuovo).
          let v;
          try { v = await registra(); }
          catch (err) { e.target.disabled = false; statoEl.textContent = 'Vendita NON registrata: ' + err.message + '. Riprova.'; statoEl.style.color = 'var(--danger)'; return; }
          await api.cashlogy.conferma(ses.sessione).catch(() => {});
          m.close();
          toast(`Vendita #${v.id} — € ${euro(v.totale)}` + (s.resto > 0 ? ` · resto € ${euro(s.resto)} erogato` : ''), 'ok');
          await emettiScontrino(v);
          resetCassa(); searchInput.focus();
        } }, 'Registra vendita'));
      }
    };
    if (ses.modo === 'simulatore') {
      clear(azioni);
      azioni.appendChild(h('div.muted', { style: { fontSize: '12px', marginBottom: '6px' } }, 'Simula l\'inserimento del contante:'));
      const btns = h('div.cl-keys');
      [5, 10, 20, 50, 100].forEach((v) => btns.appendChild(h('button.kp-key', { onClick: async () => { aggiorna(await api.cashlogy.simula(ses.sessione, v)); } }, '€ ' + v)));
      btns.appendChild(h('button.kp-key.kp-alt', { onClick: async () => { aggiorna(await api.cashlogy.simula(ses.sessione, importo)); } }, 'Esatto'));
      azioni.appendChild(btns);
    } else {
      // Connector reale: polling dello stato finché non è incassato
      const poll = setInterval(async () => {
        const s = await api.cashlogy.stato(ses.sessione).catch(() => ({}));
        aggiorna(s);
        if (['incassato', 'completato', 'annullato', 'errore'].includes(s.stato)) clearInterval(poll);
        if (!document.body.contains(m.overlay)) clearInterval(poll);
      }, 800);
    }
  }

  // Emissione documento commerciale sull'RT (dopo che la vendita è registrata).
  // Non blocca la cassa: in caso di errore avvisa ma la vendita resta valida.
  async function emettiScontrino(v) {
    if (!rtCfg.attivo || !v || !v.id) return;
    try {
      const r = await api.fiscale.emetti(v.id);
      if (!r.ok) { toast('RT: documento NON emesso — ' + (r.error || 'errore'), 'err'); return; }
      const d = r.documento;
      const righe = d.righe.map((x) => `<tr><td>${x.descrizione}${x.quantita > 1 ? ' ×' + x.quantita : ''}</td><td class=n>€ ${euro(x.importo)}</td></tr>`).join('');
      const iva = d.riepilogo_iva.map((x) => `<tr><td>${x.natura} ${x.aliquota ? x.aliquota + '%' : ''}</td><td class=n>€ ${euro(x.totale)}</td></tr>`).join('');
      const head = `<div style="text-align:center;line-height:1.5">${d.azienda.ragione_sociale || 'Esercizio'}<br>${d.azienda.indirizzo || ''} ${d.azienda.comune || ''}<br>P.IVA ${d.azienda.piva || '—'}${d.matricola ? '<br>Matricola RT ' + d.matricola : ''}</div>`;
      printHtml('DOCUMENTO COMMERCIALE', 'n. ' + d.numero + (r.simulato ? ' · SIMULATO (non fiscale)' : '') + ' — ' + (d.data || ''),
        head + `<table>${righe}</table><div class=tot>TOTALE € ${euro(d.totale)}<br><span style="font-weight:400;font-size:12px">Pagamento: ${d.pagamento_label || d.metodo_pagamento}</span></div><table style="margin-top:14px">${iva}</table>`);
    } catch (e) { toast('RT: ' + e.message, 'err'); }
  }

  // Dialogo POS: pagamento con carta tramite MobilePosAdapter (simulatore o adapter).
  // `registra` crea la vendita SOLO dopo l'approvazione della transazione.
  async function pagaPos(importo, registra) {
    let ses;
    try { ses = await api.pos.paga(importo); } catch (e) { return toast('POS: ' + e.message, 'err'); }
    if (ses.stato === 'errore') return toast('POS: ' + (ses.errore || 'errore'), 'err');
    const statoEl = h('div.cl-stato', {}, 'Transazione in corso sul terminale…');
    const azioni = h('div.cl-azioni');
    const m = modal({
      title: 'Pagamento con carta' + (ses.modo === 'simulatore' ? ' (simulatore)' : ''),
      body: [h('div.cl-row', {}, h('span', {}, 'Importo'), h('b', {}, '€ ' + euro(importo))), statoEl, azioni],
      footer: (close) => [h('button.btn', { onClick: () => { api.pos.annulla(ses.sessione).catch(() => {}); close(); toast('Pagamento annullato', 'err'); } }, 'Annulla')],
    });
    let concluso = false;
    const esito = async (s) => {
      if (concluso) return;
      if (s.stato === 'rifiutato') { statoEl.textContent = 'Transazione rifiutata' + (s.errore ? ': ' + s.errore : ''); statoEl.style.color = 'var(--danger)'; concluso = true; return; }
      if (s.stato === 'approvato') {
        concluso = true;
        statoEl.textContent = 'Transazione approvata'; statoEl.style.color = 'var(--success)';
        let v;
        try { v = await registra(); }
        catch (err) { statoEl.textContent = 'ATTENZIONE: carta addebitata ma vendita NON registrata — ' + err.message; statoEl.style.color = 'var(--danger)'; return; }
        m.close();
        toast(`Vendita #${v.id} — € ${euro(v.totale)} · carta approvata`, 'ok');
        await emettiScontrino(v);
        resetCassa(); searchInput.focus();
      }
    };
    if (ses.modo === 'simulatore') {
      clear(azioni);
      azioni.appendChild(h('div.muted', { style: { fontSize: '12px', marginBottom: '6px' } }, 'Simula l\'esito del terminale:'));
      const btns = h('div.cl-keys');
      btns.appendChild(h('button.kp-key', { onClick: async () => { esito(await api.pos.simula(ses.sessione, 'approvato')); } }, 'Approva'));
      btns.appendChild(h('button.kp-key.kp-alt', { onClick: async () => { esito(await api.pos.simula(ses.sessione, 'rifiutato')); } }, 'Rifiuta'));
      azioni.appendChild(btns);
    } else {
      const poll = setInterval(async () => {
        const s = await api.pos.stato(ses.sessione).catch(() => ({}));
        esito(s);
        if (['approvato', 'rifiutato', 'annullato', 'errore', 'sconosciuto'].includes(s.stato)) clearInterval(poll);
        if (!document.body.contains(m.overlay)) clearInterval(poll);
      }, 800);
    }
  }

  incassaBtn.addEventListener('click', async () => {
    // Scontrino diretto o reso: riallinea i prezzi al listino corrente PRIMA di
    // mostrare il totale (l'ufficio può aver cambiato i prezzi nel frattempo).
    if (!contoId && await aggiornaPrezziCarrello()) {
      return toast('Prezzi aggiornati dal listino — ricontrolla il totale e premi di nuovo Incassa', 'err');
    }
    if (resoMode) { // rimborso
      const tot = totaleAttuale();
      confirmDialog(`Confermare il reso di € ${euro(tot)}? Il magazzino verrà ripristinato${cl.attivo ? ' e la cassa automatica erogherà il contante' : ''}.`, async () => {
        try {
          const v = await api.vendite.create({ metodo_pagamento: 'reso', sconto_totale: scontoTotale, listino_id: listinoAttivo, righe: carrello });
          if (cl.attivo) { const r = await api.cashlogy.eroga(tot).catch(() => ({})); if (r.ok) toast(`Rimborso erogato: € ${euro(tot)}`, 'ok'); }
          toast(`Reso #${v.id} registrato — € ${euro(v.totale)}`, 'ok'); await emettiScontrino(v); resetCassa(); searchInput.focus();
        } catch (e) { prezziDaErrore(e); toast(e.message, 'err'); }
      });
      return;
    }
    // Se è aperto un conto/tavolo, allinea le righe sul server PRIMA di incassare
    // (la chiusura fattura le righe salvate, non il carrello a schermo).
    // Se l'allineamento fallisce (conflitto con un'altra postazione) NON si incassa.
    if (contoId && !(await persistiConto())) {
      return toast('Conto non allineato: riprendi il tavolo dal pulsante "Tavoli" e riprova', 'err');
    }
    const chiudiConto = (metodo) => async () => {
      try { const v = await api.conti.chiudi(contoId, { metodo_pagamento: metodo, sconto_totale: scontoTotale, versione: contoVersione }); m.close(); toast(`Conto chiuso — vendita #${v.id} € ${euro(v.totale)}`, 'ok'); await emettiScontrino(v); resetCassa(); searchInput.focus(); }
      catch (e) { toast(e.message, 'err'); }
    };
    const chiudi = (metodo, cliente_id) => async () => {
      try { const v = await api.vendite.create({ metodo_pagamento: metodo, cliente_id, sconto_totale: scontoTotale, listino_id: listinoAttivo, righe: carrello });
        m.close(); toast(`Vendita #${v.id} registrata — € ${euro(v.totale)}`, 'ok'); await emettiScontrino(v); resetCassa(); searchInput.focus();
      } catch (e) { if (prezziDaErrore(e)) m.close(); toast(e.message, 'err'); }
    };
    // Registra la vendita SENZA emettere il documento fiscale (solo gestionale) e senza hardware.
    const chiudiSoloGestionale = (metodo) => async () => {
      try { const v = contoId
          ? await api.conti.chiudi(contoId, { metodo_pagamento: metodo, sconto_totale: scontoTotale, versione: contoVersione })
          : await api.vendite.create({ metodo_pagamento: metodo, sconto_totale: scontoTotale, listino_id: listinoAttivo, righe: carrello });
        m.close(); toast(`Vendita #${v.id} — € ${euro(v.totale)} · solo gestionale (nessuno scontrino)`, 'ok'); resetCassa(); searchInput.focus();
      } catch (e) { if (prezziDaErrore(e)) m.close(); toast(e.message, 'err'); }
    };
    const paga = contoId ? chiudiConto : chiudi;
    const scegliCredito = () => {
      const cliSel = h('select.input', {}, h('option', { value: '' }, '— Seleziona cliente —'), ...clienti.map((c) => h('option', { value: c.id }, c.ragione_sociale)));
      const m2 = modal({ title: 'Vendita a credito (sospeso)', body: [h('div.field', {}, h('label', {}, 'Cliente'), cliSel), h('div.note-box', {}, 'L\'importo verrà segnato sul conto del cliente.')],
        footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'), h('button.btn.btn-primary', { onClick: () => { if (!cliSel.value) return toast('Seleziona un cliente', 'err'); m2.close(); chiudi('credito', Number(cliSel.value))(); } }, 'Segna sul conto')] });
    };
    // Recorder per CashLogy: crea la vendita/chiude il conto e restituisce {id,totale} (throw su errore).
    const registraContanti = () => contoId
      ? api.conti.chiudi(contoId, { metodo_pagamento: 'contanti', sconto_totale: scontoTotale, versione: contoVersione })
      : api.vendite.create({ metodo_pagamento: 'contanti', sconto_totale: scontoTotale, listino_id: listinoAttivo, righe: carrello });
    const contanti = () => { if (cl.attivo) { m.close(); pagaCashLogy(totaleAttuale(), registraContanti); } else paga('contanti')(); };
    // Recorder per POS: crea la vendita/chiude il conto con metodo carta (throw su errore).
    const registraCarta = () => contoId
      ? api.conti.chiudi(contoId, { metodo_pagamento: 'carta', sconto_totale: scontoTotale, versione: contoVersione })
      : api.vendite.create({ metodo_pagamento: 'carta', sconto_totale: scontoTotale, listino_id: listinoAttivo, righe: carrello });
    const carta = () => { if (posCfg.attivo) { m.close(); pagaPos(totaleAttuale(), registraCarta); } else paga('carta')(); };
    const m = modal({ title: 'Metodo di pagamento', body: [
        h('div.pay-choice', {}, h('button.pay-btn', { onClick: contanti }, icon(cl.attivo ? 'cassa' : 'contanti'), cl.attivo ? 'Contanti (CashLogy)' : 'Contanti'),
          h('button.pay-btn', { onClick: carta }, icon('carta'), posCfg.attivo ? 'Carta (POS)' : 'Carta'),
          h('button.pay-btn', { onClick: chiudiSoloGestionale('contanti2') }, icon('contanti'), 'Contanti 2'),
          posCfg.attivo ? h('button.pay-btn', { onClick: paga('carta_backup') }, icon('carta'), 'Carta Backup') : null,
          (canCredito && !contoId) ? h('button.pay-btn', { onClick: () => { m.close(); scegliCredito(); } }, icon('credito'), 'Sul conto cliente') : null,
          (canAutoconsumo && !contoId) ? h('button.pay-btn', { onClick: chiudi('autoconsumo') }, icon('box'), 'Auto-consumo') : null),
        h('div.note-box', {}, [
          h('div', {}, h('b', {}, 'Contanti 2'), ': come Contanti ma senza scontrino fiscale (solo gestionale).'),
          h('div', {}, h('b', {}, 'Carta Backup'), ': emette lo scontrino (pagamento Bancomat) senza attivare POS né cassa automatica — da usare se il collegamento con l\'hardware è in avaria.'),
          (canAutoconsumo ? h('div', {}, h('b', {}, 'Auto-consumo'), ': scala il magazzino senza registrare l\'incasso.') : null)])],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla')] });
  });

  searchInput.addEventListener('input', (e) => { ricerca = e.target.value; currentPage = 0; renderProds(); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const code = e.target.value.trim(); if (!code) return;
    const match = articoliAll.find((a) => a.barcode === code || a.codice === code);
    if (match) { aggiungi({ articolo_id: match.id, descrizione: match.descrizione, prezzo: prezzoDi(match.id, match.prezzo), reparto_id: match.reparto_id }); e.target.value = ''; ricerca = ''; renderProds(); }
    else toast('Nessun articolo con codice ' + code, 'err');
  });

  // Riapertura conto (da "Riprendi" nella sezione Conti).
  async function riapriConto() {
    const cid = sessionStorage.getItem('zs_conto');
    if (!cid) return;
    sessionStorage.removeItem('zs_conto');
    try {
      const c = await api.conti.get(Number(cid));
      caricaContoInCassa(c);
      if (c.tavolo != null && tavCfg.listino_tavoli_id) { listinoAttivo = tavCfg.listino_tavoli_id; await caricaListino(); }
    } catch {}
  }

  if (topSez().length) currentTop = topSez()[0].id;
  await caricaListino();
  await riapriConto();
  aggiornaBarraConto();
  renderAll(); renderCart();
  // Chiude la "tenda" delle sezioni cliccando fuori (il pulsante fa stopPropagation).
  root.addEventListener('click', (e) => { if (!chips.contains(e.target)) sezPanel.classList.remove('open'); });
  // Ricalcolo della paginazione al ridimensionamento della finestra (senza accumulare listener).
  if (cassaResize) window.removeEventListener('resize', cassaResize);
  cassaResize = () => { clearTimeout(cassaResizeTimer); cassaResizeTimer = setTimeout(() => { if (document.body.contains(prodGrid)) renderProds(); }, 150); };
  window.addEventListener('resize', cassaResize);
  // Ricalcolo dopo il layout definitivo (dimensioni reali della griglia).
  requestAnimationFrame(() => renderProds());
  setTimeout(() => searchInput.focus(), 50);
}
