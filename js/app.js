'use strict';

/* =====================================================================
   CHRONOS — lógica de la aplicación
   ---------------------------------------------------------------------
   Los datos se guardan en el navegador (localStorage) con esta forma:
   {
     projects: [{ id, name, color }],
     tasks:    [{ id, title, notes, projectId, date: "AAAA-MM-DD",
                  time: "HH:MM", priority: 1|2|3, done, createdAt, completedAt,
                  reminder: minutos antes (o null), reminderSent, snoozeUntil }]
   }
   ===================================================================== */

const STORAGE_KEY = 'chronos-v1';
const OLD_STORAGE_KEY = 'mis-pendientes-v1';  // nombre anterior de la app: se migra una sola vez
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

// ---------- Estado de la app ----------
// (se llenan al final del archivo, cuando todas las funciones ya existen)
let data;
let currentView = 'today';          // today | upcoming | agenda | all | done | project:<id>
let calMonth;
let selectedDay;
let editingTaskId = null;
let editingProjectId = null;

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
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(OLD_STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeData(JSON.parse(raw));
      if (parsed) return parsed;
    }
  } catch (err) {
    console.warn('No se pudieron leer los datos guardados:', err);
  }
  return sampleData();
}

function saveData() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// Datos de ejemplo para la primera vez que se abre la app
function sampleData() {
  const personal = { id: uid(), name: 'Personal', color: COLORS[0] };
  const trabajo = { id: uid(), name: 'Trabajo', color: COLORS[1] };
  const now = Date.now();
  const t = todayStr();
  const mk = (title, extra) => ({
    id: uid(), title, notes: '', projectId: personal.id, date: '', time: '',
    priority: 3, done: false, createdAt: now, completedAt: null,
    reminder: null, reminderSent: false, snoozeUntil: null, ...extra,
  });
  return {
    projects: [personal, trabajo],
    tasks: [
      mk('👋 Bienvenido: toca el círculo para completar esta tarea', { date: t }),
      mk('Toca el texto de una tarea para editarla', { date: t, notes: 'Puedes cambiar fecha, hora, prioridad y proyecto.' }),
      mk('Revisar correo pendiente', { projectId: trabajo.id, date: t, time: '09:00', priority: 2 }),
      mk('Reunión de planificación', { projectId: trabajo.id, date: addDays(t, 1), time: '10:30', priority: 1, reminder: 15 }),
      mk('Crear mi primer proyecto con el botón ＋ del menú', { date: addDays(t, 2) }),
    ],
  };
}

// Revisa que los datos tengan la forma correcta (útil al importar copias)
function sanitizeData(d) {
  if (!d || !Array.isArray(d.projects) || !Array.isArray(d.tasks)) return null;
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const isTime = (s) => typeof s === 'string' && /^\d{2}:\d{2}$/.test(s);
  const projects = d.projects
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
    .map((p) => ({ id: p.id, name: p.name.slice(0, 60), color: safeColor(p.color) }));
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
    }));
  return { projects, tasks };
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
   3. CONSULTAS SOBRE LAS TAREAS
   ===================================================================== */

const projectById = (id) => data.projects.find((p) => p.id === id);
const pending = () => data.tasks.filter((t) => !t.done);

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
  data.tasks.push({
    id: uid(), title: '', notes: '', projectId: data.projects[0]?.id || '',
    date: '', time: '', priority: 3, done: false,
    createdAt: Date.now(), completedAt: null,
    reminder: null, reminderSent: false, snoozeUntil: null, ...fields,
  });
  saveData();
  render();
}

function updateTask(id, fields) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) return;
  Object.assign(task, fields);
  saveData();
  render();
}

function toggleTask(id) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) return;
  updateTask(id, { done: !task.done, completedAt: task.done ? null : Date.now() });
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

function render() {
  renderSidebar();
  renderHeader();
  renderContent();
}

function renderSidebar() {
  document.querySelectorAll('#nav-views button').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === currentView));

  const setCount = (id, n) => { $(id).textContent = n || ''; };
  setCount('#count-today', todayTasks().length);
  setCount('#count-upcoming', upcomingTasks().length);
  setCount('#count-all', pending().length);

  const nav = $('#nav-projects');
  nav.replaceChildren(...data.projects.map((p) => {
    const n = pending().filter((t) => t.projectId === p.id).length;
    const btn = h('button', { class: currentView === 'project:' + p.id ? 'active' : '' },
      h('span', { class: 'ico' }, dot(p.color)),
      h('span', { class: 'label' }, p.name),
      h('span', { class: 'count' }, n || ''));
    btn.addEventListener('click', () => setView('project:' + p.id));
    return btn;
  }));
}

function renderHeader() {
  let title = '', subtitle = '';
  const t = todayStr();
  switch (currentView) {
    case 'today': title = 'Hoy'; subtitle = capitalize(fmtLong.format(new Date())); break;
    case 'upcoming': title = 'Próximos 7 días'; subtitle = `${friendlyDate(t)} – ${friendlyDate(addDays(t, 7))}`; break;
    case 'agenda': title = 'Agenda'; subtitle = 'Toca un día para ver sus tareas'; break;
    case 'all': title = 'Todas las tareas'; subtitle = `${pending().length} pendientes`; break;
    case 'done': title = 'Completadas'; subtitle = `${data.tasks.length - pending().length} tareas terminadas`; break;
    default: {
      const p = projectById(currentView.slice(8));
      title = p ? p.name : 'Proyecto';
      subtitle = p ? `${pending().filter((x) => x.projectId === p.id).length} pendientes` : '';
    }
  }
  $('#view-title').textContent = title;
  $('#view-subtitle').textContent = subtitle;
  document.title = `${title} · Chronos`;
}

function taskItem(task) {
  const p = projectById(task.projectId);
  const overdue = !task.done && task.date && task.date < todayStr();
  return h('li', { class: `task prio-${task.priority}${task.done ? ' done' : ''}` },
    h('button', {
      class: 'check',
      'aria-label': task.done ? 'Marcar como pendiente' : 'Completar tarea',
      onclick: () => toggleTask(task.id),
    }),
    h('div', { class: 'task-body', onclick: () => openTaskDialog(task.id) },
      h('div', { class: 'task-title' }, task.title),
      task.notes ? h('div', { class: 'task-notes' }, task.notes) : null,
      h('div', { class: 'task-meta' },
        task.date ? h('span', { class: 'chip' + (overdue ? ' overdue' : '') },
          '📅 ' + friendlyDate(task.date) + (task.time ? ' · ' + task.time : '')) : null,
        p && !currentView.startsWith('project:') ? h('span', { class: 'chip' }, dot(p.color), p.name) : null,
        task.priority < 3 ? h('span', { class: 'chip' }, PRIORITY_LABEL[task.priority]) : null,
        reminderChip(task))));
}

function group(title, tasks, opts = {}) {
  return h('div', { class: 'group' },
    h('div', { class: 'group-header' + (opts.overdue ? ' overdue' : '') },
      opts.color ? dot(opts.color) : null,
      title, h('span', { class: 'muted' }, String(tasks.length))),
    h('ul', { class: 'task-list' }, tasks.map(taskItem)));
}

function emptyState(icon, text) {
  return h('div', { class: 'empty' }, h('div', { class: 'big' }, icon), h('div', null, text));
}

function renderContent() {
  const nodes = [];
  const t = todayStr();

  if (currentView === 'today') {
    const overdue = sortTasks(pending().filter((x) => x.date && x.date < t));
    const today = sortTasks(pending().filter((x) => x.date === t));
    if (overdue.length) nodes.push(group('Atrasadas', overdue, { overdue: true }));
    if (today.length) nodes.push(group('Para hoy', today));
    if (!overdue.length && !today.length) nodes.push(emptyState('🎉', '¡Nada pendiente para hoy!'));

  } else if (currentView === 'upcoming') {
    const list = upcomingTasks();
    for (let i = 0; i <= 7; i++) {
      const day = addDays(t, i);
      const tasks = sortTasks(list.filter((x) => x.date === day));
      if (tasks.length) nodes.push(group(friendlyDate(day), tasks));
    }
    if (!nodes.length) nodes.push(emptyState('🌤️', 'No tienes tareas en los próximos 7 días.'));

  } else if (currentView === 'all') {
    for (const p of data.projects) {
      const tasks = sortTasks(pending().filter((x) => x.projectId === p.id));
      if (tasks.length) nodes.push(group(p.name, tasks, { color: p.color }));
    }
    const orphan = sortTasks(pending().filter((x) => !projectById(x.projectId)));
    if (orphan.length) nodes.push(group('Sin proyecto', orphan));
    if (!nodes.length) nodes.push(emptyState('✨', 'No tienes tareas pendientes.'));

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

  } else if (currentView.startsWith('project:')) {
    const id = currentView.slice(8);
    const p = projectById(id);
    if (!p) { setView('today'); return; }
    nodes.push(h('div', { class: 'content-actions' },
      h('button', { class: 'btn small', onclick: () => openProjectDialog(id) }, '✏️ Editar proyecto')));
    const open = sortTasks(pending().filter((x) => x.projectId === id));
    const done = data.tasks.filter((x) => x.done && x.projectId === id);
    if (open.length) nodes.push(h('ul', { class: 'task-list group' }, open.map(taskItem)));
    else nodes.push(emptyState('📁', 'Este proyecto no tiene tareas pendientes.'));
    if (done.length) {
      nodes.push(h('details', { class: 'completed-group' },
        h('summary', null, `Completadas (${done.length})`),
        h('ul', { class: 'task-list' }, done.map(taskItem))));
    }
  }

  contentEl.replaceChildren(...nodes);
}

function renderAgenda() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const t = todayStr();

  // Agrupar tareas por fecha
  const byDate = {};
  for (const task of data.tasks) {
    if (task.date) (byDate[task.date] ||= []).push(task);
  }

  const header = h('div', { class: 'cal-header' },
    h('button', { class: 'icon-btn', 'aria-label': 'Mes anterior', onclick: () => moveMonth(-1) }, '‹'),
    h('h2', null, capitalize(fmtMonth.format(calMonth))),
    h('button', { class: 'btn small', onclick: goToToday }, 'Hoy'),
    h('button', { class: 'icon-btn', 'aria-label': 'Mes siguiente', onclick: () => moveMonth(1) }, '›'));

  const grid = h('div', { class: 'cal-grid' },
    ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'].map((d) => h('div', { class: 'cal-weekday' }, d)));

  // La semana empieza en lunes
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  for (let i = 0; i < 42; i++) {
    const date = new Date(y, m, 1 - offset + i);
    const ds = toDateStr(date);
    const tasks = sortTasks(byDate[ds] || []);
    const cls = ['cal-day',
      date.getMonth() !== m && 'other',
      ds === t && 'today',
      ds === selectedDay && 'selected'].filter(Boolean).join(' ');

    const items = tasks.slice(0, 3).map((task) => {
      const el = h('div', { class: 'cal-item' + (task.done ? ' done' : '') },
        (task.time ? task.time + ' ' : '') + task.title);
      el.style.borderLeftColor = projectById(task.projectId)?.color || '';
      return el;
    });
    const dots = h('div', { class: 'cal-dots' },
      tasks.slice(0, 4).map((task) => dot(projectById(task.projectId)?.color || '#999')));

    grid.append(h('button', { class: cls, onclick: () => { selectedDay = ds; render(); } },
      h('span', { class: 'cal-num' }, date.getDate()),
      items,
      tasks.length > 3 ? h('span', { class: 'cal-more' }, `+${tasks.length - 3} más`) : null,
      dots));
  }

  const dayTasks = sortTasks(byDate[selectedDay] || []);
  const panel = h('div', { class: 'day-panel' },
    h('div', { class: 'day-panel-header' },
      h('h3', null, friendlyDate(selectedDay)),
      h('button', { class: 'btn small', onclick: () => openTaskDialog(null, { date: selectedDay }) }, '＋ Agregar')),
    dayTasks.length
      ? h('ul', { class: 'task-list' }, dayTasks.map(taskItem))
      : h('p', { class: 'chip' }, 'Sin tareas este día'));

  return [header, grid, panel];
}

function moveMonth(n) {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + n, 1);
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
    title: '', notes: '', projectId: data.projects[0]?.id || '',
    date: '', time: '', priority: 3, ...defaultsForView(), ...defaults,
  };

  const select = taskForm.elements.projectId;
  select.replaceChildren(
    h('option', { value: '' }, 'Sin proyecto'),
    ...data.projects.map((p) => h('option', { value: p.id }, p.name)));

  $('#task-dialog-title').textContent = task ? 'Editar tarea' : 'Nueva tarea';
  taskForm.elements.title.value = values.title;
  taskForm.elements.notes.value = values.notes;
  select.value = projectById(values.projectId) ? values.projectId : '';
  taskForm.elements.priority.value = String(values.priority);
  taskForm.elements.date.value = values.date;
  taskForm.elements.time.value = values.time;
  taskForm.elements.reminder.replaceChildren(...REMINDER_OPTIONS.map(([v, label]) =>
    h('option', { value: v === null ? '' : String(v) }, label)));
  taskForm.elements.reminder.value = values.reminder == null ? '' : String(values.reminder);
  updateReminderHint();
  $('#btn-delete-task').hidden = !task;

  taskDialog.showModal();
  taskForm.elements.title.focus();
}

taskForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = taskForm.elements;
  const fields = {
    title: f.title.value.trim(),
    notes: f.notes.value.trim(),
    projectId: f.projectId.value,
    priority: Number(f.priority.value),
    date: f.date.value,
    time: f.time.value,
    reminder: f.reminder.value === '' ? null : Number(f.reminder.value),
  };
  if (!fields.title) return;
  if (fields.reminder !== null && !fields.date) {
    alert('Para usar un recordatorio, elige primero una fecha.');
    f.date.focus();
    return;
  }

  // Si cambió la fecha, la hora o el recordatorio, el aviso vuelve a programarse
  const old = editingTaskId ? data.tasks.find((t) => t.id === editingTaskId) : null;
  if (!old || old.date !== fields.date || old.time !== fields.time || old.reminder !== fields.reminder) {
    fields.reminderSent = false;
    fields.snoozeUntil = null;
  }

  if (editingTaskId) updateTask(editingTaskId, fields);
  else addTask(fields);
  taskDialog.close();

  // La primera vez que se usa un recordatorio, pedimos permiso para notificar
  if (fields.reminder !== null) requestNotificationPermission();
  checkReminders();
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

$('#btn-delete-task').addEventListener('click', () => {
  if (editingTaskId && confirm('¿Eliminar esta tarea?')) {
    deleteTask(editingTaskId);
    taskDialog.close();
  }
});


/* =====================================================================
   7. VENTANA DE PROYECTO
   ===================================================================== */

function openProjectDialog(id) {
  editingProjectId = id;
  const p = id ? projectById(id) : null;
  $('#project-dialog-title').textContent = p ? 'Editar proyecto' : 'Nuevo proyecto';
  projectForm.elements.name.value = p ? p.name : '';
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
  if (!name) return;
  if (editingProjectId) {
    Object.assign(projectById(editingProjectId), { name, color });
  } else {
    const p = { id: uid(), name, color };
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
  for (const task of data.tasks) {
    const at = reminderTime(task);
    if (at == null || task.reminderSent || at > now) continue;
    task.reminderSent = true;
    changed = true;
    if (now - at < MAX_LATE_MS) fireReminder(task, now - at > 5 * 60 * 1000);
  }
  if (changed) { saveData(); render(); }
}

function fireReminder(task, late) {
  const body = (late ? 'Atrasado · ' : '') +
    (task.date ? friendlyDate(task.date) + (task.time ? ' a las ' + task.time : '') : '');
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
    icon: 'icons/icon.svg',
    badge: 'icons/icon.svg',
    tag: task.id,                 // evita duplicados de la misma tarea
    requireInteraction: true,     // se queda visible hasta que la atiendas
    data: { taskId: task.id },
    actions: [
      { action: 'done', title: '✓ Completar' },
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
    h('div', { class: 'toast-text', onclick: () => { close(); openTaskDialog(task.id); } },
      h('strong', null, '🔔 ' + task.title),
      body ? h('span', null, body) : null),
    h('div', { class: 'toast-actions' },
      h('button', { class: 'btn small primary', onclick: () => { close(); handleReminderAction('done', task.id); } }, '✓ Completar'),
      h('button', { class: 'btn small', onclick: () => { close(); handleReminderAction('snooze', task.id); } }, `⏰ ${SNOOZE_MINUTES} min`),
      h('button', { class: 'icon-btn small', 'aria-label': 'Cerrar aviso', onclick: close }, '✕')));
  toast.dataset.taskId = task.id;
  document.querySelector(`.toast[data-task-id="${task.id}"]`)?.remove();
  $('#toasts').append(toast);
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
    if (!task.done) toggleTask(taskId);
  } else if (action === 'snooze') {
    updateTask(taskId, { snoozeUntil: Date.now() + SNOOZE_MINUTES * 60 * 1000, reminderSent: false });
  } else {
    openTaskDialog(taskId);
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
  const a = h('a', { href: URL.createObjectURL(blob), download: `chronos-${todayStr()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#input-import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const imported = sanitizeData(JSON.parse(await file.text()));
    if (!imported) throw new Error('formato');
    if (!confirm(`Se reemplazarán tus datos actuales por ${imported.tasks.length} tareas y ${imported.projects.length} proyectos. ¿Continuar?`)) return;
    data = imported;
    saveData();
    setView('today');
  } catch {
    alert('El archivo no es una copia de seguridad válida.');
  }
});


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

// ---------- Arranque ----------
data = loadData();
calMonth = startOfMonth(new Date());
selectedDay = todayStr();
saveData();
render();
renderNotificationButton();
handleLaunchParams();
checkReminders();
