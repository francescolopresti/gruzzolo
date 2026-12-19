// Sincronizzazione tramite un repository GitHub PRIVATO (GitHub Contents API).
// Il file salvato è cifrato con la tua passphrase: nemmeno GitHub può leggerlo.
import { state, mergeData, signature, replaceState, onChange } from './store.js';
import { encryptJSON, decryptJSON } from './crypto.js';
import { debounce } from './util.js';

const CFG_KEY = 'gruzzolo:sync';
const API = 'https://api.github.com';

export function getCfg() { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; } }
export function setCfg(c) { localStorage.setItem(CFG_KEY, JSON.stringify(c)); }
export const isConfigured = () => { const c = getCfg(); return !!(c.enabled !== false && c.owner && c.repo && c.token && c.pass); };

export const status = { state: 'off', msg: '', last: +localStorage.getItem('gruzzolo:lastSync') || 0 };
const statusListeners = new Set();
export const onStatus = fn => statusListeners.add(fn);
function setStatus(s, msg = '') {
  status.state = s; status.msg = msg;
  if (s === 'ok') { status.last = Date.now(); localStorage.setItem('gruzzolo:lastSync', String(status.last)); }
  statusListeners.forEach(f => f(status));
}

const hdr = c => ({ Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
const fileUrl = c => `${API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/contents/${(c.path || 'gruzzolo-data.json').split('/').map(encodeURIComponent).join('/')}`;

async function errText(r) {
  let m = '';
  try { m = (await r.json()).message || ''; } catch { /* */ }
  if (r.status === 401) return 'Token non valido o scaduto (401)';
  if (r.status === 403) return `Accesso negato (403): ${m || 'controlla i permessi del token (Contents: Read and write)'}`;
  if (r.status === 404) return 'Repository non trovato o token senza accesso a quel repository (404)';
  return `GitHub ${r.status}: ${m}`;
}

function decodeB64Utf8(s) {
  const bin = atob(s.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, ch => ch.charCodeAt(0)));
}

async function getRemote(c) {
  const ref = c.branch ? `?ref=${encodeURIComponent(c.branch)}` : '';
  const r = await fetch(fileUrl(c) + ref, { headers: hdr(c), cache: 'no-store' });
  if (r.status === 404) {
    // distingue "file non ancora creato" da "repo inaccessibile"
    const rr = await fetch(`${API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`, { headers: hdr(c), cache: 'no-store' });
    if (!rr.ok) throw new Error(await errText(rr));
    return { sha: null, env: null };
  }
  if (!r.ok) throw new Error(await errText(r));
  const j = await r.json();
  let text;
  if (j.content && j.encoding === 'base64') text = decodeB64Utf8(j.content);
  else { // file > 1 MB: scarica il contenuto grezzo
    const r2 = await fetch(fileUrl(c) + ref, { headers: { ...hdr(c), Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' });
    if (!r2.ok) throw new Error(await errText(r2));
    text = await r2.text();
  }
  return { sha: j.sha, env: JSON.parse(text) };
}

async function putRemote(c, env, sha) {
  const body = { message: `Gruzzolo sync · ${c.device || 'dispositivo'} · ${new Date().toISOString()}`, content: btoa(JSON.stringify(env)) };
  if (sha) body.sha = sha;
  if (c.branch) body.branch = c.branch;
  const r = await fetch(fileUrl(c), { method: 'PUT', headers: { ...hdr(c), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) return 'conflict';
  if (!r.ok) throw new Error(await errText(r));
  return 'ok';
}

let running = null, again = false;
export function syncNow() {
  if (running) { again = true; return running; }
  running = doSync().finally(() => {
    running = null;
    if (again) { again = false; scheduleSync(); }
  });
  return running;
}

async function doSync() {
  if (!isConfigured()) { setStatus('off'); return; }
  if (!navigator.onLine) { setStatus('offline', 'Offline: sincronizzo appena torna la rete'); return; }
  const c = getCfg();
  setStatus('syncing');
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { sha, env } = await getRemote(c);
      let remote = null;
      if (env) {
        try { remote = await decryptJSON(env, c.pass); }
        catch { throw new Error('Passphrase errata: non riesco a decifrare i dati sul repository'); }
      }
      const base = JSON.parse(JSON.stringify(state));
      const merged = remote ? mergeData(base, remote) : base;
      const mergedSig = signature(merged);
      if (!remote || mergedSig !== signature(remote)) {
        const newEnv = await encryptJSON(merged, c.pass, env?.salt);
        const res = await putRemote(c, newEnv, sha);
        if (res === 'conflict') continue; // qualcun altro ha scritto nel frattempo: riprova
      }
      // integra eventuali modifiche locali fatte durante la sync
      const finalData = mergeData(state, merged);
      if (signature(finalData) !== signature(state)) replaceState(finalData, 'sync');
      if (signature(state) !== mergedSig) again = true;
      setStatus('ok');
      return;
    }
    throw new Error('Troppi conflitti, riprovo più tardi');
  } catch (e) {
    console.error(e);
    setStatus('error', e.message || String(e));
  }
}

export const scheduleSync = debounce(() => syncNow(), 2500);

export async function testConnection(c) {
  const r = await fetch(`${API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`, { headers: hdr(c), cache: 'no-store' });
  if (!r.ok) throw new Error(await errText(r));
  const j = await r.json();
  const warn = j.private ? '' : ' ⚠️ ATTENZIONE: il repository è PUBBLICO. I dati sono cifrati, ma è meglio usarne uno privato.';
  if (j.permissions && !j.permissions.push) throw new Error('Il token può leggere ma non scrivere: serve Contents “Read and write”');
  return `Connesso a ${j.full_name}${j.private ? ' (privato)' : ''}.${warn}`;
}

export function initSync() {
  onChange(src => { if (src !== 'sync' && isConfigured()) scheduleSync(); });
  window.addEventListener('online', () => syncNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);
  setStatus(isConfigured() ? 'idle' : 'off');
}
