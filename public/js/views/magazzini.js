import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, toast, modal, confirmDialog, icon } from '../ui.js';

// Multi-magazzino: gestione depositi + trasferimenti rapidi verso il punto vendita.
export async function magazzini(root, { setActions }) {
  const canManage = auth.can('magazzino.manage');
  const canMagazzini = auth.can('magazzini.manage');
  let mags = await api.magazzini.list();

  if (canMagazzini) setActions(h('button.btn.btn-primary', { onClick: nuovoMag }, icon('plus'), 'Nuovo magazzino'));

  const magBox = h('div.grid.grid-4');
  const trasfBox = h('div.card.card-pad', { style: { marginTop: '18px' } });
  root.appendChild(h('div.note-box', { style: { marginBottom: '16px' } },
    'Flusso: magazzini secondari → Punto Vendita → vendita. La vendita preleva solo dal Punto Vendita. Sposta merce con le liste rapide qui sotto.'));
  root.appendChild(magBox);
  root.appendChild(trasfBox);

  function renderMags() {
    clear(magBox);
    mags.forEach((m) => magBox.appendChild(h('div.card.card-pad', {},
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
        icon(m.tipo === 'vendita' ? 'cassa' : 'warehouse'),
        h('div', {}, h('div', { style: { fontWeight: '650' } }, m.nome),
          h('span', { class: 'pill-fiscal ' + (m.tipo === 'vendita' ? 'pill-op' : 'pill-IVA') }, m.tipo === 'vendita' ? 'Punto vendita' : 'Secondario'))),
      canMagazzini && m.tipo !== 'vendita' ? h('div', { style: { marginTop: '12px', display: 'flex', gap: '6px' } },
        h('button.btn.btn-sm.btn-ghost', { onClick: () => rinomina(m) }, 'Rinomina'),
        h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(m) }, 'Elimina')) : null)));
  }

  function nuovoMag() {
    const nome = h('input.input', { placeholder: 'Es. Deposito magazzino, Retro…' });
    modal({ title: 'Nuovo magazzino secondario', body: [h('div.field', {}, h('label', {}, 'Nome'), nome)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => { if (!nome.value.trim()) return toast('Inserisci il nome', 'err'); await api.magazzini.create(nome.value.trim()); mags = await api.magazzini.list(); renderMags(); renderTrasf(); close(); toast('Magazzino creato', 'ok'); } }, 'Crea')] });
  }
  function rinomina(m) {
    const nome = h('input.input', { value: m.nome });
    modal({ title: 'Rinomina magazzino', body: [h('div.field', {}, h('label', {}, 'Nome'), nome)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => { await api.magazzini.rename(m.id, nome.value.trim()); mags = await api.magazzini.list(); renderMags(); renderTrasf(); close(); } }, 'Salva')] });
  }
  function del(m) {
    confirmDialog(`Eliminare il magazzino "${m.nome}"? Le sue giacenze verranno perse.`, async () => {
      try { await api.magazzini.remove(m.id); mags = await api.magazzini.list(); renderMags(); renderTrasf(); toast('Eliminato', 'ok'); } catch (e) { toast(e.message, 'err'); }
    });
  }

  // ---- Trasferimento rapido ----
  function renderTrasf() {
    clear(trasfBox);
    if (!canManage) { trasfBox.appendChild(h('div.muted', {}, 'Permesso trasferimenti non assegnato.')); return; }
    const vendita = mags.find((m) => m.tipo === 'vendita');
    const daSel = h('select.input', {}, ...mags.filter((m) => m.tipo !== 'vendita').map((m) => h('option', { value: m.id }, m.nome)), h('option', { value: vendita?.id }, vendita?.nome + ' (vendita)'));
    const aSel = h('select.input', {}, ...mags.map((m) => h('option', { value: m.id, selected: m.tipo === 'vendita' ? 'selected' : null }, m.nome + (m.tipo === 'vendita' ? ' (vendita)' : ''))));
    const search = h('input.input', { placeholder: 'Cerca per nome, codice o barcode…' });
    const risultati = h('div.trasf-results');
    const listaBox = h('div');
    const lista = []; // { articolo_id, descrizione, disp, quantita }
    let giacCache = [];

    async function refreshGiac() { const r = await api.magazzini.giacenze(daSel.value, {}); giacCache = r.righe; }
    refreshGiac();
    daSel.addEventListener('change', () => { refreshGiac(); search.dispatchEvent(new Event('input')); });

    let timer;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const term = search.value.trim();
        clear(risultati);
        if (!term) return;
        const r = await api.magazzini.giacenze(daSel.value, { search: term });
        r.righe.slice(0, 8).forEach((g) => risultati.appendChild(h('button.trasf-res', { onClick: () => aggiungi(g) },
          h('span', {}, g.descrizione), h('span.muted', { style: { fontSize: '12px' } }, 'disp. ' + g.quantita))));
        if (!r.righe.length) risultati.appendChild(h('div.muted', { style: { padding: '8px' } }, 'Nessun articolo'));
      }, 200);
    });

    function aggiungi(g) {
      if (lista.find((x) => x.articolo_id === g.articolo_id)) return;
      lista.push({ articolo_id: g.articolo_id, descrizione: g.descrizione, disp: g.quantita, quantita: 1 });
      search.value = ''; clear(risultati); renderLista();
    }
    function renderLista() {
      clear(listaBox);
      if (!lista.length) { listaBox.appendChild(h('div.muted', { style: { padding: '10px 0', fontSize: '13px' } }, 'Aggiungi articoli alla lista di trasferimento.')); return; }
      listaBox.appendChild(h('table.tbl', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Articolo'), h('th.num', {}, 'Disp. origine'), h('th.num', {}, 'Da spostare'), h('th', {}))),
        h('tbody', {}, ...lista.map((r, i) => h('tr', {},
          h('td', { style: { fontWeight: '600' } }, r.descrizione),
          h('td.num.muted', {}, r.disp),
          h('td.num', {}, h('input.input', { type: 'number', step: '1', value: r.quantita, style: { maxWidth: '80px', textAlign: 'right' }, onInput: (e) => { r.quantita = Number(e.target.value) || 0; } })),
          h('td.num', {}, h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => { lista.splice(i, 1); renderLista(); } }, '×')))))));
    }
    renderLista();

    trasfBox.appendChild(h('div.section-head', {}, h('h2', {}, 'Trasferimento rapido')));
    trasfBox.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' } },
      h('span.muted', {}, 'Da'), daSel, icon('transfer'), h('span.muted', {}, 'A'), aSel));
    trasfBox.appendChild(h('div', { style: { position: 'relative', marginBottom: '10px' } }, search, risultati));
    trasfBox.appendChild(listaBox);
    trasfBox.appendChild(h('div', { style: { marginTop: '14px' } },
      h('button.btn.btn-primary', { onClick: async () => {
        const righe = lista.filter((r) => r.quantita > 0);
        if (!righe.length) return toast('Aggiungi almeno un articolo', 'err');
        if (daSel.value === aSel.value) return toast('Origine e destinazione coincidono', 'err');
        try {
          const r = await api.magazzini.trasferisci(Number(daSel.value), Number(aSel.value), righe.map((x) => ({ articolo_id: x.articolo_id, quantita: x.quantita })));
          toast(`${r.spostate} articoli trasferiti`, 'ok');
          lista.length = 0; renderLista(); refreshGiac();
        } catch (e) { toast(e.message, 'err'); }
      } }, icon('transfer'), 'Esegui trasferimento')));
  }

  renderMags(); renderTrasf();
}
