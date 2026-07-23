import { api } from '../api.js';
import { h, toast, icon, clear, confirmDialog } from '../ui.js';

// Impostazioni azienda + configurazione CashLogy.
export async function impostazioni(root) {
  const d = await api.impostazioni.get();
  const f = {};
  const campo = (k, def = '') => (f[k] = h('input.input', { value: d[k] ?? def }));
  const field = (lbl, el) => h('div.field', {}, h('label', {}, lbl), el);

  // CashLogy
  const clAttivo = h('input', { type: 'checkbox', checked: d.cashlogy_attivo ? 'checked' : null });
  const clModo = h('select.input', {}, ...[['simulatore', 'Simulatore (senza hardware)'], ['connector', 'Connector reale (TCP)']].map(([v, l]) => h('option', { value: v, selected: (d.cashlogy_modo || 'simulatore') === v ? 'selected' : null }, l)));
  const clHost = h('input.input', { value: d.cashlogy_host || '127.0.0.1' });
  const clPort = h('input.input', { type: 'number', value: d.cashlogy_port || 8092 });
  const clPath = h('input.input', { value: d.cashlogy_connector_path || 'C:\\cashlogy\\cashlogyConnector\\cashlogyConnector.exe' });
  const clAuto = h('input', { type: 'checkbox', checked: (d.cashlogy_autostart === undefined || d.cashlogy_autostart) ? 'checked' : null });
  const testEsito = h('span.muted', { style: { fontSize: '12.5px', marginLeft: '10px' } });

  // Cassa / Tavoli
  const numTavoli = h('input.input', { type: 'number', min: '1', max: '200', value: d.num_tavoli || 20 });

  // Backup automatico
  const bkAttivo = h('input', { type: 'checkbox', checked: (d.backup_attivo === undefined || d.backup_attivo) ? 'checked' : null });
  const bkOgni = h('input.input', { type: 'number', min: '5', value: d.backup_ogni_min || 60 });
  const bkTieni = h('input.input', { type: 'number', min: '1', value: d.backup_tieni || 30 });
  const bkEsito = h('span.muted', { style: { fontSize: '12.5px', marginLeft: '10px' } });
  const bkLista = h('div', { style: { marginTop: '10px' } });
  async function caricaBackup() {
    clear(bkLista);
    const l = await api.backup.list().catch(() => []);
    if (!l.length) { bkLista.appendChild(h('div.muted', { style: { fontSize: '12.5px' } }, 'Nessun backup ancora.')); return; }
    l.slice(0, 8).forEach((b) => bkLista.appendChild(h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--border)' } },
      h('span', { style: { fontSize: '13px' } }, b.file, h('span.muted', { style: { marginLeft: '8px' } }, (b.size / 1024 / 1024).toFixed(1) + ' MB')),
      h('button.btn.btn-sm.btn-ghost', { onClick: async () => {
        try { const blob = await api.backup.scarica(b.file); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = b.file; a.click(); URL.revokeObjectURL(url); }
        catch (e) { toast(e.message, 'err'); }
      } }, 'Scarica'))));
  }

  // Aggiornamento software
  const aggUrl = h('input.input', { value: d.aggiornamento_url ?? '', placeholder: 'https://…/manifest.json' });
  const aggAuto = h('input', { type: 'checkbox', checked: d.aggiornamento_auto ? 'checked' : null });
  const aggInfo = h('div', { style: { marginTop: '10px' } });
  const aggEsito = h('span.muted', { style: { fontSize: '12.5px', marginLeft: '10px' } });
  function renderAgg(s) {
    clear(aggInfo);
    aggInfo.appendChild(h('div', { style: { fontSize: '13px' } }, 'Versione installata: ', h('b', {}, s.corrente || '—'),
      s.controllato_il ? h('span.muted', { style: { marginLeft: '8px' } }, '· ultimo controllo ' + new Date(s.controllato_il).toLocaleString('it-IT')) : null));
    if (s.disponibile) {
      aggInfo.appendChild(h('div', { class: 'note-box', style: { marginTop: '8px', borderColor: 'var(--success)' } },
        h('b', {}, `Disponibile la versione ${s.ultima}`), s.pubblicato ? h('span.muted', { style: { marginLeft: '8px' } }, s.pubblicato) : null,
        s.note ? h('div', { style: { fontSize: '12.5px', marginTop: '4px' } }, s.note) : null,
        h('div', { style: { marginTop: '8px' } }, h('button.btn.btn-primary.btn-sm', { onClick: () => installa() }, icon('box'), 'Installa e riavvia'))));
    } else if (s.ultima) {
      aggInfo.appendChild(h('div.muted', { style: { fontSize: '12.5px', marginTop: '6px' } }, 'Il software è aggiornato all\'ultima versione.'));
    }
  }
  async function caricaAggiornamenti() {
    try { renderAgg(await api.aggiornamenti.stato()); } catch { /* ignora */ }
  }
  async function controlla() {
    aggEsito.textContent = 'Controllo in corso…'; aggEsito.style.color = 'var(--text-muted)';
    try { const s = await api.aggiornamenti.controlla(); renderAgg(s); aggEsito.textContent = s.disponibile ? '' : '✓ Nessun aggiornamento'; aggEsito.style.color = 'var(--success)'; }
    catch (e) { aggEsito.textContent = '✗ ' + e.message; aggEsito.style.color = 'var(--danger)'; }
  }
  async function installa(forza = false) {
    aggEsito.textContent = 'Scarico e installo…'; aggEsito.style.color = 'var(--text-muted)';
    try {
      const r = await api.aggiornamenti.installa(forza);
      aggEsito.textContent = `✓ Installata ${r.version} (${r.sovrascritti + r.nuovi} file). Riavvio in corso…`; aggEsito.style.color = 'var(--success)';
      // il server si riavvia: attende e ricarica la pagina
      setTimeout(() => { location.reload(); }, 4000);
    } catch (e) {
      // Cassa attiva: il server sospende l'installazione e chiede conferma esplicita.
      const att = e.data && e.data.attivita;
      if (att) {
        aggEsito.textContent = '';
        const dett = [];
        if (att.conti_aperti > 0) dett.push(att.conti_aperti === 1 ? '1 conto/tavolo aperto' : att.conti_aperti + ' conti/tavoli aperti');
        if (att.ultima_vendita_minuti != null && att.ultima_vendita_minuti < 10) dett.push('ultima vendita ' + (att.ultima_vendita_minuti < 1 ? 'meno di un minuto fa' : att.ultima_vendita_minuti + ' min fa'));
        confirmDialog('La cassa risulta ATTIVA (' + dett.join(' · ') + '). L\'installazione riavvia il programma: tutte le postazioni dovranno rifare il login e le operazioni in corso andranno perse. Installare comunque?',
          () => installa(true));
        return;
      }
      aggEsito.textContent = '✗ ' + e.message; aggEsito.style.color = 'var(--danger)';
    }
  }

  // Stampanti comande (stazioni cucina/bar)
  const stazioniEl = h('div', { style: { marginTop: '10px' } });
  async function caricaStazioni() {
    clear(stazioniEl);
    const l = await api.comande.stampanti().catch(() => []);
    l.forEach((s) => {
      const nome = h('input.input', { value: s.nome, style: { maxWidth: '150px' } });
      const host = h('input.input', { value: s.host || '', placeholder: 'IP (vuoto = simulatore)', style: { maxWidth: '160px' } });
      const port = h('input.input', { type: 'number', value: s.port || 9100, style: { maxWidth: '90px' } });
      stazioniEl.appendChild(h('div.row', { style: { alignItems: 'flex-end', marginBottom: '8px' } },
        field('Nome', nome), field('IP stampante', host), field('Porta', port),
        h('div.field', { style: { flex: '0 0 auto' } }, h('label', { style: { opacity: '0' } }, '.'),
          h('div', { style: { display: 'flex', gap: '6px' } },
            h('button.btn.btn-sm', { onClick: async () => { try { await api.comande.updStampante(s.id, { nome: nome.value.trim(), host: host.value.trim(), port: port.value }); toast('Salvata', 'ok'); } catch (e) { toast(e.message, 'err'); } } }, 'Salva'),
            h('button.btn.btn-sm.btn-danger-ghost', { onClick: async () => { try { await api.comande.delStampante(s.id); caricaStazioni(); } catch (e) { toast(e.message, 'err'); } } }, 'Elimina')))));
    });
    stazioniEl.appendChild(h('button.btn.btn-sm', { style: { marginTop: '4px' }, onClick: async () => { try { await api.comande.creaStampante({ nome: 'Nuova stazione', port: 9100 }); caricaStazioni(); } catch (e) { toast(e.message, 'err'); } } }, icon('plus'), 'Aggiungi stazione'));
  }

  // POS carta (Ingenico — scambio file C:\pos, oppure MobilePosAdapter TCP)
  const posAttivo = h('input', { type: 'checkbox', checked: d.pos_attivo ? 'checked' : null });
  const posModo = h('select.input', {}, ...[['simulatore', 'Simulatore (senza hardware)'], ['filedrop', 'Scambio file C:\\pos (Ingenico)'], ['adapter', 'MobilePosAdapter (TCP)']].map(([v, l]) => h('option', { value: v, selected: (d.pos_modo || 'simulatore') === v ? 'selected' : null }, l)));
  const posHost = h('input.input', { value: d.pos_host || '127.0.0.1' });
  const posPort = h('input.input', { type: 'number', value: d.pos_port || 10000 });
  const posTermIp = h('input.input', { value: d.pos_terminal_ip || '192.168.1.94' });
  const posTermPort = h('input.input', { type: 'number', value: d.pos_terminal_port || 8080 });
  const posTimeout = h('input.input', { type: 'number', value: d.pos_timeout || 15 });
  const posPath = h('input.input', { value: d.pos_path || 'C:\\pos' });
  const posFileIn = h('input.input', { value: d.pos_file_in || 'in' });
  const posFileOut = h('input.input', { value: d.pos_file_out || 'out' });
  const posTest = h('span.muted', { style: { fontSize: '12.5px', marginLeft: '10px' } });

  // Cassa fiscale / RT (Ditron SH101EJ)
  const rtAttivo = h('input', { type: 'checkbox', checked: d.rt_attivo ? 'checked' : null });
  const rtModo = h('select.input', {}, ...[['simulatore', 'Simulatore (anteprima documento)'], ['ditron', 'Ditron ECR (VEND/CHIUS)'], ['rch', 'RCH / VNE (XML)']].map(([v, l]) => h('option', { value: v, selected: (d.rt_modo || 'simulatore') === v ? 'selected' : null }, l)));
  const rtHost = h('input.input', { value: d.rt_host || '192.168.1.4' });
  const rtPort = h('input.input', { type: 'number', value: d.rt_port || 9100 });
  const rtMatricola = h('input.input', { value: d.rt_matricola || '' });
  const rtTest = h('span.muted', { style: { fontSize: '12.5px', marginLeft: '10px' } });

  root.appendChild(h('div.card.card-pad', { style: { maxWidth: '680px' } },
    h('div.note-box', { style: { marginBottom: '18px' } }, 'Questi dati compaiono nell\'intestazione di fatture e ricevute. Il "logo" è un\'iniziale/emoji mostrata nell\'app.'),
    field('Ragione sociale', campo('ragione_sociale')),
    h('div.row', {}, field('Partita IVA', campo('piva')), field('Codice fiscale', campo('cf'))),
    field('Indirizzo', campo('indirizzo')),
    h('div.row', {}, field('CAP', campo('cap')), field('Comune', campo('comune')), field('Prov.', campo('prov'))),
    h('div.row', {}, field('Telefono', campo('telefono')), field('Email', campo('email'))),
    field('Logo (iniziale o emoji)', campo('logo', 'Z')),

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Cassa / Tavoli')),
    h('div.note-box', {}, 'Numero di tavoli mostrati come tasti rapidi in cassa. I prezzi al tavolo si impostano nel listino ', h('b', {}, 'Tavoli'), ' (sezione Listini) e vengono applicati automaticamente ai conti assegnati a un tavolo.'),
    h('div.row', {}, field('Numero tavoli', numTavoli)),

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Backup automatico')),
    h('div.note-box', {}, 'Copie periodiche del database in ', h('b', {}, 'data/backups/'), '. Utile in caso di guasto: per ripristinare, sostituisci ', h('b', {}, 'data/zenstore.db'), ' con un file di backup.'),
    h('label.perm-row', { style: { padding: '6px 0' } }, bkAttivo, h('span', {}, 'Backup automatico attivo')),
    h('div.row', {}, field('Ogni (minuti)', bkOgni), field('Conserva ultimi', bkTieni)),
    h('div', {}, h('button.btn', { onClick: async () => {
      bkEsito.textContent = 'Backup in corso…'; bkEsito.style.color = 'var(--text-muted)';
      try { const r = await api.backup.esegui(); bkEsito.textContent = '✓ Creato ' + r.file + ' (' + (r.size / 1024 / 1024).toFixed(1) + ' MB)'; bkEsito.style.color = 'var(--success)'; caricaBackup(); }
      catch (e) { bkEsito.textContent = '✗ ' + e.message; bkEsito.style.color = 'var(--danger)'; }
    } }, icon('box'), 'Backup ora'), bkEsito),
    bkLista,

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Aggiornamento software')),
    h('div.note-box', {}, 'Controlla e installa i nuovi aggiornamenti da un ', h('b', {}, 'URL manifest'), ' fornito dal distributore. L\'installazione fa automaticamente un backup del database e dei file sostituiti (in ', h('b', {}, 'data/updates-backup/'), ') e riavvia il programma. La cartella ', h('b', {}, 'data/'), ' non viene mai toccata.'),
    field('URL manifest aggiornamenti (facoltativo)', aggUrl),
    h('label.perm-row', { style: { padding: '6px 0' } }, aggAuto, h('span', {}, 'Controlla automaticamente all\'avvio e ogni 12 ore')),
    h('div', {}, h('button.btn', { onClick: controlla }, icon('box'), 'Controlla ora'), aggEsito),
    aggInfo,

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Stampanti comande (cucina/bar)')),
    h('div.note-box', {}, 'Stazioni di stampa per le comande. Assegna ogni reparto a una stazione (in ', h('b', {}, 'Reparti'), '). Lascia l\'IP vuoto per la modalità simulatore. Stampanti ESC/POS di rete (es. Epson TM-T70) su porta 9100.'),
    stazioniEl,

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Cassa automatica CashLogy')),
    h('div.note-box', {}, 'Collegamento alla cassa automatica. In modalità ', h('b', {}, 'Simulatore'), ' l\'incasso è simulato (per prove). In modalità ', h('b', {}, 'Connector'),
      ' l\'app dialoga via TCP col Connector CashLogy sul PC collegato alla macchina (host:porta).'),
    h('label.perm-row', { style: { padding: '6px 0' } }, clAttivo, h('span', {}, 'Attiva CashLogy per i pagamenti in contanti')),
    h('div.row', {}, field('Modalità', clModo), field('Host / IP Connector', clHost), field('Porta', clPort)),
    field('Percorso Connector (avvio automatico su Windows)', clPath),
    h('label.perm-row', { style: { padding: '6px 0' } }, clAuto, h('span', {}, 'Avvia automaticamente il Connector (accende la macchina)')),
    h('div.note-box', { style: { fontSize: '12px' } }, 'Valori tipici: Connector ', h('b', {}, 'cashlogyConnector.exe'), ' in ', h('b', {}, 'C:\\cashlogy\\cashlogyConnector\\'), ', TCP ', h('b', {}, '127.0.0.1:8092'), '.'),
    h('div', {}, h('button.btn', { onClick: async () => {
      testEsito.textContent = 'Provo la connessione…'; testEsito.style.color = 'var(--text-muted)';
      try { const r = await api.cashlogy.test({ modo: clModo.value, host: clHost.value.trim(), port: clPort.value, connector_path: clPath.value.trim(), autostart: clAuto.checked ? 1 : 0 }); testEsito.textContent = r.ok ? '✓ Connessione OK (' + r.modo + ')' : '✗ ' + r.error; testEsito.style.color = r.ok ? 'var(--success)' : 'var(--danger)'; }
      catch (e) { testEsito.textContent = '✗ ' + e.message; testEsito.style.color = 'var(--danger)'; }
    } }, icon('cassa'), 'Prova connessione'), testEsito),

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'POS — pagamento con carta')),
    h('div.note-box', {}, 'Terminale ', h('b', {}, 'Ingenico'), '. In ', h('b', {}, 'Simulatore'), ' l\'esito è simulato. In ', h('b', {}, 'Scambio file'),
      ' l\'app scrive ', h('b', {}, 'in.xml'), ' nella cartella condivisa e attende ', h('b', {}, 'out.xml'), '. In ', h('b', {}, 'MobilePosAdapter'), ' dialoga via TCP col CommandServer.'),
    h('label.perm-row', { style: { padding: '6px 0' } }, posAttivo, h('span', {}, 'Attiva POS per i pagamenti con carta')),
    h('div.row', {}, field('Modalità', posModo), field('Timeout (s)', posTimeout)),
    h('div.row', {}, field('Cartella scambio (file-drop)', posPath), field('File richiesta', posFileIn), field('File esito', posFileOut)),
    h('div.row', {}, field('Host adapter (TCP)', posHost), field('Porta adapter', posPort), field('IP terminale', posTermIp)),
    h('div.note-box', { style: { fontSize: '12px' } }, 'Valori reali server: scambio file ', h('b', {}, 'C:\\pos'), ' (in.xml/out.xml), terminale Ingenico ', h('b', {}, '192.168.1.94:8080'), '.'),
    h('div', {}, h('button.btn', { onClick: async () => {
      posTest.textContent = 'Provo la connessione…'; posTest.style.color = 'var(--text-muted)';
      try { const r = await api.pos.test({ modo: posModo.value, host: posHost.value.trim(), port: posPort.value, path: posPath.value.trim() }); posTest.textContent = r.ok ? '✓ OK (' + r.modo + (r.ready ? ', adapter pronto' : '') + ')' : '✗ ' + r.error; posTest.style.color = r.ok ? 'var(--success)' : 'var(--danger)'; }
      catch (e) { posTest.textContent = '✗ ' + e.message; posTest.style.color = 'var(--danger)'; }
    } }, icon('carta'), 'Prova connessione'), posTest),

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Cassa fiscale / RT')),
    h('div.note-box', {}, 'Registratore Telematico ', h('b', {}, 'Ditron'), ' per il documento commerciale, emesso ad ogni vendita. In ', h('b', {}, 'Simulatore'), ' anteprima stampabile (non fiscale). In ',
      h('b', {}, 'Ditron ECR'), ' invia i comandi ', h('b', {}, 'VEND'), ' / ', h('b', {}, 'CHIUS'), ' all\'RT.'),
    h('label.perm-row', { style: { padding: '6px 0' } }, rtAttivo, h('span', {}, 'Emetti documento commerciale ad ogni vendita')),
    h('div.row', {}, field('Modalità', rtModo), field('Host / IP RT', rtHost), field('Porta', rtPort)),
    field('Matricola registratore fiscale', rtMatricola),
    h('div.note-box', { style: { fontSize: '12px' } }, 'Valori reali server: ', h('b', {}, 'Ditron SH101EJ'), ', Ethernet ', h('b', {}, '192.168.1.4:9100'), '. Reparti Ditron: 0=non riscossa (valori/lotto/gratta), 1=10% (bar), 2=tabacchi (monofase), 3=22%.'),
    h('div', {}, h('button.btn', { onClick: async () => {
      rtTest.textContent = 'Provo la connessione…'; rtTest.style.color = 'var(--text-muted)';
      try { const r = await api.fiscale.test({ modo: rtModo.value, host: rtHost.value.trim(), port: rtPort.value }); rtTest.textContent = r.ok ? '✓ Connessione OK (' + r.modo + ')' : '✗ ' + r.error; rtTest.style.color = r.ok ? 'var(--success)' : 'var(--danger)'; }
      catch (e) { rtTest.textContent = '✗ ' + e.message; rtTest.style.color = 'var(--danger)'; }
    } }, icon('doc'), 'Prova connessione'), rtTest),

    h('div.section-head', { style: { margin: '22px 0 4px' } }, h('h2', {}, 'Aggiornamento listino Logista')),
    h('div.note-box', {}, 'URL da cui scaricare automaticamente il listino prezzi (formato codice;descrizione;prezzo). Poi usa "Aggiorna da Logista" nella sezione Listini.'),
    field('URL listino (facoltativo)', campo('listino_url')),

    h('div', { style: { marginTop: '18px' } },
      h('button.btn.btn-primary', { onClick: async () => {
        const body = {}; for (const k of Object.keys(f)) body[k] = f[k].value.trim();
        body.cashlogy_attivo = clAttivo.checked ? 1 : 0;
        body.cashlogy_modo = clModo.value; body.cashlogy_host = clHost.value.trim(); body.cashlogy_port = Number(clPort.value) || 8092;
        body.cashlogy_connector_path = clPath.value.trim(); body.cashlogy_autostart = clAuto.checked ? 1 : 0;
        body.pos_attivo = posAttivo.checked ? 1 : 0; body.pos_modo = posModo.value;
        body.pos_host = posHost.value.trim(); body.pos_port = Number(posPort.value) || 10000;
        body.pos_terminal_ip = posTermIp.value.trim(); body.pos_terminal_port = Number(posTermPort.value) || 8080; body.pos_timeout = Number(posTimeout.value) || 15;
        body.pos_path = posPath.value.trim(); body.pos_file_in = posFileIn.value.trim() || 'in'; body.pos_file_out = posFileOut.value.trim() || 'out';
        body.rt_attivo = rtAttivo.checked ? 1 : 0; body.rt_modo = rtModo.value;
        body.rt_host = rtHost.value.trim(); body.rt_port = Number(rtPort.value) || 9100; body.rt_matricola = rtMatricola.value.trim();
        body.num_tavoli = Math.max(1, Number(numTavoli.value) || 20);
        body.backup_attivo = bkAttivo.checked ? 1 : 0; body.backup_ogni_min = Math.max(5, Number(bkOgni.value) || 60); body.backup_tieni = Math.max(1, Number(bkTieni.value) || 30);
        body.aggiornamento_url = aggUrl.value.trim(); body.aggiornamento_auto = aggAuto.checked ? 1 : 0;
        try { await api.impostazioni.save(body); toast('Impostazioni salvate', 'ok'); }
        catch (e) { toast(e.message, 'err'); }
      } }, 'Salva impostazioni'))));

  caricaBackup();
  caricaStazioni();
  caricaAggiornamenti();
}
