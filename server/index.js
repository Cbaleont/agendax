// =====================================================================
// AGENDAX — servidor (un producto de CODEX)
// ---------------------------------------------------------------------
// Hace tres cosas:
//   1. Entrega la app (carpeta public/) al navegador.
//   2. Maneja las cuentas: crear cuenta, entrar y salir.
//   3. Guarda y sincroniza las tareas de cada persona (/api/sync).
//   4. Compartir: un grupo, proyecto o tarea se puede compartir con otras
//      personas (por su usuario, o con un enlace de invitación por WhatsApp).
//      Quien lo recibe puede verlo y editarlo; solo el dueño puede borrar un
//      grupo o proyecto completo, y solo el dueño decide con quién se comparte.
//
// Variables de entorno (en Railway se ponen en "Variables"):
//   PORT              puerto (Railway lo pone solo; en tu PC: 8080)
//   DB_PATH           archivo de la base de datos (en Railway: /data/agendax.db)
//   REGISTRO_CODIGO   código para crear cuentas nuevas. Sin él, solo se puede
//                     crear la PRIMERA cuenta (la tuya) y después se cierra.
//   NODE_ENV          "production" en Railway (cookies solo por https)
// =====================================================================

import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };

const PORT = Number(arg('port') || process.env.PORT || 8080);
const DB_PATH = arg('db') || process.env.DB_PATH || join(ROOT, 'data', 'agendax.db');
const PROD = process.env.NODE_ENV === 'production';
const REGISTRO_CODIGO = process.env.REGISTRO_CODIGO || '';

const COOKIE = 'agx_sesion';
const SESSION_DAYS = 180;
const KINDS = new Set(['group', 'project', 'task']);
const MAX_ITEM_BYTES = 20_000;      // una tarea con notas largas y 50 pasos cabe de sobra
const MAX_CHANGES = 5_000;          // cambios por envío

// ---------- Base de datos ----------
mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
  INSERT OR IGNORE INTO meta (k, v) VALUES ('rev', 0);
  INSERT OR IGNORE INTO meta (k, v) VALUES ('epoch', 0);
`);

// Cada grupo, proyecto y tarea es una fila con su dueño. "parent_id" es el grupo
// de un proyecto, o el proyecto de una tarea (sirve para saber quién la ve).
// "rev" sube con cada cambio: cada dispositivo pide solo lo que cambió.
const ITEMS_SQL = `
  CREATE TABLE IF NOT EXISTS items (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT NOT NULL DEFAULT '',
    data TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (kind, id)
  );
  CREATE INDEX IF NOT EXISTS items_rev ON items (rev);
  CREATE INDEX IF NOT EXISTS items_parent ON items (kind, parent_id);
  CREATE INDEX IF NOT EXISTS items_owner ON items (owner_id);
`;
{
  // Las bases antiguas guardaban las piezas "por usuario": se pasan al formato nuevo
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (cols.includes('user_id')) {
    // Antes de cambiar nada, una copia completa por si acaso
    const backup = DB_PATH + '.antes-compartir-' + Date.now() + '.bak';
    db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
    console.log('Copia de seguridad guardada en', backup);
    db.exec('BEGIN');
    db.exec('ALTER TABLE items RENAME TO items_old');
    db.exec('DROP INDEX IF EXISTS items_by_rev');
    db.exec(ITEMS_SQL);
    db.exec(`INSERT OR IGNORE INTO items (kind, id, owner_id, parent_id, data, deleted, rev, updated_at)
             SELECT kind, id, user_id,
                    CASE kind WHEN 'project' THEN coalesce(json_extract(data, '$.groupId'), '')
                              WHEN 'task' THEN coalesce(json_extract(data, '$.projectId'), '')
                              ELSE '' END,
                    data, deleted, rev, updated_at
             FROM items_old`);
    db.exec('DROP TABLE items_old');
    db.exec('COMMIT');
    console.log('Base de datos pasada al formato con compartidos.');
  } else {
    db.exec(ITEMS_SQL);
  }
}
db.exec(`
  -- Con quién se compartió cada grupo, proyecto o tarea
  CREATE TABLE IF NOT EXISTS shares (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (kind, id, user_id)
  );
  CREATE INDEX IF NOT EXISTS shares_user ON shares (user_id);
  -- Enlaces de invitación (se guardan cifrados y sirven una sola vez)
  CREATE TABLE IF NOT EXISTS invites (
    token_hash TEXT PRIMARY KEY,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_by INTEGER,
    used_at INTEGER
  );
`);
// "access_rev": cuando a alguien le comparten algo (o se lo quitan), su
// dispositivo debe volver a pedir todo, no solo lo último que cambió.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'access_rev')) {
  db.exec('ALTER TABLE users ADD COLUMN access_rev INTEGER NOT NULL DEFAULT 0');
}

const q = {
  userByName: db.prepare('SELECT id, username, pass_hash FROM users WHERE username = ?'),
  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  addUser: db.prepare('INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
  session: db.prepare(`SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
                       WHERE s.token_hash = ? AND s.expires_at > ?`),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  nextRev: db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev' RETURNING v"),
  currentRev: db.prepare("SELECT v FROM meta WHERE k = 'rev'"),
  epoch: db.prepare("SELECT v FROM meta WHERE k = 'epoch'"),
  setEpoch: db.prepare("UPDATE meta SET v = ? WHERE k = 'epoch'"),
  item: db.prepare('SELECT kind, id, owner_id, parent_id, data, deleted FROM items WHERE kind = ? AND id = ?'),
  insertItem: db.prepare(`INSERT INTO items (kind, id, owner_id, parent_id, data, deleted, rev, updated_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  updateItem: db.prepare(`UPDATE items SET parent_id = ?, data = ?, deleted = ?, rev = ?, updated_at = ?
                          WHERE kind = ? AND id = ?`),
  touchItem: db.prepare('UPDATE items SET rev = ? WHERE kind = ? AND id = ?'),
  changedSince: db.prepare(`SELECT kind, id, owner_id, data, deleted FROM items WHERE rev > ? ORDER BY rev`),
  // Lo que ve una persona: lo suyo, lo que le compartieron, los proyectos de los
  // grupos que ve y las tareas de los proyectos que ve
  visible: db.prepare(`
    WITH vg(id) AS (
      SELECT id FROM items WHERE kind = 'group' AND owner_id = :u
      UNION SELECT id FROM shares WHERE kind = 'group' AND user_id = :u),
    vp(id) AS (
      SELECT id FROM items WHERE kind = 'project' AND (owner_id = :u OR (parent_id <> '' AND parent_id IN vg))
      UNION SELECT id FROM shares WHERE kind = 'project' AND user_id = :u),
    vt(id) AS (
      SELECT id FROM items WHERE kind = 'task' AND (owner_id = :u OR (parent_id <> '' AND parent_id IN vp))
      UNION SELECT id FROM shares WHERE kind = 'task' AND user_id = :u)
    SELECT 'group' AS kind, id FROM vg UNION ALL
    SELECT 'project', id FROM vp UNION ALL
    SELECT 'task', id FROM vt`),
  usernames: db.prepare('SELECT id, username FROM users'),
  userById: db.prepare('SELECT id, username, access_rev FROM users WHERE id = ?'),
  setAccessRev: db.prepare('UPDATE users SET access_rev = ? WHERE id = ?'),
  shareCounts: db.prepare('SELECT kind, id, COUNT(*) AS n FROM shares GROUP BY kind, id'),
  members: db.prepare(`SELECT u.username FROM shares s JOIN users u ON u.id = s.user_id
                       WHERE s.kind = ? AND s.id = ? ORDER BY u.username`),
  addShare: db.prepare('INSERT OR IGNORE INTO shares (kind, id, user_id, created_at) VALUES (?, ?, ?, ?)'),
  delShare: db.prepare('DELETE FROM shares WHERE kind = ? AND id = ? AND user_id = ?'),
  addInvite: db.prepare(`INSERT INTO invites (token_hash, created_by, kind, id, created_at, expires_at)
                         VALUES (?, ?, ?, ?, ?, ?)`),
  invite: db.prepare(`SELECT i.*, u.username AS from_name FROM invites i JOIN users u ON u.id = i.created_by
                      WHERE i.token_hash = ?`),
  useInvite: db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE token_hash = ? AND used_by IS NULL'),
  purgeInvites: db.prepare('DELETE FROM invites WHERE expires_at <= ?'),
};

// ---------- Ayudantes ----------
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const sameText = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function startSession(res, userId) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  q.addSession.run(sha256(token), userId, now, now + SESSION_DAYS * 864e5);
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: PROD, path: '/', maxAge: SESSION_DAYS * 864e5,
  });
}

// Nombre de usuario: letras, números, punto, guion y guion bajo (3 a 40)
const validUsername = (u) => typeof u === 'string' && /^[\p{L}\p{N}._-]{3,40}$/u.test(u.trim());
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 200;

// ---------- App ----------
const app = express();
app.disable('x-powered-by');
if (PROD) app.set('trust proxy', 1);   // Railway pone un proxy delante

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      manifestSrc: ["'self'"],
      workerSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: PROD ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));

// Las peticiones que cambian algo deben ser JSON y venir de esta misma página
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') return next();
  if (!req.is('application/json')) return res.status(415).json({ error: 'Formato no válido' });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) {
    return res.status(403).json({ error: 'Origen no permitido' });
  }
  next();
});
app.use('/api', express.json({ limit: '5mb' }));

// Quién está conectado (si hay sesión válida)
app.use('/api', (req, _res, next) => {
  const token = readCookie(req, COOKIE);
  req.user = token ? q.session.get(sha256(token), Date.now()) : null;
  next();
});
const needUser = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'Tienes que entrar con tu usuario' });

// Máximo 10 intentos de entrar o crear cuenta cada 15 minutos por conexión
const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera 15 minutos y vuelve a probar.' },
});

function authLimit2() {
  return rateLimit({
    windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Demasiados intentos. Espera unos minutos y vuelve a probar.' },
  });
}

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/me', (req, res) => {
  const registro = q.userCount.get().n === 0 ? 'abierto' : (REGISTRO_CODIGO ? 'con-codigo' : 'cerrado');
  res.json({ user: req.user ? { username: req.user.username } : null, registro });
});

app.post('/api/registro', authLimit, async (req, res) => {
  const { username, password, codigo } = req.body || {};
  if (!validUsername(username)) return res.status(400).json({ error: 'El usuario debe tener de 3 a 40 letras o números (sin espacios).' });
  if (!validPassword(password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
  const { invitacion } = req.body || {};
  const first = q.userCount.get().n === 0;
  const invited = !first && invitacion && readInvite(invitacion);
  if (!first && invitacion && !invited) return res.status(403).json({ error: INVITE_GONE });
  if (!first && !invited && !(REGISTRO_CODIGO && sameText(codigo || '', REGISTRO_CODIGO))) {
    return res.status(403).json({ error: REGISTRO_CODIGO ? 'El código de invitación no es correcto.' : 'Para crear una cuenta necesitas un enlace de invitación.' });
  }
  if (q.userByName.get(username.trim())) return res.status(409).json({ error: 'Ese usuario ya existe. Elige otro.' });
  const hash = await bcrypt.hash(password, 12);
  const { lastInsertRowid } = q.addUser.run(username.trim(), hash, Date.now());
  const userId = Number(lastInsertRowid);
  startSession(res, userId);
  const share = invited ? acceptInvite(invitacion, userId) : null;
  res.status(201).json({ user: { username: username.trim() }, invitacion: share });
});

// Hash falso para que un usuario inexistente tarde lo mismo (no revela qué usuarios existen)
const FAKE_HASH = bcrypt.hashSync('no-existe-' + randomBytes(8).toString('hex'), 12);

app.post('/api/login', authLimit, async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Escribe tu usuario y contraseña.' });
  }
  const user = q.userByName.get(username.trim());
  const ok = await bcrypt.compare(password, user ? user.pass_hash : FAKE_HASH);
  if (!user || !ok) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  q.purgeSessions.run(Date.now());
  startSession(res, user.id);
  res.json({ user: { username: user.username } });
});

app.post('/api/logout', (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) q.delSession.run(sha256(token));
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

// ---------- Quién ve qué ----------
const keyOf = (kind, id) => kind + ':' + id;
function visibleSet(userId) {
  return new Set(q.visible.all({ u: userId }).map((r) => keyOf(r.kind, r.id)));
}
// El grupo de un proyecto o el proyecto de una tarea (lo dice la propia pieza)
function parentOf(kind, data) {
  const v = kind === 'project' ? data?.groupId : kind === 'task' ? data?.projectId : '';
  return typeof v === 'string' && v.length <= 64 ? v : '';
}
const itemName = (row) => {
  try { const d = JSON.parse(row.data); return String(d.name || d.title || '').slice(0, 80); } catch { return ''; }
};
const KIND_LABEL = { group: 'el grupo', project: 'el proyecto', task: 'la tarea' };

// Arma la respuesta de sync: cada pieza con su dueño y si está compartida
function present(rows, userId) {
  const names = new Map(q.usernames.all().map((u) => [u.id, u.username]));
  const counts = new Map(q.shareCounts.all().map((r) => [keyOf(r.kind, r.id), r.n]));
  return rows.map((r) => ({
    kind: r.kind, id: r.id, deleted: !!r.deleted,
    data: r.deleted ? null : JSON.parse(r.data),
    mine: r.owner_id === userId,
    owner: names.get(r.owner_id) || '',
    shared: counts.get(keyOf(r.kind, r.id)) || 0,
  }));
}

// Sincronizar: recibe los cambios del dispositivo y devuelve lo que cambió
app.post('/api/sync', needUser, (req, res) => {
  const since = Number.isInteger(req.body?.since) && req.body.since >= 0 ? req.body.since : 0;
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
  if (changes.length > MAX_CHANGES) return res.status(413).json({ error: 'Demasiados cambios de una vez.' });

  const clean = [];
  for (const c of changes) {
    if (!c || !KINDS.has(c.kind) || typeof c.id !== 'string' || !c.id || c.id.length > 64) {
      return res.status(400).json({ error: 'Cambio no válido.' });
    }
    const deleted = !!c.deleted;
    const data = deleted ? null : JSON.stringify(c.data ?? null);
    if (!deleted && (!c.data || typeof c.data !== 'object' || data.length > MAX_ITEM_BYTES)) {
      return res.status(400).json({ error: 'Cambio no válido.' });
    }
    clean.push({ kind: c.kind, id: c.id, data, deleted, parent: deleted ? null : parentOf(c.kind, c.data) });
  }

  const u = req.user.id;
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const canSee = visibleSet(u);
    const refused = [];                 // cambios no permitidos: se le devuelve cómo está de verdad
    let moved = false;                  // algo cambió de grupo o de proyecto
    for (const c of clean) {
      const row = q.item.get(c.kind, c.id);
      if (!row) {
        if (c.deleted) continue;        // borrar algo que nunca llegó al servidor
        const { v: rev } = q.nextRev.get();
        q.insertItem.run(c.kind, c.id, u, c.parent, c.data, 0, rev, now);
        continue;
      }
      if (!canSee.has(keyOf(c.kind, c.id))) {
        refused.push({ kind: c.kind, id: c.id, deleted: true, data: null, mine: false, owner: '', shared: 0 });
        continue;
      }
      // Solo el dueño borra un grupo o un proyecto completo
      if (c.deleted && c.kind !== 'task' && row.owner_id !== u && !row.deleted) {
        refused.push(...present([row], u));
        continue;
      }
      const parent = c.deleted ? row.parent_id : c.parent;
      if (parent !== row.parent_id) moved = true;
      const { v: rev } = q.nextRev.get();
      q.updateItem.run(parent, c.deleted ? row.data : c.data, c.deleted ? 1 : 0, rev, now, c.kind, c.id);
    }
    // Si algo cambió de lugar, cambia quién lo ve: todos vuelven a pedir la lista completa
    if (moved) q.setEpoch.run(q.currentRev.get().v);

    const me = q.userById.get(u);
    const full = since < Math.max(me.access_rev, q.epoch.get().v);
    const canSeeNow = visibleSet(u);
    const rows = q.changedSince.all(full ? 0 : since).filter((r) => canSeeNow.has(keyOf(r.kind, r.id)));
    const { v: rev } = q.currentRev.get();
    db.exec('COMMIT');
    res.json({ rev, full, items: [...present(rows, u), ...refused] });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('sync:', err);
    res.status(500).json({ error: 'No se pudo guardar. Intenta de nuevo.' });
  }
});

// ---------- Compartir ----------
function readTarget(req, res) {
  const { kind, id } = req.body || {};
  if (!KINDS.has(kind) || typeof id !== 'string' || !id || id.length > 64) {
    res.status(400).json({ error: 'Datos no válidos.' });
    return null;
  }
  const row = q.item.get(kind, id);
  if (!row || row.deleted || !visibleSet(req.user.id).has(keyOf(kind, id))) {
    res.status(404).json({ error: 'No se encontró. Espera a que termine de sincronizar e intenta de nuevo.' });
    return null;
  }
  return row;
}

function membersOf(row) {
  const names = new Map(q.usernames.all().map((u) => [u.id, u.username]));
  return { owner: names.get(row.owner_id) || '', members: q.members.all(row.kind, row.id).map((m) => m.username) };
}

// Da acceso (o lo quita) y avisa a los dispositivos para que se pongan al día
function changeShare(row, userId, add) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = add ? q.addShare.run(row.kind, row.id, userId, Date.now())
                  : q.delShare.run(row.kind, row.id, userId);
    if (r.changes) {
      const { v: rev } = q.nextRev.get();
      q.touchItem.run(rev, row.kind, row.id);
      q.setAccessRev.run(rev, userId);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

app.post('/api/compartir/miembros', needUser, (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  res.json({ ...membersOf(row), mine: row.owner_id === req.user.id });
});

app.post('/api/compartir', needUser, authLimit2(), (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'Solo el dueño puede compartirlo.' });
  const name = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const target = name && q.userByName.get(name);
  if (!target) return res.status(404).json({ error: `No existe el usuario «${name}». Si aún no usa AgendaX, invítalo por WhatsApp.` });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Ese usuario eres tú.' });
  changeShare(row, target.id, true);
  res.json(membersOf(row));
});

app.post('/api/compartir/quitar', needUser, (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  const name = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const target = q.userByName.get(name);
  // El dueño puede quitar a cualquiera; los demás solo pueden salirse ellos mismos
  if (!target || (row.owner_id !== req.user.id && target.id !== req.user.id)) {
    return res.status(403).json({ error: 'No puedes quitar a esa persona.' });
  }
  changeShare(row, target.id, false);
  res.json(membersOf(row));
});

// Crea un enlace de invitación de un solo uso (vence en 7 días)
const INVITE_DAYS = 7;
app.post('/api/invitar', needUser, authLimit2(), (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'Solo el dueño puede invitar.' });
  const token = randomBytes(24).toString('base64url');
  const now = Date.now();
  q.purgeInvites.run(now);
  q.addInvite.run(sha256(token), req.user.id, row.kind, row.id, now, now + INVITE_DAYS * 864e5);
  res.json({ token, dias: INVITE_DAYS, nombre: itemName(row), tipo: KIND_LABEL[row.kind] });
});

function readInvite(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 64) return null;
  const inv = q.invite.get(sha256(token));
  if (!inv || inv.used_by || inv.expires_at <= Date.now()) return null;
  const row = q.item.get(inv.kind, inv.id);
  if (!row || row.deleted || row.owner_id !== inv.created_by) return null;
  return { inv, row };
}
const INVITE_GONE = 'Esta invitación ya se usó o venció. Pide a quien te invitó que te mande un enlace nuevo.';

// Ver de qué es una invitación (antes de crear la cuenta)
app.post('/api/invitacion/ver', authLimit, (req, res) => {
  const found = readInvite(req.body?.token);
  if (!found) return res.status(404).json({ error: INVITE_GONE });
  res.json({ de: found.inv.from_name, tipo: KIND_LABEL[found.row.kind], nombre: itemName(found.row) });
});

function acceptInvite(token, userId) {
  const found = readInvite(token);
  if (!found) return { error: INVITE_GONE };
  if (found.row.owner_id === userId) return { error: 'Esta invitación la creaste tú: mándala a la otra persona.' };
  if (!q.useInvite.run(userId, Date.now(), sha256(token)).changes) return { error: INVITE_GONE };
  changeShare(found.row, userId, true);
  return { ok: true, de: found.inv.from_name, tipo: KIND_LABEL[found.row.kind], nombre: itemName(found.row) };
}

app.post('/api/invitacion/aceptar', needUser, (req, res) => {
  const r = acceptInvite(req.body?.token, req.user.id);
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'No existe' }));

// ---------- La app (pantalla) ----------
app.use(express.static(join(ROOT, 'public'), {
  setHeaders(res, path) {
    // Siempre preguntar por la versión nueva (la app ya trabaja sin internet con sw.js)
    if (/\.(html|js|css|json|webmanifest)$/.test(path)) res.setHeader('Cache-Control', 'no-cache');
  },
}));

app.listen(PORT, () => {
  console.log(`AgendaX lista en http://localhost:${PORT}  (datos: ${DB_PATH})`);
});
