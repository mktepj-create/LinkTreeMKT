'use strict';
/*
 * Grupoepj | Vendas — servidor
 * Página pública (mobile), painel administrativo, banco SQLite, envio de imagens e relatórios.
 */
const express = require('express');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_DAYS = 14;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (process.env.RENDER && !process.env.DATA_DIR) {
  console.warn('ATENÇÃO: DATA_DIR não foi definido. No Render, sem um disco permanente em DATA_DIR, os dados somem a cada atualização.');
}

/* ---------------- banco de dados ---------------- */
const db = new DatabaseSync(path.join(DATA_DIR, 'grupoepj.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.transaction = (fn) => () => {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT COLLATE NOCASE,
    role TEXT NOT NULL DEFAULT 'editor',
    must_change INTEGER NOT NULL DEFAULT 0,
    pass TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS site (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    updated_by TEXT
  );
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    state TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    created_by TEXT
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    visitor TEXT,
    product_id TEXT,
    product_name TEXT,
    seller TEXT,
    qty INTEGER,
    value REAL,
    ref TEXT
  );
  CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
  CREATE INDEX IF NOT EXISTS events_type ON events(type, ts);
  CREATE TABLE IF NOT EXISTS quotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    visitor TEXT,
    seller TEXT,
    items TEXT NOT NULL,
    total REAL
  );
  CREATE INDEX IF NOT EXISTS quotes_ts ON quotes(ts);
`);

/* banco antigo (login por e-mail): passa a ter usuário e nível de acesso */
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'username'").get()) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`CREATE TABLE users_new (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT COLLATE NOCASE, role TEXT NOT NULL DEFAULT 'editor', must_change INTEGER NOT NULL DEFAULT 0, pass TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    db.exec(`INSERT INTO users_new (id, name, username, email, role, must_change, pass, created_at)
      SELECT id, name, CASE WHEN id = (SELECT MIN(id) FROM users) THEN 'admin' ELSE lower(substr(email, 1, instr(email, '@') - 1)) || id END, email, 'admin', 0, pass, created_at FROM users`);
    db.exec('DROP TABLE users; ALTER TABLE users_new RENAME TO users');
  })();
  db.exec('PRAGMA foreign_keys = ON');
}

/* conteúdo inicial: a página como estava no Claude, com as imagens tiradas para arquivos */
function saveDataUri(uri) {
  const m = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,(.+)$/i.exec(uri || '');
  if (!m) return uri;
  const ext = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', gif: 'gif', 'svg+xml': 'svg' }[m[1].toLowerCase()];
  const buf = Buffer.from(m[2], 'base64');
  const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20) + '.' + ext;
  const file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
  return '/uploads/' + name;
}
function extractImages(o) {
  if (Array.isArray(o)) return o.forEach((v, i) => { if (typeof v === 'string') o[i] = saveDataUri(v); else if (v && typeof v === 'object') extractImages(v); });
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (typeof v === 'string' && v.startsWith('data:image/')) o[k] = saveDataUri(v);
    else if (v && typeof v === 'object') extractImages(v);
  }
}
if (!db.prepare('SELECT 1 FROM site WHERE id = 1').get()) {
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-state.json'), 'utf8'));
  extractImages(seed);
  delete seed.pageUrl;
  db.prepare('INSERT INTO site (id, state, version, updated_at, updated_by) VALUES (1, ?, 1, ?, ?)')
    .run(JSON.stringify(seed), Date.now(), 'instalação');
  console.log('Conteúdo inicial criado.');
}
/* logos oficiais para fundo claro e fundo azul claro: entram mesmo em instalações que já tinham conteúdo */
{
  const seedBrand = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-state.json'), 'utf8')).brand || {};
  const row = db.prepare('SELECT state, version FROM site WHERE id = 1').get();
  const st = JSON.parse(row.state);
  st.brand = st.brand || {};
  if ((st.brand.logoVersion || 0) < (seedBrand.logoVersion || 0)) {
    ['logoDark', 'logoMono'].forEach((k) => { if (seedBrand[k]) st.brand[k] = saveDataUri(seedBrand[k]); });
    st.brand.logoVersion = seedBrand.logoVersion;
    db.prepare('UPDATE site SET state = ?, version = ?, updated_at = ?, updated_by = ? WHERE id = 1').run(JSON.stringify(st), row.version + 1, Date.now(), 'atualização dos logos');
    console.log('Logos oficiais aplicados.');
  }
}
/* primeiro administrador */
if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  const user = process.env.ADMIN_USER || 'admin';
  const pass = process.env.ADMIN_PASSWORD || 'senha@123';
  db.prepare('INSERT INTO users (name, username, email, role, must_change, pass, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('Administrador', user, null, 'admin', process.env.ADMIN_PASSWORD ? 0 : 1, bcrypt.hashSync(pass, 10), Date.now());
  console.log('Administrador criado. Usuário: ' + user + ' / senha: ' + (process.env.ADMIN_PASSWORD ? '(a definida em ADMIN_PASSWORD)' : pass));
}

/* ---------------- utilidades ---------------- */
function readSite() { return db.prepare('SELECT state, version, updated_at, updated_by FROM site WHERE id = 1').get(); }
function jsonForScript(str) { return str.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }
const TEMPLATE_PATH = path.join(__dirname, 'public', 'index.html');
let template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
if (!IS_PROD) fs.watchFile(TEMPLATE_PATH, { interval: 1000 }, () => { template = fs.readFileSync(TEMPLATE_PATH, 'utf8'); });

function page(admin) {
  const site = readSite();
  return template
    .replace('__STATE__', () => jsonForScript(site.state))
    .replace('__BOOT__', () => jsonForScript(JSON.stringify({ admin: !!admin, version: site.version })));
}

const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n++;
  if (buckets.size > 20000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  return b.n > max;
}
function ip(req) { return req.ip || ''; }
function str(v, max) { return typeof v === 'string' ? v.slice(0, max || 200) : null; }

/* ---------------- app ---------------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(compression());
app.use(cookieParser());
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

/* sessão */
function currentUser(req) {
  const sid = req.cookies && req.cookies.sid;
  if (!sid) return null;
  const row = db.prepare('SELECT u.*, s.expires FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?').get(sid);
  if (!row || row.expires < Date.now()) return null;
  return publicUser(row);
}
function publicUser(u) { return { id: u.id, name: u.name, username: u.username, email: u.email || '', role: u.role, mustChange: !!u.must_change }; }
function auth(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: 'not_logged' });
  req.user = u;
  next();
}
/* níveis: admin faz tudo; editor edita e publica; viewer (consulta) só vê relatórios e cotações */
const ROLES = ['admin', 'editor', 'viewer'];
function role(...allowed) {
  return (req, res, next) => auth(req, res, () => allowed.includes(req.user.role) ? next() : res.status(403).json({ error: 'forbidden' }));
}
const canEdit = role('admin', 'editor'), adminOnly = role('admin');
/* proteção contra envio de outros sites: exige JSON ou cabeçalho próprio */
function sameSite(req, res, next) {
  const origin = req.get('origin');
  if (origin && origin !== req.protocol + '://' + req.get('host')) return res.status(403).json({ error: 'origin' });
  next();
}

/* páginas */
app.get(['/', '/index.html'], (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('html').send(page(false)); });
app.get(['/admin', '/admin/'], (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Frame-Options', 'DENY');
  res.set('X-Robots-Tag', 'noindex');
  res.type('html').send(page(true));
});
app.use('/uploads', express.static(UPLOAD_DIR, {
  maxAge: '365d', immutable: true,
  setHeaders: (res, file) => { if (file.endsWith('.svg')) res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'"); }
}));
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));

/* login */
app.post('/api/login', sameSite, express.json({ limit: '10kb' }), (req, res) => {
  if (limited('login:' + ip(req), 10, 15 * 60 * 1000)) return res.status(429).json({ error: 'rate_limited' });
  const login = (str(req.body && (req.body.login || req.body.email), 200) || '').trim();
  const pass = str(req.body && req.body.password, 200) || '';
  const u = login && db.prepare('SELECT * FROM users WHERE username = ? OR (email IS NOT NULL AND email <> \'\' AND email = ?)').get(login, login);
  if (!u || !bcrypt.compareSync(pass, u.pass)) return res.status(401).json({ error: 'invalid' });
  const sid = crypto.randomBytes(32).toString('base64url');
  const expires = Date.now() + SESSION_DAYS * 864e5;
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (id, user_id, expires) VALUES (?, ?, ?)').run(sid, u.id, expires);
  res.cookie('sid', sid, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 864e5, path: '/' });
  res.json({ user: publicUser(u) });
});
app.post('/api/logout', sameSite, (req, res) => {
  if (req.cookies.sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.cookies.sid);
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
});
app.get('/api/me', (req, res) => {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: 'not_logged' });
  res.json({ user: u });
});
app.post('/api/me/password', sameSite, auth, express.json({ limit: '10kb' }), (req, res) => {
  const cur = str(req.body.current, 200) || '', next = str(req.body.password, 200) || '';
  const u = db.prepare('SELECT pass FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(cur, u.pass)) return res.status(400).json({ error: 'wrong_password' });
  if (next.length < 6) return res.status(400).json({ error: 'weak_password' });
  db.prepare('UPDATE users SET must_change = 0, pass = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(req.user.id, req.cookies.sid);
  res.json({ ok: true });
});

/* usuários */
const USER_COLS = 'id, name, username, email, role, must_change, created_at';
function userInput(body, isNew) {
  const name = (str(body.name, 100) || '').trim(), username = (str(body.username, 40) || '').trim().toLowerCase();
  const email = (str(body.email, 200) || '').trim(), r = ROLES.includes(body.role) ? body.role : null, pass = body.password != null ? String(body.password) : '';
  if (!name || !/^[a-z0-9._-]{2,40}$/.test(username) || !r || (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) return { error: 'invalid' };
  if ((isNew || pass) && pass.length < 6) return { error: 'weak_password' };
  return { name, username, email: email || null, role: r, pass };
}
function adminCount(exceptId) { return db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND id <> ?").get(exceptId || 0).n; }
app.get('/api/users', adminOnly, (req, res) => {
  res.json({ users: db.prepare('SELECT ' + USER_COLS + ' FROM users ORDER BY id').all().map((u) => Object.assign(publicUser(u), { created_at: u.created_at })) });
});
app.post('/api/users', sameSite, adminOnly, express.json({ limit: '10kb' }), (req, res) => {
  const v = userInput(req.body || {}, true);
  if (v.error) return res.status(400).json(v);
  try {
    const r = db.prepare('INSERT INTO users (name, username, email, role, must_change, pass, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
      .run(v.name, v.username, v.email, v.role, bcrypt.hashSync(v.pass, 10), Date.now());
    res.json({ id: Number(r.lastInsertRowid) });
  } catch (e) { res.status(409).json({ error: 'exists' }); }
});
app.put('/api/users/:id', sameSite, adminOnly, express.json({ limit: '10kb' }), (req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!cur) return res.status(404).json({ error: 'not_found' });
  const v = userInput(req.body || {}, false);
  if (v.error) return res.status(400).json(v);
  if (id === req.user.id) v.role = cur.role;
  if (cur.role === 'admin' && v.role !== 'admin' && adminCount(id) < 1) return res.status(400).json({ error: 'last_admin' });
  try {
    db.prepare('UPDATE users SET name = ?, username = ?, email = ?, role = ? WHERE id = ?').run(v.name, v.username, v.email, v.role, id);
  } catch (e) { return res.status(409).json({ error: 'exists' }); }
  if (v.pass) {
    db.prepare('UPDATE users SET pass = ?, must_change = 0 WHERE id = ?').run(bcrypt.hashSync(v.pass, 10), id);
    if (id !== req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.json({ ok: true, user: id === req.user.id ? publicUser(u) : undefined });
});
app.delete('/api/users/:id', sameSite, adminOnly, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'self' });
  const cur = db.prepare('SELECT role FROM users WHERE id = ?').get(id);
  if (!cur) return res.status(404).json({ error: 'not_found' });
  if (cur.role === 'admin' && adminCount(id) < 1) return res.status(400).json({ error: 'last_admin' });
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

/* atualização automática: o site e o painel perguntam a versão a cada 30 segundos */
app.get('/api/version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const s = db.prepare('SELECT version, updated_at, updated_by FROM site WHERE id = 1').get();
  res.json({ version: s.version, updated_at: s.updated_at, updated_by: s.updated_by });
});
app.get('/api/public-state', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const s = readSite();
  res.type('json').send('{"version":' + s.version + ',"state":' + s.state + '}');
});

/* conteúdo do site */
app.get('/api/state', auth, (req, res) => {
  const s = readSite();
  res.json({ state: JSON.parse(s.state), version: s.version, updated_at: s.updated_at, updated_by: s.updated_by });
});
app.put('/api/state', sameSite, canEdit, express.json({ limit: '25mb' }), (req, res) => {
  const body = req.body || {};
  if (!body.state || typeof body.state !== 'object' || Array.isArray(body.state)) return res.status(400).json({ error: 'invalid_content' });
  const st = body.state;
  if (!st.brand || !st.cta || !Array.isArray(st.sellers)) return res.status(400).json({ error: 'invalid_content' });
  extractImages(st);
  const cur = readSite();
  if (body.version != null && Number(body.version) !== cur.version) return res.status(409).json({ error: 'conflict', version: cur.version, updated_by: cur.updated_by });
  const text = JSON.stringify(st);
  const v = cur.version + 1;
  db.transaction(() => {
    db.prepare('INSERT INTO history (state, version, created_at, created_by) VALUES (?, ?, ?, ?)').run(cur.state, cur.version, cur.updated_at, cur.updated_by);
    db.prepare('DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY id DESC LIMIT 40)').run();
    db.prepare('UPDATE site SET state = ?, version = ?, updated_at = ?, updated_by = ? WHERE id = 1').run(text, v, Date.now(), req.user.name);
  })();
  res.json({ ok: true, version: v, state: st });
});
app.get('/api/history', canEdit, (req, res) => {
  res.json({ versions: db.prepare('SELECT id, version, created_at, created_by FROM history ORDER BY id DESC').all() });
});
app.post('/api/history/:id/restore', sameSite, canEdit, (req, res) => {
  const h = db.prepare('SELECT * FROM history WHERE id = ?').get(Number(req.params.id));
  if (!h) return res.status(404).json({ error: 'not_found' });
  const cur = readSite();
  const v = cur.version + 1;
  db.transaction(() => {
    db.prepare('INSERT INTO history (state, version, created_at, created_by) VALUES (?, ?, ?, ?)').run(cur.state, cur.version, cur.updated_at, cur.updated_by);
    db.prepare('UPDATE site SET state = ?, version = ?, updated_at = ?, updated_by = ? WHERE id = 1').run(h.state, v, Date.now(), req.user.name + ' (restaurou a versão ' + h.version + ')');
  })();
  res.json({ ok: true, version: v, state: JSON.parse(h.state) });
});

/* envio de imagens */
function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.length > 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  return null;
}
app.post('/api/upload', sameSite, canEdit, express.raw({ type: () => true, limit: '12mb' }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'empty' });
  const ext = sniff(buf);
  if (!ext) return res.status(415).json({ error: 'type' });
  const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20) + '.' + ext;
  const file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
  res.json({ url: '/uploads/' + name, sizeBytes: buf.length });
});

/* eventos dos visitantes (carrinho, cotações, cliques, visitas) */
const EVENT_TYPES = new Set(['view', 'click', 'add_to_cart', 'remove_from_cart', 'quote']);
app.post('/api/track', express.text({ type: () => true, limit: '64kb' }), (req, res) => {
  res.status(204).end();
  if (limited('track:' + ip(req), 240, 60 * 1000)) return;
  let e;
  try { e = JSON.parse(req.body || '{}'); } catch (x) { return; }
  if (!e || !EVENT_TYPES.has(e.type)) return;
  const now = Date.now(), visitor = str(e.visitor, 40);
  if (e.type === 'quote') {
    const items = Array.isArray(e.items) ? e.items.slice(0, 100).map((it) => ({
      id: str(it.id, 60), code: str(it.code, 60), name: str(it.name, 200), qty: Math.max(1, Math.min(9999, Number(it.qty) || 1)),
      price: Number.isFinite(Number(it.price)) ? Number(it.price) : null
    })) : [];
    if (!items.length) return;
    const total = items.reduce((a, it) => a + (it.price != null ? it.price * it.qty : 0), 0);
    const seller = str(e.seller, 120);
    db.transaction(() => {
      db.prepare('INSERT INTO quotes (ts, visitor, seller, items, total) VALUES (?, ?, ?, ?, ?)').run(now, visitor, seller, JSON.stringify(items), total);
      const ins = db.prepare('INSERT INTO events (ts, type, visitor, product_id, product_name, seller, qty, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      items.forEach((it) => ins.run(now, 'quote', visitor, it.id, it.name, seller, it.qty, it.price != null ? it.price * it.qty : null));
    })();
    return;
  }
  db.prepare('INSERT INTO events (ts, type, visitor, product_id, product_name, seller, qty, value, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    now, e.type, visitor, str(e.productId, 60), str(e.productName, 200), str(e.seller, 120),
    Number.isFinite(Number(e.qty)) ? Math.round(Number(e.qty)) : null, Number.isFinite(Number(e.value)) ? Number(e.value) : null, str(e.ref, 300)
  );
});

/* destaques para o banner (público): mais vistos, mais adicionados ao carrinho e mais cotados nos últimos 30 dias */
let hlCache = null;
app.get('/api/highlights', (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  if (hlCache && hlCache.at > Date.now() - 60e3) return res.json(hlCache.data);
  const since = Date.now() - 30 * 864e5;
  const ids = (sql) => db.prepare(sql).all(since).map((r) => r.id);
  const data = {
    viewed: ids("SELECT product_id id FROM events WHERE type='view' AND product_id IS NOT NULL AND ts>=? GROUP BY product_id ORDER BY COUNT(*) DESC LIMIT 5"),
    added: ids("SELECT product_id id FROM events WHERE type='add_to_cart' AND product_id IS NOT NULL AND ts>=? GROUP BY product_id ORDER BY SUM(qty) DESC LIMIT 5"),
    quoted: ids("SELECT product_id id FROM events WHERE type='quote' AND product_id IS NOT NULL AND ts>=? GROUP BY product_id ORDER BY COUNT(*) DESC LIMIT 5")
  };
  hlCache = { at: Date.now(), data };
  res.json(data);
});

/* relatórios */
function range(req) {
  const days = Math.max(1, Math.min(3650, Number(req.query.days) || 30));
  return { since: Date.now() - days * 864e5, days };
}
app.get('/api/stats', auth, (req, res) => {
  const { since, days } = range(req);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const totals = {
    views: one("SELECT COUNT(*) n FROM events WHERE type='view' AND ts>=?", since).n,
    visitors: one("SELECT COUNT(DISTINCT visitor) n FROM events WHERE type='view' AND ts>=?", since).n,
    adds: one("SELECT COALESCE(SUM(qty),0) n FROM events WHERE type='add_to_cart' AND ts>=?", since).n,
    quotes: one('SELECT COUNT(*) n FROM quotes WHERE ts>=?', since).n,
    quoteValue: one('SELECT COALESCE(SUM(total),0) n FROM quotes WHERE ts>=?', since).n,
    clicks: one("SELECT COUNT(*) n FROM events WHERE type='click' AND COALESCE(ref,'')<>'vendedor' AND ts>=?", since).n
  };
  const byProductAdds = all(`SELECT product_id id, MAX(product_name) name, SUM(qty) qty, COUNT(DISTINCT visitor) people
    FROM events WHERE type='add_to_cart' AND ts>=? AND product_id IS NOT NULL GROUP BY product_id ORDER BY qty DESC`, since);
  const byProductQuotes = all(`SELECT product_id id, MAX(product_name) name, COUNT(*) quotes, SUM(qty) qty, COALESCE(SUM(value),0) value
    FROM events WHERE type='quote' AND ts>=? AND product_id IS NOT NULL GROUP BY product_id ORDER BY quotes DESC, qty DESC`, since);
  const byProductViews = all(`SELECT product_id id, MAX(product_name) name, COUNT(*) n, COUNT(DISTINCT visitor) people
    FROM events WHERE type='view' AND ts>=? AND product_id IS NOT NULL GROUP BY product_id ORDER BY n DESC LIMIT 50`, since);
  const bySeller = all(`SELECT seller, COUNT(*) quotes, COALESCE(SUM(total),0) value FROM quotes WHERE ts>=? GROUP BY seller ORDER BY quotes DESC`, since);
  const sellerContacts = all(`SELECT seller, COUNT(*) n FROM events WHERE type='click' AND ref='vendedor' AND ts>=? GROUP BY seller ORDER BY n DESC`, since);
  const clicks = all(`SELECT product_name label, COUNT(*) n FROM events WHERE type='click' AND COALESCE(ref,'')<>'vendedor' AND ts>=? GROUP BY product_name ORDER BY n DESC LIMIT 20`, since);
  const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const daily = [];
  const n = Math.min(days, 90);
  for (let i = n - 1; i >= 0; i--) {
    const a = dayStart(Date.now() - i * 864e5), b = a + 864e5;
    daily.push({
      day: a,
      views: one("SELECT COUNT(*) n FROM events WHERE type='view' AND ts>=? AND ts<?", a, b).n,
      adds: one("SELECT COALESCE(SUM(qty),0) n FROM events WHERE type='add_to_cart' AND ts>=? AND ts<?", a, b).n,
      quotes: one('SELECT COUNT(*) n FROM quotes WHERE ts>=? AND ts<?', a, b).n
    });
  }
  res.json({ days, totals, byProductAdds, byProductQuotes, byProductViews, bySeller, sellerContacts, clicks, daily });
});
app.get('/api/quotes', auth, (req, res) => {
  const { since } = range(req);
  const rows = db.prepare('SELECT id, ts, seller, items, total FROM quotes WHERE ts>=? ORDER BY ts DESC LIMIT 500').all(since);
  res.json({ quotes: rows.map((r) => Object.assign(r, { items: JSON.parse(r.items) })) });
});
app.get('/api/quotes.csv', auth, (req, res) => {
  const { since } = range(req);
  const rows = db.prepare('SELECT id, ts, seller, items, total FROM quotes WHERE ts>=? ORDER BY ts DESC').all(since);
  const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = ['data;vendedor;codigo;produto;quantidade;preco_unitario;total_cotacao'];
  rows.forEach((r) => {
    const when = new Date(r.ts).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    JSON.parse(r.items).forEach((it) => lines.push([when, r.seller, it.code, it.name, it.qty, it.price != null ? String(it.price).replace('.', ',') : '', String(r.total.toFixed(2)).replace('.', ',')].map(esc).join(';')));
  });
  res.set('Content-Disposition', 'attachment; filename="cotacoes.csv"');
  res.type('text/csv').send('﻿' + lines.join('\r\n'));
});
app.delete('/api/stats', sameSite, adminOnly, (req, res) => {
  db.prepare('DELETE FROM events').run();
  db.prepare('DELETE FROM quotes').run();
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));
app.use((req, res) => { res.set('Cache-Control', 'no-cache'); res.status(200).type('html').send(page(false)); });
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
  console.error(err);
  res.status(500).json({ error: 'server' });
});

app.listen(PORT, () => {
  const nets = require('os').networkInterfaces();
  const lan = [];
  Object.values(nets).forEach((list) => (list || []).forEach((n) => { if (n.family === 'IPv4' && !n.internal) lan.push(n.address); }));
  console.log('');
  console.log('  Grupoepj | Vendas está rodando.');
  console.log('  Site:   http://localhost:' + PORT);
  console.log('  Painel: http://localhost:' + PORT + '/admin');
  lan.forEach((a) => console.log('  No celular (mesmo Wi-Fi): http://' + a + ':' + PORT));
  console.log('');
  console.log('  Para desligar, feche esta janela.');
});
