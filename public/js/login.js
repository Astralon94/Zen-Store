import { api } from './api.js';
import { auth } from './auth.js';
import { h, toast } from './ui.js';

// Schermata di accesso. onDone() viene chiamata dopo il login riuscito.
export function renderLogin(root, onDone) {
  const username = h('input.input', { placeholder: 'Username', autofocus: true, autocomplete: 'username' });
  const password = h('input.input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
  const btn = h('button.btn.btn-primary', { style: { width: '100%', padding: '12px' } }, 'Accedi');

  async function submit() {
    if (!username.value.trim()) return toast('Inserisci username', 'err');
    btn.disabled = true; btn.textContent = 'Accesso…';
    try {
      const { token, utente } = await api.auth.login(username.value.trim(), password.value);
      auth.token = token; auth.user = utente;
      onDone();
    } catch (e) {
      toast(e.message, 'err'); btn.disabled = false; btn.textContent = 'Accedi'; password.focus();
    }
  }
  btn.addEventListener('click', submit);
  [username, password].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));

  root.appendChild(h('div.login', {},
    h('div.login-card', {},
      h('div.login-brand', {},
        h('div.brand-mark', { style: { width: '40px', height: '40px', fontSize: '20px' } }, 'Z'),
        h('div', {}, h('div.brand-name', { style: { fontSize: '19px' } }, 'Zen-Store'),
          h('div.brand-sub', {}, 'Gestionale cassa'))),
      h('div.login-form', {},
        h('div.field', {}, h('label', {}, 'Username'), username),
        h('div.field', {}, h('label', {}, 'Password'), password),
        btn),
      h('div.login-hint', {}, 'Demo: ', h('b', {}, 'admin / admin'), ' (amministratore) · ', h('b', {}, 'cassa / cassa'), ' (operatore)'),
    )));
  setTimeout(() => username.focus(), 50);
}
