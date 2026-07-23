// Stato di autenticazione lato client + registro permessi/nav (dal server).
const KEY = 'zenstore_token';
let _user = null;
let _meta = null; // { permessi, assegnabili, nav, aree, ruoli }

export const auth = {
  get token() { return localStorage.getItem(KEY) || ''; },
  set token(t) { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); },
  get user() { return _user; },
  set user(u) { _user = u; },
  get meta() { return _meta; },
  set meta(m) { _meta = m; },
  clear() { this.token = ''; _user = null; },

  // Ha il permesso? Gli admin hanno sempre tutto.
  can(key) {
    if (!_user) return false;
    if (_user.ruolo === 'admin') return true;
    const p = (_meta?.permessi || []).find((x) => x.key === key);
    if (p && p.adminOnly) return false;
    return Array.isArray(_user.permessi) && _user.permessi.includes(key);
  },
  get aree() { return _user?.aree || []; },
};
