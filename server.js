// Adoption Task Tracker — CRUD API + static UI.
// Storage: Azure Table Storage when AZURE_STORAGE_CONNECTION_STRING is set, otherwise in-memory (local dev).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const CONN = process.env.AZURE_STORAGE_CONNECTION_STRING;
const PUBLIC = path.join(__dirname, 'public');

const SCHEMA = {
  tasks: {
    table: 'AdoptionTasks',
    required: ['title'],
    fields: ['title', 'owner', 'phase', 'status', 'priority', 'dueDate', 'notes'],
    enums: {
      phase: ['Assess', 'Pilot', 'Rollout', 'Optimise'],
      status: ['Not started', 'In progress', 'Blocked', 'Done'],
      priority: ['Low', 'Medium', 'High'],
    },
  },
  concerns: {
    table: 'StakeholderConcerns',
    required: ['stakeholder', 'concern'],
    fields: ['stakeholder', 'role', 'concern', 'severity', 'status', 'response', 'taskId'],
    enums: {
      severity: ['Low', 'Medium', 'High', 'Critical'],
      status: ['Open', 'Addressing', 'Resolved'],
    },
  },
};

// ---------- storage ----------
let store;
if (CONN) {
  const { TableClient } = require('@azure/data-tables');
  const clients = {};
  for (const [kind, s] of Object.entries(SCHEMA)) clients[kind] = TableClient.fromConnectionString(CONN, s.table);
  const ready = Promise.all(
    Object.values(clients).map((c) => c.createTable().catch((e) => { if (e.statusCode !== 409) throw e; }))
  );
  const toItem = (e) => {
    const item = { id: e.rowKey, createdAt: e.createdAt, updatedAt: e.updatedAt };
    for (const f of SCHEMA[e.partitionKey].fields) item[f] = e[f] ?? '';
    return item;
  };
  store = {
    mode: 'Azure Table Storage',
    async list(kind) {
      await ready;
      const out = [];
      for await (const e of clients[kind].listEntities()) out.push(toItem(e));
      return out;
    },
    async get(kind, id) {
      await ready;
      try { return toItem(await clients[kind].getEntity(kind, id)); }
      catch (e) { if (e.statusCode === 404) return null; throw e; }
    },
    async put(kind, item) {
      await ready;
      const { id, ...rest } = item;
      await clients[kind].upsertEntity({ partitionKey: kind, rowKey: id, ...rest }, 'Replace');
      return item;
    },
    async remove(kind, id) {
      await ready;
      try { await clients[kind].deleteEntity(kind, id); }
      catch (e) { if (e.statusCode !== 404) throw e; }
    },
  };
} else {
  const mem = { tasks: new Map(), concerns: new Map() };
  store = {
    mode: 'In-memory (local dev)',
    async list(kind) { return [...mem[kind].values()]; },
    async get(kind, id) { return mem[kind].get(id) || null; },
    async put(kind, item) { mem[kind].set(item.id, item); return item; },
    async remove(kind, id) { mem[kind].delete(id); },
  };
}

// ---------- helpers ----------
function send(res, code, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(Object.assign(new Error('Payload too large'), { status: 413 })); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function validate(kind, body) {
  const s = SCHEMA[kind];
  const clean = {};
  for (const f of s.fields) {
    let v = body[f];
    v = v == null ? '' : String(v).trim().slice(0, f === 'notes' || f === 'concern' || f === 'response' ? 2000 : 200);
    if (s.enums[f] && v && !s.enums[f].includes(v)) throw Object.assign(new Error(`Invalid ${f}`), { status: 400 });
    if (!v && s.enums[f]) v = s.enums[f][0];
    clean[f] = v;
  }
  for (const r of s.required) if (!clean[r]) throw Object.assign(new Error(`${r} is required`), { status: 400 });
  if (clean.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(clean.dueDate)) throw Object.assign(new Error('dueDate must be YYYY-MM-DD'), { status: 400 });
  return clean;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.normalize(path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

// ---------- router ----------
async function api(req, res, parts) {
  const [, , kind, id] = parts; // ['', 'api', kind, id]
  if (kind === 'health') return send(res, 200, { ok: true, storage: store.mode });
  if (!SCHEMA[kind] || parts.length > 4) return send(res, 404, { error: 'Not found' });

  if (req.method === 'GET' && !id) {
    const items = await store.list(kind);
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return send(res, 200, items);
  }
  if (req.method === 'GET' && id) {
    const item = await store.get(kind, id);
    return item ? send(res, 200, item) : send(res, 404, { error: 'Not found' });
  }
  if (req.method === 'POST' && !id) {
    const data = validate(kind, await readBody(req));
    const now = new Date().toISOString();
    return send(res, 201, await store.put(kind, { id: crypto.randomUUID(), ...data, createdAt: now, updatedAt: now }));
  }
  if (req.method === 'PUT' && id) {
    const existing = await store.get(kind, id);
    if (!existing) return send(res, 404, { error: 'Not found' });
    const data = validate(kind, { ...existing, ...(await readBody(req)) });
    return send(res, 200, await store.put(kind, { id, ...data, createdAt: existing.createdAt, updatedAt: new Date().toISOString() }));
  }
  if (req.method === 'DELETE' && id) {
    await store.remove(kind, id);
    if (kind === 'tasks') { // unlink concerns that pointed at this task
      for (const c of await store.list('concerns')) {
        if (c.taskId === id) await store.put('concerns', { ...c, taskId: '', updatedAt: new Date().toISOString() });
      }
    }
    res.writeHead(204); return res.end();
  }
  return send(res, 405, { error: 'Method not allowed' });
}

http.createServer(async (req, res) => {
  try {
    const parts = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '').split('/');
    if (parts[1] === 'api') return await api(req, res, parts);
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    return serveStatic(req, res);
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
  }
}).listen(PORT, () => console.log(`Adoption Task Tracker on :${PORT} — storage: ${store.mode}`));
