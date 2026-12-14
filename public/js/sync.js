/* =====================================================================
   AGENDAX — sincronización con el servidor
   ---------------------------------------------------------------------
   La app sigue guardando todo en el dispositivo (funciona sin internet).
   Si entraste con tu usuario, además:
     - cada vez que algo cambia, sube los cambios al servidor;
     - cada 20 segundos (y al volver a la app) trae lo que cambió en
       tus otros dispositivos.
   Cada grupo, proyecto y tarea se sube por separado, así que si cambias
   cosas distintas en el PC y en el celular, no se pierde ninguna.
   ===================================================================== */

const SYNC_KEY = 'agendax-sync';     // { user, rev, snap: { "task:id": "json" } }
const SYNC_EVERY_MS = 20_000;
const SYNC_DELAY_MS = 1_200;         // espera tras un cambio (junta varios cambios seguidos)

let syncState = loadSyncState();
let syncTimer = null;
let syncRunning = false;
let syncAgain = false;
let syncStatus = 'off';              // off | ok | working | offline | error
let syncAvailable = false;           // hay servidor (en GitHub Pages no lo hay)
let lastSyncAt = null;

function loadSyncState() {
  try {
    const s = JSON.parse(localStorage.getItem(SYNC_KEY));
    if (s && typeof s.user === 'string' && s.snap && typeof s.snap === 'object') return s;
  } catch { /* nada guardado */ }
  return null;
}
function saveSyncState() {
  if (syncState) localStorage.setItem(SYNC_KEY, JSON.stringify(syncState));
  else localStorage.removeItem(SYNC_KEY);
}

// Convierte los datos de la app en piezas sueltas: "task:abc" → { kind, id, data }
function toItems(d) {
  const items = new Map();
  d.groups.forEach((g, pos) => items.set('group:' + g.id, { kind: 'group', id: g.id, data: { ...g, pos } }));
  d.projects.forEach((p, pos) => items.set('project:' + p.id, { kind: 'project', id: p.id, data: { ...p, pos } }));
  d.tasks.forEach((t) => items.set('task:' + t.id, { kind: 'task', id: t.id, data: t }));
  return items;
}

// Y al revés: arma los datos de la app desde las piezas
function fromItems(items) {
  const groups = [], projects = [], tasks = [];
  for (const it of items.values()) {
    if (it.kind === 'group') groups.push(it.data);
    else if (it.kind === 'project') projects.push(it.data);
    else if (it.kind === 'task') tasks.push(it.data);
  }
  const byPos = (a, b) => (a.pos ?? 0) - (b.pos ?? 0) || String(a.name).localeCompare(String(b.name));
  return sanitizeData({ groups: groups.sort(byPos), projects: projects.sort(byPos), tasks })
    || { groups: [], projects: [], tasks: [] };
}

async function api(path, body) {
  const res = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let json = {};
  try { json = await res.json(); } catch { /* respuesta vacía */ }
  if (!res.ok) {
    const err = new Error(json.error || 'Error del servidor');
    err.status = res.status;
    throw err;
  }
  return json;
}

// Llamada por saveData(): sincroniza un momento después
function syncSoon() {
  if (!syncState) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, SYNC_DELAY_MS);
}

async function syncNow() {
  if (!syncState) return;
  if (syncRunning) { syncAgain = true; return; }
  syncRunning = true;
  setSyncStatus('working');
  try {
    const before = toItems(data);
    const beforeJson = new Map([...before].map(([k, v]) => [k, JSON.stringify(v.data)]));
    const changes = [];
    for (const [key, it] of before) {
      if (syncState.snap[key] !== beforeJson.get(key)) changes.push({ kind: it.kind, id: it.id, data: it.data });
    }
    for (const key of Object.keys(syncState.snap)) {
      if (!before.has(key)) {
        const [kind, ...rest] = key.split(':');
        changes.push({ kind, id: rest.join(':'), deleted: true });
      }
    }

    const res = await api('sync', { since: syncState.rev, changes });

    // Lo que se subió ya está en el servidor
    for (const c of changes) {
      const key = c.kind + ':' + c.id;
      if (c.deleted) delete syncState.snap[key];
      else syncState.snap[key] = beforeJson.get(key);
    }

    // Lo que llegó de otros dispositivos. Si mientras tanto cambiaste esa misma
    // pieza aquí, se queda tu versión (se sube en la siguiente vuelta).
    const now = toItems(data);
    let changedHere = false;
    for (const r of res.items) {
      const key = r.kind + ':' + r.id;
      const editedMeanwhile = JSON.stringify(now.get(key)?.data) !== beforeJson.get(key);
      if (r.deleted) {
        delete syncState.snap[key];
        if (!editedMeanwhile && now.has(key)) { now.delete(key); changedHere = true; }
      } else {
        const json = JSON.stringify(r.data);
        syncState.snap[key] = json;
        if (!editedMeanwhile && JSON.stringify(now.get(key)?.data) !== json) {
          now.set(key, { kind: r.kind, id: r.id, data: r.data });
          changedHere = true;
        }
      }
    }
    syncState.rev = res.rev;
    saveSyncState();

    if (changedHere) {
      data = fromItems(now);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      render();
    }
    lastSyncAt = Date.now();
    setSyncStatus('ok');
  } catch (err) {
    if (err.status === 401) {
      // La sesión venció: los datos siguen en el dispositivo, solo hay que volver a entrar
      syncState = null;
      saveSyncState();
      setSyncStatus('off');
      showInfo('Tu sesión terminó. Toca "☁️ Entrar" en el menú para seguir sincronizando.');
    } else {
      setSyncStatus(navigator.onLine === false || err instanceof TypeError ? 'offline' : 'error');
    }
  } finally {
    syncRunning = false;
    if (syncAgain) { syncAgain = false; syncSoon(); }
  }
}

/* ---------- Entrar por primera vez en este dispositivo ---------- */

async function startSyncAfterLogin(username) {
  // Primero, ver qué hay en la nube
  const res = await api('sync', { since: 0, changes: [] });
  const cloud = new Map(res.items.filter((r) => !r.deleted)
    .map((r) => [r.kind + ':' + r.id, { kind: r.kind, id: r.id, data: r.data }]));

  const localHasData = data.tasks.length > 0 || data.projects.length > 0;
  let mode = 'upload';                       // nube vacía: se suben las tareas de aquí
  if (cloud.size && localHasData) mode = await askFirstSyncMode(cloud, res);
  else if (cloud.size) mode = 'cloud';

  if (mode === null) {                       // canceló: sale sin sincronizar
    await api('logout', {}).catch(() => {});
    return false;
  }

  const snap = Object.fromEntries([...cloud].map(([k, v]) => [k, JSON.stringify(v.data)]));
  if (mode === 'cloud') {
    data = fromItems(cloud);
  } else if (mode === 'merge') {
    const local = data;
    data = fromItems(cloud);
    mergeData(local);                        // suma lo de aquí sin repetir
  }
  syncState = { user: username, rev: res.rev, snap };
  saveSyncState();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  render();
  await syncNow();                           // sube lo que falte
  return true;
}

function askFirstSyncMode(cloud) {
  const count = (kind) => [...cloud.values()].filter((v) => v.kind === kind).length;
  const pendingCloud = [...cloud.values()].filter((v) => v.kind === 'task' && !v.data.done).length;
  $('#first-sync-summary').textContent =
    `En tu cuenta hay ${pendingCloud} tareas pendientes en ${count('project')} proyectos. ` +
    `En este dispositivo hay ${pending().length} tareas pendientes.`;
  const dlg = $('#first-sync-dialog');
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue || null), { once: true });
  });
}

/* ---------- Pantalla de entrar / crear cuenta ---------- */

let registroMode = 'cerrado';

async function openLoginDialog(createAccount = false) {
  const dlg = $('#login-dialog');
  const form = $('#login-form');
  form.reset();
  $('#login-error').textContent = '';
  try { registroMode = (await api('me')).registro; } catch { /* sin conexión */ }
  const canCreate = registroMode !== 'cerrado';
  const creating = createAccount && canCreate;
  form.dataset.mode = creating ? 'registro' : 'login';
  $('#login-title').textContent = creating ? 'Crear tu cuenta' : 'Entrar a AgendaX';
  $('#login-submit').textContent = creating ? 'Crear cuenta' : 'Entrar';
  $('#login-codigo-row').hidden = !(creating && registroMode === 'con-codigo');
  $('#login-switch').hidden = !canCreate;
  $('#login-switch').textContent = creating ? '¿Ya tienes cuenta? Entrar' : '¿No tienes cuenta? Crear una';
  form.elements.password.autocomplete = creating ? 'new-password' : 'current-password';
  $('#login-hint').textContent = creating
    ? 'Usuario: de 3 a 40 letras o números, sin espacios. Contraseña: mínimo 8 caracteres.'
    : 'Con tu usuario, tus tareas se sincronizan entre el PC y el celular.';
  dlg.showModal();
  form.elements.username.focus();
}

$('#login-switch').addEventListener('click', () => {
  openLoginDialog($('#login-form').dataset.mode !== 'registro');
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const creating = form.dataset.mode === 'registro';
  const body = {
    username: form.elements.username.value.trim(),
    password: form.elements.password.value,
  };
  if (creating) body.codigo = form.elements.codigo.value.trim();
  const btn = $('#login-submit');
  btn.disabled = true;
  $('#login-error').textContent = '';
  try {
    const res = await api(creating ? 'registro' : 'login', body);
    $('#login-dialog').close();
    const ok = await startSyncAfterLogin(res.user.username);
    if (ok) {
      closeSidebar();
      showInfo(`✅ Entraste como ${res.user.username}. Tus tareas se sincronizan solas.`);
    }
  } catch (err) {
    $('#login-error').textContent = err instanceof TypeError
      ? 'No hay conexión con el servidor. Revisa tu internet.'
      : err.message;
  } finally {
    btn.disabled = false;
    renderSyncButton();
  }
});

async function logout() {
  const msg = '¿Salir de tu cuenta en este dispositivo?\n\n' +
    'Tus tareas siguen guardadas en la nube. Aquí se borran, para que nadie más las vea en este dispositivo.';
  if (!confirm(msg)) return;
  if (syncState) await syncNow();
  try { await api('logout', {}); } catch { /* sin conexión: igual se sale aquí */ }
  syncState = null;
  saveSyncState();
  data = { groups: [], projects: [], tasks: [] };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  setView('today');
  setSyncStatus('off');
  showInfo('Saliste de tu cuenta.');
}

/* ---------- Botón y estado en el menú ---------- */

function setSyncStatus(s) {
  syncStatus = s;
  renderSyncButton();
}

function renderSyncButton() {
  const btn = $('#btn-cuenta');
  if (!btn) return;
  btn.hidden = !syncAvailable;
  if (!syncState) {
    btn.textContent = '☁️ Entrar para sincronizar';
    btn.title = 'Entra con tu usuario para tener tus tareas en el PC y el celular';
    return;
  }
  const label = {
    ok: '✅ Sincronizado',
    working: '🔄 Sincronizando…',
    offline: '📴 Sin conexión (se sincroniza al volver)',
    error: '⚠️ No se pudo sincronizar',
    off: '☁️ Sincronización',
  }[syncStatus] || '☁️';
  btn.textContent = `${label} · ${syncState.user}`;
  btn.title = lastSyncAt
    ? `Última sincronización: ${new Date(lastSyncAt).toLocaleTimeString('es')}. Toca para salir de tu cuenta.`
    : 'Toca para salir de tu cuenta.';
}

$('#btn-cuenta').addEventListener('click', () => (syncState ? logout() : openLoginDialog(false)));

/* ---------- Arranque ---------- */

async function initSync() {
  try {
    const me = await api('me');
    syncAvailable = true;
    registroMode = me.registro;
    if (syncState && !me.user) {
      syncState = null;               // la sesión ya no es válida en el servidor
      saveSyncState();
    }
  } catch (err) {
    // Sin servidor (por ejemplo GitHub Pages) o sin internet
    syncAvailable = !!syncState;
    if (syncState) setSyncStatus('offline');
  }
  renderSyncButton();
  // syncNow() no hace nada si no entraste con tu usuario
  if (syncState) syncNow();
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, SYNC_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  window.addEventListener('online', syncNow);
}

initSync();
