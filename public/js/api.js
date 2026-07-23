// Wrapper fetch verso la REST API, con token di sessione e gestione 401.
import { auth } from './auth.js';

async function req(method, path, body) {
  const opt = { method, headers: {} };
  if (auth.token) opt.headers['Authorization'] = 'Bearer ' + auth.token;
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(`/api${path}`, opt);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/auth/login')) {
    auth.clear();
    location.hash = '';
    location.reload();
    throw new Error('Sessione scaduta');
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Errore ${res.status}`);
    err.data = data; // payload dell'errore (es. prezzi correnti su conflitto listino)
    throw err;
  }
  return data;
}

export const api = {
  auth: {
    login: (username, password) => req('POST', '/auth/login', { username, password }),
    me: () => req('GET', '/auth/me'),
    logout: () => req('POST', '/auth/logout'),
    changePassword: (attuale, nuova) => req('POST', '/auth/password', { attuale, nuova }),
  },
  meta: { permessi: () => req('GET', '/meta/permessi') },
  reparti: {
    list: () => req('GET', '/reparti'),
    create: (b) => req('POST', '/reparti', b),
    update: (id, b) => req('PUT', `/reparti/${id}`, b),
    remove: (id) => req('DELETE', `/reparti/${id}`),
  },
  articoli: {
    list: (params = {}) => {
      const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
      return req('GET', `/articoli${qs ? '?' + qs : ''}`);
    },
    lookup: (code) => req('GET', `/articoli/lookup?code=${encodeURIComponent(code)}`),
    create: (b) => req('POST', '/articoli', b),
    update: (id, b) => req('PUT', `/articoli/${id}`, b),
    remove: (id) => req('DELETE', `/articoli/${id}`),
    importCsv: (csv, reparto_id) => req('POST', '/import/articoli', { csv, reparto_id }),
    carico: (id, quantita, causale, riferimento, magazzino_id) => req('POST', `/articoli/${id}/carico`, { quantita, causale, riferimento, magazzino_id }),
    scorta: (id, sotto_scorta, giacenza, magazzino_id) => req('PUT', `/articoli/${id}/scorta`, { sotto_scorta, giacenza, magazzino_id }),
    movimenti: (id) => req('GET', `/articoli/${id}/movimenti`),
    barcodes: (id) => req('GET', `/articoli/${id}/barcodes`),
    addBarcode: (id, barcode) => req('POST', `/articoli/${id}/barcodes`, { barcode }),
    delBarcode: (id, bc_id) => req('DELETE', `/articoli/${id}/barcodes`, { bc_id }),
  },
  movimentiCassa: {
    list: (date) => req('GET', `/movimenti-cassa${date ? '?date=' + date : ''}`),
    create: (b) => req('POST', '/movimenti-cassa', b),
  },
  movimentiPreset: {
    list: () => req('GET', '/movimenti-preset'),
    create: (b) => req('POST', '/movimenti-preset', b),
    update: (id, b) => req('PUT', `/movimenti-preset/${id}`, b),
    remove: (id) => req('DELETE', `/movimenti-preset/${id}`),
  },
  cassa: {
    riepilogo: (date, operatore) => {
      const qs = new URLSearchParams(Object.entries({ date, operatore }).filter(([, v]) => v)).toString();
      return req('GET', `/cassa/riepilogo${qs ? '?' + qs : ''}`);
    },
  },
  chiusure: {
    create: (b) => req('POST', '/chiusure', b),
    list: (date) => req('GET', `/chiusure${date ? '?date=' + date : ''}`),
    get: (id) => req('GET', `/chiusure/${id}`),
  },
  anagrafiche: {
    list: (tipo, search) => req('GET', `/${tipo}${search ? '?search=' + encodeURIComponent(search) : ''}`),
    create: (tipo, b) => req('POST', `/${tipo}`, b),
    update: (tipo, id, b) => req('PUT', `/${tipo}/${id}`, b),
    remove: (tipo, id) => req('DELETE', `/${tipo}/${id}`),
  },
  vendite: {
    create: (b) => req('POST', '/vendite', b),
    list: (scope, date) => req('GET', `/vendite?scope=${scope}${date ? '&date=' + date : ''}`),
    get: (id) => req('GET', `/vendite/${id}`),
    storna: (id) => req('POST', `/vendite/${id}/storna`),
  },
  utenti: {
    list: () => req('GET', '/utenti'),
    create: (b) => req('POST', '/utenti', b),
    update: (id, b) => req('PUT', `/utenti/${id}`, b),
    remove: (id) => req('DELETE', `/utenti/${id}`),
  },
  stats: { oggi: () => req('GET', '/stats/oggi') },
  cashlogy: {
    config: () => req('GET', '/cashlogy/config'),
    test: (cfg) => req('GET', '/cashlogy/test' + (cfg ? '?' + new URLSearchParams(cfg) : '')),
    paga: (importo) => req('POST', '/cashlogy/paga', { importo }),
    stato: (s) => req('GET', `/cashlogy/stato?s=${encodeURIComponent(s)}`),
    simula: (s, importo) => req('POST', '/cashlogy/simula', { s, importo }),
    conferma: (s) => req('POST', '/cashlogy/conferma', { s }),
    annulla: (s) => req('POST', '/cashlogy/annulla', { s }),
    eroga: (importo) => req('POST', '/cashlogy/eroga', { importo }),
  },
  pos: {
    config: () => req('GET', '/pos/config'),
    test: (cfg) => req('GET', '/pos/test' + (cfg ? '?' + new URLSearchParams(cfg) : '')),
    paga: (importo) => req('POST', '/pos/paga', { importo }),
    stato: (s) => req('GET', `/pos/stato?s=${encodeURIComponent(s)}`),
    simula: (s, esito) => req('POST', '/pos/simula', { s, esito }),
    annulla: (s) => req('POST', '/pos/annulla', { s }),
  },
  fiscale: {
    config: () => req('GET', '/fiscale/config'),
    test: (cfg) => req('GET', '/fiscale/test' + (cfg ? '?' + new URLSearchParams(cfg) : '')),
    emetti: (vendita_id) => req('POST', '/fiscale/emetti', { vendita_id }),
    chiusuraZ: () => req('POST', '/fiscale/chiusura-z'),
  },
  comande: {
    invia: (b) => req('POST', '/comande', b),
    stampanti: () => req('GET', '/comande-stampanti'),
    creaStampante: (b) => req('POST', '/comande-stampanti', b),
    updStampante: (id, b) => req('PUT', `/comande-stampanti/${id}`, b),
    delStampante: (id) => req('DELETE', `/comande-stampanti/${id}`),
  },
  grattaPacchi: {
    list: (stato) => req('GET', `/gratta-pacchi${stato ? '?stato=' + stato : ''}`),
    report: (da, a) => {
      const qs = new URLSearchParams(Object.entries({ da, a }).filter(([, v]) => v)).toString();
      return req('GET', `/gratta-pacchi/report${qs ? '?' + qs : ''}`);
    },
    create: (b) => req('POST', '/gratta-pacchi', b),
    attiva: (id) => req('POST', `/gratta-pacchi/${id}/attiva`),
    resa: (id, biglietti_resi) => req('POST', `/gratta-pacchi/${id}/resa`, { biglietti_resi }),
    update: (id, b) => req('PUT', `/gratta-pacchi/${id}`, b),
    remove: (id) => req('DELETE', `/gratta-pacchi/${id}`),
  },
  impostazioni: {
    get: () => req('GET', '/impostazioni'),
    save: (b) => req('PUT', '/impostazioni', b),
  },
  aggiornamenti: {
    stato: () => req('GET', '/aggiornamenti'),
    controlla: () => req('POST', '/aggiornamenti/controlla'),
    installa: (forza) => req('POST', '/aggiornamenti/installa', { forza: !!forza }),
  },
  backup: {
    list: () => req('GET', '/backup'),
    esegui: () => req('POST', '/backup'),
    scarica: async (file) => {
      const res = await fetch('/api/backup/download/' + encodeURIComponent(file), { headers: auth.token ? { Authorization: 'Bearer ' + auth.token } : {} });
      if (!res.ok) throw new Error('Download del backup fallito');
      return res.blob();
    },
  },
  ordini: {
    list: () => req('GET', '/ordini'),
    get: (id) => req('GET', `/ordini/${id}`),
    proposta: () => req('GET', '/ordini/proposta'),
    create: (b) => req('POST', '/ordini', b),
    ricevi: (id, ricevute) => req('POST', `/ordini/${id}/ricevi`, { ricevute }),
    logistaExport: (id) => req('POST', `/ordini/${id}/logista`),
    logistaConferma: (id, testo) => req('POST', `/ordini/${id}/logista-conferma`, { testo }),
    setStato: (id, stato) => req('PUT', `/ordini/${id}/stato`, { stato }),
    remove: (id) => req('DELETE', `/ordini/${id}`),
  },
  documenti: {
    list: () => req('GET', '/documenti'),
    get: (id) => req('GET', `/documenti/${id}`),
    create: (b) => req('POST', '/documenti', b),
    remove: (id) => req('DELETE', `/documenti/${id}`),
  },
  sospesi: {
    list: () => req('GET', '/sospesi'),
    movimenti: (cliente_id) => req('GET', `/sospesi/cliente?cliente_id=${cliente_id}`),
    incassa: (cliente_id, importo, causale) => req('POST', '/sospesi/incasso', { cliente_id, importo, causale }),
  },
  importazioni: {
    list: () => req('GET', '/importazioni'),
    get: (id) => req('GET', `/importazioni/${id}`),
    crea: (b) => req('POST', '/importazioni', b),
    annulla: (id) => req('POST', `/importazioni/${id}/annulla`),
  },
  magazzini: {
    list: () => req('GET', '/magazzini'),
    giacenze: (magazzino_id, filtri = {}) => {
      const qs = new URLSearchParams({ magazzino_id, ...Object.fromEntries(Object.entries(filtri).filter(([, v]) => v)) }).toString();
      return req('GET', `/magazzini/giacenze?${qs}`);
    },
    create: (nome) => req('POST', '/magazzini', { nome }),
    rename: (id, nome) => req('PUT', `/magazzini/${id}`, { nome }),
    remove: (id) => req('DELETE', `/magazzini/${id}`),
    trasferisci: (da_id, a_id, righe) => req('POST', '/magazzini/trasferimento', { da_id, a_id, righe }),
  },
  cassaLayout: {
    get: (all) => req('GET', `/cassa/layout${all ? '?all=1' : ''}`),
    addSezione: (b) => req('POST', '/cassa/sezioni', b),
    updSezione: (id, b) => req('PUT', `/cassa/sezioni/${id}`, b),
    delSezione: (id) => req('DELETE', `/cassa/sezioni/${id}`),
    ordinaSezioni: (ordine) => req('PUT', '/cassa/sezioni', { ordine }),
    addPulsanti: (sezione_id, articolo_ids) => req('POST', '/cassa/pulsanti', { sezione_id, articolo_ids }),
    updPulsante: (id, b) => req('PUT', `/cassa/pulsanti/${id}`, b),
    delPulsante: (id) => req('DELETE', `/cassa/pulsanti/${id}`),
    ordinaPulsanti: (ordine) => req('PUT', '/cassa/pulsanti', { ordine }),
  },
  listini: {
    list: () => req('GET', '/listini'),
    prezzi: (id, search) => req('GET', `/listini/${id}/prezzi${search ? '?search=' + encodeURIComponent(search) : ''}`),
    mappa: (id) => req('GET', `/listini/${id}/mappa`),
    prezziCorrenti: (listino_id, articolo_ids) => req('POST', '/listini/prezzi-correnti', { listino_id, articolo_ids }),
    create: (nome) => req('POST', '/listini', { nome }),
    rename: (id, nome) => req('PUT', `/listini/${id}`, { nome }),
    remove: (id) => req('DELETE', `/listini/${id}`),
    setPrezzo: (id, articolo_id, prezzo) => req('PUT', `/listini/${id}/prezzo`, { articolo_id, prezzo }),
    aggiornaLogista: (b = {}) => req('POST', '/listini/aggiorna-logista', b),
  },
  conti: {
    list: () => req('GET', '/conti'),
    tavoli: () => req('GET', '/conti/tavoli'),
    get: (id) => req('GET', `/conti/${id}`),
    create: (b) => req('POST', '/conti', b),
    update: (id, b) => req('PUT', `/conti/${id}`, b),
    chiudi: (id, b) => req('POST', `/conti/${id}/chiudi`, b),
    remove: (id) => req('DELETE', `/conti/${id}`),
  },
  report: {
    vendite: (filtri = {}) => {
      const qs = new URLSearchParams(Object.entries(filtri).filter(([, v]) => v != null && v !== '')).toString();
      return req('GET', `/report?${qs}`);
    },
    magazzino: () => req('GET', '/report/magazzino'),
  },
};
