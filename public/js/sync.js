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

const SYNC_KEY = 'agendax-sync';     // { user, rev, snap: { "task:id": "json" }, meta: { "task:id": {mine, owner, shared} } }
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
    if (s && typeof s.user === 'string' && s.snap && typeof s.snap === 'object') {
      if (!s.meta || typeof s.meta !== 'object') s.meta = {};
      return s;
    }
  } catch { /* nada guardado */ }
  return null;
}
function saveSyncState() {
  if (syncState) localStorage.setItem(SYNC_KEY, JSON.stringify(syncState));
  else localStorage.removeItem(SYNC_KEY);
}

// Convierte los datos de la app en piezas sueltas: "task:abc" → { kind, id, data }
// El orden del menú y si un grupo está abierto o cerrado son de cada persona:
// en lo que te compartieron se conservan los valores del dueño (no se los cambias)
function keepOwnerView(kind, id, data) {
  if (isMine(kind, id)) return data;
  let remote;
  try { remote = JSON.parse(syncState?.snap?.[kind + ':' + id] || 'null'); } catch { remote = null; }
  if (!remote) return data;
  return kind === 'group' ? { ...data, pos: remote.pos, collapsed: remote.collapsed } : { ...data, pos: remote.pos };
}

function toItems(d) {
  const items = new Map();
  d.groups.forEach((g, pos) => items.set('group:' + g.id,
    { kind: 'group', id: g.id, data: keepOwnerView('group', g.id, { ...g, pos }) }));
  d.projects.forEach((p, pos) => items.set('project:' + p.id,
    { kind: 'project', id: p.id, data: keepOwnerView('project', p.id, { ...p, pos }) }));
  d.tasks.forEach((t) => items.set('task:' + t.id, { kind: 'task', id: t.id, data: t }));
  (d.labels || []).forEach((l, pos) => items.set('label:' + l.id,
    { kind: 'label', id: l.id, data: keepOwnerView('label', l.id, { ...l, pos }) }));
  return items;
}

// Y al revés: arma los datos de la app desde las piezas
function fromItems(items) {
  const groups = [], projects = [], tasks = [], labels = [];
  for (const it of items.values()) {
    if (it.kind === 'label') labels.push(it.data);
    else if (it.kind === 'group') groups.push(it.data);
    else if (it.kind === 'project') projects.push(it.data);
    else if (it.kind === 'task') tasks.push(it.data);
  }
  const byPos = (a, b) => (a.pos ?? 0) - (b.pos ?? 0) || String(a.name).localeCompare(String(b.name));
  return sanitizeData({ groups: groups.sort(byPos), projects: projects.sort(byPos), tasks,
    labels: labels.sort((a, b) => isMine('label', b.id) - isMine('label', a.id) || byPos(a, b)) })
    || { groups: [], projects: [], tasks: [], labels: defaultLabels() };
}

// Acciones en las que se muestra la C girando si tardan
const LOADER_TEXTS = {
  login: 'Entrando…', registro: 'Creando tu cuenta…', 'invitacion/aceptar': 'Aceptando la invitación…',
  compartir: 'Compartiendo…', 'compartir/varias': 'Compartiendo…', 'cuenta/eliminar': 'Eliminando tu cuenta…',
};
async function api(path, body, loaderText = LOADER_TEXTS[path]) {
  if (loaderText && typeof withLoader === 'function') return withLoader(loaderText, () => api(path, body, null));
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

// Las etiquetas iniciales ("lbl-trabajo") pasan a llevar el usuario ("lbl-trabajo-593…"),
// para no chocar en el servidor con las etiquetas de otra persona.
function ownLabelIds() {
  const user = syncState?.user;
  if (!user) return;
  const base = new Map(DEFAULT_LABELS.map((l) => [l.id, l]));
  const fix = (id) => (base.has(id) ? `${id}-${user}` : id);
  let changed = false;
  const seen = new Set(), labels = [];
  for (const l of data.labels) {
    const id = isMine('label', l.id) ? fix(l.id) : l.id;
    if (id !== l.id) changed = true;
    if (seen.has(id)) { changed = true; continue; }
    seen.add(id);
    labels.push(id === l.id ? l : { ...l, id });
  }
  for (const t of data.tasks) {
    if (!isEvent(t) || !base.has(t.labelId) || !isMine('task', t.id)) continue;
    const def = base.get(t.labelId);
    t.labelId = fix(t.labelId);
    changed = true;
    if (!seen.has(t.labelId)) { seen.add(t.labelId); labels.push({ ...def, id: t.labelId }); }
  }
  // Si solo tienes etiquetas que te compartieron, se agregan las tuyas de siempre
  if (!labels.some((l) => isMine('label', l.id))) {
    const own = defaultLabels().filter((l) => !seen.has(l.id));
    if (own.length) { labels.unshift(...own); changed = true; }
  }
  if (!changed) return;
  data.labels = labels;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  render();
}

async function syncNow() {
  if (!syncState) return;
  if (syncRunning) { syncAgain = true; return; }
  syncRunning = true;
  setSyncStatus('working');
  try {
    ownLabelIds();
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

    // Lo que llegó de otros dispositivos (o de otras personas). Si mientras tanto
    // cambiaste esa misma pieza aquí, se queda tu versión (se sube en la siguiente vuelta).
    const now = toItems(data);
    let changedHere = false;
    const metaBefore = JSON.stringify(syncState.meta);
    if (res.full) {
      // Lista completa: lo que ya no está es algo que dejaron de compartirte
      const keep = new Set(res.items.filter((r) => !r.deleted).map((r) => r.kind + ':' + r.id));
      for (const key of Object.keys(syncState.snap)) {
        if (keep.has(key)) continue;
        delete syncState.snap[key];
        delete syncState.meta[key];
        const editedMeanwhile = JSON.stringify(now.get(key)?.data) !== beforeJson.get(key);
        if (!editedMeanwhile && now.has(key)) { now.delete(key); changedHere = true; }
      }
    }
    for (const r of res.items) {
      const mkey = r.kind + ':' + r.id;
      if (r.deleted) delete syncState.meta[mkey];
      else syncState.meta[mkey] = { mine: r.mine !== false, owner: r.owner || '', shared: r.shared || 0 };
    }
    if (JSON.stringify(syncState.meta) !== metaBefore) changedHere = true;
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
    if (res.names && JSON.stringify(res.names) !== JSON.stringify(syncState.names)) {
      syncState.names = res.names;
      changedHere = true;
    }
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

async function startSyncAfterLogin(user) {
  const username = user.username;
  // Primero, ver qué hay en la nube
  const res = await api('sync', { since: 0, changes: [] }, 'Sincronizando tus tareas…');
  const cloud = new Map(res.items.filter((r) => !r.deleted)
    .map((r) => [r.kind + ':' + r.id, { kind: r.kind, id: r.id, data: r.data }]));

  // Las tareas de ejemplo de la primera vez no cuentan como "tareas de este dispositivo"
  const SAMPLE_PROJECTS = ['Personal', 'Trabajo'];
  const onlySamples = !data.groups.length && data.tasks.length <= 5 &&
    data.projects.every((p) => SAMPLE_PROJECTS.includes(p.name)) &&
    data.tasks.every((t) => SAMPLE_TITLES.includes(t.title));
  const localHasData = !onlySamples && (data.tasks.length > 0 || data.projects.length > 0);
  let mode = 'upload';                       // nube vacía: se suben las tareas de aquí
  if (cloud.size && localHasData) mode = await askFirstSyncMode(cloud, res);
  else if (cloud.size) mode = 'cloud';

  if (mode === null) {                       // canceló: sale sin sincronizar
    await api('logout', {}).catch(() => {});
    return false;
  }

  const snap = Object.fromEntries([...cloud].map(([k, v]) => [k, JSON.stringify(v.data)]));
  const meta = Object.fromEntries(res.items.filter((r) => !r.deleted)
    .map((r) => [r.kind + ':' + r.id, { mine: r.mine !== false, owner: r.owner || '', shared: r.shared || 0 }]));
  if (mode === 'cloud') {
    data = fromItems(cloud);
  } else if (mode === 'merge') {
    const local = data;
    data = fromItems(cloud);
    mergeData(local);                        // suma lo de aquí sin repetir
  }
  syncState = { user: username, name: user.name, admin: !!user.admin, rev: res.rev, snap, meta, names: res.names || {} };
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
  const canCreate = registroMode !== 'cerrado' || !!pendingInvite;
  const creating = createAccount && canCreate;
  form.dataset.mode = creating ? 'registro' : 'login';
  const invited = creating && pendingInvite?.info;
  $('#login-title').textContent = creating ? 'Crear tu cuenta' : 'Entrar a AgendaX';
  $('#login-submit').textContent = creating ? 'Crear cuenta' : 'Entrar';
  $('#login-codigo-row').hidden = !(creating && registroMode === 'con-codigo' && !pendingInvite);
  $('#login-name-row').hidden = !creating;
  $('#login-legal').hidden = !creating;
  form.elements.displayName.required = creating;
  $('#login-user-label').textContent = creating ? 'Tu celular' : 'Celular';
  // Sin invitación no se pueden crear cuentas: se ofrece pegar el enlace que llegó por WhatsApp
  // Con invitación también se puede entrar: quien ya tiene cuenta la acepta al entrar
  $('#login-switch').hidden = false;
  $('#login-switch').textContent = !canCreate ? '¿Te invitaron? Pega aquí tu enlace'
    : creating ? '¿Ya tienes cuenta? Entrar' : '¿No tienes cuenta? Crear una';
  form.elements.password.autocomplete = creating ? 'new-password' : 'current-password';
  $('#login-hint').textContent = creating
    ? 'Entrarás con tu celular. Los demás verán tu nombre cuando compartan contigo. Contraseña: mínimo 8 caracteres.'
    : 'Entra con tu celular y tu contraseña. Tus tareas se sincronizan entre el PC y el celular.';
  if (!creating && pendingInvite?.info) {
    $('#login-title').textContent = '👥 Entra para aceptar';
    $('#login-hint').textContent = `${pendingInvite.info.de} te invitó ${inviteTarget(pendingInvite.info)}. ` +
      'Entra con tu celular y tu contraseña de siempre, y la invitación se acepta sola.';
  }
  if (invited) {
    $('#login-title').textContent = '👥 Crea tu cuenta';
    $('#login-hint').textContent = `${pendingInvite.info.de} te invitó ${inviteTarget(pendingInvite.info)}. ` +
      'Escribe tu nombre, tu celular y una contraseña (mínimo 8 caracteres), y listo.';
  }
  dlg.showModal();
  (creating ? form.elements.displayName : form.elements.username).focus();
}

$('#login-switch').addEventListener('click', () => {
  const canCreate = registroMode !== 'cerrado' || !!pendingInvite;
  if (canCreate) { openLoginDialog($('#login-form').dataset.mode !== 'registro'); return; }
  const link = prompt('Pega el enlace de invitación que te llegó (por WhatsApp u otro medio):');
  const token = (link || '').match(/invitacion=([A-Za-z0-9_-]{20,64})/)?.[1];
  if (!link) return;
  if (!token) { $('#login-error').textContent = 'Ese no parece un enlace de invitación de AgendaX.'; return; }
  $('#login-dialog').close();
  checkInviteLink(token);
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const creating = form.dataset.mode === 'registro';
  const body = creating
    ? { phone: form.elements.username.value.trim(), name: form.elements.displayName.value.trim(), password: form.elements.password.value }
    : { username: form.elements.username.value.trim(), password: form.elements.password.value };
  if (creating) body.codigo = form.elements.codigo.value.trim();
  if (creating && pendingInvite) body.invitacion = pendingInvite.token;
  const btn = $('#login-submit');
  btn.disabled = true;
  $('#login-error').textContent = '';
  try {
    const res = await api(creating ? 'registro' : 'login', body);
    $('#login-dialog').close();
    // Si llegaste con una invitación y ya tenías cuenta, se acepta ahora
    let joined = res.invitacion?.ok ? res.invitacion : null;
    if (!creating && pendingInvite) {
      joined = await api('invitacion/aceptar', { token: pendingInvite.token }).catch((err) => {
        showInfo('⚠️ ' + err.message);
        return null;
      });
    }
    if (pendingInvite) forgetInvite();
    const ok = await startSyncAfterLogin(res.user);
    if (ok) {
      closeSidebar();
      showInfo(joined
        ? `✅ Listo, ${res.user.name}: ya tienes ${joined.tareas ? inviteTarget(joined).replace(/^a /, '') : `${joined.tipo} «${joined.nombre}»`}${delGrupo(joined)}${joined.depositos?.length ? ` (solo ${quoteList(joined.depositos)})` : ''} que te compartió ${joined.de}.`
        : `✅ Entraste como ${res.user.name}. Tus tareas se sincronizan solas.`);
      const inBrowser = typeof isInstalled === 'function' && !isInstalled();
      if (res.user.needsProfile) openProfileDialog();
      else if (joined && !creating && inBrowser) showBackToApp(joined);
      else if (typeof offerInstallOnce === 'function') offerInstallOnce();
    }
  } catch (err) {
    if (creating && err.status === 409) {
      // Ese celular ya tiene cuenta: se pasa a "Entrar" con el número ya escrito
      const phone = form.elements.username.value;
      await openLoginDialog(false);
      form.elements.username.value = phone;
      form.elements.password.focus();
      $('#login-error').textContent = '';
      $('#login-hint').textContent = 'Ese celular ya tiene cuenta en AgendaX. Escribe tu contraseña de siempre'
        + (pendingInvite ? ' y la invitación se acepta sola.' : '.');
      return;
    }
    $('#login-error').textContent = err instanceof TypeError
      ? 'No hay conexión con el servidor. Revisa tu internet.'
      : err.message;
  } finally {
    btn.disabled = false;
    renderSyncButton();
  }
});

/* ---------- Acerca de AgendaX: empresa, contacto, legal y tus datos ---------- */
async function openAboutDialog() {
  closeSidebar();
  $('#about-delete').hidden = !syncState;
  $('#about-version').textContent = 'Versión —';
  $('#about-dialog').showModal();
  try {
    let name = (await caches.keys()).find((k) => /^agendax-v\d+$/.test(k));
    // Sin copia guardada todavía: se lee del service worker en el servidor
    if (!name) name = (await (await fetch('sw.js', { cache: 'no-store' })).text()).match(/agendax-v\d+/)?.[0];
    if (name) $('#about-version').textContent = `Versión ${name.slice(9)} · ${new Date().getFullYear()}`;
  } catch { /* sin internet ni copia: queda sin número */ }
}
$('#btn-about').addEventListener('click', openAboutDialog);
$('#about-download').addEventListener('click', () => $('#btn-export').click());
$('#about-delete').addEventListener('click', () => {
  const form = $('#delete-account-form');
  form.reset();
  $('#delete-account-error').textContent = '';
  $('#delete-account-dialog').showModal();
});
$('#delete-account-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  if (f.confirmacion.value.trim().toUpperCase() !== 'ELIMINAR') {
    $('#delete-account-error').textContent = 'Escribe ELIMINAR para confirmar.';
    return;
  }
  const btn = e.target.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    await api('cuenta/eliminar', { confirmacion: 'ELIMINAR', password: f.password.value });
    // Se borra todo también de este dispositivo
    syncState = null;
    saveSyncState();
    data = sanitizeData({ groups: [], projects: [], tasks: [] });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    $('#delete-account-dialog').close();
    $('#about-dialog').close();
    setView('today');
    setSyncStatus('off');
    renderSyncButton();
    alert('Tu cuenta y tus datos fueron eliminados. Gracias por haber usado AgendaX.');
  } catch (err) {
    $('#delete-account-error').textContent = err instanceof TypeError ? 'Necesitas internet para eliminar tu cuenta.' : err.message;
  } finally {
    btn.disabled = false;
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
  data = sanitizeData({ groups: [], projects: [], tasks: [] });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  setView('today');
  setSyncStatus('off');
  showInfo('Saliste de tu cuenta.');
}

/* ---------- Compartir ---------- */

let shareTarget = null;          // { kind, id }
let shareInviteToken = null;     // enlace preparado al abrir la ventana (sirve una vez)
let shareInviteInfo = null;
let shareScope = null;           // proyecto: null = todo, o la lista de depósitos que verá la persona

// Selector "¿Qué podrá ver?": todo el proyecto o solo algunos depósitos.
// onChange recibe null (todo) o la lista de ids elegidos (puede quedar vacía).
function scopePicker(project, selected, onChange) {
  const name = 'scope-' + Math.random().toString(36).slice(2, 8);
  let only = selected ? [...selected] : null;
  const boxes = h('div', { class: 'scope-buckets' }, project.buckets.map((b) => {
    const cb = h('input', { type: 'checkbox', value: b.id });
    cb.checked = !!only?.includes(b.id);
    cb.addEventListener('change', () => {
      only = [...boxes.querySelectorAll('input:checked')].map((x) => x.value);
      onChange(only);
    });
    return h('label', { class: 'scope-bucket' }, cb, ' ' + b.name);
  }));
  const radio = (value, text) => {
    const r = h('input', { type: 'radio', name, value });
    r.checked = (value === 'all') === !only;
    r.addEventListener('change', () => {
      if (value === 'all') only = null;
      else only = [...boxes.querySelectorAll('input:checked')].map((x) => x.value);
      boxes.hidden = !only;
      onChange(only);
    });
    return h('label', { class: 'scope-radio' }, r, ' ' + text);
  };
  boxes.hidden = !only;
  return h('div', { class: 'scope-picker' }, radio('all', 'Todo el proyecto'), radio('some', 'Solo estos depósitos:'), boxes);
}

function renderShareScope() {
  const box = $('#share-scope');
  const p = shareTarget.kind === 'project' ? projectById(shareTarget.id) : null;
  box.hidden = !p || !p.buckets?.length;
  if (box.hidden) return;
  let timer = null;
  box.replaceChildren(h('p', { class: 'scope-title' }, '¿Qué podrá ver la persona que agregues o invites?'),
    scopePicker(p, shareScope, (only) => {
      shareScope = only;
      $('#share-error').textContent = only && !only.length ? 'Marca al menos un depósito.' : '';
      // El enlace de invitación lleva lo elegido: se prepara uno nuevo
      clearTimeout(timer);
      if (!only || only.length) timer = setTimeout(prepareInvite, 300);
      else shareInviteToken = null;
    }));
}

const SHARE_WHAT = {
  group: ['grupo', 'Podrán ver y editar este grupo, sus proyectos y sus tareas. Solo el dueño puede eliminar el grupo.'],
  project: ['proyecto', 'Podrán ver y editar este proyecto y sus tareas, o solo los depósitos que elijas. Solo el dueño puede eliminar el proyecto.'],
  task: ['tarea', 'Podrán ver y editar esta tarea.'],
  event: ['evento', 'Lo verán en su agenda y podrán editarlo. Si cambias la hora o el lugar, les llega el cambio.'],
  label: ['etiqueta', 'Verán y podrán editar todos los eventos de esta etiqueta, los de ahora y los que crees después. Tus otras etiquetas siguen siendo privadas.'],
};
// "tarea" o "evento" (un evento se guarda como una tarea especial)
const shareWhat = (kind, id) =>
  SHARE_WHAT[kind === 'task' && isEvent(data.tasks.find((t) => t.id === id)) ? 'event' : kind];

function shareItemName(kind, id) {
  if (kind === 'group') return groupById(id)?.name || '';
  if (kind === 'project') return projectById(id)?.name || '';
  if (kind === 'label') return labelById(id)?.name || '';
  return data.tasks.find((t) => t.id === id)?.title || '';
}

async function openShareDialog(kind, id) {
  if (!syncState) {
    if (confirm('Para compartir necesitas entrar con tu usuario de AgendaX.\n\n¿Entrar ahora?')) openLoginDialog(false);
    return;
  }
  if (kind === 'tasks') return openShareTasksDialog(id);
  shareTarget = { kind, id };
  shareInviteToken = null;
  shareScope = null;
  const [word, hint] = shareWhat(kind, id);
  $('#share-title').textContent = `Compartir ${word} «${shareItemName(kind, id)}»`;
  $('#share-hint').textContent = hint;
  $('#share-error').textContent = '';
  $('#share-members').replaceChildren(h('li', { class: 'muted' }, 'Cargando…'));
  $('#share-form').reset();
  const mine = isMine(kind, id);
  $('#share-owner-tools').hidden = !mine;
  if (mine) renderShareScope(); else $('#share-scope').hidden = true;
  resetShareHelpers();
  const dlg = $('#share-dialog');
  if (!dlg.open) dlg.showModal();
  // Primero se asegura de que esté en el servidor (por si lo acabas de crear)
  await syncNow();
  await loadMembers();
  if (mine) prepareInvite();
}

// Compartir varias tareas juntas (las que marcaste con "Seleccionar")
async function openShareTasksDialog(ids) {
  shareTarget = { kind: 'tasks', ids };
  shareInviteToken = null;
  shareScope = null;
  const tasks = ids.map((x) => data.tasks.find((t) => t.id === x)).filter(Boolean);
  $('#share-title').textContent = `Compartir ${tasks.length} ${tasks.length === 1 ? 'tarea' : 'tareas'}`;
  $('#share-hint').textContent = 'La persona verá y podrá editar solo estas tareas, no el resto del proyecto.';
  $('#share-error').textContent = '';
  $('#share-form').reset();
  $('#share-scope').hidden = true;
  $('#share-owner-tools').hidden = false;
  resetShareHelpers();
  $('#share-members').replaceChildren(...tasks.map((t) => h('li', null, h('span', { class: 'member-name' }, '📌 ' + t.title))));
  const dlg = $('#share-dialog');
  if (!dlg.open) dlg.showModal();
  await syncNow();
  prepareInvite();
}

/* ----- Buscar a la persona: contactos, "¿ya usa AgendaX?" y frecuentes ----- */
const canPickContacts = 'contacts' in navigator && typeof navigator.contacts?.select === 'function';
let lookupTimer = null, lookupSeq = 0, currentMembers = [];
const lookupTarget = () => (shareTarget.kind === 'tasks' ? { ids: shareTarget.ids } : { kind: shareTarget.kind, id: shareTarget.id });

function resetShareHelpers() {
  $('#share-contacts').hidden = !canPickContacts;
  $('#share-lookup').replaceChildren();
  currentMembers = [];
  renderFrequent();
}

// Personas con las que ya compartes algo (un toque y se agregan)
function renderFrequent() {
  const me = syncState?.user || '';
  const names = syncState?.names || {};
  const people = Object.keys(names)
    .filter((u) => u !== me && !currentMembers.some((m) => m.toLowerCase() === u.toLowerCase()))
    .sort((a, b) => displayName(a).localeCompare(displayName(b))).slice(0, 12);
  const box = $('#share-frequent');
  box.hidden = !people.length;
  box.replaceChildren(h('span', { class: 'frequent-title' }, 'Personas frecuentes'),
    h('div', { class: 'frequent-list' }, people.map((u) => h('button', {
      type: 'button', class: 'person-chip', title: 'Agregar a ' + displayName(u),
      onclick: () => { const input = $('#share-form').elements.username; input.value = u; $('#share-form').requestSubmit(); },
    }, '＋ ' + displayName(u)))));
}

// Revisa el número escrito: si ya usa AgendaX se agrega; si no, se le invita por WhatsApp directo
async function lookupPhone() {
  const input = $('#share-form').elements.username;
  const text = input.value.trim();
  const box = $('#share-lookup');
  const digits = text.replace(/\D/g, '');
  if (digits.length < 9) { box.replaceChildren(); return; }
  const seq = ++lookupSeq;
  try {
    const r = await api('compartir/buscar', { ...lookupTarget(), phone: text });
    if (seq !== lookupSeq) return;
    if (!r.valid) { box.replaceChildren(h('span', { class: 'muted' }, 'Revisa el número (ej.: 0991234567).')); return; }
    if (r.self) { box.replaceChildren(h('span', { class: 'muted' }, 'Ese número es el tuyo.')); return; }
    if (r.found) {
      box.replaceChildren(h('span', { class: 'lookup-ok' }, `✅ ${r.name} ya usa AgendaX. Toca `, h('strong', null, 'Agregar'), '.'));
      return;
    }
    box.replaceChildren(h('span', { class: 'muted' }, 'Aún no usa AgendaX.'),
      h('button', { type: 'button', class: 'btn whatsapp small', onclick: () => inviteToPhone(r.phone) }, '💬 Invitar por WhatsApp a este número'));
  } catch (err) {
    if (seq === lookupSeq) box.replaceChildren(h('span', { class: 'muted' }, err instanceof TypeError ? 'Sin internet para revisar el número.' : err.message));
  }
}

// Abre el chat de WhatsApp con ese número y el mensaje de invitación ya escrito
function inviteToPhone(phone) {
  if (!shareInviteToken) { $('#share-error').textContent = 'Preparando el enlace… intenta de nuevo en un momento.'; return; }
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(inviteMessage())}`, '_blank', 'noopener');
  showInfo('Se abrió WhatsApp con esa persona: solo toca enviar.');
  $('#share-form').elements.username.value = '';
  $('#share-lookup').replaceChildren();
  prepareInvite();     // cada enlace sirve para una persona
}

$('#share-form').elements.username.addEventListener('input', () => {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(lookupPhone, 600);
});

$('#share-contacts').addEventListener('click', async () => {
  try {
    const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false });
    if (!c) return;
    const tel = (c.tel || []).find(Boolean);
    if (!tel) { $('#share-error').textContent = 'Ese contacto no tiene número de celular.'; return; }
    const input = $('#share-form').elements.username;
    input.value = tel;
    $('#share-error').textContent = '';
    lookupPhone();
  } catch { /* cerraste la agenda sin elegir */ }
});

async function loadMembers() {
  const { kind, id } = shareTarget;
  try {
    renderMembers(await api('compartir/miembros', { kind, id }));
  } catch (err) {
    $('#share-members').replaceChildren();
    $('#share-error').textContent = err instanceof TypeError ? 'Necesitas internet para compartir.' : err.message;
    $('#share-owner-tools').hidden = true;
  }
}

function renderMembers(info) {
  learnNames(info.names);
  currentMembers = [info.owner, ...info.members];
  renderFrequent();
  const me = syncState?.user || '';
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const rows = [h('li', null, h('span', { class: 'member-name' }, '👑 ' + displayName(info.owner) + (same(info.owner, me) ? ' (tú)' : '')),
    h('span', { class: 'muted' }, 'dueño'))];
  const project = shareTarget.kind === 'project' ? projectById(shareTarget.id) : null;
  const bucketName = (id) => project?.buckets.find((b) => b.id === id)?.name;
  for (const name of info.members) {
    const self = same(name, me);
    const canRemove = info.mine || self;
    const only = info.solo?.[name];
    const seen = only ? only.map(bucketName).filter(Boolean) : null;
    const li = h('li', null,
      h('span', { class: 'member-name' }, '👤 ' + displayName(name) + (self ? ' (tú)' : ''),
        project ? h('small', { class: 'member-scope' + (only ? ' limited' : '') },
          only ? (self ? 'solo ves: ' : 'solo ve: ') + (seen.length ? seen.join(', ') : 'depósitos ocultos') : 've todo') : null),
      h('span', { class: 'member-actions' },
        project && info.mine && !self ? h('button', { type: 'button', class: 'link-btn',
          onclick: () => editMemberScope(li, name, only, info) }, 'Qué ve') : null,
        canRemove ? h('button', {
          type: 'button', class: 'link-btn danger-link',
          onclick: () => removeMember(name, self),
        }, self ? 'Salir' : 'Quitar') : null));
    rows.push(li);
  }
  if (!info.members.length) rows.push(h('li', { class: 'muted' }, 'Todavía no lo compartes con nadie.'));
  $('#share-members').replaceChildren(...rows);
}

// El dueño cambia qué depósitos ve una persona que ya está en el proyecto
function editMemberScope(li, name, only, info) {
  const project = projectById(shareTarget.id);
  let choice = only ? [...only] : null;
  const err = h('p', { class: 'form-error' });
  const save = h('button', { type: 'button', class: 'btn primary small', onclick: async () => {
    if (choice && !choice.length) { err.textContent = 'Marca al menos un depósito.'; return; }
    save.disabled = true;
    try {
      renderMembers({ ...(await api('compartir/limite', { ...shareTarget, username: name, soloDepositos: choice })), mine: true });
      syncNow();
      showInfo(`✅ Listo: ${displayName(name)} ${choice ? 've solo lo marcado' : 've todo el proyecto'}.`);
    } catch (e) {
      err.textContent = e instanceof TypeError ? 'Necesitas internet.' : e.message;
      save.disabled = false;
    }
  } }, 'Guardar');
  li.classList.add('editing');
  li.replaceChildren(h('div', { class: 'scope-edit' },
    h('strong', null, `Qué ve ${displayName(name)}`),
    scopePicker(project, choice, (v) => { choice = v; err.textContent = ''; }),
    err,
    h('div', { class: 'scope-edit-actions' },
      h('button', { type: 'button', class: 'btn small', onclick: () => renderMembers(info) }, 'Cancelar'), save)));
}

async function removeMember(name, self) {
  const { kind, id } = shareTarget;
  const msg = self
    ? `¿Salir? Dejarás de ver ${['tarea', 'etiqueta'].includes(shareWhat(kind, id)[0]) ? 'esta ' : 'este '}${shareWhat(kind, id)[0]} en tus dispositivos.`
    : `¿Quitar a ${displayName(name)}? Dejará de verlo en sus dispositivos.`;
  if (!confirm(msg)) return;
  try {
    renderMembers({ ...(await api('compartir/quitar', { kind, id, username: name })), mine: !self });
    await syncNow();
    if (self) { $('#share-dialog').close(); render(); showInfo('Saliste de lo compartido.'); }
  } catch (err) {
    $('#share-error').textContent = err.message;
  }
}

$('#share-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = e.target.elements.username;
  const username = input.value.trim();
  if (!username) return;
  $('#share-error').textContent = '';
  if (shareScope && !shareScope.length) { $('#share-error').textContent = 'Marca al menos un depósito.'; return; }
  if (shareTarget.kind === 'tasks') {
    try {
      const r = await api('compartir/varias', { ids: shareTarget.ids, username });
      input.value = '';
      syncNow();
      const who = Object.values(r.nombre || {})[0] || username;
      showInfo(`✅ ${r.count} ${r.count === 1 ? 'tarea compartida' : 'tareas compartidas'} con ${who}.`);
      $('#share-dialog').close();
      if (typeof setSelecting === 'function') setSelecting(false);
    } catch (err) {
      $('#share-error').textContent = err instanceof TypeError ? 'Necesitas internet para compartir.' : err.message;
    }
    return;
  }
  try {
    renderMembers({ ...(await api('compartir', { ...shareTarget, username, soloDepositos: shareScope })), mine: true });
    input.value = '';
    $('#share-lookup').replaceChildren();
    syncNow();
    showInfo('✅ Compartido.');
  } catch (err) {
    $('#share-error').textContent = err instanceof TypeError ? 'Necesitas internet para compartir.' : err.message;
  }
});

// El enlace se prepara apenas se abre la ventana: así el botón de WhatsApp
// abre WhatsApp al instante (los navegadores bloquean ventanas abiertas tarde)
async function prepareInvite() {
  shareInviteToken = null;
  try {
    const r = await api('invitar', shareTarget.kind === 'tasks'
      ? { ids: shareTarget.ids } : { ...shareTarget, soloDepositos: shareScope });
    shareInviteToken = r.token;
    shareInviteInfo = r;
  } catch (err) {
    $('#share-error').textContent = err instanceof TypeError ? 'Necesitas internet para invitar.' : err.message;
  }
}

// Dirección oficial de AgendaX. La de Railway (*.up.railway.app) sigue funcionando,
// pero los enlaces que se comparten siempre usan la oficial.
const PUBLIC_URL = 'https://agendax.codex-ec.com';
const ON_OLD_ADDRESS = location.hostname.endsWith('.up.railway.app');
const appUrl = () => (ON_OLD_ADDRESS ? PUBLIC_URL : location.origin);

// « del grupo «Ventas»» cuando el proyecto está dentro de un grupo
const delGrupo = (info) => (info?.grupo ? ` del grupo «${info.grupo}»` : '');

// «Diseño» y «Finanzas»
const quoteList = (list) => list.map((x) => `«${x}»`).join(', ').replace(/, ([^,]*)$/, ' y $1');
// "al proyecto «X» del grupo «Y»" o "al depósito «A» del proyecto «X» del grupo «Y»"
function inviteTarget(info) {
  const tareas = info?.tareas || [];
  if (tareas.length === 1) return `a la tarea «${tareas[0]}»`;
  if (tareas.length) {
    const shown = tareas.slice(0, 5);
    return `a ${tareas.length} tareas: ${quoteList(shown)}${tareas.length > shown.length ? ` y ${tareas.length - shown.length} más` : ''}`;
  }
  const deps = info?.depositos || [];
  if (deps.length) return `${deps.length === 1 ? 'al depósito' : 'a los depósitos'} ${quoteList(deps)} del proyecto «${info.nombre}»${delGrupo(info)}`;
  return `${aTipo(info.tipo)} «${info.nombre}»${delGrupo(info)}`;
}

function inviteMessage() {
  const url = `${appUrl()}/?invitacion=${shareInviteToken}`;
  const what = shareInviteInfo.tipo === 'la etiqueta'
    ? `Te comparto mi agenda «${shareInviteInfo.nombre}» en AgendaX`
    : `Te invito ${inviteTarget(shareInviteInfo)} en AgendaX, mi agenda`;
  return `Hola 👋 ${what}.\n\n` +
    `Abre este enlace, crea tu cuenta con tu celular e instala la app (sirve una sola vez y vence en ${shareInviteInfo.dias} días):\n${url}`;
}

$('#share-whatsapp').addEventListener('click', () => {
  if (!shareInviteToken) { $('#share-error').textContent = 'Preparando el enlace… intenta de nuevo en un momento.'; return; }
  window.open('https://wa.me/?text=' + encodeURIComponent(inviteMessage()), '_blank', 'noopener');
  showInfo('Se abrió WhatsApp: elige a la persona y envía el mensaje.');
  prepareInvite();     // el siguiente clic usa un enlace nuevo (cada uno sirve una vez)
});

$('#share-copy').addEventListener('click', async () => {
  if (!shareInviteToken) { $('#share-error').textContent = 'Preparando el enlace… intenta de nuevo en un momento.'; return; }
  try {
    await navigator.clipboard.writeText(inviteMessage());
    showInfo('📋 Invitación copiada. Pégala en WhatsApp, correo o donde quieras.');
    prepareInvite();
  } catch {
    prompt('Copia esta invitación:', inviteMessage());
    prepareInvite();
  }
});

/* ---------- Abriste un enlace de invitación ---------- */

// Aceptaste en el navegador: si tienes la app instalada, vuelve a ella (ahí ya aparece lo compartido)
function showBackToApp(joined) {
  const dlg = $('#back-to-app-dialog');
  const what = joined.tareas ? inviteTarget(joined).replace(/^a /, '') : `${joined.tipo} «${joined.nombre}»`;
  $('#back-to-app-text').textContent = `Ya tienes ${what}${delGrupo(joined)} que te compartió ${joined.de}.`;
  dlg.showModal();
}

const INVITE_KEY = 'agendax-invitacion';
let pendingInvite = null;        // { token, info }
// "el grupo" → "al grupo", "la tarea" → "a la tarea"
const aTipo = (t) => (t.startsWith('el ') ? 'al ' + t.slice(3) : 'a ' + t);

function forgetInvite() {
  pendingInvite = null;
  localStorage.removeItem(INVITE_KEY);
}

async function checkInviteLink(pasted = null) {
  const params = new URLSearchParams(location.search);
  const fromUrl = pasted || params.get('invitacion');
  if (fromUrl) {
    // Se guarda en el dispositivo (no solo en esta pestaña): si la persona instala
    // la app antes de crear su cuenta, la app instalada sigue teniendo la invitación
    localStorage.setItem(INVITE_KEY, JSON.stringify({ token: fromUrl, at: Date.now() }));
    if (!pasted) history.replaceState(null, '', location.pathname);   // el enlace no queda en la barra ni en el historial
  }
  let token = fromUrl;
  if (!token) {
    try {
      const saved = JSON.parse(localStorage.getItem(INVITE_KEY));
      if (saved && Date.now() - saved.at < 7 * 864e5) token = saved.token;
      else localStorage.removeItem(INVITE_KEY);
    } catch { localStorage.removeItem(INVITE_KEY); }
  }
  if (!token) return;
  let info;
  try {
    info = await api('invitacion/ver', { token });
  } catch (err) {
    forgetInvite();
    if (!(err instanceof TypeError)) alert(err.message);
    return;
  }
  pendingInvite = { token, info };
  if (syncState) {
    // Ya tiene cuenta en este dispositivo: se acepta solo
    try {
      const r = await api('invitacion/aceptar', { token });
      await syncNow();
      showInfo(`✅ Ya tienes ${r.tipo} «${r.nombre}» que te compartió ${r.de}.`);
    } catch (err) {
      showInfo('⚠️ ' + err.message);
    } finally {
      forgetInvite();
    }
    return;
  }
  // Persona nueva: directo a crear su usuario
  openLoginDialog(true);
}

/* ---------- Celular y nombre (para cuentas creadas antes) ---------- */

function openProfileDialog(user = {}) {
  const form = $('#profile-form');
  form.elements.name.value = user.name && user.name !== user.username ? user.name : '';
  form.elements.phone.value = user.phone || '';
  $('#profile-error').textContent = '';
  if (!$('#profile-dialog').open) $('#profile-dialog').showModal();
}

$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  try {
    const r = await api('perfil', { name: f.name.value.trim(), phone: f.phone.value.trim() });
    syncState.name = r.user.name;
    saveSyncState();
    $('#profile-dialog').close();
    renderSyncButton();
    showInfo(`✅ Listo, ${r.user.name}. Desde ahora entras con tu celular.`);
    syncNow();
  } catch (err) {
    $('#profile-error').textContent = err instanceof TypeError ? 'Necesitas internet para guardar.' : err.message;
  }
});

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
  btn.textContent = `${label} · ${syncState.name || syncState.user}`;
  $('#nav-admin').hidden = !syncState.admin;
  btn.title = lastSyncAt
    ? `Última sincronización: ${new Date(lastSyncAt).toLocaleTimeString('es')}. Toca para salir de tu cuenta.`
    : 'Toca para salir de tu cuenta.';
}

// Si llegó con una invitación, "Entrar" lleva directo a crear su usuario
$('#btn-cuenta').addEventListener('click', () => (syncState ? logout() : openLoginDialog(!!pendingInvite)));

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
    if (syncState && me.user) {
      syncState.name = me.user.name;
      syncState.admin = !!me.user.admin;
      saveSyncState();
      if (me.user.needsProfile) openProfileDialog(me.user);
    }
  } catch (err) {
    // Sin servidor (por ejemplo GitHub Pages) o sin internet
    syncAvailable = !!syncState;
    if (syncState) setSyncStatus('offline');
  }
  renderSyncButton();
  // syncNow() no hace nada si no entraste con tu usuario
  if (syncState) syncNow();
  if (syncAvailable) checkInviteLink();
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, SYNC_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  window.addEventListener('online', syncNow);
}

initSync();

// En la dirección anterior: avisar que AgendaX se mudó (una vez por sesión)
if (ON_OLD_ADDRESS && !sessionStorage.getItem('agendax-aviso-mudanza')) {
  const bar = h('div', { class: 'move-banner', role: 'status' },
    h('span', null, '📍 AgendaX ahora está en ', h('strong', null, 'agendax.codex-ec.com'),
      '. Ábrela ahí, entra con tu celular e instálala de nuevo.'),
    h('a', { class: 'btn small primary', href: PUBLIC_URL + '/', target: '_blank', rel: 'noopener' }, 'Abrir'),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Cerrar aviso', onclick: () => {
      sessionStorage.setItem('agendax-aviso-mudanza', '1');
      bar.remove();
    } }, '✕'));
  document.body.append(bar);
}
