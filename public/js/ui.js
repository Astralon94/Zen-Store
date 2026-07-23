// Piccole utility UI condivise (nessuna libreria esterna)

// hyperscript minimale: h('div.classe', {attr}, ...figli)
export function h(tag, attrs = {}, ...children) {
  let [name, ...cls] = String(tag).split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className += ' ' + v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const euro = (n) => (Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const oraDa = (iso) => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

// Esporta dati in CSV e scarica il file. headers: string[]; rows: (string|number)[][]
export function exportCsv(filename, headers, rows) {
  const esc = (v) => { const s = String(v ?? ''); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = [headers.map(esc).join(';'), ...rows.map((r) => r.map(esc).join(';'))].join('\r\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename.endsWith('.csv') ? filename : filename + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
}

// Scarica un testo come file (per es. il file d'ordine elettronico Logista).
export function downloadText(filename, testo, mime = 'text/plain;charset=utf-8;') {
  const blob = new Blob([testo], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
}

// Apre una finestra stampabile (PDF via "Stampa") con intestazione e contenuto HTML.
export function printHtml(titolo, sottotitolo, innerHtml) {
  const w = window.open('', '_blank', 'width=900,height=1000');
  w.document.write(`<!doctype html><html><head><meta charset=utf-8><title>${titolo}</title>
    <style>body{font-family:-apple-system,Arial,sans-serif;color:#16181d;padding:36px;max-width:900px;margin:auto}
    h1{font-size:19px;margin:0 0 2px}.sub{color:#71767f;font-size:13px;margin-bottom:20px}
    table{width:100%;border-collapse:collapse;margin-top:12px}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid #e7e9ee;font-size:12.5px}
    th{text-transform:uppercase;font-size:10.5px;letter-spacing:.04em;color:#71767f}.n{text-align:right;font-variant-numeric:tabular-nums}
    .tot{margin-top:16px;text-align:right;font-weight:700}@media print{.noprint{display:none}}</style></head><body>
    <h1>${titolo}</h1><div class=sub>${sottotitolo || ''}</div>${innerHtml}
    <div class=noprint style="margin-top:26px"><button onclick="print()">Stampa / Salva PDF</button></div></body></html>`);
  w.document.close();
}

// --- Paginazione liste operative (una schermata, niente scroll) --------------
// Righe che entrano SOTTO l'elemento lista (misurando la sua posizione reale nel
// viewport), così vale per qualunque vista a prescindere da cosa c'è sopra.
// `sotto` = spazio da lasciare per intestazione tabella + pager + margini.
export function righePerPagina(listEl, altRiga = 58, sotto = 112, min = 4, max = 40) {
  const top = listEl ? listEl.getBoundingClientRect().top : 300;
  const avail = window.innerHeight - top - sotto;   // sotto = intestazione tabella + pager + margini
  return Math.max(min, Math.min(max, Math.floor(avail / altRiga)));
}
// Controlli di cambio pagina (ritorna null se c'è una sola pagina).
export function pager(page, pages, onGoto) {
  if (pages <= 1) return null;
  return h('div.list-pager', {},
    h('button.btn.btn-sm.btn-ghost', { disabled: page <= 0 ? 'disabled' : null, onClick: () => onGoto(page - 1) }, '‹ Prec.'),
    h('span.pager-info', {}, `Pagina ${page + 1} di ${pages}`),
    h('button.btn.btn-sm.btn-ghost', { disabled: page >= pages - 1 ? 'disabled' : null, onClick: () => onGoto(page + 1) }, 'Succ. ›'));
}
// Esegue fn al resize finché l'elemento è montato; si auto-rimuove quando esce dal DOM.
export function onResizeWhileMounted(el, fn, ms = 150) {
  let t;
  const handler = () => {
    if (!document.body.contains(el)) { window.removeEventListener('resize', handler); return; }
    clearTimeout(t); t = setTimeout(fn, ms);
  };
  window.addEventListener('resize', handler);
}

// Stampa un PRECONTO (conto non fiscale) — anteprima del conto prima del pagamento.
export function printPreconto({ titolo, sottotitolo, righe, totale }) {
  const rows = (righe || []).map((r) => {
    const imp = r.prezzo * r.quantita - (r.sconto || 0);
    return `<tr><td>${r.descrizione}${r.quantita > 1 ? ' <span style="color:#71767f">×' + r.quantita + '</span>' : ''}</td><td class=n>€ ${euro(imp)}</td></tr>`;
  }).join('');
  printHtml('PRECONTO', (sottotitolo || '') + ' · documento NON fiscale',
    `${titolo ? `<div style="font-size:16px;font-weight:700;margin-bottom:8px">${titolo}</div>` : ''}`
    + `<table>${rows}</table><div class=tot>TOTALE € ${euro(totale || 0)}</div>`
    + `<div style="margin-top:16px;color:#71767f;font-size:12px">Documento privo di valore fiscale — per lo scontrino richiedere l'emissione alla cassa.</div>`);
}

export function toast(msg, type = '') {
  const t = h('div.toast' + (type ? '.' + type : ''), {}, msg);
  document.getElementById('toasts').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, 2600);
}

// Modal generico. `builder(close)` deve ritornare il contenuto del corpo.
export function modal({ title, body, footer, onClose }) {
  const overlay = h('div.overlay');
  const close = () => { overlay.remove(); onClose && onClose(); };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  const m = h('div.modal', {},
    h('div.modal-head', {}, title),
    h('div.modal-body', {}, ...(Array.isArray(body) ? body : [body])),
    footer && h('div.modal-foot', {}, ...footer(close)),
  );
  overlay.appendChild(m);
  document.body.appendChild(overlay);
  return { overlay, close };
}

// Tastierino numerico touch per importi. Chiama onConfirm(valore) alla conferma.
export function keypad({ title, sottotitolo, valore = '', onConfirm, coloreConferma = 'btn-primary', labelConferma = 'Conferma' }) {
  let str = String(valore || '');
  const display = h('div.kp-display', {}, '0,00');
  const render = () => { display.textContent = (str || '0').replace('.', ',') + (str && !str.includes('.') ? '' : ''); };
  const set = (s) => { str = s; render(); };
  const tasto = (t, cls) => h('button.kp-key' + (cls ? '.' + cls : ''), {
    onClick: () => {
      if (t === '⌫') set(str.slice(0, -1));
      else if (t === ',') { if (!str.includes('.')) set((str || '0') + '.'); }
      else if (t === 'C') set('');
      else { if (str.includes('.') && str.split('.')[1].length >= 2) return; set(str + t); }
    },
  }, t);
  render();
  const grid = h('div.kp-grid', {},
    ...['7', '8', '9', '4', '5', '6', '1', '2', '3'].map((n) => tasto(n)),
    tasto(',', 'kp-alt'), tasto('0'), tasto('⌫', 'kp-alt'));
  const m = modal({
    title: title || 'Importo',
    body: [sottotitolo ? h('div.muted', { style: { fontSize: '13px', textAlign: 'center', marginTop: '-6px' } }, sottotitolo) : null, display, grid],
    footer: (close) => [
      h('button.btn', { onClick: close }, 'Annulla'),
      h('button.btn.' + coloreConferma, { style: { minWidth: '130px' }, onClick: () => { const v = Number(str) || 0; if (v <= 0) return; m.close(); onConfirm(v); } }, labelConferma),
    ],
  });
  return m;
}

export function confirmDialog(message, onYes) {
  modal({
    title: 'Conferma',
    body: h('div', {}, message),
    footer: (close) => [
      h('button.btn', { onClick: close }, 'Annulla'),
      h('button.btn.btn-primary', { onClick: () => { close(); onYes(); } }, 'Conferma'),
    ],
  });
}

// icone SVG inline (stroke currentColor)
export const icon = (name) => {
  const paths = {
    dashboard: '<path d="M3 13h8V3H3v10Zm0 8h8v-6H3v6Zm10 0h8V11h-8v10Zm0-18v6h8V3h-8Z"/>',
    cassa: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M3 10h18M7 3h10l1 4H6l1-4Z"/>',
    articoli: '<path d="M20 7 12 3 4 7l8 4 8-4Z"/><path d="M4 7v10l8 4 8-4V7"/><path d="M12 11v10"/>',
    reparti: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    vendite: '<path d="M3 3h2l2.4 12.4a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.6L21 8H6"/><circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>',
    contanti: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>',
    carta: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    box: '<path d="M20 7 12 3 4 7l8 4 8-4Z"/><path d="M4 7v10l8 4 8-4V7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    utenti: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
    key: '<path d="M12.6 11.4a5 5 0 1 0-7.2 7.2 5 5 0 0 0 7.2-7.2Zm0 0L21 3m-4 1 3 3"/>',
    swap: '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
    cashflow: '<path d="M12 2v20"/><path d="m17 7-5-5-5 5"/><path d="m7 17 5 5 5-5"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    contacts: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="10" cy="11" r="2.4"/><path d="M6.5 17a3.5 3.5 0 0 1 7 0"/><path d="M16 9h3M16 13h3"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
    tag: '<path d="M20.6 13.4 12 22l-9-9V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
    ordini: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/>',
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
    credito: '<path d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    report: '<path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7"/><rect x="12" y="6" width="3" height="11"/><rect x="17" y="13" width="3" height="4"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z"/>',
    print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6Z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    warehouse: '<path d="M3 21V8l9-4 9 4v13"/><path d="M3 21h18M7 21v-8h10v8M7 13h10"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="M9.9 4.2A9.6 9.6 0 0 1 12 4c6.5 0 10 7 10 7a13 13 0 0 1-2.3 3M6.6 6.6A13 13 0 0 0 2 11s3.5 7 10 7a9.6 9.6 0 0 0 3.5-.6M3 3l18 18"/>',
    grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
    transfer: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  };
  const svg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`;
  const span = document.createElement('span');
  span.innerHTML = svg;
  return span.firstChild;
};
