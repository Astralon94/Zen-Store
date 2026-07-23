import { api } from '../api.js';
import { h, euro, clear, toast, modal, confirmDialog, icon } from '../ui.js';

const STATO = {
  caricato: { label: 'Caricato', cls: 'pill-op' },
  attivo: { label: 'Attivo', cls: 'pill-IVA' },
  esaurito: { label: 'Esaurito', cls: 'pill-MONOFASE' },
  reso: { label: 'Reso', cls: 'pill-NON_RISCOSSA' },
};

// Gestione Gratta e Vinci: pacchi per serie (attivazione, resa invenduti, rendicontazione AAMS),
// più la giacenza per taglio e le vincite pagate.
export async function gratta(root, { setActions }) {
  const reparti = await api.reparti.list();
  const rep = reparti.find((r) => /gratta/i.test(r.nome));

  const rendWrap = h('div.card.card-pad', { style: { marginBottom: '16px' } });
  const pacchiWrap = h('div.card', { style: { marginBottom: '16px' } });
  const vincWrap = h('div.card.card-pad', { style: { marginBottom: '16px' } });
  const tblWrap = h('div.card');

  setActions(
    h('button.btn.btn-primary', { onClick: caricaPacco }, icon('plus'), 'Carica pacco'),
    h('button.btn', { onClick: pagaVincita }, icon('credito'), 'Registra vincita pagata'));

  root.appendChild(h('div.note-box', { style: { marginBottom: '16px' } },
    'Gratta e Vinci: carica i pacchi per serie, attivali quando li metti in vendita, registra i biglietti venduti e la resa degli invenduti. La rendicontazione riepiloga attivati, venduto, resi e aggio maturato nel periodo.'));
  root.appendChild(rendWrap);
  root.appendChild(pacchiWrap);
  root.appendChild(vincWrap);
  root.appendChild(tblWrap);

  async function loadRendiconto() {
    const r = await api.grattaPacchi.report();
    clear(rendWrap);
    const t = r.tot;
    rendWrap.appendChild(h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '10px' } },
      h('div', { style: { fontWeight: '650' } }, 'Rendicontazione AAMS'),
      h('span.muted', { style: { fontSize: '12.5px' } }, `dal ${new Date(r.da).toLocaleDateString('it-IT')} al ${new Date(r.a).toLocaleDateString('it-IT')}`)));
    rendWrap.appendChild(h('div.grid.grid-4', {},
      h('div.stat', {}, h('div.stat-label', {}, 'Biglietti attivati'), h('div.stat-value', {}, String(t.attivati || 0))),
      h('div.stat', {}, h('div.stat-label', {}, 'Venduto'), h('div.stat-value.money', {}, euro(t.valore_venduto || 0))),
      h('div.stat', {}, h('div.stat-label', {}, 'Invenduti resi'), h('div.stat-value', {}, String(t.resi || 0))),
      h('div.stat', {}, h('div.stat-label', {}, 'Aggio maturato'), h('div.stat-value.money', { style: { color: 'var(--success)' } }, euro(t.aggio || 0)))));
    if (r.per_gioco.length) rendWrap.appendChild(h('table.tbl', { style: { marginTop: '12px' } },
      h('thead', {}, h('tr', {}, h('th', {}, 'Gioco'), h('th.num', {}, 'Attivati'), h('th.num', {}, 'Venduti'), h('th.num', {}, 'Resi'), h('th.num', {}, 'Venduto'), h('th.num', {}, 'Aggio'))),
      h('tbody', {}, ...r.per_gioco.map((g) => h('tr', {},
        h('td', {}, g.descrizione, h('span.muted', { style: { marginLeft: '6px', fontSize: '12px' } }, '€ ' + euro(g.prezzo))),
        h('td.num.muted', {}, g.attivati || 0),
        h('td.num', {}, g.venduti || 0),
        h('td.num.muted', {}, g.resi || 0),
        h('td.num', {}, '€ ' + euro(g.valore_venduto || 0)),
        h('td.num', { style: { fontWeight: '700', color: 'var(--success)' } }, '€ ' + euro(g.aggio || 0)))))));
  }

  async function loadPacchi() {
    const list = await api.grattaPacchi.list();
    clear(pacchiWrap);
    pacchiWrap.appendChild(h('div.card-pad', { style: { paddingBottom: '0', fontWeight: '650' } }, 'Pacchi'));
    if (!list.length) { pacchiWrap.appendChild(h('div.empty', {}, 'Nessun pacco caricato. Usa "Carica pacco".')); return; }
    pacchiWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Serie'), h('th', {}, 'Gioco'), h('th.num', {}, 'Prezzo'), h('th.num', {}, 'Bigl.'), h('th.num', {}, 'Venduti'), h('th.num', {}, 'Resi'), h('th', {}, 'Stato'), h('th', {}))),
      h('tbody', {}, ...list.map((p) => {
        const st = STATO[p.stato] || { label: p.stato, cls: 'pill-op' };
        return h('tr', {},
          h('td.muted', {}, p.serie || '—'),
          h('td', { style: { fontWeight: '600' } }, p.descrizione),
          h('td.num', {}, '€ ' + euro(p.prezzo)),
          h('td.num', {}, p.n_biglietti),
          h('td.num', { style: { fontWeight: '600' } }, p.biglietti_venduti),
          h('td.num.muted', {}, p.biglietti_resi || '—'),
          h('td', {}, h('span', { class: 'pill-fiscal ' + st.cls }, st.label)),
          h('td.num', {},
            p.stato === 'caricato' ? h('button.btn.btn-sm.btn-ghost', { onClick: () => attiva(p) }, 'Attiva') : null,
            (p.stato === 'attivo' || p.stato === 'esaurito') ? h('button.btn.btn-sm.btn-ghost', { onClick: () => registraVenduti(p) }, 'Venduti') : null,
            (p.stato === 'attivo' || p.stato === 'esaurito') ? h('button.btn.btn-sm.btn-ghost', { onClick: () => resa(p) }, 'Resa') : null,
            h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => elimina(p) }, 'Elimina')));
      })),
    ));
  }

  function caricaPacco() {
    const f = {
      descrizione: h('input.input', { placeholder: 'Es. Il Miliardario 5€', autofocus: true }),
      serie: h('input.input', { placeholder: 'Serie / lotto AAMS' }),
      prezzo: h('input.input', { type: 'number', step: '0.01', placeholder: '0,00' }),
      n_biglietti: h('input.input', { type: 'number', step: '1', value: 50 }),
      num_primo: h('input.input', { placeholder: 'opzionale' }),
      num_ultimo: h('input.input', { placeholder: 'opzionale' }),
      aggio: h('input.input', { type: 'number', step: '0.01', value: rep?.aggio_default || 8 }),
      attiva: h('input', { type: 'checkbox' }),
    };
    const field = (l, el) => h('div.field', {}, h('label', {}, l), el);
    modal({
      title: 'Carica pacco Gratta e Vinci',
      body: [
        field('Gioco / taglio', f.descrizione),
        h('div.row', {}, field('Serie / lotto', f.serie), field('Prezzo biglietto (€)', f.prezzo), field('N. biglietti', f.n_biglietti)),
        h('div.row', {}, field('Primo numero', f.num_primo), field('Ultimo numero', f.num_ultimo), field('Aggio %', f.aggio)),
        h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13.5px', marginTop: '4px' } }, f.attiva, 'Attiva subito (metti in vendita)'),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          if (!f.descrizione.value.trim()) return toast('Indica il gioco/taglio', 'err');
          try {
            await api.grattaPacchi.create({
              descrizione: f.descrizione.value.trim(), serie: f.serie.value.trim(), prezzo: f.prezzo.value,
              n_biglietti: f.n_biglietti.value, num_primo: f.num_primo.value.trim(), num_ultimo: f.num_ultimo.value.trim(),
              aggio: f.aggio.value, attiva: f.attiva.checked ? 1 : 0,
            });
            close(); toast('Pacco caricato', 'ok'); refresh();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Carica'),
      ],
    });
  }

  function attiva(p) {
    confirmDialog(`Attivare il pacco "${p.descrizione}" (serie ${p.serie || '—'})? Da questo momento risulta in vendita e rendicontato.`, async () => {
      try { await api.grattaPacchi.attiva(p.id); toast('Pacco attivato', 'ok'); refresh(); } catch (e) { toast(e.message, 'err'); }
    });
  }

  function registraVenduti(p) {
    const v = h('input.input', { type: 'number', step: '1', value: p.biglietti_venduti, autofocus: true });
    modal({
      title: `Biglietti venduti · ${p.descrizione}`,
      body: [
        h('div.muted', { style: { fontSize: '13px' } }, `Pacco da ${p.n_biglietti} biglietti · attualmente venduti ${p.biglietti_venduti}`),
        h('div.field', {}, h('label', {}, 'Totale biglietti venduti'), v),
        h('div.note-box', { style: { fontSize: '12px' } }, 'Allinea il venduto al dato del terminale. Se raggiunge il totale del pacco, diventa "Esaurito".'),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try { await api.grattaPacchi.update(p.id, { biglietti_venduti: v.value }); close(); toast('Venduto aggiornato', 'ok'); refresh(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Salva'),
      ],
    });
  }

  function resa(p) {
    const def = Math.max(0, p.n_biglietti - p.biglietti_venduti);
    const r = h('input.input', { type: 'number', step: '1', value: def, autofocus: true });
    modal({
      title: `Resa invenduti · ${p.descrizione}`,
      body: [
        h('div.muted', { style: { fontSize: '13px' } }, `Pacco da ${p.n_biglietti} · venduti ${p.biglietti_venduti} · invenduti ${def}`),
        h('div.field', {}, h('label', {}, 'Biglietti resi ad AAMS'), r),
        h('div.note-box', { style: { fontSize: '12px' } }, 'La resa chiude il pacco: i biglietti resi rientrano come credito e il pacco passa a "Reso".'),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          try { await api.grattaPacchi.resa(p.id, Number(r.value)); close(); toast('Resa registrata', 'ok'); refresh(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Registra resa'),
      ],
    });
  }

  function elimina(p) {
    confirmDialog(`Eliminare il pacco "${p.descrizione}"?`, async () => {
      try { await api.grattaPacchi.remove(p.id); toast('Pacco eliminato', 'ok'); refresh(); } catch (e) { toast(e.message, 'err'); }
    });
  }

  // --- Giacenza per taglio (articoli reparto Gratta e Vinci) e vincite pagate ---
  async function loadGiacenze() {
    clear(vincWrap); clear(tblWrap);
    if (!rep) { tblWrap.appendChild(h('div.empty', {}, 'Reparto "Gratta e Vinci" non trovato.')); return; }
    const [arts, mov] = await Promise.all([api.articoli.list({ reparto_id: rep.id, ordina: 'descrizione' }), api.movimentiCassa.list()]);
    const vincite = mov.filter((m) => m.categoria === 'vincita' && /gratta/i.test(m.servizio || '')).reduce((s, m) => s + m.importo, 0);
    const valore = arts.reduce((t, a) => t + a.giacenza * a.prezzo, 0);

    vincWrap.appendChild(h('div.grid.grid-3', {},
      h('div.stat', {}, h('div.stat-label', {}, 'Tagli a catalogo'), h('div.stat-value', {}, String(arts.length))),
      h('div.stat', {}, h('div.stat-label', {}, 'Valore biglietti in giacenza'), h('div.stat-value.money', {}, euro(valore))),
      h('div.stat', {}, h('div.stat-label', {}, 'Vincite pagate oggi'), h('div.stat-value.money', {}, euro(vincite)))));

    if (!arts.length) { tblWrap.appendChild(h('div.empty', {}, 'Nessun taglio a catalogo nel reparto Gratta e Vinci.')); return; }
    tblWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Taglio (giacenza banco)'), h('th.num', {}, 'Prezzo'), h('th.num', {}, 'Biglietti'), h('th.num', {}, 'Valore'), h('th', {}))),
      h('tbody', {}, ...arts.map((a) => h('tr', {},
        h('td', { style: { fontWeight: '600' } }, a.descrizione, a.codice ? h('span.muted', { style: { marginLeft: '8px', fontSize: '12px', fontWeight: '400' } }, a.codice) : null),
        h('td.num', {}, '€ ' + euro(a.prezzo)),
        h('td.num', { style: { fontWeight: '700', color: a.giacenza <= 0 ? 'var(--danger)' : 'var(--text)' } }, a.giacenza),
        h('td.num.muted', {}, '€ ' + euro(a.giacenza * a.prezzo)),
        h('td.num', {}, h('button.btn.btn-sm.btn-ghost', { onClick: () => caricoBiglietti(a) }, 'Carico'))))),
    ));
  }

  function caricoBiglietti(a) {
    const q = h('input.input', { type: 'number', step: '1', value: 50, autofocus: true });
    modal({ title: `Carico biglietti · ${a.descrizione}`, body: [
      h('div.muted', { style: { fontSize: '13px' } }, 'Giacenza attuale: ', h('b', {}, String(a.giacenza))),
      h('div.field', {}, h('label', {}, 'Numero biglietti'), q)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          if (!Number(q.value)) return toast('Inserisci la quantità', 'err');
          try { await api.articoli.carico(a.id, Number(q.value), 'Carico biglietti GeV'); close(); toast('Biglietti caricati', 'ok'); loadGiacenze(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Carica')] });
  }

  function pagaVincita() {
    const importo = h('input.input', { type: 'number', step: '0.01', placeholder: '0,00', autofocus: true });
    const causale = h('input.input', { placeholder: 'Es. vincita biglietto 20€' });
    modal({ title: 'Registra vincita pagata', body: [
      h('div.note-box', {}, 'La vincita esce dalla cassa (categoria "vincita", servizio Gratta e Vinci) e riduce il contante atteso alla chiusura.'),
      h('div.field', {}, h('label', {}, 'Importo pagato (€)'), importo),
      h('div.field', {}, h('label', {}, 'Causale'), causale)],
      footer: (close) => [h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          if (!Number(importo.value)) return toast('Inserisci l\'importo', 'err');
          try { await api.movimentiCassa.create({ categoria: 'vincita', servizio: 'Gratta e Vinci', importo: Number(importo.value), causale: causale.value }); close(); toast('Vincita registrata', 'ok'); loadGiacenze(); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Registra')] });
  }

  function refresh() { loadRendiconto(); loadPacchi(); }

  refresh();
  loadGiacenze();
}
