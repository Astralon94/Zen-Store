import { api } from '../api.js';
import { auth } from '../auth.js';
import { h, clear, toast, modal, confirmDialog, icon } from '../ui.js';

export async function utenti(root, { setActions }) {
  const meta = auth.meta;                 // registro permessi/ruoli dal server
  const assegnabili = meta.assegnabili;   // permessi assegnabili (no adminOnly)
  const grid = h('div.grid.grid-3');

  setActions(h('button.btn.btn-primary', { onClick: () => editor() }, icon('plus'), 'Nuovo utente'));

  root.appendChild(h('div.note-box', { style: { marginBottom: '18px', display: 'flex', gap: '10px', alignItems: 'flex-start' } },
    icon('shield'),
    h('div', {}, 'Gli amministratori hanno automaticamente tutti i permessi. Agli operatori si assegnano permessi ',
      h('b', {}, 'particellari'), ', modificabili solo da un amministratore. Cambiando i permessi, l\'utente dovrà rifare l\'accesso.')));
  root.appendChild(grid);

  async function load() {
    const list = await api.utenti.list();
    clear(grid);
    list.forEach((u) => {
      const isAdmin = u.ruolo === 'admin';
      grid.appendChild(h('div.card.card-pad', {},
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '11px', minWidth: 0 } },
            h('div.avatar', { style: { background: isAdmin ? 'var(--admin-accent)' : 'var(--op-accent)' } }, (u.nome || u.username).slice(0, 1).toUpperCase()),
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontWeight: '650' } }, u.nome || u.username),
              h('div.muted', { style: { fontSize: '12.5px' } }, '@' + u.username))),
          h('span', { class: 'pill-fiscal ' + (isAdmin ? 'pill-admin' : 'pill-op') }, isAdmin ? 'Admin' : 'Operatore')),
        h('div', { style: { margin: '14px 0', minHeight: '46px' } },
          isAdmin
            ? h('div.muted', { style: { fontSize: '12.5px' } }, 'Accesso completo a tutte le funzioni.')
            : (u.permessi.length
                ? h('div.chips', {}, ...u.permessi.map((k) => {
                    const p = meta.permessi.find((x) => x.key === k);
                    return h('span.tag', { style: { fontSize: '11px' } }, p ? p.label : k);
                  }))
                : h('div.muted', { style: { fontSize: '12.5px' } }, 'Nessun permesso assegnato.'))),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          h('span', { class: 'dot', style: { width: '8px', height: '8px', background: u.attivo ? 'var(--success)' : '#cbd5e1' } }),
          h('div', {},
            h('button.btn.btn-sm.btn-ghost', { onClick: () => editor(u) }, 'Modifica'),
            u.id !== auth.user.id ? h('button.btn.btn-sm.btn-danger-ghost', { onClick: () => del(u) }, 'Elimina') : null))));
    });
  }

  function del(u) {
    confirmDialog(`Eliminare l'utente "${u.username}"?`, async () => {
      try { await api.utenti.remove(u.id); toast('Utente eliminato', 'ok'); load(); }
      catch (e) { toast(e.message, 'err'); }
    });
  }

  function editor(u = null) {
    const selezione = new Set(u?.permessi || []);
    const nome = h('input.input', { value: u?.nome || '' });
    const username = h('input.input', { value: u?.username || '', disabled: u ? 'disabled' : null });
    const password = h('input.input', { type: 'password', placeholder: u ? 'Lascia vuoto per non cambiare' : 'Password' });
    const ruolo = h('select.input', {},
      h('option', { value: 'standard', selected: u?.ruolo !== 'admin' ? 'selected' : null }, 'Operatore (permessi particellari)'),
      h('option', { value: 'admin', selected: u?.ruolo === 'admin' ? 'selected' : null }, 'Amministratore (accesso completo)'));

    // Permessi raggruppati per "group".
    const gruppi = {};
    for (const p of assegnabili) (gruppi[p.group] ||= []).push(p);
    const permBox = h('div.perm-box');
    function renderPerms() {
      clear(permBox);
      const isAdmin = ruolo.value === 'admin';
      if (isAdmin) {
        permBox.appendChild(h('div.muted', { style: { fontSize: '13px', padding: '4px 2px' } },
          'L\'amministratore ha tutti i permessi: nessuna selezione necessaria.'));
        return;
      }
      for (const [gname, perms] of Object.entries(gruppi)) {
        permBox.appendChild(h('div.perm-group-label', {}, gname));
        for (const p of perms) {
          const cb = h('input', { type: 'checkbox', checked: selezione.has(p.key) ? 'checked' : null });
          cb.addEventListener('change', () => { cb.checked ? selezione.add(p.key) : selezione.delete(p.key); });
          permBox.appendChild(h('label.perm-row', {}, cb, h('span', {}, p.label),
            h('span.perm-key', {}, p.key)));
        }
      }
    }
    ruolo.addEventListener('change', renderPerms);
    renderPerms();

    const field = (lbl, el) => h('div.field', {}, h('label', {}, lbl), el);
    modal({
      title: u ? `Modifica ${u.username}` : 'Nuovo utente',
      body: [
        h('div.row', {}, field('Nome', nome), field('Username', username)),
        h('div.row', {}, field('Password', password), field('Ruolo', ruolo)),
        h('div.field', {}, h('label', {}, 'Permessi'), permBox),
      ],
      footer: (close) => [
        h('button.btn', { onClick: close }, 'Annulla'),
        h('button.btn.btn-primary', { onClick: async () => {
          const body = {
            nome: nome.value.trim(), username: username.value.trim(),
            ruolo: ruolo.value, permessi: [...selezione],
          };
          if (password.value) body.password = password.value;
          if (!u && !body.password) return toast('Imposta una password', 'err');
          if (!body.username) return toast('Inserisci lo username', 'err');
          try {
            if (u) await api.utenti.update(u.id, body); else await api.utenti.create(body);
            close(); toast('Utente salvato', 'ok'); load();
          } catch (e) { toast(e.message, 'err'); }
        } }, 'Salva'),
      ],
    });
  }

  load();
}
