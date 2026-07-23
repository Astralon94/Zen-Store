import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, euro, clear, toast, modal, confirmDialog, icon } from '../ui.js';

// Listini multipli: gestione listini, prezzi per articolo e aggiornamento Logista.
export async function listini(root, { setActions }) {
  const canManage = auth.can('listini.manage');
  let lista = await api.listini.list();
  let attivo = lista[0];
  let ricerca = '';

  if (canManage) setActions(
    h('button.btn', { onClick: aggiornaLogista }, icon('box'), 'Aggiorna da Logista'),
    h('button.btn.btn-primary', { onClick: nuovo }, icon('plus'), 'Nuovo listino'));

  const tabs = h('div.chips');
  const search = h('input.input', { placeholder: 'Cerca articolo…', style: { maxWidth: '280px' } });
  const tblWrap = h('div.card');
  root.appendChild(tabs);
  root.appendChild(h('div.toolbar', { style: { marginTop: '12px' } }, search));
  root.appendChild(tblWrap);

  let timer;
  search.addEventListener('input', () => { ricerca = search.value; clearTimeout(timer); timer = setTimeout(loadPrezzi, 200); });

  function renderTabs() {
    clear(tabs);
    lista.forEach((l) => tabs.appendChild(h('div.chip' + (attivo && l.id === attivo.id ? '.active' : ''), { onClick: () => { attivo = l; renderTabs(); loadPrezzi(); } },
      l.nome, l.predefinito ? h('span.muted', { style: { marginLeft: '6px', fontSize: '11px' } }, 'base') : null)));
    if (canManage) tabs.appendChild(h('div.chip.chip-add', { onClick: nuovo }, icon('plus'), 'Listino'));
  }

  async function loadPrezzi() {
    if (!attivo) return;
    const r = await api.listini.prezzi(attivo.id, ricerca);
    clear(tblWrap);
    tblWrap.appendChild(h('div', { style: { padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)' } },
      h('span', { style: { fontWeight: '650' } }, 'Listino: ' + attivo.nome + (attivo.predefinito ? ' (base — modifica il prezzo di listino base)' : '')),
      (canManage && !attivo.predefinito) ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => elimina(attivo) }, 'Elimina listino') : null));
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Articolo'), h('th', {}, 'Codice'), h('th.num', {}, 'Prezzo base'),
        h('th.num', {}, attivo.predefinito ? 'Prezzo' : 'Prezzo listino'), canManage ? h('th', {}) : null)),
      h('tbody', {}, ...r.righe.map((a) => {
        const inp = h('input.input', { type: 'number', step: '0.01', style: { maxWidth: '110px', textAlign: 'right' },
          value: attivo.predefinito ? a.prezzo_base : (a.prezzo_listino ?? ''), placeholder: attivo.predefinito ? '' : euro(a.prezzo_base) });
        return h('tr', {},
          h('td', { style: { fontWeight: '600' } }, a.descrizione),
          h('td.muted', {}, a.codice || '—'),
          h('td.num.muted', {}, '€ ' + euro(a.prezzo_base)),
          h('td.num', {}, canManage ? inp : (attivo.predefinito ? '€ ' + euro(a.prezzo_base) : (a.prezzo_listino != null ? '€ ' + euro(a.prezzo_listino) : h('span.muted', {}, 'base')))),
          canManage ? h('td.num', {}, h('button.btn.btn-sm.btn-ghost', { onClick: async () => {
            try { await api.listini.setPrezzo(attivo.id, a.articolo_id, inp.value === '' ? 0 : Number(inp.value)); toast('Prezzo aggiornato', 'ok'); }
            catch (e) { toast(e.message, 'err'); }
          } }, 'Salva')) : null);
      })),
    ));
  }

  function nuovo() {
    const nome = h('input.input', { placeholder: 'Es. Listino grossisti, Promo…' });
    modal({ title: 'Nuovo listino', body: [h('div.field', {}, h('label', {}, 'Nome'), nome)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => { if (!nome.value.trim()) return; await api.listini.create(nome.value.trim()); lista = await api.listini.list(); attivo = lista[lista.length - 1]; renderTabs(); loadPrezzi(); close(); } }, 'Crea')] });
  }
  function elimina(l) {
    confirmDialog(`Eliminare il listino "${l.nome}"?`, async () => {
      try { await api.listini.remove(l.id); lista = await api.listini.list(); attivo = lista[0]; renderTabs(); loadPrezzi(); toast('Eliminato', 'ok'); }
      catch (e) { toast(e.message, 'err'); }
    });
  }
  function aggiornaLogista() {
    const testo = h('textarea.input', { rows: 8, placeholder: 'Incolla il listino: codice;descrizione;prezzo\n(oppure configura un URL in Impostazioni e lascia vuoto)' });
    modal({
      title: 'Aggiornamento listino Logista',
      body: [h('div.note-box', {}, 'Aggiorna i prezzi base per codice. Se hai configurato un URL listino in Impostazioni, lascia vuoto per scaricarlo automaticamente.'),
        h('div.field', {}, h('label', {}, 'Listino (facoltativo se URL configurato)'), testo)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try { const r = await api.listini.aggiornaLogista({ testo: testo.value }); close(); toast(`${r.aggiornati} prezzi aggiornati su ${r.righe} righe`, 'ok'); loadPrezzi(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Aggiorna')] });
  }

  renderTabs(); loadPrezzi();
}
