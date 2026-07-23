import { api } from '../api.js';
import { h, euro, clear, oraDa, toast, modal, confirmDialog, icon, printPreconto } from '../ui.js';

// Conti / Tavoli aperti: riepilogo, apertura in cassa, chiusura e cancellazione.
export async function conti(root, { setActions }) {
  const grid = h('div.grid.grid-3');
  setActions(h('a.btn.btn-primary', { href: '#/operativo/cassa' }, icon('cassa'), 'Vai in cassa per aprire un conto'));
  root.appendChild(h('div.note-box', { style: { marginBottom: '16px' } },
    'I tavoli e i conti si aprono dalla Cassa (pulsante "Tavoli"). Qui li ritrovi per riprenderli, chiuderli o eliminarli.'));
  root.appendChild(grid);

  async function load() {
    const list = await api.conti.list();
    clear(grid);
    if (!list.length) { grid.appendChild(h('div.empty', { style: { gridColumn: '1/-1' } }, icon('contacts'), h('div', {}, 'Nessun conto aperto'))); return; }
    list.forEach((c) => grid.appendChild(h('div.card.card-pad', {},
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
        h('div', { style: { fontWeight: '650', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px' } },
          c.tavolo != null ? h('span.tag.tag-tavolo', {}, '🍽 Tavolo ' + c.tavolo) : null, c.nome),
        h('span.tag', {}, c.n_righe + ' art.')),
      h('div.muted', { style: { fontSize: '12.5px', margin: '6px 0 12px' } }, `${c.coperti ? c.coperti + ' coperti · ' : ''}aperto ${oraDa(c.creata_il)} · ${c.operatore || ''}`),
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
        h('span', { style: { fontWeight: '750', fontSize: '18px' } }, '€ ' + euro(c.totale)),
        h('div', {},
          h('button.btn.btn-sm.btn-primary', { onClick: () => { sessionStorage.setItem('zs_conto', c.id); location.hash = '#/operativo/cassa'; } }, 'Riprendi'),
          h('button.btn.btn-sm.btn-ghost', { onClick: () => preconto(c) }, 'Preconto'),
          h('button.btn.btn-sm.btn-ghost', { onClick: () => chiudi(c) }, 'Chiudi'),
          h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => elimina(c) }, 'Elimina'))))));
  }

  async function preconto(c) {
    try {
      const full = await api.conti.get(c.id);
      const totale = full.righe.reduce((s, r) => s + r.prezzo * r.quantita - (r.sconto || 0), 0);
      printPreconto({ titolo: full.tavolo != null ? 'Tavolo ' + full.tavolo : full.nome,
        sottotitolo: (full.coperti ? full.coperti + ' coperti · ' : '') + 'aperto ' + oraDa(full.creata_il),
        righe: full.righe, totale });
    } catch (e) { toast(e.message, 'err'); }
  }

  function chiudi(c) {
    const chiudiCon = (metodo) => async () => {
      try { const v = await api.conti.chiudi(c.id, { metodo_pagamento: metodo }); m.close(); toast(`Conto chiuso — vendita #${v.id} € ${euro(v.totale)}`, 'ok'); load(); }
      catch (e) { toast(e.message, 'err'); }
    };
    const m = modal({ title: `Chiudi conto · ${c.nome}`, body: [
      h('div.muted', { style: { fontSize: '13px' } }, 'Totale: ', h('b', {}, '€ ' + euro(c.totale))),
      h('div.pay-choice', { style: { marginTop: '10px' } },
        h('button.pay-btn', { onClick: chiudiCon('contanti') }, icon('contanti'), 'Contanti'),
        h('button.pay-btn', { onClick: chiudiCon('carta') }, icon('carta'), 'Carta'))],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla')] });
  }
  function elimina(c) {
    confirmDialog(`Eliminare il conto "${c.nome}"? Le righe andranno perse.`, async () => {
      try { await api.conti.remove(c.id); toast('Conto eliminato', 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    });
  }

  load();
}
