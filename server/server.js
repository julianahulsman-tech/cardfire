/* ============================================================
   server.js — serves the game over HTTP and relays the match.
   Run:  node server/server.js  [port]     (your wifi, or a cloud host)
         node server/online.js             (friends anywhere in the world)
   ============================================================ */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { attach } = require('./ws.js');

const ROOT = path.resolve(__dirname, '..');
const MAX_PLAYERS = 4;
const MAX_CLIENTS = 400;              // whole server
const MSG_RATE = 400, MSG_BURST = 1000;   // per connection; a busy host sends ~100/s
const SLOW_BYTES = 48 * 1024;         // this much unsent data = that player is lagging
const DEAD_BYTES = 4 * 1024 * 1024;   // ...and this much = they are gone

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ---------------- static files ----------------
   This may face the open internet, so only the game itself is served:
   never .git, the server source, or anything else lying in the folder. */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const PUBLIC_PATH = /^\/(index\.html|style\.css|(js|vendor)\/[\w\-]+(\.[\w\-]+)*)$/;
const fileCache = new Map();          // path -> { mtime, raw, gz, etag }

function loadFile(file, cb) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { cb(null); return; }
    const hit = fileCache.get(file);
    if (hit && hit.mtime === st.mtimeMs) { cb(hit); return; }
    fs.readFile(file, (e, raw) => {
      if (e) { cb(null); return; }
      zlib.gzip(raw, (ze, gz) => {
        const entry = {
          mtime: st.mtimeMs, raw, gz: ze ? null : gz,
          etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20) + '"',
        };
        fileCache.set(file, entry);
        cb(entry);
      });
    });
  });
}

function onRequest(req, res) {
  const plain = (code, text) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(text); };
  if (req.method !== 'GET' && req.method !== 'HEAD') { plain(405, 'method not allowed'); return; }

  let rel;
  try { rel = decodeURIComponent((req.url || '/').split('?')[0]); }
  catch (e) { plain(400, 'bad request'); return; }          // malformed %-escape
  if (rel === '/') rel = '/index.html';

  if (rel === '/healthz') {
    let waiting = 0;
    for (const r of rooms.values()) if (r.pub && !r.started) waiting += r.members.size;
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, online: clients.size, waiting }));
    return;
  }
  const type = TYPES[path.extname(rel).toLowerCase()];
  if (!type || !PUBLIC_PATH.test(rel)) { plain(404, 'not found'); return; }

  loadFile(path.join(ROOT, rel), f => {
    if (!f) { plain(404, 'not found'); return; }
    const head = {
      'content-type': type, 'cache-control': 'no-cache', etag: f.etag,
      vary: 'accept-encoding', 'x-content-type-options': 'nosniff',
    };
    if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); res.end(); return; }
    const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (gz) head['content-encoding'] = 'gzip';
    const body = gz ? f.gz : f.raw;
    head['content-length'] = body.length;
    res.writeHead(200, head);
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}
const server = http.createServer(onRequest);

/* ---------------- rooms ---------------- */
const rooms = new Map();          // code -> room
const clients = new Map();        // id -> client
let nextId = 1;
let publicUrl = process.env.PUBLIC_URL || '';   // set by online.js once the tunnel is up
let lanUrl = '';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}

const clean = (s, n) => String(s == null ? '' : s).replace(/[^\w \-]/g, '').trim().slice(0, n);

/* how many fighters each mode seats */
const SEATS = { '1v1': 2, '2v2': 4, ffa3: 3, ffa4: 4 };
function cleanSettings(s) {
  s = s && typeof s === 'object' ? s : {};
  const int = (v, a, b, d) => (Number.isInteger(v) && v >= a && v <= b ? v : d);
  return {
    mode: Object.prototype.hasOwnProperty.call(SEATS, s.mode) ? s.mode : '1v1',
    rounds: int(s.rounds, 1, 25, 5),
    map: clean(s.map, 20) || 'random',
    diff: int(s.diff, 0, 2, 1),
  };
}

/* What a guest may relay. Everything else in the protocol (snapshots, rounds,
   cards, …) speaks for the match, so only the host can send it. */
const GUEST_KINDS = new Set(['st', 'ab', 'pick', 'dead', 'sh', 'slam', 'pg']);

function roster(room) {
  return [...room.members].map(id => {
    const c = clients.get(id);
    return c ? { id: c.id, name: c.name, host: id === room.hostId, ping: c.ping | 0 } : null;
  }).filter(Boolean);
}
function sendRaw(c, s, droppable) {
  if (!c) return;
  const queued = c.conn.queued();
  if (queued > DEAD_BYTES) { c.conn.close(1008); return; }
  if (droppable && queued > SLOW_BYTES) return;    // a newer snapshot is right behind it
  c.conn.send(s);
}
function send(c, obj) { sendRaw(c, JSON.stringify(obj)); }
function broadcast(room, obj, exceptId) {
  const s = JSON.stringify(obj);
  for (const id of [...room.members]) if (id !== exceptId) sendRaw(clients.get(id), s);
}
function pushRoster(room) { broadcast(room, { t: 'roster', roster: roster(room), hostId: room.hostId }); }

function enter(c, room) {
  room.members.add(c.id);
  c.room = room.code;
  send(c, {
    t: 'joined', id: c.id, code: room.code, host: room.hostId === c.id, pub: room.pub,
    roster: roster(room), settings: room.settings, url: publicUrl, lan: lanUrl,
  });
}
function openRoom(c, settings, pub) {
  const room = { code: newCode(), hostId: c.id, members: new Set(), settings, started: false, pub, timer: null, due: 0 };
  rooms.set(room.code, room);
  enter(c, room);
  log(`room ${room.code} created by ${c.name}${pub ? ' (quick match)' : ''}`);
}
function joinRoom(c, room) {
  enter(c, room);
  broadcast(room, { t: 'joined-other', name: c.name }, c.id);
  pushRoster(room);
  quickCheck(room);
  log(`${c.name} joined ${room.code} (${room.members.size})`);
}
function startRoom(room) {
  clearTimeout(room.timer); room.timer = null;
  room.started = true;
  broadcast(room, { t: 'start', settings: room.settings, roster: roster(room) });
  log(`room ${room.code} started`);
}

/* quick match rooms start themselves, so nobody waits on a stranger to press a button */
function quickCheck(room) {
  if (!room.pub || room.started) return;
  const n = room.members.size;
  if (n < 2) {
    if (room.timer) { clearTimeout(room.timer); room.timer = null; broadcast(room, { t: 'count', s: 0 }); }
    return;
  }
  const secs = n >= SEATS[room.settings.mode] ? 4 : 15;
  const due = Date.now() + secs * 1000;
  if (room.timer && room.due <= due) {               // already counting down to something sooner
    broadcast(room, { t: 'count', s: Math.max(1, Math.round((room.due - Date.now()) / 1000)) });
    return;
  }
  clearTimeout(room.timer);
  room.due = due;
  room.timer = setTimeout(() => { if (rooms.get(room.code) === room && !room.started) startRoom(room); }, secs * 1000);
  broadcast(room, { t: 'count', s: secs });
}

function dropRoom(room) { clearTimeout(room.timer); rooms.delete(room.code); }
function leaveRoom(c) {
  const room = c.room && rooms.get(c.room);
  c.room = null;
  if (!room) return;
  room.members.delete(c.id);
  if (room.hostId === c.id) {
    // the authority is gone — end the room, everyone back to the lobby
    broadcast(room, { t: 'closed', reason: 'The host left the game.' });
    for (const id of room.members) { const m = clients.get(id); if (m) m.room = null; }
    dropRoom(room);
    log(`room ${room.code} closed (host left)`);
  } else {
    broadcast(room, { t: 'left', id: c.id, name: c.name });
    pushRoster(room);
    quickCheck(room);
  }
}

/* ---------------- messages ---------------- */
function onMessage(c, m) {
  const room = c.room && rooms.get(c.room);
  const isHost = !!room && room.hostId === c.id;

  switch (m.t) {
    case 'create':
      leaveRoom(c);
      c.name = clean(m.name, 12) || 'HOST';
      openRoom(c, cleanSettings(m.settings), false);
      break;
    case 'quick': {
      leaveRoom(c);
      c.name = clean(m.name, 12) || ('P' + c.id);
      const settings = cleanSettings(m.settings);
      let best = null;
      for (const r of rooms.values()) {
        if (!r.pub || r.started || r.settings.mode !== settings.mode) continue;
        if (r.members.size >= SEATS[r.settings.mode]) continue;
        if (!best || r.members.size > best.members.size) best = r;      // fill the fullest first
      }
      if (best) joinRoom(c, best); else openRoom(c, settings, true);
      break;
    }
    case 'join': {
      leaveRoom(c);
      const code = clean(m.code, 8).toUpperCase();
      const r = rooms.get(code);
      if (!r) {
        send(c, { t: 'err', msg: 'No game with code ' + code });
        if (++c.badCodes > 20) c.conn.close(1008);        // someone is guessing
        return;
      }
      if (r.started) { send(c, { t: 'err', msg: 'That match has already started.' }); return; }
      const cap = r.pub ? SEATS[r.settings.mode] : MAX_PLAYERS;
      if (r.members.size >= cap) { send(c, { t: 'err', msg: `That game is full (${cap} players).` }); return; }
      c.name = clean(m.name, 12) || ('P' + c.id);
      joinRoom(c, r);
      break;
    }
    case 'settings':
      if (isHost) {
        const s = cleanSettings(m.settings);
        if (room.pub) s.mode = room.settings.mode;        // people queued for this mode
        room.settings = s;
        broadcast(room, { t: 'settings', settings: s }, c.id);
      }
      break;
    case 'start':
      if (isHost) startRoom(room);
      break;
    case 'lobby':                       // host returned everyone to the lobby
      if (isHost) {
        room.started = false;
        broadcast(room, { t: 'lobby' }, c.id);
      }
      break;
    case 'r': {                         // relay a game message
      if (!room || !m.m || typeof m.m !== 'object') return;
      const k = m.m.k;
      if (!isHost && !GUEST_KINDS.has(k)) return;
      const out = JSON.stringify({ t: 'r', from: c.id, m: m.m });
      const droppable = k === 'snap' || k === 'st';
      if (m.to === 'host') {
        if (!isHost) sendRaw(clients.get(room.hostId), out, droppable);
      } else if (typeof m.to === 'number') {
        if (isHost && room.members.has(m.to)) sendRaw(clients.get(m.to), out, droppable);
      } else {
        for (const id of [...room.members]) if (id !== c.id) sendRaw(clients.get(id), out, droppable);
      }
      break;
    }
    case 'ping':
      send(c, { t: 'pong', ts: +m.ts || 0 });
      break;
    case 'rtt':
      c.ping = Math.max(0, Math.min(9999, m.ms | 0));
      if (room && !room.started) pushRoster(room);
      break;
    case 'leave':
      leaveRoom(c);
      break;
  }
}

attach(server, conn => {
  if (clients.size >= MAX_CLIENTS) { conn.close(1013); return; }
  const c = { id: nextId++, conn, name: 'PLAYER', room: null, ping: 0, badCodes: 0, tokens: MSG_BURST, tokT: Date.now() };
  clients.set(c.id, c);
  conn.onclose = () => { leaveRoom(c); clients.delete(c.id); };
  conn.onmessage = raw => {
    const now = Date.now();
    c.tokens = Math.min(MSG_BURST, c.tokens + (now - c.tokT) / 1000 * MSG_RATE);
    c.tokT = now;
    if (--c.tokens < 0) { log(`dropped ${c.name}: flooding`); conn.close(1008); return; }
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    try { onMessage(c, m); }
    catch (e) { log('bad message from', c.name, '-', e.message); }   // one client can't take the server down
  };
});

/* ---------------- boot ---------------- */
function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name in ifs) {
    for (const i of ifs[name] || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
  }
  return out;
}

function start(port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      const lan = lanAddresses();
      lanUrl = lan.length ? 'http://' + lan[0] + ':' + port : '';
      resolve({ port, lan });
    });
  });
}
function explain(e, port) {
  console.error(e.code === 'EADDRINUSE'
    ? `\n  Port ${port} is already in use - CARDFIRE is probably already running in another window.\n  Close that window first.\n`
    : '\n  Could not start the server: ' + e.message + '\n');
}

module.exports = { start, explain, setPublicUrl: u => { publicUrl = u; } };

if (require.main === module) {
  const PORT = +(process.argv[2] || process.env.PORT || 8080);
  start(PORT).then(({ lan }) => {
    console.log('');
    console.log('  CARDFIRE server running');
    console.log('  ----------------------------------------');
    console.log('  You:              http://localhost:' + PORT);
    for (const a of lan) console.log('  Same wifi:        http://' + a + ':' + PORT);
    console.log('  Anywhere else:    close this and run play-online.bat (or: npm run online)');
    console.log('  ----------------------------------------');
    console.log('  Up to ' + MAX_PLAYERS + ' players per room. Ctrl+C to stop.');
    console.log('');
  }).catch(e => { explain(e, PORT); process.exit(1); });
}
