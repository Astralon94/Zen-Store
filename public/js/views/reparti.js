import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, clear, toast, modal, confirmDialog, icon } from '../ui.js';

const NATURE = {
  IVA: 'Soggetto a IVA',
  MONOFASE: 'Monofase (art. 74 — es. tabacchi, editoria)',
  NON_RISCOSSA: 'Non riscossa / fuori campo (valori, ricariche, GeV)',
};

export async function reparti(root, { setActions }) {
  const canManage = auth.can('reparti.manage');
  const stazioni = await api.comande.stampanti().catch(() => []);
  const grid = h('div.grid.grid-3');
  if (canManage) setActions(h('button.btn.btn-primary', { onClick: () => editor() }, icon('plus'), 'Nuovo reparto'));

  root.appendChild(h('div.note-box', { style: { marginBottom: '18px' } },
    'La "natura fiscale" è già associata a ogni reparto per preparare il collegamento alla futura cassa fiscale (RT). In questa bozza non viene usata per calcoli fiscali.'));
  root.appendChild(grid);

  async function load() {
    const list = await api.reparti.list();
    clear(grid);
    list.forEach((r) => grid.appendChild(
      h('div.card.card-pad', {},
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            h('span.dot', { style: { background: r.colore, width: '12px', height: '12px' } }),
            h('span', { style: { fontWeight: '650', fontSize: '15px' } }, r.nome)),
          h('span', { class: 'pill-fiscal pill-' + r.natura_fiscale }, r.natura_fiscale.replace('_', ' '))),
        h('div.muted', { style: { fontSize: '12.5px', margin: '12px 0 14px', lineHeight: '1.45' } }, NATURE[r.natura_fiscale] || ''),
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          h('span.muted', { style: { fontSize: '13px' } }, (r.natura_fiscale === 'IVA' ? `IVA ${r.aliquota_iva}%` : '—') + (r.ditron_rep != null ? ` · RT rep. ${r.ditron_rep}` : '') + (r.aggio_default > 0 ? ` · aggio ${r.aggio_default}%` : '')),
          canManage ? h('div', {},
            h('button.btn.btn-sm.btn-ghost', { onClick: () => editor(r) }, 'Modifica'),
            h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(r) }, 'Elimina')) : null))));
  }

  function del(r) {
    confirmDialog(`Eliminare il reparto "${r.nome}"?`, async () => {
      try { await api.reparti.remove(r.id); toast('Reparto eliminato', 'ok'); load(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  function editor(r = null) {
    const f = {
      nome: h('input.input', { value: r?.nome || '' }),
      colore: h('input', { type: 'color', value: r?.colore || '#4f46e5', style: { width: '52px', height: '40px', border: 'none', background: 'none', cursor: 'pointer' } }),
      natura_fiscale: h('select.input', {}, ...Object.entries(NATURE).map(([k, v]) =>
        h('option', { value: k, selected: r?.natura_fiscale === k ? 'selected' : null }, v))),
      aliquota_iva: h('input.input', { type: 'number', step: '1', value: r?.aliquota_iva ?? 22 }),
      ditron_rep: h('input.input', { type: 'number', step: '1', min: '0', value: (r && r.ditron_rep != null) ? r.ditron_rep : '', placeholder: 'automatico' }),
      comanda_stampante_id: h('select.input', {}, h('option', { value: '' }, 'Nessuna comanda'),
        ...stazioni.map((s) => h('option', { value: s.id, selected: (r && r.comanda_stampante_id === s.id) ? 'selected' : null }, s.nome))),
      aggio_default: h('input.input', { type: 'number', step: '0.01', min: '0', value: r?.aggio_default ?? 0 }),
    };
    const field = (lbl, el) => h('div.field', {}, h('label', {}, lbl), el);
    modal({
      title: r ? 'Modifica reparto' : 'Nuovo reparto',
      body: [
        h('div.row', {}, field('Nome', f.nome),
          h('div.field', { style: { flex: '0 0 auto' } }, h('label', {}, 'Colore'), f.colore)),
        field('Natura fiscale', f.natura_fiscale),
        field('Aliquota IVA % (se soggetto a IVA)', f.aliquota_iva),
        field('Reparto cassa fiscale Ditron', f.ditron_rep),
        field('Stampante comanda (cucina/bar)', f.comanda_stampante_id),
        field('Aggio % di default (tabacchi/valori)', f.aggio_default),
        h('div.note-box', { style: { fontSize: '12px' } }, 'Numero di reparto sulla Ditron per lo scontrino (vuoto = automatico). "Stampante comanda": stazione a cui inviare le righe di questo reparto (gestisci le stazioni in Impostazioni). "Aggio %": compenso della rivendita sul venduto (es. tabacchi ~10%); il singolo articolo può avere un aggio proprio che ha la precedenza. Confluisce nella distinta aggi del report.'),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const body = { nome: f.nome.value.trim(), colore: f.colore.value, natura_fiscale: f.natura_fiscale.value, aliquota_iva: f.aliquota_iva.value, ditron_rep: f.ditron_rep.value, comanda_stampante_id: f.comanda_stampante_id.value, aggio_default: f.aggio_default.value };
          if (!body.nome) return toast('Inserisci il nome', 'err');
          try {
            if (r) await api.reparti.update(r.id, body); else await api.reparti.create(body);
            close(); toast('Salvato', 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Salva'),
      ],
    });
  }

  load();
}
