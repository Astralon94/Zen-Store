import { api } from '../api.js';
import { h, euro, clear, toast, icon, confirmDialog } from '../ui.js';

// Chiusura di cassa giornaliera (non fiscale): riepilogo + contante atteso/contato.
// Filtrabile per operatore (chiusura di turno).
export async function chiusura(root, { setActions } = {}) {
  let operatore = '';
  const rtCfg = await api.fiscale.config().catch(() => ({ attivo: false, modo: 'simulatore' }));

  async function chiusuraZ() {
    confirmDialog('Eseguire la CHIUSURA FISCALE Z sul registratore telematico? Azzera i totali giornalieri (operazione fiscale irreversibile).', async () => {
      try {
        const r = await api.fiscale.chiusuraZ();
        if (r.ok) toast(r.simulato ? (r.messaggio || 'Chiusura Z simulata') : ('Chiusura Z eseguita (comando ' + (r.comando || '') + ')'), 'ok');
        else toast('Chiusura Z: ' + (r.error || 'errore'), 'err');
      } catch (e) { toast(e.message, 'err'); }
    });
  }
  const operSel = h('select.input', { style: { maxWidth: '180px' } }, h('option', { value: '' }, 'Tutti gli operatori'));
  operSel.addEventListener('change', () => { operatore = operSel.value; render(); });
  if (setActions) setActions(h('span.muted', { style: { fontSize: '13px' } }, 'Chiusura per:'), operSel);

  const riga = (label, val, opts = {}) => h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid var(--border)', ...(opts.style || {}) } },
    h('span', { style: { color: opts.strong ? 'var(--text)' : 'var(--text-muted)', fontWeight: opts.strong ? '700' : '500' } }, label),
    h('span', { style: { fontWeight: opts.strong ? '750' : '650', fontVariantNumeric: 'tabular-nums' } }, '€ ' + euro(val)));

  async function render() {
    const rp = await api.cassa.riepilogo(undefined, operatore);
    // popola la tendina operatori una volta
    if (operSel.children.length <= 1 && rp.operatori) rp.operatori.forEach((o) => operSel.appendChild(h('option', { value: o }, o)));

    const contato = h('input.input', { type: 'number', step: '0.01', placeholder: '0,00', style: { maxWidth: '160px', fontSize: '18px', fontWeight: '700' } });
    const diffEl = h('div.muted', { style: { fontSize: '13px', marginTop: '8px' } }, 'Inserisci il contante contato per vedere la differenza.');
    contato.addEventListener('input', () => {
      const d = (Number(contato.value) || 0) - rp.contante_atteso;
      diffEl.textContent = 'Differenza: € ' + euro(d) + (Math.abs(d) < 0.005 ? ' — cassa quadrata' : (d > 0 ? ' (eccedenza)' : ' (ammanco)'));
      diffEl.style.color = Math.abs(d) < 0.005 ? 'var(--success)' : (d > 0 ? 'var(--warning)' : 'var(--danger)');
    });
    async function esegui() {
      try { const c = await api.chiusure.create({ contante_contato: Number(contato.value) || 0, operatore }); toast(`Chiusura #${c.id} registrata`, 'ok'); location.hash = '#/admin/chiusure'; }
      catch (e) { toast(e.message, 'err'); }
    }
    const perRepartoBox = rp.per_reparto.length
      ? h('div', {}, ...rp.per_reparto.map((r) => h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '7px 0' } },
          h('span', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, h('span.dot', { style: { background: r.colore } }), r.reparto),
          h('span', { style: { fontWeight: '650', fontVariantNumeric: 'tabular-nums' } }, '€ ' + euro(r.totale)))))
      : h('div.muted', { style: { fontSize: '13px' } }, 'Nessuna vendita.');

    clear(root);
    root.appendChild(h('div.grid', { style: { gridTemplateColumns: '1fr 1fr', alignItems: 'start' } },
      h('div.card.card-pad', {},
        h('div.section-head', {}, h('h2', {}, 'Incassato' + (operatore ? ' · ' + operatore : ' di oggi'))),
        riga('Contanti', rp.tot_contanti), riga('Carta', rp.tot_carta), riga('Altro', rp.tot_altro),
        riga(`Totale (${rp.num_scontrini} scontrini)`, rp.totale, { strong: true, style: { borderBottom: 'none', marginTop: '4px' } }),
        h('div.section-head', { style: { margin: '18px 0 4px' } }, h('h2', {}, 'Per reparto')),
        perRepartoBox),
      h('div.card.card-pad', {},
        h('div.section-head', {}, h('h2', {}, 'Conteggio contante')),
        riga('Vendite in contanti', rp.tot_contanti),
        riga('+ Versamenti', rp.versamenti),
        rp.incassi ? riga('+ Incassi servizi', rp.incassi) : null,
        riga('− Prelievi', rp.prelievi),
        rp.vincite ? riga('− Vincite pagate', rp.vincite) : null,
        rp.spese ? riga('− Spese di gestione', rp.spese) : null,
        riga('Contante atteso in cassa', rp.contante_atteso, { strong: true, style: { borderBottom: 'none' } }),
        h('div.field', { style: { marginTop: '16px' } }, h('label', {}, 'Contante contato'), contato),
        diffEl,
        h('button.btn.btn-primary', { style: { width: '100%', marginTop: '18px', padding: '12px' }, onClick: esegui }, icon('lock'), 'Esegui chiusura' + (operatore ? ' turno' : '')),
        rtCfg.attivo ? h('button.btn', { style: { width: '100%', marginTop: '10px', padding: '12px' }, onClick: chiusuraZ }, icon('doc'), 'Chiusura fiscale Z (RT)') : null,
        h('div.muted', { style: { fontSize: '11.5px', textAlign: 'center', marginTop: '10px' } },
          rtCfg.attivo ? 'La chiusura Z azzera i totali giornalieri del registratore telematico.' : 'Riepilogo gestionale non fiscale. Attiva l\'RT nelle Impostazioni per la chiusura fiscale Z.'))));
  }

  render();
}
