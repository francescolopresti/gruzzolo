import { load, onChange, state, processSubscriptions } from './store.js';
import { setCurrency, esc } from './util.js';
import { ROUTES, syncLine } from './views.js';
import { initModal, isModalOpen, openSheet } from './ui.js';
import { txForm } from './forms.js';
import { initSync, syncNow, onStatus, status, isConfigured } from './sync.js';
import { destroyAll } from './charts.js';

load();
setCurrency(state.prefs.currency);

const view = document.getElementById('view');
const routeName = () => { const r = location.hash.replace(/^#\/?/, '').split('?')[0]; return ROUTES[r] ? r : 'dashboard'; };

function renderNav() {
  const cur = routeName();
  document.getElementById('sidenav').innerHTML = Object.entries(ROUTES).map(([k, r]) => `<a class="nav-item ${k === cur ? 'active' : ''}" href="#/${k}"><span class="ni">${r.icon}</span>${r.title}</a>`).join('');
  const bn = [['dashboard', '🏠', 'Home'], ['movimenti', '↕️', 'Movimenti'], null, ['analisi', '✨', 'Analisi']];
  document.getElementById('bottomnav').innerHTML = bn.map(x => x ? `<a href="#/${x[0]}" class="${x[0] === cur ? 'active' : ''}"><span class="bi">${x[1]}</span>${x[2]}</a>` : '<span class="spacer"></span>').join('')
    + `<button type="button" id="more" class="${['budget', 'abbonamenti', 'investimenti', 'patrimonio', 'impostazioni'].includes(cur) ? 'active' : ''}"><span class="bi">☰</span>Altro</button>`;
  document.getElementById('more').onclick = () => openSheet(Object.entries(ROUTES).map(([k, r]) => `<a class="nav-item ${k === cur ? 'active' : ''}" href="#/${k}"><span class="ni">${r.icon}</span>${r.title}</a>`).join(''));
  document.getElementById('pageTitle').textContent = cur === 'dashboard' ? 'Gruzzolo' : ROUTES[cur].title;
}

function render() {
  destroyAll();
  renderNav();
  const r = ROUTES[routeName()];
  try { r.render(view); }
  catch (e) { console.error(e); view.innerHTML = `<div class="card"><h3>Qualcosa è andato storto</h3><pre class="small">${esc(e.stack || e.message)}</pre></div>`; }
  document.title = `${r.title} · Gruzzolo`;
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

// ridisegna quando cambiano i dati, senza interrompere chi sta scrivendo
onChange(src => {
  setCurrency(state.prefs.currency);
  const a = document.activeElement;
  if (src === 'sync' && a && view.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
});

// indicatore di sincronizzazione
function paintSync() {
  const label = { off: 'Solo locale', idle: 'In attesa', syncing: 'Sincronizzo…', ok: 'Sincronizzato', error: 'Errore sync', offline: 'Offline' }[status.state] || '';
  for (const id of ['syncPillTop', 'syncPillSide']) {
    const el = document.getElementById(id);
    el.className = `sync-pill ${status.state}`;
    el.innerHTML = `<span class="dot"></span>${label}`;
    el.title = status.msg || label;
  }
  const line = document.getElementById('sStatus');
  if (line) line.innerHTML = syncLine();
}
onStatus(paintSync);
for (const id of ['syncPillTop', 'syncPillSide']) document.getElementById(id).onclick = () => { if (isConfigured()) syncNow(); else location.hash = '#/impostazioni'; };

document.getElementById('fab').onclick = () => txForm();
// scorciatoia da tastiera: "n" per un nuovo movimento
document.addEventListener('keydown', e => {
  if (e.key === 'n' && !isModalOpen() && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); txForm(); }
});

// il tema scuro/chiaro di sistema cambia → ridisegna i grafici
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', render);

initModal();
initSync();
paintSync();
render();

// prima sincronizzazione, poi registrazione automatica degli abbonamenti
(async () => {
  if (isConfigured()) await syncNow();
  processSubscriptions();
})();

// scorciatoia da icona app (manifest shortcuts): ?add=1
if (new URLSearchParams(location.search).get('add')) setTimeout(() => txForm(), 300);

// service worker per l'uso offline (non serve dentro l'APK Capacitor)
if ('serviceWorker' in navigator && !window.Capacitor && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW', e));
}
