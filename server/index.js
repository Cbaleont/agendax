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
import { mkdirSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const KINDS = new Set(['group', 'project', 'task', 'label']);   // label: etiquetas de eventos (solo del dueño)
const SHARE_KINDS = new Set(['group', 'project', 'task', 'label']);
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
{
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('access_rev')) db.exec('ALTER TABLE users ADD COLUMN access_rev INTEGER NOT NULL DEFAULT 0');
  // Celular (sirve para entrar y para compartir), nombre visible, quién invitó y último uso
  if (!userCols.includes('phone')) db.exec('ALTER TABLE users ADD COLUMN phone TEXT');
  if (!userCols.includes('display_name')) db.exec('ALTER TABLE users ADD COLUMN display_name TEXT');
  if (!userCols.includes('invited_by')) db.exec('ALTER TABLE users ADD COLUMN invited_by INTEGER');
  if (!userCols.includes('last_seen')) db.exec('ALTER TABLE users ADD COLUMN last_seen INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_phone ON users (phone) WHERE phone IS NOT NULL');
}
// "Solo ve estos depósitos": acceso limitado a parte de un proyecto (lista JSON de ids)
{
  const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  if (!has('shares', 'only_buckets')) db.exec('ALTER TABLE shares ADD COLUMN only_buckets TEXT');
  if (!has('invites', 'only_buckets')) db.exec('ALTER TABLE invites ADD COLUMN only_buckets TEXT');
  // Invitación a varias tareas juntas (lista JSON de ids)
  if (!has('invites', 'task_ids')) db.exec('ALTER TABLE invites ADD COLUMN task_ids TEXT');
}
// Los eventos cuelgan de su etiqueta (los guardados antes colgaban de "sin proyecto")
db.exec(`UPDATE items SET parent_id = coalesce(json_extract(data, '$.labelId'), '')
         WHERE kind = 'task' AND json_extract(data, '$.type') = 'event'
           AND parent_id <> coalesce(json_extract(data, '$.labelId'), '')`);

const q = {
  userByName: db.prepare('SELECT id, username, pass_hash FROM users WHERE username = ?'),
  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  addUser: db.prepare('INSERT INTO users (username, pass_hash, created_at, phone, display_name, invited_by, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  userByPhone: db.prepare('SELECT id, username, pass_hash FROM users WHERE phone = ?'),
  setProfile: db.prepare('UPDATE users SET phone = ?, display_name = ? WHERE id = ?'),
  touchUser: db.prepare('UPDATE users SET last_seen = ? WHERE id = ?'),
  adminId: db.prepare('SELECT MIN(id) AS id FROM users'),
  profile: db.prepare('SELECT id, username, phone, display_name FROM users WHERE id = ?'),
  allOwners: db.prepare('SELECT kind, id, owner_id FROM items'),
  allShares: db.prepare('SELECT kind, id, user_id FROM shares'),
  displayNames: db.prepare('SELECT id, username, display_name FROM users'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
  session: db.prepare(`SELECT u.id, u.username, u.last_seen FROM sessions s JOIN users u ON u.id = s.user_id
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
    vl(id) AS (
      SELECT id FROM items WHERE kind = 'label' AND owner_id = :u
      UNION SELECT id FROM shares WHERE kind = 'label' AND user_id = :u),
    vt(id) AS (
      SELECT id FROM items WHERE kind = 'task' AND (owner_id = :u OR (parent_id <> '' AND (parent_id IN vp OR parent_id IN vl)))
      UNION SELECT id FROM shares WHERE kind = 'task' AND user_id = :u)
    SELECT 'group' AS kind, id FROM vg UNION ALL
    SELECT 'project', id FROM vp UNION ALL
    SELECT 'task', id FROM vt UNION ALL
    SELECT 'label', id FROM vl`),
  usernames: db.prepare('SELECT id, username FROM users'),
  liveTasks: db.prepare("SELECT id, owner_id, parent_id, data FROM items WHERE kind = 'task' AND deleted = 0"),
  othersItems: db.prepare('SELECT id, owner_id, parent_id, data FROM items WHERE kind = ? AND owner_id <> ? AND deleted = 0'),
  groupShares: db.prepare(`SELECT u.username FROM shares s JOIN users u ON u.id = s.user_id
                           WHERE s.kind = 'group' AND s.id = ?`),
  userById: db.prepare('SELECT id, username, access_rev FROM users WHERE id = ?'),
  setAccessRev: db.prepare('UPDATE users SET access_rev = ? WHERE id = ?'),
  shareCounts: db.prepare('SELECT kind, id, COUNT(*) AS n FROM shares GROUP BY kind, id'),
  members: db.prepare(`SELECT u.username, s.only_buckets FROM shares s JOIN users u ON u.id = s.user_id
                       WHERE s.kind = ? AND s.id = ? ORDER BY u.username`),
  shareRow: db.prepare('SELECT only_buckets FROM shares WHERE kind = ? AND id = ? AND user_id = ?'),
  setShareLimit: db.prepare('UPDATE shares SET only_buckets = ? WHERE kind = ? AND id = ? AND user_id = ?'),
  limitsOf: db.prepare("SELECT id, only_buckets FROM shares WHERE kind = 'project' AND user_id = ? AND only_buckets IS NOT NULL"),
  addShare: db.prepare('INSERT OR IGNORE INTO shares (kind, id, user_id, created_at) VALUES (?, ?, ?, ?)'),
  delShare: db.prepare('DELETE FROM shares WHERE kind = ? AND id = ? AND user_id = ?'),
  addInvite: db.prepare(`INSERT INTO invites (token_hash, created_by, kind, id, created_at, expires_at, only_buckets, task_ids)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  invite: db.prepare(`SELECT i.*, coalesce(u.display_name, u.username) AS from_name FROM invites i JOIN users u ON u.id = i.created_by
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
// Celular: se guarda con código de país y solo números (ej.: 593991234567).
// Si se escribe como en Ecuador (0991234567), se le pone el 593 solo.
function normalizePhone(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim().replace(/[\s().-]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else if (/^0\d{9}$/.test(s)) s = '593' + s.slice(1);      // 0991234567 → 593991234567
  else if (/^9\d{8}$/.test(s)) s = '593' + s;                // 991234567
  return /^\d{8,15}$/.test(s) ? s : null;
}
const validName = (n) => typeof n === 'string' && n.trim().length >= 2 && n.trim().length <= 60;
const findUser = (text) => {
  const t = typeof text === 'string' ? text.trim() : '';
  const phone = normalizePhone(t);
  return (phone && q.userByPhone.get(phone)) || (t && q.userByName.get(t)) || null;
};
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
  if (req.user && Date.now() - (req.user.last_seen || 0) > 5 * 60_000) q.touchUser.run(Date.now(), req.user.id);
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
  res.json({ user: req.user ? userInfo(req.user.id) : null, registro });
});

// Lo que la app necesita saber de quien entró
function userInfo(userId) {
  const u = q.profile.get(userId);
  return {
    username: u.username, name: u.display_name || u.username, phone: u.phone || '',
    admin: q.adminId.get().id === u.id,
    needsProfile: !u.phone || !u.display_name,
  };
}

// Crear cuenta: celular + nombre + contraseña
app.post('/api/registro', authLimit, async (req, res) => {
  const { phone: rawPhone, name, password, codigo, invitacion } = req.body || {};
  const phone = normalizePhone(rawPhone);
  if (!phone) return res.status(400).json({ error: 'Escribe tu número de celular (ej.: 0991234567).' });
  if (!validName(name)) return res.status(400).json({ error: 'Escribe tu nombre (mínimo 2 letras).' });
  if (!validPassword(password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
  const first = q.userCount.get().n === 0;
  const invited = !first && invitacion && readInvite(invitacion);
  if (!first && invitacion && !invited) return res.status(403).json({ error: INVITE_GONE });
  if (!first && !invited && !(REGISTRO_CODIGO && sameText(codigo || '', REGISTRO_CODIGO))) {
    return res.status(403).json({ error: REGISTRO_CODIGO ? 'El código de invitación no es correcto.' : 'Para crear una cuenta necesitas un enlace de invitación.' });
  }
  if (q.userByPhone.get(phone) || q.userByName.get(phone)) {
    return res.status(409).json({ error: 'Ya existe una cuenta con ese celular. Toca "Entrar".' });
  }
  const hash = await bcrypt.hash(password, 12);
  const now = Date.now();
  const { lastInsertRowid } = q.addUser.run(phone, hash, now, phone, name.trim(), invited ? invited.inv.created_by : null, now);
  const userId = Number(lastInsertRowid);
  startSession(res, userId);
  const share = invited ? acceptInvite(invitacion, userId) : null;
  res.status(201).json({ user: userInfo(userId), invitacion: share });
});

// Completar o cambiar celular y nombre (las cuentas antiguas no los tenían)
app.post('/api/perfil', needUser, (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const name = req.body?.name;
  if (!phone) return res.status(400).json({ error: 'Escribe tu número de celular (ej.: 0991234567).' });
  if (!validName(name)) return res.status(400).json({ error: 'Escribe tu nombre (mínimo 2 letras).' });
  const other = q.userByPhone.get(phone);
  if (other && other.id !== req.user.id) return res.status(409).json({ error: 'Ese celular ya está en otra cuenta.' });
  q.setProfile.run(phone, name.trim(), req.user.id);
  res.json({ user: userInfo(req.user.id) });
});

// Hash falso para que un usuario inexistente tarde lo mismo (no revela qué usuarios existen)
const FAKE_HASH = bcrypt.hashSync('no-existe-' + randomBytes(8).toString('hex'), 12);

app.post('/api/login', authLimit, async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Escribe tu celular y contraseña.' });
  }
  const user = findUser(username);
  const ok = await bcrypt.compare(password, user ? user.pass_hash : FAKE_HASH);
  if (!user || !ok) return res.status(401).json({ error: 'Celular o contraseña incorrectos.' });
  q.purgeSessions.run(Date.now());
  startSession(res, user.id);
  q.touchUser.run(Date.now(), user.id);
  res.json({ user: userInfo(user.id) });
});

// ---------- Eliminar mi cuenta (Ley de Protección de Datos: derecho a eliminar) ----------
// Borra lo personal de la cuenta y todo lo que creó. Las filas de lo que creó quedan
// solo como "borrado" (sin contenido) para que los demás dispositivos lo quiten también.
const delAccount = {
  sharedWith: db.prepare(`SELECT DISTINCT s.user_id FROM shares s
                          JOIN items i ON i.kind = s.kind AND i.id = s.id WHERE i.owner_id = ?`),
  wipeItems: db.prepare('UPDATE items SET data = NULL, deleted = 1, rev = ?, updated_at = ? WHERE owner_id = ?'),
  sharesOnMine: db.prepare(`DELETE FROM shares WHERE EXISTS (SELECT 1 FROM items i
                            WHERE i.kind = shares.kind AND i.id = shares.id AND i.owner_id = ?)`),
  sharesToMe: db.prepare('DELETE FROM shares WHERE user_id = ?'),
  invites: db.prepare('DELETE FROM invites WHERE created_by = ?'),
  sessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  anonymize: db.prepare(`UPDATE users SET username = 'eliminado-' || id, pass_hash = ?, phone = NULL,
                         display_name = 'Cuenta eliminada', invited_by = NULL, access_rev = ? WHERE id = ?`),
};
app.post('/api/cuenta/eliminar', authLimit, needUser, async (req, res) => {
  const { password, confirmacion } = req.body || {};
  if (confirmacion !== 'ELIMINAR') return res.status(400).json({ error: 'Escribe ELIMINAR para confirmar.' });
  if (q.adminId.get().id === req.user.id) {
    return res.status(403).json({ error: 'La cuenta del administrador no se puede eliminar desde la app.' });
  }
  const user = q.userByName.get(req.user.username);
  if (typeof password !== 'string' || !user || !(await bcrypt.compare(password, user.pass_hash))) {
    return res.status(401).json({ error: 'La contraseña no es correcta.' });
  }
  const id = req.user.id, now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const { v: rev } = q.nextRev.get();
    // Quienes veían algo de esta cuenta vuelven a pedir todo, y así lo quitan de su app
    for (const { user_id: other } of delAccount.sharedWith.all(id)) q.setAccessRev.run(rev, other);
    delAccount.wipeItems.run(rev, now, id);
    delAccount.sharesOnMine.run(id);
    delAccount.sharesToMe.run(id);
    delAccount.invites.run(id);
    delAccount.sessions.run(id);
    delAccount.anonymize.run(bcrypt.hashSync(randomBytes(24).toString('hex'), 10), rev, id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) q.delSession.run(sha256(token));
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

// ---------- Quién ve qué ----------
const keyOf = (kind, id) => kind + ':' + id;
const parseData = (row) => { try { return JSON.parse(row.data) || {}; } catch { return {}; } };
const lower = (s) => String(s || '').toLowerCase();
// ¿La lista "ocultar a" de una tarea o depósito incluye a esta persona?
const parseList = (txt) => { try { const v = JSON.parse(txt); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : null; } catch { return null; } };
const hiddenFor = (list, name) => Array.isArray(list) && list.some((x) => lower(x) === name);

// Lo que ve una persona. Además de quién lo compartió, el dueño de un proyecto
// puede ocultar tareas o depósitos completos a personas concretas: esas tareas
// no salen del servidor hacia esa persona.
// Devuelve { set: claves visibles, hiddenBuckets: Map(proyecto → Set(depósitos ocultos)) }
function visibleSet(userId) {
  const set = new Set(q.visible.all({ u: userId }).map((r) => keyOf(r.kind, r.id)));
  const name = lower(q.userById.get(userId)?.username);
  const hiddenBuckets = new Map();
  // Proyectos donde solo ves algunos depósitos (si además te compartieron su grupo, ves todo)
  const limitRows = new Map(q.limitsOf.all(userId).map((r) => [r.id, parseList(r.only_buckets)]));
  const limits = new Map();
  for (const row of q.othersItems.all('project', userId)) {
    if (!set.has(keyOf('project', row.id))) continue;
    const allowed = limitRows.get(row.id);
    const limited = allowed && !(row.parent_id && set.has(keyOf('group', row.parent_id)));
    if (limited) limits.set(row.id, new Set(allowed));
    const hidden = (parseData(row).buckets || [])
      .filter((b) => hiddenFor(b?.hiddenFrom, name) || (limited && !limits.get(row.id).has(b?.id)))
      .map((b) => b.id);
    if (hidden.length) hiddenBuckets.set(row.id, new Set(hidden));
  }
  // Tareas: las de un depósito oculto no se ven (aunque las haya creado esa persona);
  // una tarea oculta a alguien se le oculta salvo que la haya creado él
  for (const row of q.liveTasks.all()) {
    const key = keyOf('task', row.id);
    if (!set.has(key)) continue;
    const t = parseData(row);
    if (hiddenBuckets.get(row.parent_id)?.has(t.bucketId) ||
        (limits.has(row.parent_id) && !limits.get(row.parent_id).has(t.bucketId)) ||
        (row.owner_id !== userId && hiddenFor(t.hiddenFrom, name))) set.delete(key);
  }
  return { set, hiddenBuckets, limits, has: (k) => set.has(k) };
}
// El grupo de un proyecto o el proyecto de una tarea (lo dice la propia pieza)
function parentOf(kind, data) {
  // Un evento cuelga de su etiqueta (si compartes la etiqueta, se ven sus eventos)
  const v = kind === 'project' ? data?.groupId
    : kind === 'task' ? (data?.type === 'event' ? data?.labelId : data?.projectId) : '';
  return typeof v === 'string' && v.length <= 64 ? v : '';
}
const itemName = (row) => {
  try { const d = JSON.parse(row.data); return String(d.name || d.title || '').slice(0, 80); } catch { return ''; }
};
// Nombre del grupo al que pertenece un proyecto (para el mensaje de invitación)
const groupOfProjectQ = db.prepare("SELECT data FROM items WHERE kind = 'group' AND id = ? AND deleted = 0");
const groupName = (row) => {
  if (row.kind !== 'project') return '';
  try {
    const gid = JSON.parse(row.data).groupId;
    const g = gid && groupOfProjectQ.get(gid);
    return g ? itemName(g) : '';
  } catch { return ''; }
};
const KIND_LABEL = { group: 'el grupo', project: 'el proyecto', task: 'la tarea', label: 'la etiqueta' };
const kindLabel = (row) => {
  if (row.kind === 'task') { try { if (JSON.parse(row.data).type === 'event') return 'el evento'; } catch { /* nada */ } }
  return KIND_LABEL[row.kind];
};

// Un proyecto se entrega sin los depósitos ocultos para esa persona
function withoutHidden(r, hiddenBuckets) {
  const d = JSON.parse(r.data);
  const hidden = r.kind === 'project' && hiddenBuckets.get(r.id);
  if (hidden && Array.isArray(d.buckets)) d.buckets = d.buckets.filter((b) => !hidden.has(b.id));
  return d;
}

// Arma la respuesta de sync: cada pieza con su dueño y si está compartida
function present(rows, userId, hiddenBuckets = new Map()) {
  const names = new Map(q.usernames.all().map((u) => [u.id, u.username]));
  const counts = new Map(q.shareCounts.all().map((r) => [keyOf(r.kind, r.id), r.n]));
  return rows.map((r) => ({
    kind: r.kind, id: r.id, deleted: !!r.deleted,
    data: r.deleted ? null : withoutHidden(r, hiddenBuckets),
    mine: r.owner_id === userId,
    owner: names.get(r.owner_id) || '',
    shared: counts.get(keyOf(r.kind, r.id)) || 0,
  }));
}

// Nombres visibles de las personas relacionadas contigo (dueños y miembros de lo que ves)
function namesFor(userId, visible) {
  const ids = new Set([userId]);
  for (const r of q.allOwners.all()) if (visible.has(keyOf(r.kind, r.id))) ids.add(r.owner_id);
  for (const r of q.allShares.all()) if (visible.has(keyOf(r.kind, r.id))) ids.add(r.user_id);
  const names = {};
  for (const u of q.displayNames.all()) if (ids.has(u.id)) names[u.username] = u.display_name || u.username;
  return names;
}

// Reglas de "ocultar a":
//  - Solo el dueño del proyecto decide qué depósitos se ocultan.
//  - Una tarea la puede ocultar el dueño del proyecto o quien creó la tarea.
//  - Si alguien que no ve un depósito edita el proyecto, ese depósito se conserva.
// Devuelve los datos ya corregidos y si cambió a quién se oculta algo.
const hiddenKey = (list) => JSON.stringify((Array.isArray(list) ? list : []).map(lower).sort());
function protectHidden(kind, row, data, userId, limits = new Map()) {
  const old = parseData(row);
  if (kind === 'project') {
    const oldBuckets = Array.isArray(old.buckets) ? old.buckets : [];
    let buckets = Array.isArray(data.buckets) ? data.buckets : [];
    const before = JSON.stringify(oldBuckets.map((b) => [b.id, hiddenKey(b.hiddenFrom)]));
    if (row.owner_id !== userId) {
      const name = lower(q.userById.get(userId)?.username);
      const allowed = limits.get(row.id);
      const notMine = (b) => hiddenFor(b.hiddenFrom, name) || (allowed && !allowed.has(b.id));
      const oldById = new Map(oldBuckets.map((b) => [b.id, b]));
      // Un depósito nuevo que crea alguien con acceso limitado: también lo puede ver
      if (allowed) {
        const added = buckets.map((b) => b?.id).filter((id) => typeof id === 'string' && !oldById.has(id) && !allowed.has(id));
        if (added.length) {
          added.forEach((id) => allowed.add(id));
          q.setShareLimit.run(JSON.stringify([...allowed]), 'project', row.id, userId);
        }
      }
      buckets = buckets.map((b) => {
        const { hiddenFrom, ...rest } = b || {};
        const prev = oldById.get(b?.id);
        return prev?.hiddenFrom?.length ? { ...rest, hiddenFrom: prev.hiddenFrom } : rest;
      });
      // Los depósitos que esta persona no ve vuelven a su lugar
      oldBuckets.forEach((b, i) => {
        if (notMine(b) && !buckets.some((x) => x.id === b.id)) buckets.splice(Math.min(i, buckets.length), 0, b);
      });
      data.buckets = buckets;
    }
    const after = JSON.stringify((data.buckets || []).map((b) => [b.id, hiddenKey(b.hiddenFrom)]));
    return { data, changed: before !== after };
  }
  if (kind === 'task') {
    const changedHide = hiddenKey(old.hiddenFrom) !== hiddenKey(data.hiddenFrom);
    const bucketMoved = old.bucketId !== data.bucketId;
    if (changedHide && row.owner_id !== userId) {
      const project = data.projectId ? q.item.get('project', data.projectId) : null;
      if (!project || project.owner_id !== userId) {
        if (old.hiddenFrom?.length) data.hiddenFrom = old.hiddenFrom; else delete data.hiddenFrom;
        return { data, changed: bucketMoved };
      }
    }
    return { data, changed: changedHide || bucketMoved };
  }
  return { data, changed: false };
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
        refused.push(...present([row], u, canSee.hiddenBuckets));
        continue;
      }
      const parent = c.deleted ? row.parent_id : c.parent;
      if (parent !== row.parent_id) moved = true;
      let data = c.deleted ? row.data : c.data;
      if (!c.deleted && !row.deleted) {
        const fixed = protectHidden(c.kind, row, JSON.parse(c.data), u, canSee.limits);
        data = JSON.stringify(fixed.data);
        if (fixed.changed) moved = true;     // cambió a quién se oculta algo
      }
      const { v: rev } = q.nextRev.get();
      q.updateItem.run(parent, data, c.deleted ? 1 : 0, rev, now, c.kind, c.id);
    }
    // Si algo cambió de lugar, cambia quién lo ve: todos vuelven a pedir la lista completa
    if (moved) q.setEpoch.run(q.currentRev.get().v);

    const me = q.userById.get(u);
    const full = since < Math.max(me.access_rev, q.epoch.get().v);
    const canSeeNow = visibleSet(u);
    const rows = q.changedSince.all(full ? 0 : since).filter((r) => canSeeNow.has(keyOf(r.kind, r.id)));
    const { v: rev } = q.currentRev.get();
    db.exec('COMMIT');
    res.json({ rev, full, items: [...present(rows, u, canSeeNow.hiddenBuckets), ...refused], names: namesFor(u, canSeeNow) });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('sync:', err);
    res.status(500).json({ error: 'No se pudo guardar. Intenta de nuevo.' });
  }
});

// ---------- Compartir ----------
function readTarget(req, res) {
  const { kind, id } = req.body || {};
  if (!SHARE_KINDS.has(kind) || typeof id !== 'string' || !id || id.length > 64) {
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
  const owner = names.get(row.owner_id) || '';
  const rows = q.members.all(row.kind, row.id);
  const members = rows.map((m) => m.username);
  // Quién ve solo algunos depósitos: { usuario: [ids] }
  const solo = {};
  for (const m of rows) { const l = m.only_buckets && parseList(m.only_buckets); if (l) solo[m.username] = l; }
  return { owner, members, solo, names: displayNamesOf([owner, ...members]) };
}
// { usuario: "Nombre visible" } para una lista de usuarios
function displayNamesOf(usernames) {
  const want = new Set(usernames.filter(Boolean));
  const out = {};
  for (const u of q.displayNames.all()) if (want.has(u.username)) out[u.username] = u.display_name || u.username;
  return out;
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

// ---------- Varias tareas juntas ----------
const MAX_TASKS_SHARE = 50;
// Lee y revisa una lista de tareas: todas tuyas y que existan
function readTasks(req, res) {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_TASKS_SHARE ||
      ids.some((x) => typeof x !== 'string' || !x || x.length > 64)) {
    res.status(400).json({ error: `Elige entre 1 y ${MAX_TASKS_SHARE} tareas.` });
    return null;
  }
  const rows = [];
  for (const id of new Set(ids)) {
    const row = q.item.get('task', id);
    if (!row || row.deleted) {
      res.status(404).json({ error: 'Alguna tarea no se encontró. Espera a que termine de sincronizar e intenta de nuevo.' });
      return null;
    }
    if (row.owner_id !== req.user.id) {
      res.status(403).json({ error: `Solo puedes compartir tus propias tareas: «${itemName(row)}» es de otra persona.` });
      return null;
    }
    rows.push(row);
  }
  return rows;
}
const taskTitles = (rows) => rows.map(itemName);

app.post('/api/compartir/varias', needUser, authLimit2(), (req, res) => {
  const rows = readTasks(req, res);
  if (!rows) return;
  const name = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const target = findUser(name);
  if (!target) return res.status(404).json({ error: `No hay nadie en AgendaX con el celular «${name}». Si aún no la usa, invítalo por WhatsApp.` });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Ese usuario eres tú.' });
  for (const row of rows) changeShare(row, target.id, true);
  res.json({ ok: true, count: rows.length, nombre: displayNamesOf([q.userById.get(target.id).username]) });
});

// Lista de depósitos elegidos: null = todo el proyecto. Solo ids que existen en el proyecto.
function readOnlyBuckets(row, value) {
  if (value === null || value === undefined) return { only: null };
  if (row.kind !== 'project' || !Array.isArray(value)) return { error: 'Datos no válidos.' };
  const ids = new Set((parseData(row).buckets || []).map((b) => b?.id));
  const only = [...new Set(value.filter((x) => typeof x === 'string' && ids.has(x)))];
  if (!only.length) return { error: 'Elige al menos un depósito.' };
  return { only };
}
const bucketNames = (row, only) => {
  if (!only) return [];
  const byId = new Map((parseData(row).buckets || []).map((b) => [b?.id, String(b?.name || '').slice(0, 60)]));
  return only.map((id) => byId.get(id)).filter(Boolean);
};
// Cambia qué depósitos ve alguien (null = todo) y le avisa a sus dispositivos
function setLimit(row, userId, only) {
  const prev = q.shareRow.get(row.kind, row.id, userId);
  if (!prev) return;
  const next = only ? JSON.stringify(only) : null;
  if ((prev.only_buckets ?? null) === next) return;
  q.setShareLimit.run(next, row.kind, row.id, userId);
  const { v: rev } = q.nextRev.get();
  q.touchItem.run(rev, row.kind, row.id);
  q.setAccessRev.run(rev, userId);
}

// ¿Este número ya usa AgendaX? Solo para quien comparte algo suyo, y con límite de consultas,
// para que nadie pueda averiguar números al azar.
const lookupLimit = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Demasiadas búsquedas. Espera unos minutos.' },
});
app.post('/api/compartir/buscar', needUser, lookupLimit, (req, res) => {
  let owns = false;
  if (Array.isArray(req.body?.ids)) {
    owns = req.body.ids.length > 0 && req.body.ids.length <= MAX_TASKS_SHARE && req.body.ids.every((id) => {
      const r = typeof id === 'string' && q.item.get('task', id);
      return r && !r.deleted && r.owner_id === req.user.id;
    });
  } else {
    const { kind, id } = req.body || {};
    const r = SHARE_KINDS.has(kind) && typeof id === 'string' && q.item.get(kind, id);
    owns = !!r && !r.deleted && r.owner_id === req.user.id;
  }
  if (!owns) return res.status(403).json({ error: 'Solo puedes buscar personas para compartir algo tuyo.' });
  const phone = normalizePhone(typeof req.body.phone === 'string' ? req.body.phone : '');
  if (!phone) return res.json({ valid: false });
  const u = q.userByPhone.get(phone);
  if (!u) return res.json({ valid: true, found: false, phone });
  if (u.id === req.user.id) return res.json({ valid: true, found: true, self: true, phone });
  const name = displayNamesOf([u.username])[u.username] || u.username;
  res.json({ valid: true, found: true, phone, username: u.username, name });
});

app.post('/api/compartir/miembros', needUser, (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  res.json({ ...membersOf(row), mine: row.owner_id === req.user.id });
});

// Todas las personas que ven un proyecto (para asignar tareas y para ocultar)
app.post('/api/compartir/personas', needUser, (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  if (row.kind !== 'project') return res.status(400).json({ error: 'Solo para proyectos.' });
  const { owner, members } = membersOf(row);
  const fromGroup = row.parent_id ? q.groupShares.all(row.parent_id).map((m) => m.username) : [];
  const groupRow = row.parent_id ? q.item.get('group', row.parent_id) : null;
  const groupOwner = groupRow ? q.userById.get(groupRow.owner_id)?.username : null;
  const people = [...new Set([owner, groupOwner, ...members, ...fromGroup].filter(Boolean))];
  res.json({ owner, people, names: displayNamesOf(people), mine: row.owner_id === req.user.id });
});

app.post('/api/compartir', needUser, authLimit2(), (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'Solo el dueño puede compartirlo.' });
  const name = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const target = findUser(name);
  if (!target) return res.status(404).json({ error: `No hay nadie en AgendaX con el celular «${name}». Si aún no la usa, invítalo por WhatsApp.` });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Ese usuario eres tú.' });
  const lim = readOnlyBuckets(row, req.body.soloDepositos);
  if (lim.error) return res.status(400).json({ error: lim.error });
  const had = q.shareRow.get(row.kind, row.id, target.id);
  changeShare(row, target.id, true);
  // A quien ya estaba, no se le cambia lo que ve (para eso está "Qué ve")
  if (!had) setLimit(row, target.id, lim.only);
  res.json(membersOf(row));
});

// El dueño cambia qué depósitos ve una persona del proyecto
app.post('/api/compartir/limite', needUser, (req, res) => {
  const row = readTarget(req, res);
  if (!row) return;
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'Solo el dueño puede cambiarlo.' });
  const target = q.userByName.get(typeof req.body.username === 'string' ? req.body.username : '');
  if (!target || !q.shareRow.get(row.kind, row.id, target.id)) return res.status(404).json({ error: 'Esa persona no está en este proyecto.' });
  const lim = readOnlyBuckets(row, req.body.soloDepositos);
  if (lim.error) return res.status(400).json({ error: lim.error });
  setLimit(row, target.id, lim.only);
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
  if (Array.isArray(req.body?.ids)) {
    const rows = readTasks(req, res);
    if (!rows) return;
    const token = randomBytes(24).toString('base64url');
    const now = Date.now();
    q.purgeInvites.run(now);
    q.addInvite.run(sha256(token), req.user.id, 'task', rows[0].id, now, now + INVITE_DAYS * 864e5, null,
      JSON.stringify(rows.map((r) => r.id)));
    return res.json({ token, dias: INVITE_DAYS, tipo: 'las tareas', nombre: itemName(rows[0]), tareas: taskTitles(rows) });
  }
  const row = readTarget(req, res);
  if (!row) return;
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'Solo el dueño puede invitar.' });
  const lim = readOnlyBuckets(row, req.body.soloDepositos);
  if (lim.error) return res.status(400).json({ error: lim.error });
  const token = randomBytes(24).toString('base64url');
  const now = Date.now();
  q.purgeInvites.run(now);
  q.addInvite.run(sha256(token), req.user.id, row.kind, row.id, now, now + INVITE_DAYS * 864e5, lim.only ? JSON.stringify(lim.only) : null);
  res.json({ token, dias: INVITE_DAYS, nombre: itemName(row), tipo: kindLabel(row), grupo: groupName(row), depositos: bucketNames(row, lim.only) });
});

function readInvite(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 64) return null;
  const inv = q.invite.get(sha256(token));
  if (!inv || inv.used_by || inv.expires_at <= Date.now()) return null;
  // Invitación a varias tareas: valen las que sigan existiendo y sean de quien invitó
  if (inv.task_ids) {
    const rows = (parseList(inv.task_ids) || []).map((id) => q.item.get('task', id))
      .filter((r) => r && !r.deleted && r.owner_id === inv.created_by);
    if (!rows.length) return null;
    return { inv, row: rows[0], rows };
  }
  const row = q.item.get(inv.kind, inv.id);
  if (!row || row.deleted || row.owner_id !== inv.created_by) return null;
  return { inv, row };
}
const INVITE_GONE = 'Esta invitación ya se usó o venció. Pide a quien te invitó que te mande un enlace nuevo.';

// Ver de qué es una invitación (antes de crear la cuenta)
app.post('/api/invitacion/ver', authLimit, (req, res) => {
  const found = readInvite(req.body?.token);
  if (!found) return res.status(404).json({ error: INVITE_GONE });
  if (found.rows) return res.json({ de: found.inv.from_name, tipo: 'las tareas', nombre: itemName(found.row), tareas: taskTitles(found.rows) });
  res.json({ de: found.inv.from_name, tipo: kindLabel(found.row), nombre: itemName(found.row), grupo: groupName(found.row),
    depositos: bucketNames(found.row, parseList(found.inv.only_buckets)) });
});

function acceptInvite(token, userId) {
  const found = readInvite(token);
  if (!found) return { error: INVITE_GONE };
  if (found.row.owner_id === userId) return { error: 'Esta invitación la creaste tú: mándala a la otra persona.' };
  if (!q.useInvite.run(userId, Date.now(), sha256(token)).changes) return { error: INVITE_GONE };
  if (found.rows) {
    for (const row of found.rows) changeShare(row, userId, true);
    return { ok: true, de: found.inv.from_name, tipo: 'las tareas', nombre: itemName(found.row), tareas: taskTitles(found.rows) };
  }
  // El límite se guarda junto con el acceso: desde el primer momento ve solo lo elegido
  const only = parseList(found.inv.only_buckets);
  const had = q.shareRow.get(found.row.kind, found.row.id, userId);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!had) {
      q.addShare.run(found.row.kind, found.row.id, userId, Date.now());
      if (only) q.setShareLimit.run(JSON.stringify(only), found.row.kind, found.row.id, userId);
      const { v: rev } = q.nextRev.get();
      q.touchItem.run(rev, found.row.kind, found.row.id);
      q.setAccessRev.run(rev, userId);
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return { ok: true, de: found.inv.from_name, tipo: kindLabel(found.row), nombre: itemName(found.row), grupo: groupName(found.row),
    depositos: had ? [] : bucketNames(found.row, only) };
}

app.post('/api/invitacion/aceptar', needUser, (req, res) => {
  const r = acceptInvite(req.body?.token, req.user.id);
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

// ---------- Panel de administrador (solo la primera cuenta: la del dueño de AgendaX) ----------
// Solo números y datos de la cuenta: nunca el contenido de las tareas de nadie.
const adminQ = {
  users: db.prepare(`SELECT u.id, u.username, u.display_name, u.phone, u.created_at, u.last_seen,
                            inv.display_name AS inv_name, inv.username AS inv_user
                     FROM users u LEFT JOIN users inv ON inv.id = u.invited_by ORDER BY u.created_at DESC`),
  counts: db.prepare(`SELECT owner_id, kind, COUNT(*) AS n FROM items WHERE deleted = 0 GROUP BY owner_id, kind`),
  sharedOut: db.prepare(`SELECT i.owner_id, COUNT(*) AS n FROM shares s JOIN items i ON i.kind = s.kind AND i.id = s.id
                         GROUP BY i.owner_id`),
  sharedIn: db.prepare('SELECT user_id, COUNT(*) AS n FROM shares GROUP BY user_id'),
};
app.get('/api/admin/resumen', needUser, (req, res) => {
  if (q.adminId.get().id !== req.user.id) return res.status(403).json({ error: 'Solo para el administrador.' });
  const counts = {};
  for (const r of adminQ.counts.all()) (counts[r.owner_id] ||= {})[r.kind] = r.n;
  const out = new Map(adminQ.sharedOut.all().map((r) => [r.owner_id, r.n]));
  const inn = new Map(adminQ.sharedIn.all().map((r) => [r.user_id, r.n]));
  const users = adminQ.users.all().map((u) => ({
    name: u.display_name || u.username, phone: u.phone || '', createdAt: u.created_at, lastSeen: u.last_seen,
    invitedBy: u.inv_name || u.inv_user || '',
    groups: counts[u.id]?.group || 0, projects: counts[u.id]?.project || 0, tasks: counts[u.id]?.task || 0,
    sharesOut: out.get(u.id) || 0, sharesIn: inn.get(u.id) || 0,
  }));
  const now = Date.now();
  const since = (days) => users.filter((u) => u.createdAt > now - days * 864e5).length;
  const active = (days) => users.filter((u) => (u.lastSeen || 0) > now - days * 864e5).length;
  // Cuentas nuevas por semana (últimas 12 semanas, la última es la actual)
  const weeks = Array.from({ length: 12 }, (_, i) => {
    const end = now - (11 - i) * 7 * 864e5, start = end - 7 * 864e5;
    return { end, n: users.filter((u) => u.createdAt > start && u.createdAt <= end).length };
  });
  let dbBytes = 0;
  for (const f of [DB_PATH, DB_PATH + '-wal']) { try { dbBytes += statSync(f).size; } catch { /* sin archivo */ } }
  res.json({
    total: users.length, new7: since(7), new30: since(30), active7: active(7),
    weeks, users, dbBytes,
  });
});

// Copia completa de la base de datos (solo el administrador), para guardarla en su disco.
// VACUUM INTO hace una copia ordenada y coherente aunque la app se esté usando.
const backupLimit = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Demasiadas copias seguidas. Espera un rato.' },
});
app.get('/api/admin/copia', backupLimit, needUser, (req, res) => {
  if (q.adminId.get().id !== req.user.id) return res.status(403).json({ error: 'Solo para el administrador.' });
  const file = join(tmpdir(), `agendax-copia-${Date.now()}-${randomBytes(4).toString('hex')}.db`);
  try {
    db.prepare('VACUUM INTO ?').run(file);
  } catch (err) {
    console.error('Copia de seguridad:', err.message);
    return res.status(500).json({ error: 'No se pudo hacer la copia.' });
  }
  const d = new Date();
  const name = `agendax-copia-${d.toISOString().slice(0, 10)}.db`;
  res.set('Cache-Control', 'no-store');
  res.download(file, name, () => { try { unlinkSync(file); } catch { /* ya no está */ } });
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
