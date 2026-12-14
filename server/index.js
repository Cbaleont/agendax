// =====================================================================
// AGENDAX — servidor (un producto de CODEX)
// ---------------------------------------------------------------------
// Hace tres cosas:
//   1. Entrega la app (carpeta public/) al navegador.
//   2. Maneja las cuentas: crear cuenta, entrar y salir.
//   3. Guarda y sincroniza las tareas de cada persona (/api/sync).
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
  -- Cada grupo, proyecto y tarea es una fila. "rev" sube con cada cambio:
  -- así cada dispositivo pide solo lo que cambió desde su última vez.
  CREATE TABLE IF NOT EXISTS items (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, id)
  );
  CREATE INDEX IF NOT EXISTS items_by_rev ON items (user_id, rev);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
  INSERT OR IGNORE INTO meta (k, v) VALUES ('rev', 0);
`);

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
  upsert: db.prepare(`INSERT INTO items (user_id, kind, id, data, deleted, rev, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT (user_id, kind, id) DO UPDATE SET
                        data = excluded.data, deleted = excluded.deleted,
                        rev = excluded.rev, updated_at = excluded.updated_at`),
  changedSince: db.prepare(`SELECT kind, id, data, deleted FROM items
                            WHERE user_id = ? AND rev > ? ORDER BY rev`),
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

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/me', (req, res) => {
  const registro = q.userCount.get().n === 0 ? 'abierto' : (REGISTRO_CODIGO ? 'con-codigo' : 'cerrado');
  res.json({ user: req.user ? { username: req.user.username } : null, registro });
});

app.post('/api/registro', authLimit, async (req, res) => {
  const { username, password, codigo } = req.body || {};
  if (!validUsername(username)) return res.status(400).json({ error: 'El usuario debe tener de 3 a 40 letras o números (sin espacios).' });
  if (!validPassword(password)) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
  const first = q.userCount.get().n === 0;
  if (!first && !(REGISTRO_CODIGO && sameText(codigo || '', REGISTRO_CODIGO))) {
    return res.status(403).json({ error: REGISTRO_CODIGO ? 'El código de invitación no es correcto.' : 'No se pueden crear cuentas nuevas.' });
  }
  if (q.userByName.get(username.trim())) return res.status(409).json({ error: 'Ese usuario ya existe.' });
  const hash = await bcrypt.hash(password, 12);
  const { lastInsertRowid } = q.addUser.run(username.trim(), hash, Date.now());
  startSession(res, Number(lastInsertRowid));
  res.status(201).json({ user: { username: username.trim() } });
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

// Sincronizar: recibe los cambios del dispositivo y devuelve lo que cambió en otros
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
    clean.push({ kind: c.kind, id: c.id, data, deleted });
  }

  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const c of clean) {
      const { v: rev } = q.nextRev.get();
      q.upsert.run(req.user.id, c.kind, c.id, c.data, c.deleted ? 1 : 0, rev, now);
    }
    const rows = q.changedSince.all(req.user.id, since);
    const { v: rev } = q.currentRev.get();
    db.exec('COMMIT');
    res.json({
      rev,
      items: rows.map((r) => ({ kind: r.kind, id: r.id, deleted: !!r.deleted, data: r.deleted ? null : JSON.parse(r.data) })),
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('sync:', err);
    res.status(500).json({ error: 'No se pudo guardar. Intenta de nuevo.' });
  }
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
