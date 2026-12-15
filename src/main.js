// Authentication and entry points. Every signed-in route uses the same dashboard.
import './style.css';
import { tidewatch } from './tidewatch.js';
import { dashboardRoute } from './routes.js';
import { api, explain } from './api.js';
import { startWorker, openNotifications } from './push.js';

const app = document.getElementById('app');
let dashboard;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

const NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  cross: [['path', { d: 'M4.500 4.500l7 7M11.500 4.500l-7 7', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' }]],
  wave: [['path', { d: 'M1.500 10.500c2 0 2-2 4.300-2s2.300 2 4.400 2 2.200-2 4.300-2M1.500 6c2 0 2-2 4.300-2s2.300 2 4.400 2 2.200-2 4.300-2', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round' }]],
};
function icon(name, cls = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', `icon ${cls}`.trim());
  for (const [tag, attrs] of ICONS[name]) { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); svg.append(el); }
  return svg;
}

function showApp() {
  const route = dashboardRoute(location.hash);
  if (dashboard?.restore(route)) return;
  dashboard?.close();
  dashboard = tidewatch(app, {
    ...route,
    notify: () => openNotifications({ h, icon }),
    signOut,
    expired: () => showLogin(),
  });
}

function showLogin(message = '') {
  dashboard?.close();
  dashboard = null;
  document.querySelector('dialog.dlg')?.close();
  const user = h('input', { type: 'text', name: 'username', id: 'username', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', required: true, autofocus: true });
  const input = h('input', { type: 'password', name: 'password', id: 'password', autocomplete: 'current-password', required: true });
  const note = h('p', { class: 'login-note', role: 'alert' }, message);
  const button = h('button', { class: 'primary', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'login', onsubmit: async (e) => {
    e.preventDefault();
    button.disabled = true; note.textContent = '';
    try { await api.login(user.value, input.value); input.value = ''; showApp(); }
    catch (err) { note.textContent = explain(err); button.disabled = false; input.select(); }
  } },
  h('div', { class: 'brand big' }, icon('wave', 'logo'), 'Abyssol'),
  h('label', { for: 'username' }, 'Username'), user,
  h('label', { for: 'password' }, 'Password'), input, button, note);
  app.replaceChildren(h('div', { class: 'login-wrap' }, form));
  user.focus();
}

async function signOut() {
  try { await api.logout(); }
  catch {
    showLogin('Sign-out could not be confirmed. Reconnect and retry to end this session.');
    const retry = h('button', { type: 'button', class: 'ghost', onclick: signOut }, 'Retry sign-out');
    app.querySelector('.login').append(retry);
    return;
  }
  try { sessionStorage.removeItem('abyssol.nav'); } catch { /* private mode */ }
  showLogin();
}

window.addEventListener('hashchange', () => { if (dashboard) showApp(); });
setInterval(() => { if (document.visibilityState === 'visible') dashboard?.refresh(); }, 600000);

startWorker();
(async () => {
  try { (await api.session()).authenticated ? showApp() : showLogin(); }
  catch (e) { showLogin(explain(e)); }
})();
