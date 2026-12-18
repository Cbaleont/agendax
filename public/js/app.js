'use strict';

/* =====================================================================
   AGENDAX — lógica de la aplicación (un producto de CODEX)
   ---------------------------------------------------------------------
   Los datos se guardan en el navegador (localStorage) con esta forma:
   {
     groups:   [{ id, name, collapsed }],            (nivel por encima de los proyectos)
     projects: [{ id, name, color, groupId, buckets: [{ id, name }] }],
     tasks:    [{ id, title, notes, projectId, bucketId, order, date: "AAAA-MM-DD",
                  time: "HH:MM", priority: 1|2|3, done, createdAt, completedAt,
                  reminder: minutos antes (o null), reminderSent, snoozeUntil,
                  repeat: null | { freq: day|week|month|year, interval, weekdays,
                                   monthMode: date|nth, day, nth, wd, until },
                  spawnedId: la repetición que se creó al completarla,
                  steps: [{ id, title, done }]  (pasos o subtareas, como en To Do) }]

   Los "depósitos" (buckets) son las columnas del tablero de cada proyecto,
   como en Microsoft Planner. "order" es la posición de la tarea en su columna.
   }
   ===================================================================== */

const STORAGE_KEY = 'agendax-v1';
// Nombres anteriores de la app (Chronos, Mis Pendientes): sus datos se pasan solos a AgendaX.
// La copia vieja NO se borra, queda como respaldo en el navegador.
const OLD_STORAGE_KEYS = ['chronos-v1', 'mis-pendientes-v1'];
const COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b'];
const PRIORITY_LABEL = { 1: '🔴 Alta', 2: '🟠 Media', 3: '⚪ Normal' };
const DEFAULT_REMINDER_HOUR = '09:00';  // hora del aviso si la tarea no tiene hora
const SNOOZE_MINUTES = 10;
// Opciones de recordatorio: [minutos antes, texto]
const REMINDER_OPTIONS = [
  [null, 'Sin recordatorio'], [0, 'A la hora'], [5, '5 min antes'], [15, '15 min antes'],
  [30, '30 min antes'], [60, '1 hora antes'], [1440, '1 día antes'],
];
const REMINDER_VALUES = REMINDER_OPTIONS.map(([v]) => v).filter((v) => v !== null);
const DEFAULT_BUCKET_NAME = 'Tareas pendientes';  // depósito que tiene todo proyecto nuevo
const LAYOUT_KEY = 'agendax-layout';              // recuerda si ves los proyectos en tablero o lista
const OLD_LAYOUT_KEY = 'chronos-layout';

// ---------- Estado de la app ----------
// (se llenan al final del archivo, cuando todas las funciones ya existen)
let data;
let currentView = 'today';          // today | upcoming | agenda | all | done | project:<id>
let calMonth;
let selectedDay;
let editingTaskId = null;
let editingProjectId = null;
let projectLayout = ['list', 'people', 'stats'].includes(localStorage.getItem(LAYOUT_KEY) ?? localStorage.getItem(OLD_LAYOUT_KEY))
  ? (localStorage.getItem(LAYOUT_KEY) ?? localStorage.getItem(OLD_LAYOUT_KEY)) : 'board';
let addingTaskInBucket = null;  // depósito donde está abierto el cuadro "Agregar tarea"
let renamingBucket = null;      // depósito al que le estás cambiando el nombre
let addingBucket = false;       // cuadro "Agregar nuevo depósito" abierto
let dragTaskId = null;          // tarea que estás arrastrando
const expandedSteps = new Set(); // tareas con la lista de pasos abierta en su tarjeta

// ---------- Referencias a elementos de la página ----------
const $ = (sel) => document.querySelector(sel);
const contentEl = $('#content');
const taskDialog = $('#task-dialog');
const taskForm = $('#task-form');
const projectDialog = $('#project-dialog');
const projectForm = $('#project-form');


/* =====================================================================
   1. GUARDAR Y CARGAR DATOS
   ===================================================================== */

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function loadData() {
  try {
    let raw = localStorage.getItem(STORAGE_KEY);
    for (const key of OLD_STORAGE_KEYS) raw ??= localStorage.getItem(key);
    if (raw) {
      const parsed = sanitizeData(JSON.parse(raw));
      if (parsed) return parsed;
    }
  } catch (err) {
    console.warn('No se pudieron leer los datos guardados:', err);
  }
  // Quien llega con un enlace de invitación empieza vacío: solo verá lo que le compartan
  // (los ejemplos "Personal" y "Trabajo" se confundían con los proyectos de quien invita)
  if (new URLSearchParams(location.search).has('invitacion')) return sanitizeData({ groups: [], projects: [], tasks: [] });
  return sampleData();
}

function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  if (typeof syncSoon === 'function') syncSoon();   // sube el cambio a la nube (js/sync.js)
}

// Datos de ejemplo para la primera vez que se abre la app
const SAMPLE_TITLES = [
  '👋 Bienvenido: toca el cuadro para completar esta tarea',
  '👋 Bienvenido: toca el círculo para completar esta tarea',
  'Toca el texto de una tarea para editarla',
  'Revisar correo pendiente',
  'Reunión de planificación',
  'Crear mi primer proyecto con el botón ＋ del menú',
];
function sampleData() {
  const personal = { id: uid(), name: 'Personal', color: COLORS[0], buckets: [newBucket(DEFAULT_BUCKET_NAME)] };
  const trabajo = {
    id: uid(), name: 'Trabajo', color: COLORS[1],
    buckets: [newBucket('Por hacer'), newBucket('En curso'), newBucket('En revisión')],
  };
  const now = Date.now();
  const t = todayStr();
  const mk = (title, extra) => ({
    id: uid(), title, notes: '', projectId: personal.id, date: '', time: '',
    priority: 3, done: false, createdAt: now, completedAt: null,
    reminder: null, reminderSent: false, snoozeUntil: null, ...extra,
  });
  return sanitizeData({
    projects: [personal, trabajo],
    tasks: [
      mk('👋 Bienvenido: toca el cuadro para completar esta tarea', { date: t }),
      mk('Toca el texto de una tarea para editarla', { date: t, notes: 'Puedes cambiar fecha, hora, prioridad y proyecto.' }),
      mk('Revisar correo pendiente', { projectId: trabajo.id, date: t, time: '09:00', priority: 2 }),
      mk('Reunión de planificación', { projectId: trabajo.id, date: addDays(t, 1), time: '10:30', priority: 1, reminder: 15 }),
      mk('Crear mi primer proyecto con el botón ＋ del menú', { date: addDays(t, 2) }),
    ],
  });
}

function newBucket(name) {
  return { id: uid(), name };
}

// Revisa que los datos tengan la forma correcta (útil al importar copias)
function sanitizeData(d) {
  if (!d || !Array.isArray(d.projects) || !Array.isArray(d.tasks)) return null;
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isTime = (s) => typeof s === 'string' && /^\d{2}:\d{2}$/.test(s);
  // Los grupos son opcionales: las copias antiguas no los tienen
  const groups = (Array.isArray(d.groups) ? d.groups : [])
    .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && g.name.trim())
    .map((g) => ({ id: g.id, name: g.name.trim().slice(0, 60), collapsed: !!g.collapsed }));
  const groupIds = new Set(groups.map((g) => g.id));
  const projects = d.projects
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
    .map((p) => {
      const buckets = (Array.isArray(p.buckets) ? p.buckets : [])
        .filter((b) => b && typeof b.id === 'string' && typeof b.name === 'string')
        .map((b) => ({ id: b.id, name: b.name.slice(0, 60), ...namesField('hiddenFrom', b.hiddenFrom) }));
      // Todo proyecto necesita al menos un depósito (los proyectos antiguos no tenían)
      if (!buckets.length) buckets.push(newBucket(DEFAULT_BUCKET_NAME));
      // Si el grupo no está aquí (por ejemplo, es de otra persona), se guarda igual:
      // la app lo muestra "Sin grupo" pero no cambia el dato del dueño
      const groupId = typeof p.groupId === 'string' ? p.groupId : '';
      return { id: p.id, name: p.name.slice(0, 60), color: safeColor(p.color), groupId, buckets };
    });
  const bucketsByProject = Object.fromEntries(projects.map((p) => [p.id, p.buckets]));
  const tasks = d.tasks
    .filter((t) => t && typeof t.id === 'string' && typeof t.title === 'string')
    .map((t) => ({
      id: t.id,
      title: t.title.slice(0, 200),
      notes: typeof t.notes === 'string' ? t.notes.slice(0, 2000) : '',
      projectId: typeof t.projectId === 'string' ? t.projectId : '',
      date: isDate(t.date) ? t.date : '',
      time: isTime(t.time) ? t.time : '',
      priority: [1, 2, 3].includes(t.priority) ? t.priority : 3,
      done: !!t.done,
      createdAt: Number(t.createdAt) || Date.now(),
      completedAt: Number(t.completedAt) || null,
      reminder: REMINDER_VALUES.includes(t.reminder) ? t.reminder : null,
      reminderSent: !!t.reminderSent,
      snoozeUntil: Number(t.snoozeUntil) || null,
      order: Number.isFinite(t.order) ? t.order : 0,
      bucketId: typeof t.bucketId === 'string' ? t.bucketId : '',
      repeat: sanitizeRepeat(t.repeat),
      spawnedId: typeof t.spawnedId === 'string' ? t.spawnedId : null,
      steps: sanitizeSteps(t.steps),
      ...eventFields(t, isTime, isDate),
      ...namesField('assignees', t.assignees),
      ...namesField('hiddenFrom', t.hiddenFrom),
    }));
  // Cada tarea debe estar en un depósito válido de su proyecto (si no, va al primero)
  for (const t of tasks) {
    const buckets = bucketsByProject[t.projectId];
    if (!buckets) continue;   // proyecto que no está aquí (compartido): no se toca
    t.bucketId = buckets.some((b) => b.id === t.bucketId) ? t.bucketId : (buckets[0]?.id || '');
  }
  // Etiquetas de los eventos (Trabajo, Personal, Social…). Si no hay ninguna, se ponen las de siempre.
  let labels = (Array.isArray(d.labels) ? d.labels : [])
    .filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string' && l.name.trim())
    .map((l) => ({ id: l.id, name: l.name.trim().slice(0, 40), color: safeColor(l.color) }));
  if (!labels.length) labels = defaultLabels();
  return { groups, projects, tasks, labels };
}

// Etiquetas iniciales. Con cuenta, su id lleva el usuario ("lbl-trabajo-593991234567"): así no se
// duplican entre el PC y el celular, ni chocan con las de otra persona en el servidor.
const defaultLabels = () => {
  const user = typeof syncState !== 'undefined' && syncState?.user;
  return DEFAULT_LABELS.map((l) => ({ ...l, id: user ? `${l.id}-${user}` : l.id }));
};
const DEFAULT_LABELS = [
  { id: 'lbl-trabajo', name: '💼 Trabajo', color: '#2563eb' },
  { id: 'lbl-personal', name: '🏠 Personal', color: '#16a34a' },
  { id: 'lbl-social', name: '🎉 Social', color: '#ea580c' },
];

// Datos propios de un evento (una reunión o actividad con hora de inicio y fin)
function eventFields(t, isTime, isDate) {
  if (t.type !== 'event') return {};
  const out = { type: 'event', labelId: typeof t.labelId === 'string' ? t.labelId : '' };
  if (isTime(t.endTime)) out.endTime = t.endTime;
  if (typeof t.location === 'string' && t.location.trim()) out.location = t.location.trim().slice(0, 200);
  if (isDate(t.repeatFrom)) out.repeatFrom = t.repeatFrom;
  // Enlace de la reunión: solo https (se vuelve a revisar al mostrarlo)
  if (typeof t.meetingUrl === 'string' && /^https:\/\/\S+$/.test(t.meetingUrl) && t.meetingUrl.length <= 600) out.meetingUrl = t.meetingUrl;
  // Nombre y color de la etiqueta, para quien ve el evento compartido sin tener la etiqueta
  if (typeof t.labelName === 'string' && t.labelName) out.labelName = t.labelName.slice(0, 40);
  if (typeof t.labelColor === 'string' && /^#[0-9a-f]{6}$/i.test(t.labelColor)) out.labelColor = t.labelColor;
  return out;
}

// Lista de usuarios (asignados, o a quién se oculta). Si está vacía no se guarda.
function namesField(key, list) {
  if (!Array.isArray(list)) return {};
  const names = [...new Set(list.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 40)))].slice(0, 50);
  return names.length ? { [key]: names } : {};
}

// Revisa la lista de pasos de una tarea
const MAX_STEPS = 50;
function sanitizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps
    .filter((s) => s && typeof s.title === 'string' && s.title.trim())
    .slice(0, MAX_STEPS)
    .map((s) => ({ id: typeof s.id === 'string' ? s.id : uid(), title: s.title.trim().slice(0, 200), done: !!s.done }));
}

// Revisa la regla de repetición de una tarea (o devuelve null si no se repite)
function sanitizeRepeat(r) {
  if (!r || typeof r !== 'object' || !['day', 'week', 'month', 'year'].includes(r.freq)) return null;
  const out = { freq: r.freq, interval: Math.min(99, Math.max(1, Math.round(Number(r.interval) || 1))) };
  if (r.freq === 'week') {
    const days = Array.isArray(r.weekdays) ? r.weekdays.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6) : [];
    out.weekdays = [...new Set(days)].sort();
  }
  if (r.freq === 'month') {
    out.monthMode = r.monthMode === 'nth' ? 'nth' : 'date';
    out.nth = [1, 2, 3, 4, -1].includes(r.nth) ? r.nth : 1;
    out.wd = Number.isInteger(r.wd) && r.wd >= 0 && r.wd <= 6 ? r.wd : 1;
  }
  if (r.freq === 'month' || r.freq === 'year') {
    out.day = Number.isInteger(r.day) && r.day >= 1 && r.day <= 31 ? r.day : null;
  }
  out.until = typeof r.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.until) ? r.until : '';
  return out;
}

function safeColor(c) {
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : COLORS[7];
}


/* =====================================================================
   2. FECHAS (ayudantes)
   ===================================================================== */

const pad = (n) => String(n).padStart(2, '0');
const toDateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => toDateStr(new Date());
const parseDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return toDateStr(d); };
const startOfMonth = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const fmtLong = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtMonth = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' });

function friendlyDate(s) {
  const t = todayStr();
  if (s === t) return 'Hoy';
  if (s === addDays(t, 1)) return 'Mañana';
  if (s === addDays(t, -1)) return 'Ayer';
  return capitalize(fmtLong.format(parseDate(s)));
}


/* =====================================================================
   2b. REPETICIONES: calcular la siguiente fecha de una serie
   ===================================================================== */

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];            // la semana empieza en lunes
const ORDINALS = { 1: 'primer', 2: 'segundo', 3: 'tercer', 4: 'cuarto', '-1': 'último' };
const fmtShort = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric' });
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();

// ¿Qué número de "lunes/martes..." del mes es esta fecha? (5º se trata como "último")
function nthOfMonth(d) {
  const n = Math.ceil(d.getDate() / 7);
  return n >= 5 ? -1 : n;
}

// Día del mes del "primer/segundo/.../último" día de la semana indicado
function nthWeekdayOf(y, m, wd, nth) {
  if (nth === -1) {
    const last = daysInMonth(y, m);
    return last - ((new Date(y, m, last).getDay() - wd + 7) % 7);
  }
  const offset = (wd - new Date(y, m, 1).getDay() + 7) % 7;
  return 1 + offset + (nth - 1) * 7;
}

// Completa la regla con lo que se deduce de la fecha de inicio
function finalizeRepeat(r, dateStr) {
  if (!r) return null;
  const d = parseDate(dateStr);
  if (r.freq === 'week' && !r.weekdays.length) r.weekdays = [d.getDay()];
  if (r.freq === 'month' || r.freq === 'year') r.day = d.getDate();
  if (r.freq === 'month') { r.wd = d.getDay(); r.nth = nthOfMonth(d); }
  return r;
}

// Siguiente fecha de la serie después de dateStr (o null si la serie ya terminó)
function nextOccurrence(dateStr, r) {
  const d = parseDate(dateStr);
  const y = d.getFullYear(), m = d.getMonth();
  let next = null;

  if (r.freq === 'day') {
    next = new Date(y, m, d.getDate() + r.interval);

  } else if (r.freq === 'week') {
    const days = r.weekdays.length ? r.weekdays : [d.getDay()];
    const weekStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate() - ((x.getDay() + 6) % 7));
    const start = weekStart(d);
    for (let i = 1; i <= 7 * r.interval + 7; i++) {
      const c = new Date(y, m, d.getDate() + i);
      if (!days.includes(c.getDay())) continue;
      const weeks = Math.round((weekStart(c) - start) / (7 * 864e5));
      if (weeks % r.interval === 0) { next = c; break; }
    }

  } else if (r.freq === 'month') {
    const total = m + r.interval;
    const ny = y + Math.floor(total / 12), nm = total % 12;
    const day = r.monthMode === 'nth'
      ? nthWeekdayOf(ny, nm, r.wd, r.nth)
      : Math.min(r.day || d.getDate(), daysInMonth(ny, nm));   // 31 → 30 o 28 si el mes es más corto
    next = new Date(ny, nm, day);

  } else if (r.freq === 'year') {
    const ny = y + r.interval;
    next = new Date(ny, m, Math.min(r.day || d.getDate(), daysInMonth(ny, m)));   // 29 feb → 28 feb
  }

  if (!next) return null;
  const s = toDateStr(next);
  return r.until && s > r.until ? null : s;
}

// Fechas futuras de una serie hasta "endStr" (para dibujarlas en la Agenda)
function upcomingOccurrences(task, endStr, max = 60) {
  const out = [];
  let cur = task.date;
  while (out.length < max) {
    cur = nextOccurrence(cur, task.repeat);
    if (!cur || cur > endStr) break;
    out.push(cur);
  }
  return out;
}

function joinList(items) {
  return items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' y ' + items.at(-1);
}

const isWeekdaysOnly = (r) => r.freq === 'week' && r.interval === 1 &&
  r.weekdays.length === 5 && [1, 2, 3, 4, 5].every((x) => r.weekdays.includes(x));

// Texto completo: "Cada 2 semanas el lunes y jueves hasta el 30 jun 2027"
function describeRepeat(r) {
  const n = r.interval;
  let s;
  if (r.freq === 'day') {
    s = n === 1 ? 'Cada día' : `Cada ${n} días`;
  } else if (r.freq === 'week') {
    const names = WEEK_ORDER.filter((x) => r.weekdays.includes(x)).map((x) => DAY_NAMES[x]);
    s = isWeekdaysOnly(r) ? 'Días laborables (lunes a viernes)'
      : (n === 1 ? 'Cada semana' : `Cada ${n} semanas`) + (names.length ? ' el ' + joinList(names) : '');
  } else if (r.freq === 'month') {
    const base = n === 1 ? 'Cada mes' : `Cada ${n} meses`;
    s = r.monthMode === 'nth' ? `${base} el ${ORDINALS[r.nth]} ${DAY_NAMES[r.wd]}` : `${base} el día ${r.day}`;
  } else {
    s = n === 1 ? 'Cada año' : `Cada ${n} años`;
  }
  if (r.until) s += ` hasta el ${fmtShort.format(parseDate(r.until))}`;
  return s;
}

// Texto corto para la etiqueta de la tarjeta: "Mensual", "Cada 2 semanas"...
function shortRepeat(r) {
  if (isWeekdaysOnly(r)) return 'Lun a vie';
  const names = { day: ['Diaria', 'días'], week: ['Semanal', 'semanas'], month: ['Mensual', 'meses'], year: ['Anual', 'años'] };
  return r.interval === 1 ? names[r.freq][0] : `Cada ${r.interval} ${names[r.freq][1]}`;
}


/* =====================================================================
   3. CONSULTAS SOBRE LAS TAREAS
   ===================================================================== */

const projectById = (id) => data.projects.find((p) => p.id === id);
const groupById = (id) => data.groups.find((g) => g.id === id);
// Compartidos: quién es el dueño de cada pieza (lo trae js/sync.js del servidor)
function itemMeta(kind, id) {
  return (typeof syncState !== 'undefined' && syncState?.meta?.[kind + ':' + id]) || null;
}
const isMine = (kind, id) => itemMeta(kind, id)?.mine !== false;
const ownerOf = (kind, id) => (itemMeta(kind, id)?.owner ? displayName(itemMeta(kind, id).owner) : 'otra persona');
const isShared = (kind, id) => { const m = itemMeta(kind, id); return !!m && (m.mine === false || m.shared > 0); };
const sharedMark = (kind, id) => isShared(kind, id)
  ? h('span', { class: 'shared-mark', title: isMine(kind, id) ? 'Lo compartiste con otras personas' : 'Compartido contigo por ' + ownerOf(kind, id) }, '👥')
  : null;

// Personas de cada proyecto (para mostrar nombres, asignar y ocultar). Se piden al servidor.
const myName = () => (typeof syncState !== 'undefined' && syncState?.user) || '';
// Nombre visible de una persona (los usuarios nuevos son su celular: se muestra su nombre)
const displayName = (u) => (typeof syncState !== 'undefined' && syncState?.names?.[u]) || u;
function learnNames(names) {
  if (!names || typeof syncState === 'undefined' || !syncState) return;
  syncState.names = { ...(syncState.names || {}), ...names };
  saveSyncState();
}
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const hasName = (list, name) => Array.isArray(list) && list.some((x) => sameName(x, name));
const projectPeople = {};          // id → { owner, people, mine, at }
const peopleOf = (projectId) => projectPeople[projectId]?.people || [];
function loadPeople(projectId, force = false) {
  if (!myName() || !projectId || typeof api !== 'function') return Promise.resolve(null);
  const c = projectPeople[projectId];
  if (c?.loading) return c.loading;
  if (!force && c && Date.now() - c.at < 60_000) return Promise.resolve(c);
  const loading = api('compartir/personas', { kind: 'project', id: projectId })
    .then((r) => {
      const before = JSON.stringify(projectPeople[projectId]?.people);
      learnNames(r.names);
      projectPeople[projectId] = { ...r, at: Date.now() };
      if (JSON.stringify(r.people) !== before) render();
      return projectPeople[projectId];
    })
    .catch(() => { projectPeople[projectId] = { owner: '', people: [], mine: true, at: Date.now() }; return null; });
  projectPeople[projectId] = { ...(c || { people: [] }), loading };
  return loading;
}
// ¿Puedo decidir qué se oculta en este proyecto? (solo su dueño)
const ownsProject = (p) => !!p && isMine('project', p.id);
const nameList = (list) => list.map((n) => (sameName(n, myName()) ? 'tú' : displayName(n))).join(', ');

// El grupo de un proyecto, si está en este dispositivo ('' = sin grupo)
const groupOf = (p) => (p.groupId && groupById(p.groupId) ? p.groupId : '');
const projectsOfGroup = (groupId) => data.projects.filter((p) => groupOf(p) === groupId);
// Proyectos en el orden del menú: primero los de cada grupo, al final los que no tienen grupo
const projectsInMenuOrder = () => [...data.groups.flatMap((g) => projectsOfGroup(g.id)), ...projectsOfGroup('')];
const isEvent = (t) => t?.type === 'event';
// Tareas pendientes (los eventos no son tareas: no se completan ni cuentan)
const pending = () => data.tasks.filter((t) => !t.done && !isEvent(t));
const labelById = (id) => data.labels.find((l) => l.id === id);
const labelColor = (t) => labelById(t.labelId)?.color || t.labelColor || '#9ca3af';
const labelName = (t) => labelById(t.labelId)?.name || t.labelName || '';
const timeRange = (t) => (t.time ? t.time + (t.endTime ? '–' + t.endTime : '') : 'Todo el día');

// Fechas en que ocurre un evento entre "start" y "end" (si se repite, todas sus repeticiones)
function eventDates(t, start, end) {
  if (!t.date) return [];
  if (!t.repeat) return t.date >= start && t.date <= end ? [t.date] : [];
  const out = [];
  let cur = t.repeatFrom && t.repeatFrom < t.date ? t.repeatFrom : t.date;
  for (let i = 0; cur && cur <= end && i < 5000; i++) {
    if (cur >= start) out.push(cur);
    cur = nextOccurrence(cur, t.repeat);
  }
  return out;
}
const eventsOn = (day) => sortTasks(data.tasks.filter((t) => isEvent(t) && eventDates(t, day, day).length));
const assignedToMe = () => (myName() ? pending().filter((t) => hasName(t.assignees, myName())) : []);
const bucketsOf = (projectId) => projectById(projectId)?.buckets || [];
const bucketById = (projectId, bucketId) => bucketsOf(projectId).find((b) => b.id === bucketId);

// Devuelve el depósito si existe en el proyecto; si no, el primero del proyecto
function validBucketId(projectId, bucketId) {
  if (projectId && !projectById(projectId)) return bucketId;   // proyecto de otra persona: no se toca
  const buckets = bucketsOf(projectId);
  return buckets.some((b) => b.id === bucketId) ? bucketId : (buckets[0]?.id || '');
}

// Orden manual dentro de un depósito (el que eliges al arrastrar)
function sortByOrder(list) {
  return list.slice().sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

function bucketTasks(projectId, bucketId, done = false) {
  return data.tasks.filter((t) => t.projectId === projectId && t.bucketId === bucketId && t.done === done);
}

function sortTasks(list) {
  return list.slice().sort((a, b) =>
    (a.date || '9999').localeCompare(b.date || '9999') ||
    (a.time || '99').localeCompare(b.time || '99') ||
    a.priority - b.priority ||
    a.createdAt - b.createdAt);
}

function todayTasks() {
  const t = todayStr();
  return pending().filter((x) => x.date && x.date <= t);
}

function upcomingTasks() {
  const t = todayStr(), end = addDays(t, 7);
  return pending().filter((x) => x.date && x.date >= t && x.date <= end);
}


/* =====================================================================
   4. ACCIONES (crear, editar, completar, borrar)
   ===================================================================== */

function addTask(fields) {
  const task = {
    id: uid(), title: '', notes: '', projectId: data.projects[0]?.id || '', bucketId: '',
    date: '', time: '', priority: 3, done: false,
    createdAt: Date.now(), completedAt: null,
    reminder: null, reminderSent: false, snoozeUntil: null, steps: [], ...fields,
  };
  task.bucketId = validBucketId(task.projectId, task.bucketId);
  dropEmptyLists(task);
  cleanEventKeys(task);
  // Como en Planner, la tarea nueva aparece arriba de su depósito
  const orders = bucketTasks(task.projectId, task.bucketId).map((t) => t.order);
  task.order = orders.length ? Math.min(...orders) - 1 : 0;
  data.tasks.push(task);
  saveData();
  render();
  return task;
}

// Una tarea no guarda datos de evento (y un evento no guarda los vacíos)
function cleanEventKeys(task) {
  const keys = ['labelId', 'endTime', 'location', 'repeatFrom', 'labelName', 'labelColor', 'meetingUrl'];
  if (task.type !== 'event') { delete task.type; keys.forEach((k) => delete task[k]); return; }
  for (const k of keys) if (task[k] === '' || task[k] == null) delete task[k];
  if (task.labelId === undefined) task.labelId = '';
  const label = labelById(task.labelId);
  if (label) { task.labelName = label.name; task.labelColor = label.color; }
}

function updateTask(id, fields) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) return;
  Object.assign(task, fields);
  task.bucketId = validBucketId(task.projectId, task.bucketId);
  dropEmptyLists(task);
  cleanEventKeys(task);
  saveData();
  render();
}

// Mueve una tarea a un depósito, justo antes de otra tarea (o al final)
function moveTask(id, bucketId, beforeId) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) return;
  task.bucketId = bucketId;
  const list = sortByOrder(bucketTasks(task.projectId, bucketId).filter((t) => t.id !== id));
  let index = beforeId ? list.findIndex((t) => t.id === beforeId) : -1;
  if (index < 0) index = list.length;
  list.splice(index, 0, task);
  list.forEach((t, i) => { t.order = i; });
  saveData();
  render();
}

// ---------- Depósitos ----------
function addBucket(projectId, name) {
  const p = projectById(projectId);
  if (!p || !name.trim()) return;
  p.buckets.push(newBucket(name.trim().slice(0, 60)));
  saveData();
}

function renameBucket(projectId, bucketId, name) {
  const b = bucketById(projectId, bucketId);
  if (b && name.trim()) b.name = name.trim().slice(0, 60);
  saveData();
}

function moveBucket(projectId, bucketId, step) {
  const buckets = bucketsOf(projectId);
  const i = buckets.findIndex((b) => b.id === bucketId);
  const j = i + step;
  if (i < 0 || j < 0 || j >= buckets.length) return;
  [buckets[i], buckets[j]] = [buckets[j], buckets[i]];
  saveData();
  render();
}

function deleteBucket(projectId, bucketId) {
  const p = projectById(projectId);
  if (!p || p.buckets.length < 2) return;
  const bucket = bucketById(projectId, bucketId);
  const target = p.buckets.find((b) => b.id !== bucketId);
  const tasks = data.tasks.filter((t) => t.projectId === projectId && t.bucketId === bucketId);
  const msg = tasks.length
    ? `¿Eliminar el depósito «${bucket.name}»?\n\nSus ${tasks.length} tareas se moverán a «${target.name}».`
    : `¿Eliminar el depósito «${bucket.name}»?`;
  if (!confirm(msg)) return;
  // Las tareas no se pierden: pasan al final del primer depósito que queda
  const base = bucketTasks(projectId, target.id).length;
  sortByOrder(tasks).forEach((t, i) => { t.bucketId = target.id; t.order = base + i; });
  p.buckets = p.buckets.filter((b) => b.id !== bucketId);
  saveData();
  render();
}

function toggleTask(id) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) return;

  if (!task.done) {
    // Si se repite, al completarla se crea la siguiente de la serie
    const next = task.repeat && task.date ? spawnNextOccurrence(task) : null;
    updateTask(id, { done: true, completedAt: Date.now(), spawnedId: next?.id || null });
    if (next) showInfo(`🔁 Siguiente repetición: ${friendlyDate(next.date)}${next.time ? ' a las ' + next.time : ''}`);
    else if (task.repeat) showInfo('🏁 Esta era la última repetición de la serie.');
  } else {
    // Si la desmarcas, se quita la repetición que se había creado (si aún no la completaste)
    const spawned = task.spawnedId && data.tasks.find((t) => t.id === task.spawnedId);
    if (spawned && !spawned.done) data.tasks = data.tasks.filter((t) => t.id !== spawned.id);
    updateTask(id, { done: false, completedAt: null, spawnedId: null });
  }
}

// Crea la siguiente tarea de una serie, con la misma configuración y la nueva fecha
function spawnNextOccurrence(task) {
  const date = nextOccurrence(task.date, task.repeat);
  if (!date) return null;
  const copy = {
    ...task,
    id: uid(), date, done: false, completedAt: null, createdAt: Date.now(),
    reminderSent: false, snoozeUntil: null, spawnedId: null,
    repeat: { ...task.repeat, weekdays: task.repeat.weekdays ? [...task.repeat.weekdays] : undefined },
    // Los pasos se copian sin marcar, para empezar de nuevo en la siguiente repetición
    steps: (task.steps || []).map((s) => ({ id: uid(), title: s.title, done: false })),
  };
  if (!copy.repeat.weekdays) delete copy.repeat.weekdays;
  data.tasks.push(copy);
  return copy;
}

// Marca o desmarca un paso directamente desde la tarjeta
function toggleStep(taskId, stepId) {
  const task = data.tasks.find((t) => t.id === taskId);
  const step = task?.steps?.find((s) => s.id === stepId);
  if (!step) return;
  step.done = !step.done;
  saveData();
  render();
  if (step.done && !task.done && task.steps.every((s) => s.done)) {
    showInfo('✅ Completaste todos los pasos. Toca el círculo de la tarea para terminarla.');
  }
}

function deleteTask(id) {
  data.tasks = data.tasks.filter((t) => t.id !== id);
  saveData();
  render();
}

// Valores por defecto de una tarea nueva según la vista actual
function defaultsForView() {
  if (currentView === 'today') return { date: todayStr() };
  if (currentView === 'agenda') return { date: selectedDay };
  if (currentView.startsWith('project:')) return { projectId: currentView.slice(8) };
  if (currentView.startsWith('group:')) {
    const first = projectsOfGroup(currentView.slice(6))[0];
    if (first) return { projectId: first.id };
  }
  return {};
}


/* =====================================================================
   5. DIBUJAR LA PANTALLA
   ===================================================================== */

// Pequeño ayudante para crear elementos HTML de forma segura
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'color') el.style.setProperty('--c', v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

function dot(color) {
  const d = h('i', { class: 'dot' });
  d.style.background = color;
  return d;
}

// Íconos de AgendaX: grupo (personas), proyecto (carpeta) y tarea (cuadro con check)
function uiIcon(name) {
  return h('img', { class: 'ui-icon', src: `icons/ui/${name}.svg`, alt: '', 'aria-hidden': 'true' });
}

// Carpeta de proyecto: la pestaña de arriba toma el color del proyecto
const FOLDER_BODY = 'M12 32 q0-12 12-12 h21 q5 0 8 3 l7 7 h24 q12 0 12 12 v34 q0 12-12 12 H24 q-12 0-12-12 Z';
const FOLDER_TAB = 'M12 44 V32 q0-12 12-12 h21 q5 0 8 3 l7 7 h24 q12 0 12 12 v2 Z';
function folderIcon(color) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', 'ui-icon folder-icon');
  svg.setAttribute('aria-hidden', 'true');
  const part = (d, attrs) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
    svg.append(p);
  };
  part(FOLDER_BODY, { fill: '#fff' });
  part(FOLDER_TAB, { fill: safeColor(color) });
  part(FOLDER_BODY, { fill: 'none', stroke: '#787878', 'stroke-width': '7', 'stroke-linejoin': 'round' });
  return svg;
}

let lastRenderedView = null;
function render() {
  // Si sigues en la misma vista, se mantiene donde estabas (scroll y depósito del tablero)
  const sameView = lastRenderedView === currentView;
  const scrollY = contentEl.scrollTop;
  const boardX = contentEl.querySelector('.board')?.scrollLeft || 0;
  renderSidebar();
  renderHeader();
  renderContent();
  renderSelectBar();
  if (sameView) {
    const board = contentEl.querySelector('.board');
    if (board) board.scrollLeft = boardX;
    contentEl.scrollTop = scrollY;
  }
  lastRenderedView = currentView;
  if (currentView === 'agenda' && agendaMode === 'day') layoutEventBlocks();
  // Si hay un cuadro de texto abierto en el tablero, el cursor va directo ahí
  const inline = contentEl.querySelector('.bucket-input');
  if (inline && document.activeElement !== inline) inline.focus();
}

function renderSidebar() {
  document.querySelectorAll('#nav-views button').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === currentView));

  const setCount = (id, n) => { $(id).textContent = n || ''; };
  setCount('#count-today', todayTasks().length);
  setCount('#count-upcoming', upcomingTasks().length);
  setCount('#count-all', pending().length);
  const mineCount = assignedToMe().length;
  setCount('#count-mine', mineCount);
  $('#nav-mine').hidden = !mineCount && currentView !== 'mine';

  const projectButton = (p, nested) => {
    const n = pending().filter((t) => t.projectId === p.id).length;
    const btn = h('button', { class: (currentView === 'project:' + p.id ? 'active' : '') + (nested ? ' nested' : '') },
      h('span', { class: 'ico' }, folderIcon(p.color)),
      h('span', { class: 'label' }, p.name),
      sharedMark('project', p.id),
      h('span', { class: 'count' }, n || ''));
    btn.addEventListener('click', () => setView('project:' + p.id));
    return btn;
  };

  // Cada grupo es un encabezado que se puede abrir y cerrar, con sus proyectos debajo
  const groupBlocks = data.groups.map((g) => {
    const projects = projectsOfGroup(g.id);
    const ids = new Set(projects.map((p) => p.id));
    const n = pending().filter((t) => ids.has(t.projectId)).length;
    const toggle = h('button', {
      class: 'group-toggle', 'aria-expanded': String(!g.collapsed),
      'aria-label': g.collapsed ? `Mostrar proyectos de ${g.name}` : `Ocultar proyectos de ${g.name}`,
      onclick: () => { g.collapsed = !g.collapsed; saveData(); renderSidebar(); },
    }, g.collapsed ? '▸' : '▾');
    const head = h('button', { class: 'group-name' + (currentView === 'group:' + g.id ? ' active' : '') },
      h('span', { class: 'ico' }, uiIcon('grupo')),
      h('span', { class: 'label' }, g.name),
      sharedMark('group', g.id),
      h('span', { class: 'count' }, n || ''));
    head.addEventListener('click', () => setView('group:' + g.id));
    return h('div', { class: 'group-block' },
      h('div', { class: 'group-row' }, toggle, head),
      g.collapsed ? null : (projects.length
        ? projects.map((p) => projectButton(p, true))
        : h('div', { class: 'group-empty' }, 'Sin proyectos')));
  });

  const loose = projectsOfGroup('');
  // (replaceChildren escribiría "null" como texto, por eso el título "Sin grupo" va aparte)
  const looseTitle = data.groups.length && loose.length
    ? [h('div', { class: 'group-loose-title' }, 'Sin grupo')] : [];
  $('#nav-projects').replaceChildren(
    ...groupBlocks,
    ...looseTitle,
    ...loose.map((p) => projectButton(p, false)));
}

function renderHeader() {
  let title = '', subtitle = '';
  const t = todayStr();
  switch (currentView) {
    case 'today': title = 'Hoy'; subtitle = capitalize(fmtLong.format(new Date())); break;
    case 'upcoming': title = 'Próximos 7 días'; subtitle = `${friendlyDate(t)} – ${friendlyDate(addDays(t, 7))}`; break;
    case 'agenda': title = 'Agenda'; subtitle = { month: 'Toca un día para verlo en detalle', week: 'Toca un día para verlo por horas', day: 'Tus tareas por hora' }[agendaMode]; break;
    case 'all': title = 'Todas las tareas'; subtitle = `${pending().length} pendientes`; break;
    case 'admin': title = 'Panel de cuentas'; subtitle = 'Cómo crece AgendaX (solo lo ves tú)'; break;
    case 'mine': title = 'Asignadas a mí'; subtitle = `${assignedToMe().length} pendientes`; break;
    case 'tracking': title = 'Seguimiento'; subtitle = 'Cumplimiento de las tareas asignadas · ' + TRACK_PERIODS.find(([v]) => v === trackPeriod)[1].toLowerCase(); break;
    case 'done': title = 'Completadas'; subtitle = `${data.tasks.filter((x) => x.done).length} tareas terminadas`; break;
    default: if (currentView.startsWith('group:')) {
      const g = groupById(currentView.slice(6));
      const projects = g ? projectsOfGroup(g.id) : [];
      const ids = new Set(projects.map((p) => p.id));
      title = g ? g.name : 'Grupo';
      subtitle = g ? `Grupo · ${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'} · ` +
        `${pending().filter((x) => ids.has(x.projectId)).length} pendientes` : '';
    } else {
      const p = projectById(currentView.slice(8));
      const g = p && groupById(p.groupId);
      title = p ? p.name : 'Proyecto';
      subtitle = p ? `${g ? 'Grupo ' + g.name + ' · ' : ''}${pending().filter((x) => x.projectId === p.id).length} pendientes` : '';
    }
  }
  $('#view-title').textContent = title;
  $('#view-subtitle').textContent = subtitle;
  document.title = `${title} · AgendaX`;
}

// Tarjeta de un evento: sin cuadro para completar; color e ícono de su etiqueta
/* ---------- Enlace de la reunión (Zoom, Meet, Teams…) ---------- */
// Solo enlaces https válidos: así nadie puede meter algo peligroso en un evento compartido
function safeUrl(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 600) return null;
  try {
    const u = new URL(text.trim());
    return u.protocol === 'https:' && u.hostname.includes('.') ? u : null;
  } catch { return null; }
}
const MEETING_APPS = [
  [/(^|\.)zoom\.(us|com)$/, 'Zoom'], [/^meet\.google\.com$/, 'Meet'],
  [/(^|\.)teams\.(microsoft|live)\.com$/, 'Teams'], [/(^|\.)webex\.com$/, 'Webex'],
  [/^(chat\.whatsapp\.com|wa\.me|call\.whatsapp\.com)$/, 'WhatsApp'], [/(^|\.)jit\.si$/, 'Jitsi'],
];
const meetingApp = (u) => MEETING_APPS.find(([re]) => re.test(u.hostname))?.[1] || '';
const hostOf = (u) => u.hostname.replace(/^www\./, '');
// Botón "🎥 Unirse a Zoom" (se abre la app de Zoom si está instalada)
function joinButton(task, compact = false) {
  const u = isEvent(task) && safeUrl(task.meetingUrl);
  if (!u) return null;
  const app = meetingApp(u);
  return h('a', {
    class: 'join-btn' + (compact ? ' compact' : ''), href: u.href, target: '_blank', rel: 'noopener noreferrer',
    title: 'Abrir ' + hostOf(u), onclick: (e) => e.stopPropagation(),
  }, compact ? '🎥' : `🎥 Unirse${app ? ' a ' + app : ''}`, compact ? null : h('small', null, hostOf(u)));
}
// Texto con los enlaces https convertidos en enlaces tocables
function linkify(text) {
  const parts = String(text).split(/(https:\/\/[^\s<>"]+)/g);
  return parts.map((part, i) => {
    if (i % 2 === 0) return part;
    const clean = part.replace(/[.,;:)!?]+$/, '');
    const u = safeUrl(clean);
    const rest = part.slice(clean.length);
    if (!u) return part;
    return [h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', class: 'note-link',
      onclick: (e) => e.stopPropagation() }, clean), rest];
  }).flat();
}

function eventItem(task) {
  const li = h('li', { class: 'task event-card' },
    h('span', { class: 'event-dot', 'aria-hidden': 'true' }, calIcon(task.date)),
    h('div', { class: 'task-body', onclick: () => openDetail(task.id) },
      h('div', { class: 'task-title' }, task.title),
      task.notes ? h('div', { class: 'task-notes' }, ...linkify(task.notes)) : null,
      joinButton(task),
      h('div', { class: 'task-meta' },
        h('span', { class: 'chip' }, '🕒 ' + timeRange(task)),
        labelName(task) ? h('span', { class: 'chip label-chip' }, h('span', { class: 'label-swatch' }), labelName(task)) : null,
        task.location ? h('span', { class: 'chip' }, (isVirtualPlace(task) ? '💻 ' : '📍 ') + task.location) : null,
        task.repeat ? h('span', { class: 'chip', title: describeRepeat(task.repeat) }, '🔁 ' + shortRepeat(task.repeat)) : null,
        isMine('task', task.id) ? null : h('span', { class: 'chip shared-chip', title: 'Creado por ' + ownerOf('task', task.id) }, '✍️ ' + ownerOf('task', task.id)),
        isMine('task', task.id) && itemMeta('task', task.id)?.shared ? h('span', { class: 'chip shared-chip' }, '👥 Compartido') : null,
        reminderChip(task))));
  li.style.setProperty('--label', labelColor(task));
  return li;
}

// Tarjeta en modo selección: tocarla la marca o desmarca
function selectItem(task) {
  const p = projectById(task.projectId);
  const ok = selectable(task);
  const on = selectedTasks.has(task.id);
  return h('li', {
    class: `task select-item${on ? ' selected' : ''}${ok ? '' : ' not-selectable'}`, 'data-id': task.id,
    onclick: () => { if (ok) toggleSelected(task.id); else showInfo('Solo puedes compartir tus propias tareas pendientes.'); },
  },
    h('span', { class: 'select-box', 'aria-hidden': 'true' }, on ? '✓' : ''),
    h('div', { class: 'task-body' },
      h('div', { class: 'task-title' }, task.title),
      h('div', { class: 'task-meta' },
        task.date ? h('span', { class: 'chip' }, miniCal(), friendlyDate(task.date)) : null,
        p && !currentView.startsWith('project:') ? h('span', { class: 'chip' }, folderIcon(p.color), p.name) : null,
        ok ? null : h('span', { class: 'chip' }, isMine('task', task.id) ? '✅ completada' : '✍️ de ' + ownerOf('task', task.id)))));
}

/* ---------- Seleccionar varias tareas (para compartirlas juntas) ---------- */
let selecting = false;
const selectedTasks = new Set();
const SELECT_VIEWS = ['today', 'upcoming', 'all', 'mine'];
const canSelectHere = () => SELECT_VIEWS.includes(currentView) || currentView.startsWith('project:') || currentView.startsWith('group:');
const selectable = (t) => !t.done && isMine('task', t.id);
function setSelecting(on) {
  selecting = on;
  selectedTasks.clear();
  render();
}
function toggleSelected(id) {
  if (selectedTasks.has(id)) selectedTasks.delete(id); else selectedTasks.add(id);
  render();
}
function renderSelectBar() {
  const bar = $('#select-bar');
  if (selecting && !canSelectHere()) { selecting = false; selectedTasks.clear(); }
  $('#btn-select').hidden = !canSelectHere() || typeof syncState === 'undefined' || !syncState;
  $('#btn-select').textContent = selecting ? '✕ Cancelar' : '☑ Seleccionar';
  bar.hidden = !selecting;
  document.body.classList.toggle('selecting', selecting);
  if (!selecting) return;
  const n = selectedTasks.size;
  $('#select-count').textContent = n ? `${n} ${n === 1 ? 'tarea seleccionada' : 'tareas seleccionadas'}` : 'Toca las tareas que quieres compartir';
  $('#select-share').disabled = !n;
}

function taskItem(task) {
  if (isEvent(task)) return eventItem(task);
  if (selecting) return selectItem(task);
  const p = projectById(task.projectId);
  const overdue = !task.done && task.date && task.date < todayStr();
  return h('li', { class: `task prio-${task.priority}${task.done ? ' done' : ''}` },
    h('button', {
      class: 'check',
      'aria-label': task.done ? 'Marcar como pendiente' : 'Completar tarea',
      onclick: () => toggleTask(task.id),
    }),
    h('div', { class: 'task-body', onclick: () => openDetail(task.id) },
      h('div', { class: 'task-title' }, task.title),
      task.notes ? h('div', { class: 'task-notes' }, ...linkify(task.notes)) : null,
      h('div', { class: 'task-meta' },
        task.date ? h('span', { class: 'chip' + (overdue ? ' overdue' : '') },
          miniCal(), friendlyDate(task.date) + (task.time ? ' · ' + task.time : '')) : null,
        p && !currentView.startsWith('project:') ? h('span', { class: 'chip' }, folderIcon(p.color),
          p.name + (p.buckets.length > 1 ? ' › ' + (bucketById(p.id, task.bucketId)?.name || '') : '')) : null,
        task.priority < 3 ? h('span', { class: 'chip' }, PRIORITY_LABEL[task.priority]) : null,
        task.assignees ? h('span', { class: 'chip assign-chip' + (hasName(task.assignees, myName()) ? ' to-me' : ''), title: 'Asignada a' },
          '👤 ' + nameList(task.assignees)) : null,
        isMine('task', task.id) ? null : h('span', { class: 'chip shared-chip', title: 'Creada por ' + ownerOf('task', task.id) }, '✍️ ' + ownerOf('task', task.id)),
        task.hiddenFrom ? h('span', { class: 'chip hidden-chip', title: 'Estas personas no ven esta tarea' }, '🙈 Oculta a ' + nameList(task.hiddenFrom)) : null,
        isMine('task', task.id) && itemMeta('task', task.id)?.shared ? h('span', { class: 'chip shared-chip' }, '👥 Compartida') : null,
        stepsChip(task),
        task.repeat && !task.done ? h('span', { class: 'chip', title: describeRepeat(task.repeat) },
          '🔁 ' + shortRepeat(task.repeat)) : null,
        reminderChip(task)),
      stepsChecklist(task)));
}

// Contador de pasos ("1 de 3"); al tocarlo se abre o cierra la lista en la tarjeta
function stepsChip(task) {
  const steps = task.steps || [];
  if (!steps.length) return null;
  const done = steps.filter((s) => s.done).length;
  const open = expandedSteps.has(task.id);
  return h('button', {
    type: 'button',
    class: 'chip chip-btn' + (done === steps.length ? ' all-done' : ''),
    'aria-expanded': open ? 'true' : 'false',
    title: open ? 'Ocultar pasos' : 'Ver pasos',
    onclick: (e) => {
      e.stopPropagation();
      if (open) expandedSteps.delete(task.id); else expandedSteps.add(task.id);
      render();
    },
  }, `☑ ${done} de ${steps.length} ${open ? '▴' : '▾'}`);
}

function stepsChecklist(task) {
  if (!expandedSteps.has(task.id) || !task.steps?.length) return null;
  return h('ul', { class: 'card-steps', onclick: (e) => e.stopPropagation() },
    task.steps.map((s) => {
      const box = h('input', { type: 'checkbox', 'aria-label': s.title });
      box.checked = s.done;
      box.addEventListener('change', () => toggleStep(task.id, s.id));
      return h('li', { class: s.done ? 'done' : '' }, h('label', null, box, h('span', null, s.title)));
    }));
}

function group(title, tasks, opts = {}) {
  return h('div', { class: 'group' },
    h('div', { class: 'group-header' + (opts.overdue ? ' overdue' : '') },
      opts.color ? folderIcon(opts.color) : null,
      title, h('span', { class: 'muted' }, String(tasks.length))),
    h('ul', { class: 'task-list' }, tasks.map(taskItem)));
}

function emptyState(icon, text) {
  return h('div', { class: 'empty' }, h('div', { class: 'big' }, icon), h('div', null, text));
}

/* ---------- Panel de cuentas (solo el administrador) ---------- */
let adminData = null;          // { at, data } o { error }
let adminLoading = false;
const fmtDay = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtWeek = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' });
function ago(ms) {
  if (!ms) return 'nunca';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return m <= 1 ? 'ahora' : `hace ${m} min`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `hace ${hrs} h`;
  const d = Math.round(hrs / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}
function loadAdmin() {
  if (adminLoading || typeof api !== 'function') return;
  adminLoading = true;
  api('admin/resumen')
    .then((data) => { adminData = { at: Date.now(), data }; })
    .catch((err) => { adminData = { at: Date.now(), error: err.message }; })
    .finally(() => { adminLoading = false; if (currentView === 'admin') render(); });
}
function renderAdmin() {
  if (!adminData || Date.now() - adminData.at > 60_000) loadAdmin();
  if (!adminData) return h('div', { class: 'empty' }, 'Cargando…');
  if (adminData.error) return emptyState('🔒', adminData.error);
  const d = adminData.data;
  const tile = (n, label) => h('div', { class: 'stat-tile' }, h('div', { class: 'stat-n' }, String(n)), h('div', { class: 'stat-label' }, label));
  // Gráfico: cuentas nuevas por semana (una sola serie, barras finas)
  const max = Math.max(1, ...d.weeks.map((w) => w.n));
  const bars = h('div', { class: 'week-bars', role: 'img', 'aria-label': 'Cuentas nuevas por semana, últimas 12 semanas' },
    d.weeks.map((w, i) => {
      const label = `Semana al ${fmtWeek.format(new Date(w.end))}: ${w.n} ${w.n === 1 ? 'cuenta nueva' : 'cuentas nuevas'}`;
      const bar = h('div', { class: 'week-bar' + (w.n ? '' : ' zero') });
      bar.style.height = w.n ? `${Math.max(4, (w.n / max) * 100)}%` : '2px';
      return h('div', { class: 'week-col', title: label, tabindex: '0', 'aria-label': label },
        h('div', { class: 'week-value' }, i === d.weeks.length - 1 || w.n === max ? String(w.n) : ''),
        h('div', { class: 'week-track' }, bar),
        h('div', { class: 'week-x' }, i % 3 === 2 || i === d.weeks.length - 1 ? fmtWeek.format(new Date(w.end)) : ''));
    }));
  const rows = d.users.map((u) => h('tr', null,
    h('td', null, h('strong', null, u.name), h('div', { class: 'muted small' }, u.phone ? '+' + u.phone : 'sin celular')),
    h('td', null, fmtDay.format(new Date(u.createdAt))),
    h('td', null, u.invitedBy || '—'),
    h('td', null, ago(u.lastSeen)),
    h('td', { class: 'num' }, String(u.projects)),
    h('td', { class: 'num' }, String(u.tasks)),
    h('td', { class: 'num' }, `${u.sharesOut} / ${u.sharesIn}`)));
  const mb = (d.dbBytes || 0) / 1048576;
  return h('div', { class: 'admin' },
    h('div', { class: 'stat-row' },
      tile(d.total, 'cuentas en total'), tile(d.new7, 'nuevas esta semana'),
      tile(d.new30, 'nuevas en 30 días'), tile(d.active7, 'usaron la app esta semana')),
    h('section', { class: 'admin-card backup-card' },
      h('h3', null, '💾 Copia de seguridad'),
      h('p', null, 'La base de datos ocupa ', h('strong', null, mb < 0.1 ? 'menos de 0,1 MB' : mb.toFixed(1).replace('.', ',') + ' MB'), '.'),
      h('p', { class: 'muted small' }, 'La copia tiene los datos de todas las cuentas (nombres, celulares y tareas). ' +
        'Guárdala en un disco que solo tú uses; no la compartas ni la subas a internet. Recomendado: una vez por semana.'),
      h('a', { class: 'btn primary', href: '/api/admin/copia', download: '' }, '⬇️ Descargar copia')),
    h('section', { class: 'admin-card' }, h('h3', null, 'Cuentas nuevas por semana'), bars),
    h('section', { class: 'admin-card' }, h('h3', null, 'Cuentas'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'admin-table' },
        h('thead', null, h('tr', null, ...['Nombre', 'Se registró', 'Invitado por', 'Último uso', 'Proyectos', 'Tareas', 'Comparte / recibe']
          .map((t) => h('th', null, t)))),
        h('tbody', null, rows)))),
    h('p', { class: 'hint' }, 'Solo se muestran datos de las cuentas, nunca el contenido de las tareas de nadie.'));
}

// "Compartido con": los nombres de las personas que ven el proyecto
function peopleBar(p) {
  loadPeople(p.id);
  const info = projectPeople[p.id];
  const others = (info?.people || []).filter((n) => !sameName(n, myName()));
  if (!others.length) return null;
  return h('div', { class: 'people-bar' },
    h('span', { class: 'muted' }, '👥 Compartido con'),
    ...(info.people || []).map((n) => h('span', { class: 'person' + (sameName(n, info.owner) ? ' owner' : '') },
      (sameName(n, info.owner) ? '👑 ' : '') + displayName(n) + (sameName(n, myName()) ? ' (tú)' : ''))));
}

/* ---------- Filtro por persona (proyectos y Agenda) ---------- */
// Valores: '' = todos, 'me' = lo mío, 'none' = sin asignar, o el usuario de una persona
const PERSON_KEYS = { projects: 'agendax-persona-proyectos', agenda: 'agendax-persona-agenda' };
const personFilter = {
  projects: localStorage.getItem(PERSON_KEYS.projects) || '',
  agenda: localStorage.getItem(PERSON_KEYS.agenda) || '',
};
function setPersonFilter(where, value) {
  personFilter[where] = value;
  localStorage.setItem(PERSON_KEYS[where], value);
  render();
}

function matchesPerson(t, f) {
  if (!f) return true;
  if (isEvent(t)) {
    if (f === 'me') return true;                              // tus eventos y los que te compartieron
    if (f === 'none') return false;
    return sameName(itemMeta('task', t.id)?.owner || '', f);  // eventos que creó esa persona
  }
  const assigned = Array.isArray(t.assignees) && t.assignees.length > 0;
  if (f === 'me') return assigned ? hasName(t.assignees, myName()) : isMine('task', t.id);
  if (f === 'none') return !assigned;
  return hasName(t.assignees, f);
}

// Personas para el filtro: las de los proyectos compartidos y las que tienen tareas asignadas
function knownPeople(tasks, projectIds = []) {
  const names = new Map();
  const add = (n) => { if (n && !sameName(n, myName()) && ![...names.keys()].some((k) => sameName(k, n))) names.set(n, displayName(n)); };
  for (const id of projectIds) peopleOf(id).forEach(add);
  for (const t of tasks) (t.assignees || []).forEach(add);
  return [...names].sort((a, b) => a[1].localeCompare(b[1]));
}

const personLabel = (f) => (f === 'me' ? 'Lo mío' : f === 'none' ? 'Sin asignar' : displayName(f));

function personSelect(where, people) {
  const value = personFilter[where];
  const sel = h('select', { class: 'person-select' + (value ? ' active' : ''), 'aria-label': 'Filtrar por persona' },
    h('option', { value: '' }, '👤 Todos'),
    h('option', { value: 'me' }, '🙋 Lo mío'),
    h('option', { value: 'none' }, '⚪ Sin asignar'),
    people.length ? h('optgroup', { label: 'Delegado a' }, people.map(([n, label]) => h('option', { value: n }, '👤 ' + label))) : null);
  // Si la persona elegida ya no está en la lista, igual se muestra
  if (value && !['me', 'none'].includes(value) && !people.some(([n]) => n === value)) sel.append(h('option', { value }, '👤 ' + displayName(value)));
  sel.value = value;
  sel.addEventListener('change', () => setPersonFilter(where, sel.value));
  return sel;
}

function filterBanner(where) {
  const f = personFilter[where];
  if (!f) return null;
  return h('div', { class: 'filter-banner', role: 'status' },
    h('span', null, '🔎 Mostrando: ', h('strong', null, personLabel(f))),
    h('button', { type: 'button', class: 'link-btn', onclick: () => setPersonFilter(where, '') }, 'Quitar filtro'));
}
const byPerson = (where) => (t) => matchesPerson(t, personFilter[where]);

// Vista "Por persona": una columna por cada persona con sus tareas del proyecto
function renderPeopleBoard(p) {
  const tasks = sortTasks(pending().filter((t) => t.projectId === p.id));
  const people = knownPeople(tasks, [p.id]);
  const columns = [
    ['none', '⚪ Sin asignar', []],
    ...(myName() ? [[myName(), '🙋 ' + displayName(myName()) + ' (tú)', [myName()]]] : []),
    ...people.map(([n, label]) => [n, '👤 ' + label, [n]]),
  ];
  const board = h('div', { class: 'board' });
  for (const [key, title, assignees] of columns) {
    const list = tasks.filter((t) => (key === 'none' ? !(t.assignees?.length) : hasName(t.assignees, key)));
    board.append(h('section', { class: 'bucket', 'aria-label': title },
      h('div', { class: 'bucket-header' }, h('span', { class: 'bucket-name static' }, title),
        h('span', { class: 'bucket-count' }, String(list.length))),
      h('button', { class: 'add-task-btn',
        onclick: () => openTaskDialog(null, { projectId: p.id, assignees }) }, '＋ Agregar tarea'),
      list.length ? h('ul', { class: 'task-list bucket-list' }, list.map(taskItem))
        : h('p', { class: 'muted small' }, 'Nada pendiente.')));
  }
  return board;
}

/* =====================================================================
   SEGUIMIENTO: cumplimiento de las tareas asignadas, por persona
   ===================================================================== */
const TRACK_KEY = 'agendax-seguimiento-periodo';
const TRACK_PERIODS = [['week', 'Esta semana'], ['month', 'Este mes'], ['3m', 'Últimos 3 meses'], ['all', 'Todo']];
let trackPeriod = TRACK_PERIODS.some(([v]) => v === localStorage.getItem(TRACK_KEY)) ? localStorage.getItem(TRACK_KEY) : 'month';
const dayOf = (ms) => (ms ? toDateStr(new Date(ms)) : '');

// Rango del período elegido [desde, hasta]
function trackRange() {
  const t = todayStr(), d = parseDate(t);
  if (trackPeriod === 'week') { const from = weekStartOf(t); return [from, addDays(from, 6)]; }
  if (trackPeriod === 'month') return [toDateStr(new Date(d.getFullYear(), d.getMonth(), 1)), toDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
  if (trackPeriod === '3m') return [addDays(t, -90), addDays(t, 7)];
  return ['0000-00-00', '9999-99-99'];
}
// Día con el que una tarea entra al período: su fecha; si no tiene, cuando se terminó o se creó
const trackDay = (t) => t.date || dayOf(t.completedAt) || dayOf(t.createdAt);

// Las 4 medidas para un grupo de tareas
function trackStats(tasks) {
  const today = todayStr(), soon = addDays(today, 7);
  const [from, to] = trackRange();
  const inPeriod = tasks.filter((t) => { const d = trackDay(t); return d >= from && d <= to; });
  const done = inPeriod.filter((t) => t.done);
  const doneDated = done.filter((t) => t.date && t.completedAt);
  const onTime = doneDated.filter((t) => dayOf(t.completedAt) <= t.date);
  const overdue = tasks.filter((t) => !t.done && t.date && t.date < today);
  const dueSoon = tasks.filter((t) => !t.done && t.date && t.date >= today && t.date <= soon);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  const st = {
    total: inPeriod, done, onTime, doneDated, overdue, dueSoon,
    progress: pct(done.length, inPeriod.length), onTimePct: pct(onTime.length, doneDated.length),
  };
  // Semáforo
  if (st.onTimePct === null && !overdue.length) st.light = inPeriod.length ? 'green' : 'none';
  else if ((st.onTimePct !== null && st.onTimePct < 60) || overdue.length >= 3) st.light = 'red';
  else if ((st.onTimePct !== null && st.onTimePct < 80) || overdue.length >= 1) st.light = 'yellow';
  else st.light = 'green';
  return st;
}
const LIGHTS = { green: ['🟢', 'Bien'], yellow: ['🟡', 'Atención'], red: ['🔴', 'Necesita ayuda'], none: ['⚪', 'Sin datos'] };

// Tareas (no eventos) de unos proyectos
const trackTasks = (projectIds) => { const ids = new Set(projectIds); return data.tasks.filter((t) => !isEvent(t) && ids.has(t.projectId)); };

// Filas por persona: tú, cada persona con tareas y "Sin asignar"
function peopleRows(tasks) {
  const names = [];
  const add = (n) => { if (n && !names.some((k) => sameName(k, n))) names.push(n); };
  tasks.forEach((t) => (t.assignees || []).forEach(add));
  names.sort((a, b) => (sameName(a, myName()) ? -1 : sameName(b, myName()) ? 1 : displayName(a).localeCompare(displayName(b))));
  const rows = names.map((n) => ({
    label: sameName(n, myName()) ? displayName(n) + ' (tú)' : displayName(n),
    stats: trackStats(tasks.filter((t) => hasName(t.assignees, n))),
  }));
  const none = tasks.filter((t) => !(t.assignees?.length));
  if (none.length) rows.push({ label: 'Sin asignar', unassigned: true, stats: trackStats(none) });
  return rows;
}

// Ventana con las tareas detrás de un número
function openTrackList(title, tasks) {
  const dlg = $('#track-dialog');
  $('#track-title').textContent = title;
  $('#track-list').replaceChildren(...(tasks.length
    ? [h('ul', { class: 'task-list' }, sortTasks(tasks).map(taskItem))]
    : [h('p', { class: 'muted' }, 'No hay tareas aquí.')]));
  if (!dlg.open) dlg.showModal();
}

function trackTable(rows, { firstCol = 'Persona', total = null } = {}) {
  const num = (list, label, who, cls = '') => list.length
    ? h('button', { type: 'button', class: 'track-num ' + cls, title: 'Ver cuáles',
      onclick: () => openTrackList(`${label} · ${who}`, list) }, String(list.length))
    : h('span', { class: 'track-zero' }, '0');
  const line = (r, isTotal = false) => {
    const s = r.stats, [icon, word] = r.unassigned ? ['⚪', 'Sin asignar'] : LIGHTS[s.light];
    return h('tr', { class: isTotal ? 'track-total' : '' },
      h('th', { scope: 'row' },
        h('span', { class: 'track-light', title: word, 'aria-label': word }, isTotal ? '' : icon),
        r.link ? h('button', { type: 'button', class: 'link-btn', onclick: r.link }, r.label + ' ›') : r.label),
      h('td', null,
        h('button', { type: 'button', class: 'track-progress', title: 'Ver las tareas del período',
          onclick: () => openTrackList(`Tareas del período · ${r.label}`, s.total) },
          h('span', null, `${s.done.length}/${s.total.length}`, s.progress === null ? '' : h('small', null, ` · ${s.progress} %`)),
          h('span', { class: 'track-bar' }, h('span', { style: `width:${s.progress || 0}%` })))),
      h('td', { class: 'track-pct ' + (s.onTimePct === null ? '' : s.onTimePct >= 80 ? 'good' : s.onTimePct >= 60 ? 'warn' : 'bad') },
        s.onTimePct === null ? '—' : h('button', { type: 'button', class: 'track-num plain', title: 'Ver las hechas a tiempo',
          onclick: () => openTrackList(`Hechas a tiempo · ${r.label}`, s.onTime) }, s.onTimePct + ' %')),
      h('td', null, num(s.overdue, 'Atrasadas', r.label, 'bad')),
      h('td', null, num(s.dueSoon, 'Vencen en 7 días', r.label)));
  };
  return h('div', { class: 'track-wrap' }, h('table', { class: 'track-table' },
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, firstCol), h('th', { scope: 'col' }, 'Avance'),
      h('th', { scope: 'col', title: 'Hechas en o antes de su fecha' }, 'A tiempo'),
      h('th', { scope: 'col' }, 'Atrasadas'), h('th', { scope: 'col', title: 'Vencen en los próximos 7 días' }, 'Por vencer'))),
    h('tbody', null, rows.map((r) => line(r)), total ? line(total, true) : null)));
}

function trackToolbar() {
  const sel = h('select', { class: 'person-select', 'aria-label': 'Período',
    onchange: (e) => { trackPeriod = e.target.value; localStorage.setItem(TRACK_KEY, trackPeriod); render(); } },
  TRACK_PERIODS.map(([v, label]) => h('option', { value: v }, '📆 ' + label)));
  sel.value = trackPeriod;
  return sel;
}

const TRACK_HELP = h('details', { class: 'track-help' },
  h('summary', null, '¿Cómo se mide?'),
  h('ul', null,
    h('li', null, h('strong', null, 'Avance: '), 'tareas hechas de las que tiene en el período.'),
    h('li', null, h('strong', null, 'A tiempo: '), 'de las hechas que tenían fecha, cuántas se terminaron en o antes de esa fecha.'),
    h('li', null, h('strong', null, 'Atrasadas: '), 'pendientes con la fecha ya pasada (hoy, sin importar el período).'),
    h('li', null, h('strong', null, 'Por vencer: '), 'pendientes que vencen en los próximos 7 días.'),
    h('li', null, '🟢 80 % o más a tiempo y nada atrasado · 🟡 60–79 % o 1–2 atrasadas · 🔴 menos de 60 % o 3 o más atrasadas.'),
    h('li', null, 'Sin fecha: cuenta en el avance, no en "a tiempo". Con varias personas: cuenta para cada una. Solo cuenta lo que se marca como hecho.')));

function renderTracking(projectIds, { byProject = null } = {}) {
  const tasks = trackTasks(projectIds);
  const nodes = [];
  if (!tasks.length) return [emptyState('📊', 'Aún no hay tareas para medir aquí.')];
  nodes.push(h('h3', { class: 'track-h' }, '👥 Por persona'));
  nodes.push(trackTable(peopleRows(tasks), { total: { label: 'Total', stats: trackStats(tasks) } }));
  if (byProject?.length) {
    nodes.push(h('h3', { class: 'track-h' }, '📁 Por proyecto'));
    nodes.push(trackTable(byProject.map((p) => ({
      label: p.name, link: () => { projectLayout = 'stats'; localStorage.setItem(LAYOUT_KEY, 'stats'); setView('project:' + p.id); },
      stats: trackStats(trackTasks([p.id])),
    })), { firstCol: 'Proyecto' }));
  }
  nodes.push(TRACK_HELP);
  return nodes;
}

function renderContent() {
  const nodes = [];
  const t = todayStr();

  if (currentView === 'today') {
    const overdue = sortTasks(pending().filter((x) => x.date && x.date < t));
    const today = sortTasks(pending().filter((x) => x.date === t));
    const events = eventsOn(t);
    if (events.length) nodes.push(group([miniCal(), 'Eventos de hoy'], events));
    if (overdue.length) nodes.push(group('Atrasadas', overdue, { overdue: true }));
    if (today.length) nodes.push(group('Para hoy', today));
    if (!overdue.length && !today.length && !events.length) nodes.push(emptyState('🎉', '¡Nada pendiente para hoy!'));

  } else if (currentView === 'upcoming') {
    const list = upcomingTasks();
    for (let i = 0; i <= 7; i++) {
      const day = addDays(t, i);
      const tasks = [...eventsOn(day), ...sortTasks(list.filter((x) => x.date === day))];
      if (tasks.length) nodes.push(group(friendlyDate(day), tasks));
    }
    if (!nodes.length) nodes.push(emptyState('🌤️', 'No tienes tareas ni eventos en los próximos 7 días.'));

  } else if (currentView === 'all') {
    for (const p of projectsInMenuOrder()) {
      const tasks = sortTasks(pending().filter((x) => x.projectId === p.id));
      const g = groupById(p.groupId);
      if (tasks.length) nodes.push(group((g ? g.name + ' › ' : '') + p.name, tasks, { color: p.color }));
    }
    const orphan = sortTasks(pending().filter((x) => !projectById(x.projectId)));
    const sharedOrphan = orphan.filter((x) => !isMine('task', x.id));
    const ownOrphan = orphan.filter((x) => isMine('task', x.id));
    if (sharedOrphan.length) nodes.push(group('Compartidas contigo', sharedOrphan));
    if (ownOrphan.length) nodes.push(group('Sin proyecto', ownOrphan));
    if (!nodes.length) nodes.push(emptyState('✨', 'No tienes tareas pendientes.'));

  } else if (currentView === 'admin') {
    nodes.push(renderAdmin());

  } else if (currentView === 'mine') {
    for (const p of projectsInMenuOrder()) {
      const tasks = sortTasks(assignedToMe().filter((x) => x.projectId === p.id));
      if (tasks.length) nodes.push(group(p.name, tasks, { color: p.color }));
    }
    const rest = sortTasks(assignedToMe().filter((x) => !projectById(x.projectId)));
    if (rest.length) nodes.push(group('Otras', rest));
    if (!nodes.length) nodes.push(emptyState('🙌', 'No tienes tareas asignadas.'));

  } else if (currentView === 'done') {
    const done = data.tasks.filter((x) => x.done).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
    if (done.length) {
      nodes.push(h('div', { class: 'content-actions' },
        h('button', { class: 'btn small', onclick: clearCompleted }, '🗑️ Borrar todas las completadas')));
      nodes.push(h('ul', { class: 'task-list' }, done.map(taskItem)));
    } else {
      nodes.push(emptyState('📭', 'Aún no has completado tareas.'));
    }

  } else if (currentView === 'agenda') {
    nodes.push(...renderAgenda());

  } else if (currentView === 'tracking') {
    nodes.push(h('div', { class: 'content-actions' }, trackToolbar()));
    const projects = projectsInMenuOrder();
    nodes.push(...renderTracking(projects.map((p) => p.id), { byProject: projects }));

  } else if (currentView.startsWith('group:')) {
    const g = groupById(currentView.slice(6));
    if (!g) { setView('today'); return; }
    const layout = ['list', 'stats'].includes(projectLayout) ? projectLayout : 'board';   // "Por persona" es solo para un proyecto
    const layoutBtn = (value, label) => h('button', {
      class: layout === value ? 'active' : '',
      'aria-pressed': String(layout === value),
      onclick: () => { projectLayout = value; localStorage.setItem(LAYOUT_KEY, value); render(); },
    }, label);
    nodes.push(h('div', { class: 'content-actions' },
      h('div', { class: 'view-switch', role: 'group', 'aria-label': 'Forma de ver el grupo' },
        layoutBtn('board', '🗂️ Tablero'), layoutBtn('list', '☰ Lista'), layoutBtn('stats', '📊 Seguimiento')),
      layout === 'stats' ? trackToolbar() : personSelect('projects', knownPeople(data.tasks.filter((x) => projectsOfGroup(g.id).some((p) => p.id === x.projectId)),
        projectsOfGroup(g.id).map((p) => p.id))),
      layout === 'board' ? null
        : h('button', { class: 'btn small', onclick: () => openProjectDialog(null, g.id) }, '＋ Nuevo proyecto'),
      h('button', { class: 'btn small', onclick: () => openGroupDialog(g.id) }, '✏️ Editar grupo'),
      h('button', { class: 'btn small', onclick: () => openShareDialog('group', g.id) }, '👥 Compartir')));
    const projects = projectsOfGroup(g.id);
    const fb = layout === 'stats' ? null : filterBanner('projects');
    if (fb) nodes.push(fb);
    if (layout === 'stats') {
      nodes.push(...renderTracking(projects.map((p) => p.id), { byProject: projects }));
    } else if (layout === 'board') {
      nodes.push(renderGroupBoard(g, projects));
    } else for (const p of projects) {
      const tasks = sortTasks(pending().filter((x) => x.projectId === p.id)).filter(byPerson('projects'));
      const title = h('button', { class: 'link-btn group-project-link', onclick: () => setView('project:' + p.id) }, p.name + ' ›');
      nodes.push(tasks.length
        ? group(title, tasks, { color: p.color })
        : h('div', { class: 'group' }, h('div', { class: 'group-header' }, folderIcon(p.color), title,
            h('span', { class: 'muted' }, 'sin tareas pendientes'))));
    }
    if (!projects.length && layout === 'list') {
      nodes.push(emptyState('👥', 'Este grupo aún no tiene proyectos. Crea uno en la vista Tablero, o abre un proyecto, toca "Editar proyecto" y elige este grupo.'));
    }

  } else if (currentView.startsWith('project:')) {
    const id = currentView.slice(8);
    const p = projectById(id);
    if (!p) { setView('today'); return; }
    const layoutBtn = (value, label) => h('button', {
      class: projectLayout === value ? 'active' : '',
      'aria-pressed': String(projectLayout === value),
      onclick: () => { projectLayout = value; localStorage.setItem(LAYOUT_KEY, value); render(); },
    }, label);
    const projTasks = data.tasks.filter((x) => x.projectId === id);
    nodes.push(h('div', { class: 'content-actions' },
      h('div', { class: 'view-switch', role: 'group', 'aria-label': 'Forma de ver el proyecto' },
        layoutBtn('board', '🗂️ Tablero'), layoutBtn('list', '☰ Lista'), layoutBtn('people', '👥 Por persona'), layoutBtn('stats', '📊 Seguimiento')),
      projectLayout === 'stats' ? trackToolbar() : projectLayout === 'people' ? null : personSelect('projects', knownPeople(projTasks, [id])),
      h('button', { class: 'btn small', onclick: () => openProjectDialog(id) }, '✏️ Editar proyecto'),
      h('button', { class: 'btn small', onclick: () => openShareDialog('project', id) }, '👥 Compartir')));
    const people = peopleBar(p);
    if (people) nodes.push(people);

    if (projectLayout !== 'people' && projectLayout !== 'stats') { const fb = filterBanner('projects'); if (fb) nodes.push(fb); }

    if (projectLayout === 'stats') {
      nodes.push(...renderTracking([id]));
    } else if (projectLayout === 'people') {
      nodes.push(renderPeopleBoard(p));
    } else if (projectLayout === 'board') {
      nodes.push(renderBoard(p));
    } else {
      // Vista de lista: las tareas agrupadas por depósito
      const show = byPerson('projects');
      for (const b of p.buckets) {
        const open = sortByOrder(bucketTasks(id, b.id)).filter(show);
        if (open.length) nodes.push(group(b.name, open));
      }
      if (!pending().some((x) => x.projectId === id && show(x))) {
        nodes.push(emptyState('📁', personFilter.projects ? 'No hay tareas pendientes con este filtro.' : 'Este proyecto no tiene tareas pendientes.'));
      }
      const done = data.tasks.filter((x) => x.done && x.projectId === id && show(x));
      if (done.length) {
        nodes.push(h('details', { class: 'completed-group' },
          h('summary', null, `Completadas (${done.length})`),
          h('ul', { class: 'task-list' }, done.map(taskItem))));
      }
    }
  }

  contentEl.replaceChildren(...nodes);
}

/* ---------- Tablero de depósitos (como Planner) ---------- */

function renderBoard(p) {
  const board = h('div', { class: 'board' });
  p.buckets.forEach((b, i) => board.append(bucketColumn(p, b, i)));
  board.append(addBucketColumn(p));
  return board;
}

// Un cuadro de texto que guarda con Enter y cancela con Escape
function inlineInput({ value = '', placeholder, onSave, onCancel, keepOpen = false }) {
  const input = h('input', { class: 'bucket-input', placeholder, maxlength: '200', value });
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    if (save && input.value.trim()) onSave(input.value.trim());
    else onCancel();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (keepOpen && input.value.trim()) { onSave(input.value.trim()); return; }
      finish(true);
    } else if (e.key === 'Escape') {
      finish(false);
    }
  });
  // Al salir del cuadro: si sigue en pantalla, guardar (o cerrar si es de "agregar varias")
  input.addEventListener('blur', () => setTimeout(() => { if (input.isConnected) finish(!keepOpen); }));
  input.addEventListener('focus', () => input.select(), { once: true });
  return input;
}

function bucketColumn(p, b, index) {
  const show = byPerson('projects');
  const open = sortByOrder(bucketTasks(p.id, b.id)).filter(show);
  const done = bucketTasks(p.id, b.id, true).filter(show).sort((x, y) => (y.completedAt || 0) - (x.completedAt || 0));
  const last = p.buckets.length - 1;

  // Encabezado: nombre (toca para renombrar), cantidad y menú ⋯
  const title = renamingBucket === b.id
    ? inlineInput({
        value: b.name,
        placeholder: 'Nombre del depósito',
        onSave: (name) => { renameBucket(p.id, b.id, name); renamingBucket = null; render(); },
        onCancel: () => { renamingBucket = null; render(); },
      })
    : h('button', { class: 'bucket-name', title: 'Cambiar nombre',
        onclick: () => { renamingBucket = b.id; render(); } }, b.name);

  const menuItem = (label, action, opts = {}) => h('button', {
    class: opts.danger ? 'danger' : null,
    disabled: !!opts.disabled,
    onclick: (e) => { e.target.closest('details').open = false; action(); },
  }, label);

  const menu = h('details', { class: 'bucket-menu' },
    h('summary', { 'aria-label': 'Opciones del depósito' }, '⋯'),
    h('div', { class: 'menu-pop' },
      menuItem('✏️ Cambiar nombre', () => { renamingBucket = b.id; render(); }),
      menuItem('← Mover a la izquierda', () => moveBucket(p.id, b.id, -1), { disabled: index === 0 }),
      menuItem('→ Mover a la derecha', () => moveBucket(p.id, b.id, 1), { disabled: index === last }),
      ownsProject(p) && peopleOf(p.id).length > 1
        ? menuItem('🙈 Ocultar a…', () => openHideBucketDialog(p.id, b.id)) : null,
      menuItem('🗑️ Eliminar depósito', () => deleteBucket(p.id, b.id), { danger: true, disabled: last === 0 })));

  const header = h('div', { class: 'bucket-header' },
    title,
    b.hiddenFrom ? h('span', { class: 'bucket-hidden', title: 'Oculto a ' + nameList(b.hiddenFrom) }, '🙈') : null,
    h('span', { class: 'bucket-count' }, String(open.length)), menu);

  // "Agregar tarea" arriba de la columna, como en Planner
  const adder = addingTaskInBucket === b.id
    ? inlineInput({
        placeholder: 'Escribe el nombre y presiona Enter',
        keepOpen: true,
        onSave: (title) => addTask({ title, projectId: p.id, bucketId: b.id }),
        onCancel: () => { addingTaskInBucket = null; render(); },
      })
    : h('button', { class: 'add-task-btn',
        onclick: () => { addingTaskInBucket = b.id; render(); } }, '＋ Agregar tarea');

  const list = h('ul', { class: 'task-list bucket-list' }, open.map((t) => draggableCard(t)));

  const column = h('section', { class: 'bucket', 'aria-label': 'Depósito ' + b.name },
    header, adder, list,
    done.length ? h('details', { class: 'completed-group' },
      h('summary', null, `Tareas completadas (${done.length})`),
      h('ul', { class: 'task-list' }, done.map(taskItem))) : null);

  setupDropZone(column, list, b.id);
  return column;
}

function addBucketColumn(p) {
  return h('div', { class: 'add-bucket' },
    addingBucket
      ? inlineInput({
          placeholder: 'Nombre del nuevo depósito',
          onSave: (name) => { addBucket(p.id, name); addingBucket = false; render(); },
          onCancel: () => { addingBucket = false; render(); },
        })
      : h('button', { class: 'add-bucket-btn',
          onclick: () => { addingBucket = true; render(); } }, '＋ Agregar nuevo depósito'));
}

/* ---------- Tablero de un grupo: cada proyecto es una columna ---------- */

let addingTaskInProject = null;  // proyecto (columna del grupo) con el cuadro "Agregar tarea" abierto

function renderGroupBoard(g, projects) {
  const board = h('div', { class: 'board' });
  projects.forEach((p, i) => board.append(projectColumn(p, i, projects.length - 1)));
  board.append(h('div', { class: 'add-bucket' },
    h('button', { class: 'add-bucket-btn', onclick: () => openProjectDialog(null, g.id) }, '＋ Agregar nuevo proyecto')));
  return board;
}

// Cambia el orden de un proyecto dentro de su grupo (dir = -1 izquierda, 1 derecha)
function moveProjectInGroup(projectId, dir) {
  const p = projectById(projectId);
  const siblings = projectsOfGroup(groupOf(p));
  const other = siblings[siblings.indexOf(p) + dir];
  if (!other) return;
  const a = data.projects.indexOf(p), b = data.projects.indexOf(other);
  [data.projects[a], data.projects[b]] = [data.projects[b], data.projects[a]];
  saveData();
  render();
}

function projectColumn(p, index, last) {
  const open = sortTasks(pending().filter((t) => t.projectId === p.id)).filter(byPerson('projects'));

  const menuItem = (label, action, opts = {}) => h('button', {
    disabled: !!opts.disabled,
    onclick: (e) => { e.target.closest('details').open = false; action(); },
  }, label);
  const menu = h('details', { class: 'bucket-menu' },
    h('summary', { 'aria-label': 'Opciones del proyecto' }, '⋯'),
    h('div', { class: 'menu-pop' },
      menuItem('📂 Abrir proyecto', () => setView('project:' + p.id)),
      menuItem('✏️ Editar proyecto', () => openProjectDialog(p.id)),
      menuItem('← Mover a la izquierda', () => moveProjectInGroup(p.id, -1), { disabled: index === 0 }),
      menuItem('→ Mover a la derecha', () => moveProjectInGroup(p.id, 1), { disabled: index === last })));

  const header = h('div', { class: 'bucket-header' },
    folderIcon(p.color),
    h('button', { class: 'bucket-name', title: 'Abrir proyecto', onclick: () => setView('project:' + p.id) }, p.name),
    h('span', { class: 'bucket-count' }, String(open.length)), menu);

  const adder = addingTaskInProject === p.id
    ? inlineInput({
        placeholder: 'Escribe el nombre y presiona Enter',
        keepOpen: true,
        onSave: (title) => addTask({ title, projectId: p.id }),
        onCancel: () => { addingTaskInProject = null; render(); },
      })
    : h('button', { class: 'add-task-btn',
        onclick: () => { addingTaskInProject = p.id; render(); } }, '＋ Agregar tarea');

  const list = h('ul', { class: 'task-list bucket-list' }, open.map((t) => draggableCard(t)));
  const column = h('section', { class: 'bucket project-column', color: p.color, 'aria-label': 'Proyecto ' + p.name },
    header, adder, list,
    open.length ? null : h('p', { class: 'column-empty' }, 'Sin tareas pendientes'));

  // Soltar una tarea aquí la pasa a este proyecto (a su primer depósito)
  column.addEventListener('dragover', (e) => {
    if (!dragTaskId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.bucket.drag-over').forEach((c) => c !== column && c.classList.remove('drag-over'));
    column.classList.add('drag-over');
  });
  column.addEventListener('dragleave', (e) => {
    if (!column.contains(e.relatedTarget)) column.classList.remove('drag-over');
  });
  column.addEventListener('drop', (e) => {
    e.preventDefault();
    const id = dragTaskId;
    dragTaskId = null;
    clearDropState();
    const task = data.tasks.find((t) => t.id === id);
    if (task && task.projectId !== p.id) updateTask(id, { projectId: p.id, bucketId: '' });
  });
  return column;
}

/* ---------- Arrastrar y soltar tareas entre depósitos ---------- */

const dropIndicator = h('li', { class: 'drop-indicator', 'aria-hidden': 'true' });

function draggableCard(task) {
  const card = taskItem(task);
  if (selecting) return card;
  card.draggable = true;
  card.dataset.taskId = task.id;
  card.addEventListener('dragstart', (e) => {
    dragTaskId = task.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', task.id);
    requestAnimationFrame(() => card.classList.add('dragging'));
  });
  card.addEventListener('dragend', () => {
    dragTaskId = null;
    card.classList.remove('dragging');
    clearDropState();
  });
  return card;
}

// La tarjeta que queda justo debajo del puntero (la nueva irá antes de ella)
function cardBelow(list, y) {
  return [...list.querySelectorAll('.task:not(.dragging)')]
    .find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; }) || null;
}

function setupDropZone(column, list, bucketId) {
  column.addEventListener('dragover', (e) => {
    if (!dragTaskId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.bucket.drag-over').forEach((c) => c !== column && c.classList.remove('drag-over'));
    column.classList.add('drag-over');
    list.insertBefore(dropIndicator, cardBelow(list, e.clientY));
  });
  column.addEventListener('dragleave', (e) => {
    if (!column.contains(e.relatedTarget)) { column.classList.remove('drag-over'); dropIndicator.remove(); }
  });
  column.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!dragTaskId) return;
    const before = cardBelow(list, e.clientY);
    const id = dragTaskId;
    dragTaskId = null;
    clearDropState();
    moveTask(id, bucketId, before?.dataset.taskId || null);
  });
}

function clearDropState() {
  dropIndicator.remove();
  document.querySelectorAll('.bucket.drag-over').forEach((c) => c.classList.remove('drag-over'));
}

// Cerrar el menú ⋯ de un depósito al tocar fuera de él
document.addEventListener('click', (e) => {
  document.querySelectorAll('.bucket-menu[open]').forEach((m) => { if (!m.contains(e.target)) m.open = false; });
});

/* ---------- Agenda: Mes · Semana · Día ---------- */
const AGENDA_KEY = 'agendax-agenda-modo';
let agendaMode = ['month', 'week', 'day'].includes(localStorage.getItem(AGENDA_KEY)) ? localStorage.getItem(AGENDA_KEY) : 'month';
const fmtWeekDay = new Intl.DateTimeFormat('es', { weekday: 'short' });
const fmtDayMonth = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' });
const WEEKDAY_SHORT = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];

function setAgendaMode(mode) {
  agendaMode = mode;
  localStorage.setItem(AGENDA_KEY, mode);
  calMonth = startOfMonth(parseDate(selectedDay));
  render();
  contentEl.scrollTop = 0;
}

// Lunes de la semana de una fecha
function weekStartOf(ds) {
  const d = parseDate(ds);
  return toDateStr(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)));
}

// Etiquetas (y "Tareas") que el usuario escondió en la Agenda
const AGENDA_HIDDEN_KEY = 'agendax-agenda-ocultas';
let agendaHidden = new Set((() => { try { return JSON.parse(localStorage.getItem(AGENDA_HIDDEN_KEY)) || []; } catch { return []; } })());
// Grupo del filtro: su etiqueta; "others" si es un evento que te compartieron con una etiqueta que no tienes
const filterKey = (t) => (!isEvent(t) ? 'tasks' : labelById(t.labelId) ? t.labelId
  : t.labelId && !isMine('task', t.id) ? 'others' : 'none');
const shownInAgenda = (t) => !agendaHidden.has(filterKey(t)) && matchesPerson(t, personFilter.agenda);
function toggleAgendaFilter(key) {
  if (agendaHidden.has(key)) agendaHidden.delete(key); else agendaHidden.add(key);
  localStorage.setItem(AGENDA_HIDDEN_KEY, JSON.stringify([...agendaHidden]));
  render();
}

// Tareas y eventos por fecha entre "startStr" y "endStr", más las repeticiones futuras de las tareas
function agendaTasks(startStr, endStr) {
  const byDate = {};
  for (const task of data.tasks) {
    if (!shownInAgenda(task)) continue;
    if (isEvent(task)) {
      for (const ds of eventDates(task, startStr, endStr)) (byDate[ds] ||= []).push(task);
    } else if (task.date) (byDate[task.date] ||= []).push(task);
  }
  const ghostsByDate = {};
  for (const task of pending()) {
    if (!task.repeat || !task.date || !shownInAgenda(task)) continue;
    for (const ds of upcomingOccurrences(task, endStr)) (ghostsByDate[ds] ||= []).push(task);
  }
  return { byDate, ghostsByDate };
}

// Lo de un día: tareas, eventos y repeticiones futuras, en orden de hora
function tasksOfDay(all, ds) {
  const real = (all.byDate[ds] || []).map((task) => ({ task, ghost: false }));
  const ghosts = (all.ghostsByDate[ds] || []).map((task) => ({ task, ghost: true }));
  return [...real, ...ghosts].sort((a, b) =>
    (a.task.time || '99').localeCompare(b.task.time || '99') ||
    (isEvent(b.task) - isEvent(a.task)) ||
    a.task.priority - b.task.priority || a.task.createdAt - b.task.createdAt);
}

function ghostItem(task) {
  return h('li', { class: 'task ghost', title: 'Abrir la tarea actual de esta serie' },
    h('span', { class: 'ghost-ico', 'aria-hidden': 'true' }, '🔁'),
    h('div', { class: 'task-body', onclick: () => openDetail(task.id) },
      h('div', { class: 'task-title' }, task.title),
      h('div', { class: 'task-meta' },
        h('span', { class: 'chip' }, 'Se repetirá' + (task.time ? ' · ' + task.time : '')),
        h('span', { class: 'chip' }, describeRepeat(task.repeat)))));
}

// Tarjeta pequeña de una tarea o un evento (para Semana y Día)
function agendaChip({ task, ghost }, showTime = true) {
  const event = isEvent(task);
  const project = projectById(task.projectId);
  const el = h('div', {
    class: 'ag-item' + (task.done ? ' done' : '') + (ghost ? ' ghost' : '') + (event ? ' is-event' : ''),
    title: ghost ? 'Repetición futura: abre la tarea actual de la serie' : task.title,
    onclick: (e) => { e.stopPropagation(); openDetail(task.id); },
  },
    event ? null
      : ghost ? h('span', { class: 'ag-check ghost', 'aria-hidden': 'true' }, '🔁')
        : h('button', {
          type: 'button', class: 'ag-check' + (task.done ? ' on' : ''),
          'aria-label': task.done ? 'Marcar como pendiente' : 'Marcar como hecha',
          onclick: (e) => { e.stopPropagation(); toggleTask(task.id); },
        }, task.done ? '✓' : ''),
    h('span', { class: 'ag-text' },
      event ? h('span', { class: 'ag-time' }, timeRange(task))
        : showTime && task.time ? h('span', { class: 'ag-time' }, task.time) : null,
      h('span', { class: 'ag-title' }, task.title, event ? joinButton(task, true) : null),
      event ? h('span', { class: 'ag-project' }, [labelName(task), task.location && (isVirtualPlace(task) ? '💻 ' : '📍 ') + task.location,
        !isMine('task', task.id) && '✍️ ' + ownerOf('task', task.id),
        isMine('task', task.id) && itemMeta('task', task.id)?.shared && '👥 ' + itemMeta('task', task.id).shared].filter(Boolean).join(' · '))
        : project ? h('span', { class: 'ag-project' }, project.name) : null));
  el.style.borderLeftColor = event ? labelColor(task) : project?.color || '';
  if (event) el.style.setProperty('--label', labelColor(task));
  return el;
}

function agendaHeader() {
  let title;
  if (agendaMode === 'month') title = capitalize(fmtMonth.format(calMonth));
  else if (agendaMode === 'week') {
    const a = weekStartOf(selectedDay), b = addDays(a, 6);
    title = `${fmtDayMonth.format(parseDate(a))} – ${fmtShort.format(parseDate(b))}`;
  } else {
    const full = capitalize(fmtLong.format(parseDate(selectedDay)));
    const near = friendlyDate(selectedDay);
    title = near === full ? full : `${near} · ${fmtLong.format(parseDate(selectedDay))}`;
  }
  const label = { month: 'Mes', week: 'Semana', day: 'Día' }[agendaMode];
  const modeBtn = (value, text) => h('button', {
    class: agendaMode === value ? 'active' : '', 'aria-pressed': String(agendaMode === value),
    onclick: () => setAgendaMode(value),
  }, text);
  // Filtro: tocar una etiqueta la esconde o la vuelve a mostrar
  const chip = (key, text, color) => {
    const on = !agendaHidden.has(key);
    const b = h('button', {
      type: 'button', class: 'filter-chip' + (on ? ' on' : ''), 'aria-pressed': String(on),
      title: on ? 'Tocar para esconder' : 'Tocar para mostrar', onclick: () => toggleAgendaFilter(key),
    }, h('span', { class: 'label-swatch' }), text);
    b.style.setProperty('--label', color);
    return b;
  };
  return h('div', { class: 'cal-top' },
    h('div', { class: 'view-switch', role: 'group', 'aria-label': 'Forma de ver la agenda' },
      modeBtn('month', 'Mes'), modeBtn('week', 'Semana'), modeBtn('day', 'Día')),
    h('button', { class: 'btn small', onclick: () => openTaskDialog(null, { type: 'event', date: selectedDay }) }, '＋ Evento'),
    h('div', { class: 'cal-header' },
      h('button', { class: 'icon-btn', 'aria-label': `${label} anterior`, onclick: () => moveAgenda(-1) }, '‹'),
      h('h2', null, title),
      h('button', { class: 'btn small', onclick: goToToday }, 'Hoy'),
      h('button', { class: 'icon-btn', 'aria-label': `${label} siguiente`, onclick: () => moveAgenda(1) }, '›')),
    h('div', { class: 'filter-row', role: 'group', 'aria-label': 'Qué mostrar' },
      personSelect('agenda', knownPeople(data.tasks, data.projects.map((p) => p.id))),
      chip('tasks', '📋 Tareas', 'var(--muted)'),
      ...labelsInOrder().map((l) => chip(l.id, labelTitle(l), l.color)),
      data.tasks.some((t) => filterKey(t) === 'others') ? chip('others', '👥 Compartidos conmigo', '#9ca3af') : null,
      data.tasks.some((t) => filterKey(t) === 'none') ? chip('none', 'Sin etiqueta', '#9ca3af') : null,
      h('button', { type: 'button', class: 'link-btn', onclick: openLabelsDialog }, '✏️ Etiquetas')));
}

function renderAgenda() {
  const fb = filterBanner('agenda');
  const header = fb ? [agendaHeader(), fb] : agendaHeader();
  if (agendaMode === 'week') return [header, renderWeekView()].flat();
  if (agendaMode === 'day') return [header, renderDayView()].flat();
  return [header, renderMonthView()].flat();
}

function renderMonthView() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const t = todayStr();
  // La semana empieza en lunes; el calendario muestra 6 semanas (42 días)
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  const all = agendaTasks(toDateStr(new Date(y, m, 1 - offset)), toDateStr(new Date(y, m, 1 - offset + 41)));

  const grid = h('div', { class: 'cal-grid' }, WEEKDAY_SHORT.map((d) => h('div', { class: 'cal-weekday' }, d)));
  for (let i = 0; i < 42; i++) {
    const date = new Date(y, m, 1 - offset + i);
    const ds = toDateStr(date);
    const tasks = tasksOfDay(all, ds);
    const cls = ['cal-day', date.getMonth() !== m && 'other', ds === t && 'today', ds === selectedDay && 'selected']
      .filter(Boolean).join(' ');
    const colorOf = (task) => (isEvent(task) ? labelColor(task) : projectById(task.projectId)?.color || '');
    const items = tasks.slice(0, 3).map(({ task, ghost }) => {
      const el = h('div', { class: 'cal-item' + (task.done ? ' done' : '') + (ghost ? ' ghost' : '') + (isEvent(task) ? ' is-event' : '') },
        (ghost ? '🔁 ' : '') + (task.time ? task.time + ' ' : '') + task.title);
      el.style.borderLeftColor = colorOf(task);
      el.style.setProperty('--label', colorOf(task));
      return el;
    });
    const dots = h('div', { class: 'cal-dots' },
      tasks.slice(0, 4).map(({ task, ghost }) => {
        const d = dot(colorOf(task) || '#999');
        if (ghost) d.classList.add('ghost');
        return d;
      }));
    // Tocar un día lo abre en la vista Día
    grid.append(h('button', { class: cls, 'aria-label': friendlyDate(ds), onclick: () => { selectedDay = ds; setAgendaMode('day'); } },
      h('span', { class: 'cal-num' }, date.getDate()),
      items,
      tasks.length > 3 ? h('span', { class: 'cal-more' }, `+${tasks.length - 3} más`) : null,
      dots));
  }
  return grid;
}

function renderWeekView() {
  const first = weekStartOf(selectedDay);
  const all = agendaTasks(first, addDays(first, 6));
  const t = todayStr();
  return h('div', { class: 'week-view' }, Array.from({ length: 7 }, (_, i) => {
    const ds = addDays(first, i);
    const tasks = tasksOfDay(all, ds);
    const date = parseDate(ds);
    return h('section', { class: 'wk-day' + (ds === t ? ' today' : '') + (ds < t ? ' past' : '') },
      h('button', { class: 'wk-head', title: 'Ver este día', onclick: () => { selectedDay = ds; setAgendaMode('day'); } },
        h('span', { class: 'wk-name' }, WEEKDAY_SHORT[i]),
        h('span', { class: 'wk-num' }, date.getDate()),
        h('span', { class: 'wk-count' }, tasks.length ? String(tasks.length) : '')),
      h('div', { class: 'wk-items' },
        tasks.length ? tasks.map((x) => agendaChip(x)) : h('span', { class: 'wk-empty' }, 'Nada'),
        h('button', { class: 'wk-add', 'aria-label': `Agregar el ${friendlyDate(ds)}`,
          onclick: () => openTaskDialog(null, { date: ds }) }, '＋')));
  }));
}

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function renderDayView() {
  const ds = selectedDay;
  const all = agendaTasks(ds, ds);
  const items = tasksOfDay(all, ds);
  const untimed = items.filter((x) => !x.task.time);
  const timedTasks = items.filter((x) => x.task.time && !isEvent(x.task));
  const timedEvents = items.filter((x) => x.task.time && isEvent(x.task)).map((x) => {
    const start = toMinutes(x.task.time);
    const end = x.task.endTime ? toMinutes(x.task.endTime) : start + 60;   // sin hora de fin: 1 hora
    return { ...x, start, end: Math.max(end, start + 15) };
  });

  const hourOf = (time) => Number(time.slice(0, 2));
  const from = Math.min(6, ...items.filter((x) => x.task.time).map((x) => hourOf(x.task.time)));
  const to = Math.min(23, Math.max(22, ...timedTasks.map((x) => hourOf(x.task.time)), ...timedEvents.map((x) => Math.ceil(x.end / 60) - 1)));
  const now = new Date();
  const isToday = ds === todayStr();

  const noTime = h('section', { class: 'day-untimed' },
    h('div', { class: 'day-panel-header' },
      h('h3', null, 'Todo el día / sin hora'),
      h('button', { class: 'btn small', onclick: () => openTaskDialog(null, { date: ds }) }, '＋ Agregar')),
    untimed.length
      ? h('ul', { class: 'task-list' }, untimed.map(({ task, ghost }) => (ghost ? ghostItem(task) : taskItem(task))))
      : h('p', { class: 'muted small' }, 'Nada sin hora este día.'));

  const rows = [];
  for (let hr = from; hr <= to; hr++) {
    const time = `${pad(hr)}:00`;
    const here = timedTasks.filter((x) => hourOf(x.task.time) === hr);
    const slot = h('div', {
      class: 'tl-slot', title: `Agregar a las ${time}`,
      onclick: () => openTaskDialog(null, { date: ds, time }),
    }, here.map((x) => agendaChip(x)));
    if (isToday && now.getHours() === hr) {
      const line = h('div', { class: 'tl-now', 'aria-label': 'Hora actual' });
      line.style.top = `${(now.getMinutes() / 60) * 100}%`;
      slot.append(line);
    }
    rows.push(h('div', { class: 'tl-row' + (isToday && hr < now.getHours() ? ' past' : ''), 'data-hour': hr },
      h('div', { class: 'tl-hour' }, time), slot));
  }

  // Eventos con hora: bloques del alto de su duración (si se cruzan, van lado a lado)
  const layer = h('div', { class: 'ev-layer' });
  const sorted = timedEvents.sort((a, b) => a.start - b.start || b.end - a.end);
  let cluster = [], clusterEnd = -1;
  const flush = () => {
    const lanes = [];
    for (const ev of cluster) {
      let lane = lanes.findIndex((end) => end <= ev.start);
      if (lane < 0) { lane = lanes.length; lanes.push(0); }
      lanes[lane] = ev.end;
      ev.lane = lane;
    }
    for (const ev of cluster) ev.lanes = lanes.length;
    cluster = [];
  };
  for (const ev of sorted) {
    if (ev.start >= clusterEnd && cluster.length) flush();
    cluster.push(ev);
    clusterEnd = Math.max(clusterEnd, ev.end);
  }
  flush();
  for (const ev of sorted) {
    const block = agendaChip(ev);
    block.classList.add('ev-block');
    Object.assign(block.dataset, { start: ev.start, end: Math.min(ev.end, (to + 1) * 60) });
    block.style.left = `${(ev.lane / ev.lanes) * 100}%`;
    block.style.width = `calc(${100 / ev.lanes}% - 3px)`;
    layer.append(block);
  }

  return h('div', { class: 'day-view' }, noTime,
    h('section', { class: 'timeline' + (timedEvents.length ? ' has-events' : ''), 'aria-label': 'Por hora' }, rows, layer),
    h('p', { class: 'hint' }, 'Toca una hora libre para agregar algo a esa hora.'));
}

// Ubica los bloques de eventos según la altura real de cada hora (se llama después de dibujar)
function layoutEventBlocks() {
  const timeline = contentEl.querySelector('.timeline.has-events');
  if (!timeline) return;
  const rows = new Map([...timeline.querySelectorAll('.tl-row')].map((r) => [Number(r.dataset.hour), r]));
  const y = (min) => {
    const hr = Math.floor(min / 60);
    const row = rows.get(hr) || rows.get(Math.max(...rows.keys()));
    const frac = rows.has(hr) ? (min % 60) / 60 : 1;
    return row.offsetTop + frac * row.offsetHeight;
  };
  for (const block of timeline.querySelectorAll('.ev-block')) {
    const top = y(Number(block.dataset.start));
    block.style.top = `${top}px`;
    block.style.height = `${Math.max(22, y(Number(block.dataset.end)) - top - 2)}px`;
  }
}

function moveAgenda(n) {
  if (agendaMode === 'month') {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + n, 1);
  } else {
    selectedDay = addDays(selectedDay, agendaMode === 'week' ? 7 * n : n);
    calMonth = startOfMonth(parseDate(selectedDay));
  }
  render();
}

function goToToday() {
  calMonth = startOfMonth(new Date());
  selectedDay = todayStr();
  render();
}

function clearCompleted() {
  const n = data.tasks.filter((t) => t.done).length;
  if (!confirm(`¿Borrar definitivamente ${n} tareas completadas?`)) return;
  data.tasks = data.tasks.filter((t) => !t.done);
  saveData();
  render();
}

function setView(view) {
  if (view !== currentView) selectedTasks.clear();
  currentView = view;
  closeSidebar();
  render();
  contentEl.scrollTop = 0;
}


/* =====================================================================
   6. VENTANA DE TAREA
   ===================================================================== */

function openTaskDialog(id, defaults = {}) {
  editingTaskId = id;
  const task = id ? data.tasks.find((t) => t.id === id) : null;
  const values = task || {
    title: '', notes: '', projectId: data.projects[0]?.id || '', bucketId: '',
    date: '', time: '', priority: 3, ...defaultsForView(), ...defaults,
  };

  const select = taskForm.elements.projectId;
  select.replaceChildren(
    h('option', { value: '' }, 'Sin proyecto'),
    ...data.projects.map((p) => h('option', { value: p.id }, p.name)));

  fillLabelSelect(values.labelId || (task ? '' : lastLabelId()));
  taskForm.elements.location.value = values.location || '';
  taskForm.elements.meetingUrl.value = values.meetingUrl || '';
  renderJoinPreview();
  taskForm.elements.endTime.value = values.endTime || '';
  taskForm.elements.title.value = values.title;
  taskForm.elements.notes.value = values.notes;
  select.value = projectById(values.projectId) ? values.projectId : '';
  fillBucketSelect(select.value, values.bucketId);
  taskForm.elements.priority.value = String(values.priority);
  taskForm.elements.date.value = values.date;
  taskForm.elements.time.value = values.time;
  taskForm.elements.reminder.replaceChildren(...REMINDER_OPTIONS.map(([v, label]) =>
    h('option', { value: v === null ? '' : String(v) }, label)));
  taskForm.elements.reminder.value = values.reminder == null ? '' : String(values.reminder);
  updateReminderHint();
  loadRepeatIntoForm(values.repeat || null, values.date);
  setDialogType(isEvent(values) ? 'event' : 'task', !!task);
  dialogSteps = (values.steps || []).map((s) => ({ ...s }));
  dialogAssignees = [...(values.assignees || [])];
  dialogHidden = [...(values.hiddenFrom || [])];
  renderPeopleFields(select.value);
  loadPeople(select.value).then(() => { if (taskDialog.open) renderPeopleFields(taskForm.elements.projectId.value); });
  $('#step-new').value = '';
  renderStepsEditor();
  $('#btn-delete-task').hidden = !task;
  $('#btn-share-task').hidden = !task;
  renderGuests(task);

  taskDialog.showModal();
  taskForm.elements.title.focus();
}

taskForm.addEventListener('submit', (e) => {
  e.preventDefault();
  // En el celular, la tecla "Ir/Siguiente" del teclado envía el formulario: si estabas
  // escribiendo un paso, se agrega el paso y la tarea sigue abierta para escribir el siguiente.
  if (!e.submitter && document.activeElement === $('#step-new')) {
    addStepFromInput();
    $('#step-new').focus();
    return;
  }
  if (!e.submitter && $('#steps-list').contains(document.activeElement)) {
    $('#step-new').focus();   // estabas corrigiendo un paso: pasa al cuadro del siguiente
    return;
  }
  const f = taskForm.elements;
  const fields = {
    title: f.title.value.trim(),
    notes: f.notes.value.trim(),
    projectId: f.projectId.value,
    bucketId: f.bucketId.value,
    priority: Number(f.priority.value),
    date: f.date.value,
    time: f.time.value,
    reminder: f.reminder.value === '' ? null : Number(f.reminder.value),
  };
  if (!fields.title) return;
  if (taskForm.dataset.type === 'event') {
    if (!fields.date) { alert('Elige la fecha del evento.'); f.date.focus(); return; }
    if (f.endTime.value && !fields.time) { alert('Escribe a qué hora empieza el evento.'); f.time.focus(); return; }
    if (f.endTime.value && f.endTime.value <= fields.time) {
      alert('La hora en que termina debe ser después de la hora en que empieza.');
      f.endTime.focus();
      return;
    }
    // Si pegaste el enlace en "Lugar", pasa al campo del enlace
    let location = f.location.value.trim(), meetingUrl = f.meetingUrl.value.trim();
    const inPlace = location.match(/https:\/\/\S+/);
    if (inPlace && !meetingUrl) { meetingUrl = inPlace[0]; location = location.replace(inPlace[0], '').trim(); }
    if (meetingUrl && !safeUrl(meetingUrl)) {
      alert('El enlace de la reunión debe empezar con https:// (cópialo completo desde Zoom, Meet o Teams).');
      f.meetingUrl.focus();
      return;
    }
    Object.assign(fields, {
      type: 'event', labelId: f.labelId.value, endTime: f.endTime.value, location, meetingUrl: meetingUrl ? safeUrl(meetingUrl).href : '',
      projectId: '', bucketId: '', priority: 3, steps: [], assignees: [], hiddenFrom: [],
    });
    localStorage.setItem(LAST_LABEL_KEY, fields.labelId);
    const old = editingTaskId && data.tasks.find((t) => t.id === editingTaskId);
    if (old && (old.date !== fields.date || JSON.stringify(old.repeat) !== JSON.stringify(readRepeatFromForm()))) fields.repeatFrom = '';
    return saveTaskFields(fields, f);
  }
  fields.type = undefined;
  // Tarea compartida cuyo proyecto no ves: si no elegiste otro, sigue en el proyecto de su dueño
  const original = editingTaskId && data.tasks.find((t) => t.id === editingTaskId);
  if (original && !fields.projectId && original.projectId && !projectById(original.projectId)) {
    fields.projectId = original.projectId;
    fields.bucketId = original.bucketId;
  }
  addStepFromInput();  // si dejaste un paso escrito sin presionar Enter, también se guarda
  fields.steps = sanitizeSteps(dialogSteps);
  fields.assignees = dialogAssignees;
  fields.hiddenFrom = dialogHidden;
  saveTaskFields(fields, f);
});

// Parte común de guardar una tarea o un evento (recordatorio, repetición y guardar)
let shareAfterSave = false;   // "Invitar" en un evento: se guarda y se abre Compartir
function saveTaskFields(fields, f) {
  if (fields.reminder !== null && !fields.date) {
    alert('Para usar un recordatorio, elige primero una fecha.');
    f.date.focus();
    return;
  }
  fields.repeat = readRepeatFromForm();
  if (fields.repeat && !fields.date) {
    alert('Para repetir, elige la fecha de la primera vez.');
    f.date.focus();
    return;
  }
  if (fields.repeat?.until && fields.repeat.until < fields.date) {
    alert('La fecha en que termina la repetición debe ser posterior a la fecha de la tarea.');
    f.repeatUntil.focus();
    return;
  }

  // Si cambió la fecha, la hora o el recordatorio, el aviso vuelve a programarse
  const old = editingTaskId ? data.tasks.find((t) => t.id === editingTaskId) : null;
  if (!old || old.date !== fields.date || old.time !== fields.time || old.reminder !== fields.reminder) {
    fields.reminderSent = false;
    fields.snoozeUntil = null;
  }

  // Si la mueves a otro depósito desde aquí, queda al final de ese depósito
  if (old && (old.projectId !== fields.projectId || old.bucketId !== fields.bucketId)) {
    fields.order = bucketTasks(fields.projectId, fields.bucketId).length;
  }

  let savedId = editingTaskId;
  if (editingTaskId) updateTask(editingTaskId, fields);
  else savedId = addTask(fields).id;
  taskDialog.close();
  if (shareAfterSave) {
    shareAfterSave = false;
    setTimeout(() => openShareDialog('task', savedId));
  }

  // La primera vez que se usa un recordatorio, pedimos permiso para notificar
  if (fields.reminder !== null) requestNotificationPermission();
  checkReminders();
}

// Debajo del campo del enlace: a dónde lleva y botón para probarlo
function renderJoinPreview() {
  const box = $('#meeting-preview');
  const text = taskForm.elements.meetingUrl.value.trim();
  const u = safeUrl(text);
  if (!text) { box.replaceChildren(); return; }
  if (!u) { box.replaceChildren(h('span', { class: 'form-error' }, 'Debe empezar con https://')); return; }
  const app = meetingApp(u);
  box.replaceChildren(h('span', null, `${app ? '🎥 ' + app : '🔗 Enlace'} · lleva a `, h('strong', null, hostOf(u))),
    h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', class: 'link-btn' }, 'Probar'));
}
taskForm.elements.meetingUrl.addEventListener('input', renderJoinPreview);

/* ---------- iPhone: la parte visible de la pantalla (sin el teclado) ---------- */
// Con el teclado abierto, las ventanas se achican para que Guardar siga a la vista
if (window.visualViewport) {
  const fit = () => {
    document.documentElement.style.setProperty('--vh-visible', Math.round(visualViewport.height) + 'px');
    // Si el iPhone dejó la pantalla corrida al cerrar el teclado, la vuelve a su lugar
    if (visualViewport.scale <= 1.01 && (window.scrollX || window.scrollY) && !document.querySelector('dialog[open]')) window.scrollTo(0, 0);
  };
  visualViewport.addEventListener('resize', fit);
  fit();
}
// Al enfocar un campo dentro de una ventana, que quede a la vista sobre el teclado
document.addEventListener('focusin', (e) => {
  if (!e.target.matches?.('dialog input, dialog textarea, dialog select')) return;
  setTimeout(() => e.target.scrollIntoView({ block: 'nearest' }), 300);
});

/* ---------- Calendarito con el mes y el día reales (en vez del emoji 📅) ---------- */
const MONTHS_SHORT = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
function calIcon(ds) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds || '');
  if (!m) return miniCal();
  return h('span', { class: 'cal-ico', 'aria-hidden': 'true' },
    h('span', { class: 'cal-m' }, MONTHS_SHORT[Number(m[2]) - 1]), h('span', { class: 'cal-d' }, String(Number(m[3]))));
}
// Icono de calendario sin fecha, para los espacios pequeños
const miniCal = () => h('span', { class: 'cal-ico mini', 'aria-hidden': 'true' }, h('span', { class: 'cal-m' }), h('span', { class: 'cal-d' }));
// Lugares que no son un sitio físico: ahí no tiene sentido "Cómo llegar"
const VIRTUAL_PLACE = /\b(zoo?mm?|meet|google meet|teams|webex|jitsi|skype|whats ?app|virtual|online|en l[ií]nea|videollamada|llamada|remot[oa])\b/i;
const isVirtualPlace = (task) => VIRTUAL_PLACE.test(task.location || '') || (!!safeUrl(task.meetingUrl) && !/\d|,|calle|av\.?|avenida|oficina|piso|edificio|sala/i.test(task.location || '') && (task.location || '').trim().split(/\s+/).length <= 2);

/* ---------- Ficha: ver un evento o una tarea completos, sin editar ---------- */
let detailId = null;
const detailDialog = $('#detail-dialog');
const dayDate = (ds) => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); };
const longDate = (ds) => capitalize(fmtLong.format(dayDate(ds)));
function duration(t) {
  if (!t.time || !t.endTime) return '';
  const mins = toMinutes(t.endTime) - toMinutes(t.time);
  if (mins <= 0) return '';
  const hh = Math.floor(mins / 60), mm = mins % 60;
  return ` (${hh ? hh + ' h' : ''}${hh && mm ? ' ' : ''}${mm ? mm + ' min' : ''})`;
}
const row = (icon, ...content) => h('div', { class: 'detail-row' }, h('span', { class: 'detail-ico', 'aria-hidden': 'true' }, icon), h('div', null, ...content));

function openDetail(id) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) return;
  detailId = id;
  renderDetail(task);
  if (!detailDialog.open) detailDialog.showModal();
  detailDialog.querySelector('.detail-sheet').scrollTop = 0;
}

function renderDetail(task) {
  const event = isEvent(task);
  const mine = isMine('task', task.id);
  const reminder = task.reminder != null && REMINDER_OPTIONS.find(([v]) => v === task.reminder)?.[1];
  const nodes = [];
  const p = !event && projectById(task.projectId);

  // Encabezado
  const head = h('div', { class: 'detail-head' },
    h('span', { class: 'detail-grip', 'aria-hidden': 'true' }),
    h('h2', { class: 'detail-title' + (task.done ? ' done' : '') }, event ? calIcon(task.date) : null, (task.done ? '✅ ' : '') + task.title),
    event && labelName(task) ? h('span', { class: 'chip label-chip' }, h('span', { class: 'label-swatch' }), labelName(task)) : null,
    !event && p ? h('span', { class: 'chip' }, folderIcon(p.color),
      p.name + (p.buckets.length > 1 ? ' › ' + (bucketById(p.id, task.bucketId)?.name || '') : '')) : null);
  if (event) head.style.setProperty('--label', labelColor(task));
  nodes.push(head);

  // Cuándo
  if (task.date) {
    const when = event ? `${longDate(task.date)} · ${timeRange(task)}${duration(task)}`
      : longDate(task.date) + (task.time ? ' · ' + task.time : '');
    const overdue = !task.done && task.date < todayStr();
    nodes.push(row(calIcon(task.date), h('span', { class: overdue ? 'overdue-text' : '' }, when + (overdue ? ' · atrasada' : ''))));
  } else if (!event) nodes.push(row(miniCal(), h('span', { class: 'muted' }, 'Sin fecha')));

  if (event && task.location) {
    nodes.push(row(isVirtualPlace(task) ? '💻' : '📍', task.location, isVirtualPlace(task) ? null : [' · ', h('a', {
      href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(task.location),
      target: '_blank', rel: 'noopener noreferrer', class: 'note-link',
    }, 'Cómo llegar')]));
  }
  if (event) { const j = joinButton(task); if (j) nodes.push(row('🎥', j)); }

  // Personas
  if (!event && task.assignees?.length) nodes.push(row('👤', 'Asignada a ' + nameList(task.assignees)));
  if (!event && task.priority < 3) nodes.push(row('🚩', 'Prioridad ' + PRIORITY_LABEL[task.priority].replace(/^\S+ /, '').toLowerCase()));
  const guests = h('span', { class: 'muted' });
  const shared = itemMeta('task', task.id)?.shared || 0;
  if (!mine) nodes.push(row('✍️', (event ? 'Creado por ' : 'Creada por ') + ownerOf('task', task.id)));
  if (mine && shared) {
    guests.textContent = `Compartido con ${shared} ${shared === 1 ? 'persona' : 'personas'}`;
    nodes.push(row('👥', guests));
    const req = id => api('compartir/miembros', { kind: 'task', id });
    req(task.id).then((info) => {
      learnNames(info.names);
      if (detailId === task.id && info.members.length) guests.textContent = 'Con: ' + info.members.map(displayName).join(', ');
    }).catch(() => {});
  }
  if (task.hiddenFrom?.length) nodes.push(row('🙈', 'Oculta a ' + nameList(task.hiddenFrom)));
  if (task.repeat) nodes.push(row('🔁', describeRepeat(task.repeat)));
  if (reminder) nodes.push(row('🔔', 'Aviso ' + reminder.toLowerCase()));

  // Pasos (se pueden marcar aquí mismo)
  if (!event && task.steps?.length) {
    const done = task.steps.filter((x) => x.done).length;
    nodes.push(h('div', { class: 'detail-section' },
      h('h3', null, `☑ Pasos · ${done} de ${task.steps.length}`),
      h('ul', { class: 'card-steps detail-steps' }, task.steps.map((st) => {
        const box = h('input', { type: 'checkbox', 'aria-label': st.title });
        box.checked = st.done;
        box.addEventListener('change', () => { toggleStep(task.id, st.id); renderDetail(data.tasks.find((t) => t.id === task.id)); });
        return h('li', { class: st.done ? 'done' : '' }, h('label', null, box, h('span', null, st.title)));
      }))));
  }
  if (task.notes) nodes.push(h('div', { class: 'detail-section' }, h('h3', null, '📝 Notas'), h('div', { class: 'detail-notes' }, ...linkify(task.notes))));

  // Botones
  const close = () => detailDialog.close();
  nodes.push(h('div', { class: 'detail-actions' },
    !event ? h('button', { type: 'button', class: 'btn' + (task.done ? '' : ' primary'), onclick: () => {
      toggleTask(task.id);
      const t = data.tasks.find((x) => x.id === task.id);
      if (t) renderDetail(t); else close();
    } }, task.done ? '↩️ Marcar pendiente' : '✓ Completar') : null,
    h('button', { type: 'button', class: 'btn' + (event ? ' primary' : ''), onclick: () => { close(); openTaskDialog(task.id); } }, '✏️ Editar'),
    h('button', { type: 'button', class: 'btn', onclick: () => { close(); openShareDialog('task', task.id); } }, event ? '👥 Invitar' : '👥 Compartir'),
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'btn', onclick: close }, 'Cerrar')));

  detailDialog.querySelector('.detail-sheet').replaceChildren(...nodes);
}

// Se cierra tocando afuera, con Esc, o deslizándola hacia abajo (celular)
detailDialog.addEventListener('click', (e) => { if (e.target === detailDialog) detailDialog.close(); });
detailDialog.addEventListener('close', () => { detailId = null; });
{
  let startY = null;
  const sheet = detailDialog.querySelector('.detail-sheet');
  sheet.addEventListener('touchstart', (e) => { startY = sheet.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    sheet.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
  }, { passive: true });
  sheet.addEventListener('touchend', (e) => {
    const dy = startY === null ? 0 : e.changedTouches[0].clientY - startY;
    sheet.style.transform = '';
    startY = null;
    if (dy > 90) detailDialog.close();
  });
}

// ---------- Invitados de un evento ----------
// Muestra con quién está compartido el evento (y el botón para invitar)
let guestsReq = 0;
function renderGuests(task) {
  const list = $('#guests-list'), btn = $('#btn-guests');
  const logged = typeof syncState !== 'undefined' && syncState;
  const req = ++guestsReq;
  if (!logged) { list.textContent = 'Entra con tu cuenta para invitar personas.'; btn.textContent = '＋ Invitar'; return; }
  if (!task) { list.textContent = 'Nadie todavía.'; btn.textContent = '＋ Invitar'; return; }
  if (!isMine('task', task.id)) {
    list.textContent = 'Te lo compartió ' + ownerOf('task', task.id) + '.';
    btn.textContent = 'Ver invitados';
    return;
  }
  const n = itemMeta('task', task.id)?.shared || 0;
  btn.textContent = n ? '👥 Invitar / ver' : '＋ Invitar';
  if (!n) { list.textContent = 'Nadie todavía.'; return; }
  list.textContent = `${n} ${n === 1 ? 'persona' : 'personas'}`;
  api('compartir/miembros', { kind: 'task', id: task.id }).then((info) => {
    if (req !== guestsReq) return;
    learnNames(info.names);
    if (info.members.length) list.textContent = 'Con: ' + info.members.map(displayName).join(', ');
  }).catch(() => { /* sin internet: queda la cantidad */ });
}

$('#btn-guests').addEventListener('click', () => {
  const title = taskForm.elements.title;
  if (!title.value.trim()) { alert('Escribe primero el nombre del evento.'); title.focus(); return; }
  // Se guarda el evento (también si es nuevo) y se abre la ventana para invitar
  shareAfterSave = true;
  taskForm.requestSubmit(taskForm.querySelector('button[type=submit]'));
  if (taskDialog.open) shareAfterSave = false;   // no se pudo guardar (faltaba la fecha, etc.)
});

// ---------- Tarea o Evento (en la misma ventana) ----------
const LAST_LABEL_KEY = 'agendax-ultima-etiqueta';
const lastLabelId = () => {
  const id = localStorage.getItem(LAST_LABEL_KEY);
  return labelById(id) ? id : data.labels[0]?.id || '';
};

function setDialogType(type, editing = !!editingTaskId) {
  taskForm.dataset.type = type;
  taskForm.querySelectorAll('.type-switch button').forEach((b) => {
    const on = b.dataset.type === type;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  $('#task-dialog-title').textContent = type === 'event'
    ? (editing ? 'Editar evento' : 'Nuevo evento')
    : (editing ? 'Editar tarea' : 'Nueva tarea');
  taskForm.elements.title.placeholder = type === 'event' ? 'Ej.: Reunión con el contador' : '';
  // Un evento siempre lleva fecha: si no tiene, se pone la del día que estás viendo
  if (type === 'event' && !taskForm.elements.date.value) {
    taskForm.elements.date.value = currentView === 'agenda' ? selectedDay : todayStr();
    updateReminderHint();
  }
}

function fillLabelSelect(selected) {
  const sel = taskForm.elements.labelId;
  sel.replaceChildren(h('option', { value: '' }, 'Sin etiqueta'),
    ...labelsInOrder().map((l) => h('option', { value: l.id }, labelTitle(l))));
  sel.value = labelById(selected) ? selected : '';
  paintLabelSelect();
}
function paintLabelSelect() {
  const sel = taskForm.elements.labelId;
  sel.style.borderLeft = `6px solid ${labelById(sel.value)?.color || 'var(--border)'}`;
}
taskForm.elements.labelId.addEventListener('change', paintLabelSelect);

taskForm.querySelectorAll('.type-switch button').forEach((b) =>
  b.addEventListener('click', () => setDialogType(b.dataset.type)));

// ---------- Ventana de etiquetas ----------
let editingLabels = [];
// Nombre de una etiqueta para mostrar (si es de otra persona: "💼 Trabajo · de Ana")
// Primero tus etiquetas y después las que te compartieron
const labelsInOrder = () => [...data.labels].sort((a, b) => isMine('label', b.id) - isMine('label', a.id));
const labelTitle = (l) => (isMine('label', l.id) ? l.name : `${l.name} · de ${ownerOf('label', l.id)}`);

function openLabelsDialog() {
  editingLabels = data.labels.filter((l) => isMine('label', l.id)).map((l) => ({ ...l }));
  $('#labels-error').textContent = '';
  renderLabelsEditor();
  $('#labels-dialog').showModal();
}
function renderLabelsEditor() {
  $('#labels-list').replaceChildren(...editingLabels.map((l, i) => {
    const color = h('input', { type: 'color', value: l.color, 'aria-label': 'Color de la etiqueta' });
    color.addEventListener('input', () => { l.color = color.value; });
    const name = h('input', { value: l.name, maxlength: 40, 'aria-label': 'Nombre de la etiqueta', placeholder: 'Ej.: 👨‍👩‍👧 Familia' });
    name.addEventListener('input', () => { l.name = name.value; });
    const used = data.tasks.filter((t) => isEvent(t) && t.labelId === l.id).length;
    const del = h('button', {
      type: 'button', class: 'icon-btn small', 'aria-label': 'Borrar etiqueta', title: 'Borrar etiqueta',
      onclick: () => {
        if (editingLabels.length <= 1) { $('#labels-error').textContent = 'Necesitas al menos una etiqueta.'; return; }
        if (used && !confirm(`${used} ${used === 1 ? 'evento usa' : 'eventos usan'} esta etiqueta. Si la borras, quedarán sin etiqueta. ¿Borrar?`)) return;
        editingLabels.splice(i, 1);
        renderLabelsEditor();
      },
    }, '🗑️');
    const share = h('button', {
      type: 'button', class: 'icon-btn small', 'aria-label': 'Compartir etiqueta', title: 'Compartir esta etiqueta',
      onclick: () => {
        if (!l.name.trim()) { $('#labels-error').textContent = 'Escribe primero el nombre de la etiqueta.'; return; }
        if (!applyLabels()) return;
        openShareDialog('label', l.id);
      },
    }, '👥');
    if (isShared('label', l.id)) share.classList.add('on');
    return h('li', null, color, name, h('span', { class: 'muted small' }, used ? String(used) : ''), share, del);
  }));
  // Etiquetas que otras personas compartieron contigo
  const shared = data.labels.filter((l) => !isMine('label', l.id));
  $('#labels-shared').hidden = !shared.length;
  $('#labels-shared-list').replaceChildren(...shared.map((l) => {
    const li = h('li', null, h('span', { class: 'label-swatch' }), h('span', { class: 'grow' }, labelTitle(l)),
      h('button', { type: 'button', class: 'btn small', onclick: () => { $('#labels-dialog').close(); openShareDialog('label', l.id); } }, 'Ver / salir'));
    li.style.setProperty('--label', l.color);
    return li;
  }));
}

// Guarda lo editado en la ventana de etiquetas (sin tocar las que te compartieron)
function applyLabels() {
  const clean = editingLabels.filter((l) => l.name.trim()).map((l) => ({ id: l.id, name: l.name.trim().slice(0, 40), color: safeColor(l.color) }));
  if (!clean.length) { $('#labels-error').textContent = 'Necesitas al menos una etiqueta con nombre.'; return false; }
  data.labels = [...clean, ...data.labels.filter((l) => !isMine('label', l.id))];
  for (const t of data.tasks) {
    if (!isEvent(t) || !t.labelId || !isMine('task', t.id)) continue;
    const l = labelById(t.labelId);
    if (!l) t.labelId = '';
    if (l) { t.labelName = l.name; t.labelColor = l.color; }
  }
  saveData();
  $('#labels-dialog').close();
  if (taskDialog.open) fillLabelSelect(taskForm.elements.labelId.value);
  render();
  return true;
}
$('#btn-add-label').addEventListener('click', () => {
  if (editingLabels.length >= 20) return;
  editingLabels.push({ id: uid(), name: '', color: COLORS[editingLabels.length % COLORS.length] });
  renderLabelsEditor();
  $('#labels-list').lastElementChild?.querySelector('input:not([type=color])')?.focus();
});
$('#labels-form').addEventListener('submit', (e) => {
  e.preventDefault();
  applyLabels();
});
$('#btn-labels').addEventListener('click', openLabelsDialog);

// ---------- Ocultar un depósito completo ----------
let hidingBucket = null;           // { projectId, bucketId, names }
function openHideBucketDialog(projectId, bucketId) {
  const p = projectById(projectId);
  const b = bucketById(projectId, bucketId);
  if (!p || !b) return;
  const info = projectPeople[projectId];
  const names = (info?.people || []).filter((n) => !sameName(n, myName()) && !sameName(n, info?.owner));
  hidingBucket = { projectId, bucketId, names: [...(b.hiddenFrom || [])] };
  $('#hide-title').textContent = `Ocultar el depósito «${b.name}»`;
  personChecks($('#hide-bucket-checks'), names, hidingBucket.names,
    (n, on) => { hidingBucket.names = toggleName(hidingBucket.names, n, on); });
  $('#hide-dialog').showModal();
}
$('#hide-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const b = hidingBucket && bucketById(hidingBucket.projectId, hidingBucket.bucketId);
  if (b) {
    if (hidingBucket.names.length) b.hiddenFrom = hidingBucket.names; else delete b.hiddenFrom;
    saveData();
    render();
  }
  $('#hide-dialog').close();
});

// ---------- Asignar y ocultar (proyectos compartidos) ----------
let dialogAssignees = [];
let dialogHidden = [];
const dropEmptyLists = (t) => { for (const k of ['assignees', 'hiddenFrom']) if (!t[k]?.length) delete t[k]; };

function personChecks(container, names, selected, onChange) {
  container.replaceChildren(...names.map((n) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = hasName(selected, n);
    box.addEventListener('change', () => onChange(n, box.checked));
    return h('label', { class: 'person-check' }, box, h('span', null, displayName(n) + (sameName(n, myName()) ? ' (tú)' : '')));
  }));
}
const toggleName = (list, n, on) => (on ? [...list.filter((x) => !sameName(x, n)), n] : list.filter((x) => !sameName(x, n)));

function renderPeopleFields(projectId) {
  const info = projectPeople[projectId];
  const people = info?.people || [];
  const shared = people.length > 1;
  $('#assign-field').hidden = !shared;
  if (shared) personChecks($('#assign-checks'), people, dialogAssignees, (n, on) => { dialogAssignees = toggleName(dialogAssignees, n, on); });
  // Ocultar: lo decide el dueño del proyecto o quien creó la tarea. Al dueño y al creador no se les oculta.
  const task = editingTaskId ? data.tasks.find((t) => t.id === editingTaskId) : null;
  const creator = task ? (isMine('task', task.id) ? myName() : ownerOf('task', task.id)) : myName();
  const canHide = shared && (ownsProject(projectById(projectId)) || sameName(creator, myName()));
  const hideable = people.filter((n) => !sameName(n, myName()) && !sameName(n, info?.owner) && !sameName(n, creator));
  $('#hide-field').hidden = !canHide || !hideable.length;
  if (canHide) personChecks($('#hide-checks'), hideable, dialogHidden, (n, on) => { dialogHidden = toggleName(dialogHidden, n, on); });
}

// ---------- Pasos dentro de la ventana de tarea ----------
// Se editan en una copia (dialogSteps) y solo se guardan al tocar "Guardar"
let dialogSteps = [];

function renderStepsEditor() {
  const done = dialogSteps.filter((s) => s.done).length;
  $('#steps-count').textContent = dialogSteps.length ? `${done} de ${dialogSteps.length}` : '';
  $('#steps-list').replaceChildren(...dialogSteps.map((s, i) => {
    const box = h('input', { type: 'checkbox', 'aria-label': 'Paso completado' });
    box.checked = s.done;
    box.addEventListener('change', () => { s.done = box.checked; renderStepsEditor(); });
    const text = h('input', { class: 'step-text' + (s.done ? ' done' : ''), value: s.title, maxlength: 200, 'aria-label': 'Texto del paso' });
    text.addEventListener('input', () => { s.title = text.value; });
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#step-new').focus(); } });
    const del = h('button', {
      type: 'button', class: 'icon-btn small', 'aria-label': 'Quitar paso', title: 'Quitar paso',
      onclick: () => { dialogSteps.splice(i, 1); renderStepsEditor(); },
    }, '✕');
    return h('li', null, box, text, del);
  }));
  $('#step-new').hidden = $('#step-add').hidden = dialogSteps.length >= MAX_STEPS;
}

function addStepFromInput() {
  const input = $('#step-new');
  const title = input.value.trim();
  if (!title || dialogSteps.length >= MAX_STEPS) return false;
  dialogSteps.push({ id: uid(), title: title.slice(0, 200), done: false });
  input.value = '';
  renderStepsEditor();
  return true;
}

$('#step-add').addEventListener('click', () => {
  addStepFromInput();
  $('#step-new').focus();   // el teclado sigue abierto para el siguiente paso
});

$('#step-new').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();          // Enter agrega el paso en vez de guardar la tarea
  addStepFromInput();
});

// Texto de ayuda bajo el selector de recordatorio
function updateReminderHint() {
  const f = taskForm.elements;
  const hint = $('#reminder-hint');
  if (f.reminder.value === '') hint.textContent = '';
  else if (!f.date.value) hint.textContent = 'Elige una fecha para que el recordatorio funcione.';
  else if (!f.time.value) hint.textContent = `Sin hora: se tomará como referencia las ${DEFAULT_REMINDER_HOUR}.`;
  else hint.textContent = 'Te avisaremos ' + reminderWhenText(f.date.value, f.time.value, Number(f.reminder.value)) + '.';
}
['reminder', 'date', 'time'].forEach((name) =>
  taskForm.elements[name].addEventListener('input', updateReminderHint));

// Lista de depósitos del proyecto elegido (se oculta si la tarea no tiene proyecto)
function fillBucketSelect(projectId, selected) {
  const buckets = bucketsOf(projectId);
  const select = taskForm.elements.bucketId;
  select.replaceChildren(...buckets.map((b) => h('option', { value: b.id }, b.name)));
  select.value = validBucketId(projectId, selected);
  $('#bucket-field').hidden = !buckets.length;
}
taskForm.elements.projectId.addEventListener('change', (e) => {
  fillBucketSelect(e.target.value, '');
  renderPeopleFields(e.target.value);
  loadPeople(e.target.value).then(() => renderPeopleFields(taskForm.elements.projectId.value));
});

/* ---------- Repetir: controles de la ventana ---------- */

// Botones L M X J V S D para elegir los días de la semana
$('#repeat-weekdays').append(...WEEK_ORDER.map((wd) => {
  const btn = h('button', { type: 'button', class: 'wd-btn', 'data-wd': String(wd),
    'aria-label': DAY_NAMES[wd], 'aria-pressed': 'false' }, DAY_NAMES[wd][0].toUpperCase());
  if (wd === 3) btn.textContent = 'X';   // miércoles se abrevia X para no confundir con martes
  btn.addEventListener('click', () => {
    btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-pressed') !== 'true'));
    updateRepeatUI();
  });
  return btn;
}));

function setPressedWeekdays(days) {
  document.querySelectorAll('.wd-btn').forEach((b) =>
    b.setAttribute('aria-pressed', String(days.includes(Number(b.dataset.wd)))));
}

// Qué opción rápida corresponde a una regla guardada (o "custom")
function presetOf(r, dateStr) {
  if (!r) return '';
  const dow = dateStr ? parseDate(dateStr).getDay() : null;
  const onlyDow = r.freq === 'week' && r.weekdays.length === 1 && r.weekdays[0] === dow;
  if (r.freq === 'day' && r.interval === 1) return 'daily';
  if (isWeekdaysOnly(r)) return 'weekdays';
  if (onlyDow && r.interval === 1) return 'weekly';
  if (onlyDow && r.interval === 2) return 'biweekly';
  if (r.freq === 'month' && r.interval === 1 && r.monthMode === 'date') return 'monthly';
  if (r.freq === 'year' && r.interval === 1) return 'yearly';
  return 'custom';
}

function loadRepeatIntoForm(r, dateStr) {
  const f = taskForm.elements;
  const dow = parseDate(dateStr || todayStr()).getDay();
  f.repeat.value = presetOf(r, dateStr);
  f.repeatInterval.value = r ? r.interval : 1;
  f.repeatFreq.value = r ? r.freq : 'week';
  f.repeatMonthMode.value = r?.monthMode || 'date';
  f.repeatUntil.value = r?.until || '';
  setPressedWeekdays(r?.freq === 'week' ? r.weekdays : [dow]);
  updateRepeatUI();
}

function readRepeatFromForm() {
  const f = taskForm.elements;
  const preset = f.repeat.value;
  if (!preset) return null;
  const date = f.date.value || todayStr();
  const dow = parseDate(date).getDay();
  const presets = {
    daily: { freq: 'day', interval: 1 },
    weekdays: { freq: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] },
    weekly: { freq: 'week', interval: 1, weekdays: [dow] },
    biweekly: { freq: 'week', interval: 2, weekdays: [dow] },
    monthly: { freq: 'month', interval: 1, monthMode: 'date' },
    yearly: { freq: 'year', interval: 1 },
  };
  const r = presets[preset] || {
    freq: f.repeatFreq.value,
    interval: parseInt(f.repeatInterval.value, 10) || 1,
    weekdays: [...document.querySelectorAll('.wd-btn[aria-pressed="true"]')].map((b) => Number(b.dataset.wd)),
    monthMode: f.repeatMonthMode.value,
  };
  r.until = f.repeatUntil.value || '';
  return finalizeRepeat(sanitizeRepeat(r), date);
}

// Muestra/oculta los controles según la opción elegida y explica qué pasará
function updateRepeatUI() {
  const f = taskForm.elements;
  const preset = f.repeat.value;
  const custom = preset === 'custom';
  const freq = f.repeatFreq.value;
  $('#repeat-custom').hidden = !custom;
  $('#repeat-weekdays').hidden = !(custom && freq === 'week');
  $('#repeat-month-mode').hidden = !(custom && freq === 'month');
  $('#repeat-until-field').hidden = !preset;

  const d = parseDate(f.date.value || todayStr());
  $('#mm-date').textContent = `El día ${d.getDate()} de cada mes`;
  $('#mm-nth').textContent = `El ${ORDINALS[nthOfMonth(d)]} ${DAY_NAMES[d.getDay()]} de cada mes`;

  const hint = $('#repeat-hint');
  if (!preset) { hint.textContent = ''; return; }
  if (!f.date.value) { hint.textContent = 'Elige la fecha de la primera vez para que se repita.'; return; }
  const r = readRepeatFromForm();
  const next = nextOccurrence(f.date.value, r);
  hint.textContent = '🔁 ' + describeRepeat(r) +
    (next ? ` · la siguiente sería: ${friendlyDate(next)}` : ' · no habrá más repeticiones');
}

['repeat', 'repeatFreq', 'repeatInterval', 'repeatUntil', 'date'].forEach((name) =>
  taskForm.elements[name].addEventListener('input', updateRepeatUI));
taskForm.querySelectorAll('input[name="repeatMonthMode"]').forEach((el) =>
  el.addEventListener('change', updateRepeatUI));
// Al cambiar la fecha, las opciones semanales siguen al nuevo día de la semana
taskForm.elements.date.addEventListener('change', () => {
  if (taskForm.elements.repeat.value !== 'custom' && taskForm.elements.date.value) {
    setPressedWeekdays([parseDate(taskForm.elements.date.value).getDay()]);
  }
});

$('#btn-share-task').addEventListener('click', () => {
  if (editingTaskId) openShareDialog('task', editingTaskId);
});

$('#btn-delete-task').addEventListener('click', () => {
  const t = data.tasks.find((x) => x.id === editingTaskId);
  const msg = t?.repeat && !t.done
    ? '¿Eliminar esta tarea?\n\nSe repite, así que también se detendrá la serie (no se crearán más).'
    : '¿Eliminar esta tarea?';
  if (editingTaskId && confirm(msg)) {
    deleteTask(editingTaskId);
    taskDialog.close();
  }
});


/* =====================================================================
   7. VENTANA DE PROYECTO
   ===================================================================== */

function openProjectDialog(id, defaultGroupId = '') {
  editingProjectId = id;
  const p = id ? projectById(id) : null;
  $('#project-dialog-title').textContent = p ? 'Editar proyecto' : 'Nuevo proyecto';
  projectForm.elements.name.value = p ? p.name : '';
  const groupSelect = projectForm.elements.groupId;
  groupSelect.replaceChildren(
    h('option', { value: '' }, 'Sin grupo'),
    ...data.groups.map((g) => h('option', { value: g.id }, g.name)));
  // Un proyecto nuevo creado desde la vista de un grupo queda en ese grupo
  const fromView = currentView.startsWith('group:') ? currentView.slice(6) : '';
  groupSelect.value = p ? groupOf(p) : (defaultGroupId || fromView);
  const current = p ? p.color : COLORS[data.projects.length % COLORS.length];

  $('#swatches').replaceChildren(...COLORS.map((c) => {
    const input = h('input', { type: 'radio', name: 'color', value: c, 'aria-label': c });
    input.checked = c === current;
    const swatch = h('span');
    swatch.style.background = c;
    return h('label', null, input, swatch);
  }));
  $('#btn-delete-project').hidden = !p;

  projectDialog.showModal();
  projectForm.elements.name.focus();
}

projectForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = projectForm.elements.name.value.trim();
  const color = projectForm.querySelector('input[name="color"]:checked')?.value || COLORS[0];
  let groupId = groupById(projectForm.elements.groupId.value) ? projectForm.elements.groupId.value : '';
  if (!name) return;
  const editing = editingProjectId && projectById(editingProjectId);
  // Un proyecto compartido cuyo grupo no ves: si no elegiste otro, sigue en el grupo de su dueño
  if (editing && !groupId && editing.groupId && !groupById(editing.groupId)) groupId = editing.groupId;
  if (editingProjectId) {
    Object.assign(projectById(editingProjectId), { name, color, groupId });
  } else {
    const p = { id: uid(), name, color, groupId, buckets: [newBucket(DEFAULT_BUCKET_NAME)] };
    data.projects.push(p);
    currentView = 'project:' + p.id;
  }
  saveData();
  projectDialog.close();
  closeSidebar();
  render();
});

$('#btn-delete-project').addEventListener('click', () => {
  const id = editingProjectId;
  if (!isMine('project', id)) {
    alert(`Este proyecto es de ${ownerOf('project', id)}: solo esa persona puede eliminarlo.\n\nSi ya no quieres verlo, abre "Compartir" y toca "Salir".`);
    return;
  }
  const n = data.tasks.filter((t) => t.projectId === id).length;
  const msg = n
    ? `¿Eliminar este proyecto y sus ${n} tareas? Esta acción no se puede deshacer.`
    : '¿Eliminar este proyecto?';
  if (!confirm(msg)) return;
  data.projects = data.projects.filter((p) => p.id !== id);
  data.tasks = data.tasks.filter((t) => t.projectId !== id);
  saveData();
  projectDialog.close();
  setView('today');
});


/* ---------- Grupos ---------- */

const groupDialog = $('#group-dialog');
const groupForm = $('#group-form');
let editingGroupId = null;

function openGroupDialog(id) {
  editingGroupId = id;
  const g = id ? groupById(id) : null;
  $('#group-dialog-title').textContent = g ? 'Editar grupo' : 'Nuevo grupo';
  groupForm.elements.name.value = g ? g.name : '';
  $('#btn-delete-group').hidden = !g;
  groupDialog.showModal();
  groupForm.elements.name.focus();
}

groupForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = groupForm.elements.name.value.trim().slice(0, 60);
  if (!name) return;
  if (editingGroupId) {
    groupById(editingGroupId).name = name;
  } else {
    const g = { id: uid(), name, collapsed: false };
    data.groups.push(g);
    currentView = 'group:' + g.id;
  }
  saveData();
  groupDialog.close();
  closeSidebar();
  render();
});

// Al eliminar un grupo, sus proyectos y tareas NO se borran: quedan "Sin grupo"
$('#btn-delete-group').addEventListener('click', () => {
  const g = groupById(editingGroupId);
  if (!g) return;
  if (!isMine('group', g.id)) {
    alert(`Este grupo es de ${ownerOf('group', g.id)}: solo esa persona puede eliminarlo.\n\nSi ya no quieres verlo, abre "Compartir" y toca "Salir".`);
    return;
  }
  const projects = projectsOfGroup(g.id);
  const msg = projects.length
    ? `¿Eliminar el grupo «${g.name}»?\n\nSus ${projects.length} proyectos y sus tareas NO se borran: quedarán "Sin grupo".`
    : `¿Eliminar el grupo «${g.name}»?`;
  if (!confirm(msg)) return;
  projects.forEach((p) => { p.groupId = ''; });
  data.groups = data.groups.filter((x) => x.id !== g.id);
  saveData();
  groupDialog.close();
  setView('today');
});

$('#btn-new-group').addEventListener('click', () => openGroupDialog(null));


/* =====================================================================
   8. RECORDATORIOS Y NOTIFICACIONES
   ---------------------------------------------------------------------
   Cada 20 segundos revisamos si a alguna tarea le toca su aviso.
   Cuando le toca, mostramos:
     - un aviso dentro de la app (siempre), y
     - una notificación del sistema (si diste permiso y la app no está al frente).
   ===================================================================== */

const MAX_LATE_MS = 12 * 60 * 60 * 1000;  // avisos atrasados de más de 12 h se descartan
const canNotify = 'Notification' in window;

// Momento exacto (en milisegundos) en que debe sonar el aviso de una tarea
function reminderTime(task) {
  if (task.reminder == null || !task.date || task.done) return null;
  if (task.snoozeUntil) return task.snoozeUntil;
  const [y, m, d] = task.date.split('-').map(Number);
  const [hh, mm] = (task.time || DEFAULT_REMINDER_HOUR).split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm).getTime() - task.reminder * 60 * 1000;
}

function formatWhen(ms) {
  const d = new Date(ms);
  return `${friendlyDate(toDateStr(d))} a las ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function reminderWhenText(date, time, minutes) {
  return formatWhen(reminderTime({ date, time, reminder: minutes, done: false }));
}

function reminderChip(task) {
  if (task.done || task.reminder == null || !task.date) return null;
  if (task.snoozeUntil && !task.reminderSent) {
    const d = new Date(task.snoozeUntil);
    return h('span', { class: 'chip' }, `⏰ Pospuesto a las ${pad(d.getHours())}:${pad(d.getMinutes())}`);
  }
  const label = REMINDER_OPTIONS.find(([v]) => v === task.reminder)?.[1] || '';
  return h('span', { class: 'chip' + (task.reminderSent ? ' muted-chip' : '') }, '🔔 ' + label);
}

function checkReminders() {
  const now = Date.now();
  let changed = false;
  if (rollRecurringEvents()) changed = true;
  for (const task of data.tasks) {
    const at = reminderTime(task);
    if (at == null || task.reminderSent || at > now) continue;
    task.reminderSent = true;
    changed = true;
    if (now - at < MAX_LATE_MS) fireReminder(task, now - at > 5 * 60 * 1000);
  }
  if (changed) { saveData(); render(); }
}

// Un evento que se repite, cuando ya pasó, avanza a su próxima fecha (así su aviso vuelve a sonar).
// "repeatFrom" guarda la primera fecha, para seguir viéndolo en los días anteriores de la Agenda.
function rollRecurringEvents() {
  const today = todayStr();
  let changed = false;
  for (const t of data.tasks) {
    if (!isEvent(t) || !t.repeat || !t.date || t.date >= today) continue;
    let next = t.date;
    for (let i = 0; next && next < today && i < 5000; i++) next = nextOccurrence(next, t.repeat);
    if (!next) continue;            // la serie ya terminó
    t.repeatFrom ||= t.date;
    t.date = next;
    t.reminderSent = false;
    t.snoozeUntil = null;
    changed = true;
  }
  return changed;
}

function fireReminder(task, late) {
  const body = (late ? 'Atrasado · ' : '') + (isEvent(task)
    ? `🕒 ${friendlyDate(task.date)} · ${timeRange(task)}${task.location ? ' · 📍 ' + task.location : ''}`
    : (task.date ? friendlyDate(task.date) + (task.time ? ' a las ' + task.time : '') : ''));
  showToast(task, body);
  playBeep();
  const appInFront = document.visibilityState === 'visible' && document.hasFocus();
  if (!appInFront) showSystemNotification(task, body);
}

// --- Notificación del sistema (la que aparece fuera de la app) ---
async function showSystemNotification(task, body) {
  if (!canNotify || Notification.permission !== 'granted') return;
  const options = {
    body,
    icon: 'icons/icon-192.png',   // Android no muestra íconos SVG en notificaciones
    badge: 'icons/icon-192.png',
    tag: task.id,                 // evita duplicados de la misma tarea
    requireInteraction: true,     // se queda visible hasta que la atiendas
    data: { taskId: task.id, joinUrl: isEvent(task) ? safeUrl(task.meetingUrl)?.href || '' : '' },
    actions: [
      ...(isEvent(task) && safeUrl(task.meetingUrl) ? [{ action: 'join', title: '🎥 Unirse' }] : []),
      ...(isEvent(task) ? [] : [{ action: 'done', title: '✓ Completar' }]),
      { action: 'snooze', title: `⏰ Posponer ${SNOOZE_MINUTES} min` },
    ],
  };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) return reg.showNotification('🔔 ' + task.title, options);
    delete options.actions;       // las acciones solo funcionan con service worker
    const n = new Notification('🔔 ' + task.title, options);
    n.onclick = () => { window.focus(); handleReminderAction('open', task.id); n.close(); };
  } catch (err) {
    console.warn('No se pudo mostrar la notificación:', err);
  }
}

// --- Aviso dentro de la app ---
function showToast(task, body) {
  const close = () => toast.remove();
  const toast = h('div', { class: 'toast', role: 'alert' },
    h('div', { class: 'toast-text', onclick: () => { close(); openDetail(task.id); } },
      h('strong', null, '🔔 ' + task.title),
      body ? h('span', null, body) : null),
    h('div', { class: 'toast-actions' },
      isEvent(task) && safeUrl(task.meetingUrl)
        ? h('a', { class: 'btn small primary', href: safeUrl(task.meetingUrl).href, target: '_blank', rel: 'noopener noreferrer', onclick: close },
          '🎥 Unirse' + (meetingApp(safeUrl(task.meetingUrl)) ? ' a ' + meetingApp(safeUrl(task.meetingUrl)) : '')) : null,
      isEvent(task) ? null : h('button', { class: 'btn small primary', onclick: () => { close(); handleReminderAction('done', task.id); } }, '✓ Completar'),
      h('button', { class: 'btn small', onclick: () => { close(); handleReminderAction('snooze', task.id); } }, `⏰ ${SNOOZE_MINUTES} min`),
      h('button', { class: 'icon-btn small', 'aria-label': 'Cerrar aviso', onclick: close }, '✕')));
  toast.dataset.taskId = task.id;
  document.querySelector(`.toast[data-task-id="${task.id}"]`)?.remove();
  $('#toasts').append(toast);
}

// --- Aviso informativo corto que desaparece solo ---
function showInfo(text) {
  const toast = h('div', { class: 'toast info', role: 'status' },
    h('div', { class: 'toast-text' }, h('span', null, text)));
  $('#toasts').append(toast);
  setTimeout(() => toast.remove(), 4500);
}

// --- Sonido corto (puede no sonar si aún no has tocado la página) ---
let audioCtx;
function playBeep() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.6);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.6);
  } catch { /* sin sonido, no pasa nada */ }
}

// --- Qué hacer cuando tocas Completar / Posponer / la notificación ---
function handleReminderAction(action, taskId) {
  const task = data.tasks.find((t) => t.id === taskId);
  if (!task) return;
  document.querySelector(`.toast[data-task-id="${taskId}"]`)?.remove();
  if (action === 'done') {
    if (!task.done && !isEvent(task)) toggleTask(taskId);
  } else if (action === 'snooze') {
    updateTask(taskId, { snoozeUntil: Date.now() + SNOOZE_MINUTES * 60 * 1000, reminderSent: false });
  } else {
    openDetail(taskId);
  }
}

// --- Permiso para notificar ---
async function requestNotificationPermission() {
  if (!canNotify || Notification.permission !== 'default') return;
  try { await Notification.requestPermission(); } catch { /* navegadores antiguos */ }
  renderNotificationButton();
}

function renderNotificationButton() {
  const btn = $('#btn-notifications');
  if (!canNotify) { btn.hidden = true; return; }
  btn.hidden = false;
  const p = Notification.permission;
  btn.textContent = p === 'granted' ? '🔔 Probar notificación'
    : p === 'denied' ? '🔕 Notificaciones bloqueadas'
    : '🔔 Activar notificaciones';
}

$('#btn-notifications').addEventListener('click', async () => {
  const p = canNotify ? Notification.permission : 'denied';
  if (p === 'default') {
    await requestNotificationPermission();
    if (Notification.permission === 'granted') testNotification();
  } else if (p === 'granted') {
    testNotification();
  } else {
    alert('Las notificaciones están bloqueadas para esta app.\n\n' +
      'Para activarlas, toca el ícono 🔒 junto a la dirección del navegador, ' +
      'busca "Notificaciones" y elige "Permitir". Luego recarga la página.');
  }
});

function testNotification() {
  const fake = { id: 'prueba', title: '¡Las notificaciones funcionan!' };
  showSystemNotification(fake, 'Así se verán tus recordatorios.');
  showToast(fake, 'Así se verán tus recordatorios.');
  playBeep();
}

// Mensajes del service worker cuando tocas una notificación del sistema
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'reminder-action') handleReminderAction(e.data.action, e.data.taskId);
  });
}

// Si la app se abrió desde una notificación (?task=...&action=...)
function handleLaunchParams() {
  const params = new URLSearchParams(location.search);
  const taskId = params.get('task');
  if (!taskId) return;
  history.replaceState(null, '', location.pathname);
  handleReminderAction(params.get('action') || 'open', taskId);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkReminders();
});


/* =====================================================================
   9. COPIA DE SEGURIDAD (exportar / importar)
   ===================================================================== */

$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `agendax-${todayStr()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#input-import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let imported;
  try {
    imported = sanitizeData(JSON.parse(await file.text()));
    if (!imported) throw new Error('formato');
  } catch {
    alert('El archivo no es una copia de seguridad válida.');
    return;
  }
  importData(imported);
});

async function importData(imported) {
  const choice = await askImportMode(imported);
  if (choice === 'merge') {
    const r = mergeData(imported);
    saveData();
    closeSidebar();
    setView('all');
    showInfo(`✅ Se agregaron ${r.tasks} tareas y ${r.projects} proyectos nuevos.` +
      (r.skipped ? ` ${r.skipped} tareas ya estaban y no se repitieron.` : ''));
  } else if (choice === 'replace') {
    if (!confirm('¿Seguro? Se borrarán TODAS tus tareas actuales y se reemplazarán por las del archivo.')) return;
    data = imported;
    saveData();
    setView('today');
  }
}

// Pregunta si combinar o reemplazar. Devuelve 'merge', 'replace' o '' (cancelar)
function askImportMode(imported) {
  const dialog = $('#import-dialog');
  $('#import-summary').textContent =
    `El archivo tiene ${imported.tasks.length} tareas y ${imported.projects.length} proyectos. ` +
    `Ahora tienes ${data.tasks.length} tareas y ${data.projects.length} proyectos.`;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
  });
}

// Suma los datos de una copia a los actuales, sin borrar nada.
// - Un proyecto con el mismo nombre se une al que ya tienes (y lo mismo con sus depósitos).
// - Una tarea que ya existe (mismo id, o mismo título y fecha en el mismo proyecto) no se repite.
function mergeData(imported) {
  const norm = (s) => s.trim().toLowerCase();
  const groupMap = {};    // id del archivo → id actual
  const projectMap = {};
  const bucketMap = {};
  let newProjects = 0;

  // Los grupos con el mismo nombre se unen
  for (const g of imported.groups || []) {
    let target = groupById(g.id) || data.groups.find((x) => norm(x.name) === norm(g.name));
    if (!target) { target = { ...g }; data.groups.push(target); }
    groupMap[g.id] = target.id;
  }

  for (const p of imported.projects) {
    let target = projectById(p.id) || data.projects.find((x) => norm(x.name) === norm(p.name));
    if (!target) {
      target = { ...p, groupId: groupMap[p.groupId] || '', buckets: [] };
      data.projects.push(target);
      newProjects++;
    } else if (!target.groupId && groupMap[p.groupId]) {
      target.groupId = groupMap[p.groupId];   // si tu proyecto no tenía grupo, toma el del archivo
    }
    projectMap[p.id] = target.id;
    for (const b of p.buckets) {
      let tb = target.buckets.find((x) => x.id === b.id) || target.buckets.find((x) => norm(x.name) === norm(b.name));
      if (!tb) { tb = { ...b }; target.buckets.push(tb); }
      bucketMap[b.id] = tb.id;
    }
  }

  const ids = new Set(data.tasks.map((t) => t.id));
  const keyOf = (t) => `${t.projectId}|${norm(t.title)}|${t.date}`;
  const keys = new Set(data.tasks.map(keyOf));
  let added = 0, skipped = 0;

  for (const t of imported.tasks) {
    const task = { ...t, projectId: projectMap[t.projectId] || '', bucketId: bucketMap[t.bucketId] || '' };
    task.bucketId = validBucketId(task.projectId, task.bucketId);
    if (ids.has(task.id) || keys.has(keyOf(task))) { skipped++; continue; }
    data.tasks.push(task);
    ids.add(task.id);
    keys.add(keyOf(task));
    added++;
  }
  return { tasks: added, projects: newProjects, skipped };
}


/* =====================================================================
   10. EVENTOS GENERALES
   ===================================================================== */

document.querySelectorAll('#nav-views button').forEach((b) =>
  b.addEventListener('click', () => setView(b.dataset.view)));

$('#btn-new-project').addEventListener('click', () => openProjectDialog(null));
$('#btn-add').addEventListener('click', () => openTaskDialog(null));

// Agregar tarea rápida con Enter
$('#quick-add').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#quick-input');
  const title = input.value.trim();
  if (!title) return;
  addTask({ title, ...defaultsForView() });
  input.value = '';
});

// Botones "Cancelar" y clic fuera de la ventana para cerrar
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach((d) =>
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

// Si cambia el tamaño de la pantalla, los bloques de eventos se vuelven a ubicar
window.addEventListener('resize', () => { if (currentView === 'agenda' && agendaMode === 'day') layoutEventBlocks(); });

// Menú lateral en celular
function closeSidebar() {
  $('#sidebar').classList.remove('open');
  $('#backdrop').classList.remove('show');
}
$('#btn-menu').addEventListener('click', () => {
  $('#sidebar').classList.add('open');
  $('#backdrop').classList.add('show');
});
$('#backdrop').addEventListener('click', closeSidebar);

// Reloj de la app: revisa recordatorios y refresca "Hoy" pasada la medianoche
let lastDay = todayStr();
setInterval(() => {
  if (todayStr() !== lastDay) { lastDay = todayStr(); render(); }
  checkReminders();
}, 20 * 1000);

// Registrar el "service worker" para que la app funcione sin internet y sea instalable
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker:', err));
}

/* ---------- Espera: la C de Corex Software girando ---------- */
// Solo aparece si la espera dura más de medio segundo (así no parpadea en lo rápido)
const loaderEl = $('#loader');
let loaderCount = 0, loaderTimer = null;
loaderEl.addEventListener('cancel', (e) => e.preventDefault());   // Esc no la cierra a medias
function showLoader(text = 'Un momento…') {
  loaderCount++;
  $('#loader-text').textContent = text;
  if (loaderCount === 1) {
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(() => { if (loaderCount && !loaderEl.open) loaderEl.showModal(); }, 500);
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    loaderCount = Math.max(0, loaderCount - 1);
    if (!loaderCount) { clearTimeout(loaderTimer); if (loaderEl.open) loaderEl.close(); }
  };
}
async function withLoader(text, work) {
  const hide = showLoader(text);
  try { return await work(); } finally { hide(); }
}

// ---------- Arranque ----------
data = loadData();
calMonth = startOfMonth(new Date());
selectedDay = todayStr();
saveData();
render();
$('#splash')?.remove();
renderNotificationButton();
handleLaunchParams();
checkReminders();

$('#btn-select').addEventListener('click', () => setSelecting(!selecting));
$('#select-cancel').addEventListener('click', () => setSelecting(false));
$('#select-all').addEventListener('click', () => {
  const ids = [...contentEl.querySelectorAll('.select-item:not(.not-selectable)')].map((li) => li.dataset.id);
  const all = ids.length && ids.every((id) => selectedTasks.has(id));
  ids.forEach((id) => (all ? selectedTasks.delete(id) : selectedTasks.add(id)));
  render();
});
$('#select-share').addEventListener('click', () => {
  if (selectedTasks.size) openShareDialog('tasks', [...selectedTasks]);
});
