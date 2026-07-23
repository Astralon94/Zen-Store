import { api } from '../api.js';
import { h, euro, clear, oraDa, toast, modal, confirmDialog, icon } from '../ui.js';

// Importazioni massive Logista (bolla/fattura) con storico e annullo.
export async function importazioni(root, { setActions }) {
  const mags = await api.magazzini.list();
  const tblWrap = h('div.card');
  setActions(h('button.btn.btn-primary', { onClick: nuova }, icon('plus'), 'Nuova importazione'));
  root.appendChild(h('div.note-box', { style: { marginBottom: '16px' } },
    'Carica in blocco i prodotti da una bolla o fattura Logista. Formato riga: ',
    h('b', {}, 'codice;descrizione;;;quantità'), ' (tracciato bolla) oppure ', h('b', {}, 'codice;descrizione;prezzo;quantità'),
    '. Ogni importazione è tracciata e ', h('b', {}, 'annullabile'), ' (storna le giacenze ed elimina gli articoli creati, se mai venduti).'));
  root.appendChild(tblWrap);

  async function load() {
    const list = await api.importazioni.list();
    clear(tblWrap);
    if (!list.length) { tblWrap.appendChild(h('div.empty', {}, icon('box'), h('div', {}, 'Nessuna importazione'))); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Data'), h('th', {}, 'Tipo'), h('th', {}, 'Nome'),
        h('th.num', {}, 'Righe'), h('th.num', {}, 'Creati'), h('th.num', {}, 'Caricati'), h('th', {}, 'Stato'), h('th', {}))),
      h('tbody', {}, ...list.map((i) => h('tr', { style: i.annullata ? { opacity: '.55' } : {} },
        h('td.muted', {}, new Date(i.creata_il).toLocaleDateString('it-IT') + ' ' + oraDa(i.creata_il)),
        h('td', {}, h('span.tag', {}, i.tipo)),
        h('td', { style: { fontWeight: '600' } }, i.nome || '—'),
        h('td.num', {}, i.n_righe),
        h('td.num', {}, i.n_creati),
        h('td.num', {}, i.n_caricati),
        h('td', {}, i.annullata ? h('span.pill-fiscal.pill-prelievo', {}, 'Annullata') : h('span.pill-fiscal.pill-op', {}, 'Attiva')),
        h('td.num', {},
          h('button.btn.btn-sm.btn-ghost', { onClick: () => dettaglio(i.id) }, 'Dettaglio'),
          !i.annullata ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => annulla(i) }, 'Annulla') : null)))),
    ));
  }

  function annulla(i) {
    confirmDialog(`Annullare l'importazione "${i.nome}"? Verranno stornate le giacenze caricate ed eliminati gli articoli creati (se mai venduti).`, async () => {
      try { const r = await api.importazioni.annulla(i.id); toast(`Annullata: ${r.stornati} giacenze stornate, ${r.articoli_eliminati} articoli eliminati`, 'ok'); load(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  async function dettaglio(id) {
    const imp = await api.importazioni.get(id);
    modal({
      title: `Importazione ${imp.tipo} · ${imp.nome || ''}`,
      body: [
        h('div.muted', { style: { fontSize: '12.5px' } }, `${imp.n_righe} righe · ${imp.n_creati} creati · ${imp.n_caricati} caricati` + (imp.annullata ? ' · ANNULLATA' : '')),
        h('div', { style: { maxHeight: '360px', overflow: 'auto' } }, h('table.tbl', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Codice'), h('th', {}, 'Descrizione'), h('th.num', {}, 'Q.tà'), h('th.num', {}, 'Prezzo'), h('th', {}, ''))),
          h('tbody', {}, ...imp.righe.map((r) => h('tr', {},
            h('td.muted', {}, r.codice || '—'),
            h('td', {}, r.descrizione || '—'),
            h('td.num', {}, r.quantita),
            h('td.num.muted', {}, r.prezzo ? '€ ' + euro(r.prezzo) : '—'),
            h('td', {}, r.creato ? h('span.pill-fiscal.pill-IVA', { style: { fontSize: '10px' } }, 'nuovo') : (r.articolo_id ? '' : h('span.muted', {}, 'saltato')))))))),
      ],
      footer: (close) => [h('button.btn.btn-primary', { onClick: close }, 'Chiudi')],
    });
  }

  function nuova() {
    const tipo = h('select.input', {}, ...[['bolla', 'Bolla'], ['fattura', 'Fattura'], ['listino', 'Listino']].map(([v, l]) => h('option', { value: v }, l)));
    const nome = h('input.input', { placeholder: 'Es. Bolla Logista 12/07' });
    const mag = h('select.input', {}, ...mags.map((m) => h('option', { value: m.id }, m.nome + (m.tipo === 'vendita' ? ' (vendita)' : ''))));
    const crea = h('input', { type: 'checkbox', checked: 'checked' });
    const testo = h('textarea.input', { rows: 10, placeholder: '3016;BENSON & HEDGES WHITE*AST20;;;12\n632;Camel Blue;5,58;20' });
    modal({
      title: 'Nuova importazione',
      body: [
        h('div.row', {}, h('div.field', {}, h('label', {}, 'Tipo'), tipo), h('div.field', {}, h('label', {}, 'Nome/riferimento'), nome)),
        h('div.field', {}, h('label', {}, 'Carica nel magazzino'), mag),
        h('label.perm-row', { style: { padding: '4px 0' } }, crea, h('span', {}, 'Crea automaticamente gli articoli non presenti (per codice)')),
        h('div.field', {}, h('label', {}, 'Righe (una per riga)'), testo),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          if (!testo.value.trim()) return toast('Incolla le righe da importare', 'err');
          try {
            const r = await api.importazioni.crea({ tipo: tipo.value, nome: nome.value.trim(), magazzino_id: Number(mag.value), crea_mancanti: crea.checked, testo: testo.value });
            close(); toast(`Importazione #${r.id}: ${r.n_creati} creati, ${r.n_caricati} caricati`, 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Importa'),
      ],
    });
  }

  load();
}
