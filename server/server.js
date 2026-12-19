/* ============================================================
   server.js — serves the game over HTTP and relays the match.
   Run:  node server/server.js  [port]
   Then everyone opens  http://<your-lan-ip>:8080
   ============================================================ */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { attach } = require('./ws.js');

const ROOT = path.resolve(__dirname, '..');
const PORT = +(process.argv[2] || process.env.PORT || 8080);
const MAX_PLAYERS = 4;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.md': 'text/plain; charset=utf-8',
};

/* ---------------- static files ---------------- */
const server = http.createServer((req, res) => {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(data);
  });
});

/* ---------------- rooms ---------------- */
const rooms = new Map();          // code -> room
const clients = new Map();        // id -> client
let nextId = 1;

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  for (let tries = 0; tries < 50; tries++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return 'R' + (nextId++);
}

const clean = (s, n) => String(s == null ? '' : s).replace(/[^\w \-]/g, '').trim().slice(0, n);

function roster(room) {
  return [...room.members].map(id => {
    const c = clients.get(id);
    return c ? { id: c.id, name: c.name, host: id === room.hostId, ping: c.ping | 0 } : null;
  }).filter(Boolean);
}
function send(c, obj) { if (c) c.conn.send(JSON.stringify(obj)); }
function broadcast(room, obj, exceptId) {
  const s = JSON.stringify(obj);
  for (const id of room.members) {
    if (id === exceptId) continue;
    const c = clients.get(id);
    if (c) c.conn.send(s);
  }
}
function pushRoster(room) { broadcast(room, { t: 'roster', roster: roster(room), hostId: room.hostId }); }

function leaveRoom(c, why) {
  const room = c.room && rooms.get(c.room);
  c.room = null;
  if (!room) return;
  room.members.delete(c.id);
  if (room.hostId === c.id) {
    // the authority is gone — end the room, everyone back to the lobby
    broadcast(room, { t: 'closed', reason: 'The host left the game.' });
    for (const id of room.members) { const m = clients.get(id); if (m) m.room = null; }
    rooms.delete(room.code);
    log(`room ${room.code} closed (host left)`);
  } else if (room.members.size === 0) {
    rooms.delete(room.code);
  } else {
    broadcast(room, { t: 'left', id: c.id, name: c.name });
    pushRoster(room);
  }
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

attach(server, (conn, req) => {
  const c = { id: nextId++, conn, name: 'PLAYER', room: null, ping: 0 };
  clients.set(c.id, c);

  conn.onclose = () => { leaveRoom(c); clients.delete(c.id); };

  conn.onmessage = raw => {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    const room = c.room && rooms.get(c.room);

    switch (m.t) {
      case 'create': {
        if (room) leaveRoom(c);
        c.name = clean(m.name, 12) || 'HOST';
        const code = newCode();
        rooms.set(code, { code, hostId: c.id, members: new Set([c.id]), settings: m.settings || {}, started: false });
        c.room = code;
        send(c, { t: 'joined', id: c.id, code, host: true, roster: roster(rooms.get(code)), settings: m.settings || {} });
        log(`room ${code} created by ${c.name}`);
        break;
      }
      case 'join': {
        if (room) leaveRoom(c);
        const code = clean(m.code, 8).toUpperCase();
        const r = rooms.get(code);
        if (!r) { send(c, { t: 'err', msg: 'No game with code ' + code }); return; }
        if (r.started) { send(c, { t: 'err', msg: 'That match has already started.' }); return; }
        if (r.members.size >= MAX_PLAYERS) { send(c, { t: 'err', msg: 'That game is full (4 players).' }); return; }
        c.name = clean(m.name, 12) || ('P' + c.id);
        r.members.add(c.id);
        c.room = code;
        send(c, { t: 'joined', id: c.id, code, host: false, roster: roster(r), settings: r.settings });
        broadcast(r, { t: 'joined-other', id: c.id, name: c.name }, c.id);
        pushRoster(r);
        log(`${c.name} joined ${code} (${r.members.size}/${MAX_PLAYERS})`);
        break;
      }
      case 'settings':
        if (room && room.hostId === c.id) {
          room.settings = m.settings || {};
          broadcast(room, { t: 'settings', settings: room.settings }, c.id);
        }
        break;
      case 'start':
        if (room && room.hostId === c.id) {
          room.started = true;
          broadcast(room, { t: 'start', settings: room.settings, roster: roster(room) });
          log(`room ${room.code} started`);
        }
        break;
      case 'lobby':                       // host returned everyone to the lobby
        if (room && room.hostId === c.id) {
          room.started = false;
          broadcast(room, { t: 'lobby' }, c.id);
        }
        break;
      case 'r': {                         // relay a game message
        if (!room) return;
        const out = JSON.stringify({ t: 'r', from: c.id, m: m.m });
        if (m.to === 'host') {
          const h = clients.get(room.hostId);
          if (h && h.id !== c.id) h.conn.send(out);
        } else {
          for (const id of room.members) {
            if (id === c.id) continue;
            const o = clients.get(id);
            if (o) o.conn.send(out);
          }
        }
        break;
      }
      case 'ping':
        send(c, { t: 'pong', ts: m.ts });
        break;
      case 'rtt':
        c.ping = Math.max(0, Math.min(9999, m.ms | 0));
        break;
      case 'leave':
        leaveRoom(c);
        break;
    }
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

server.listen(PORT, () => {
  const addrs = lanAddresses();
  console.log('');
  console.log('  CARDFIRE server running');
  console.log('  ----------------------------------------');
  console.log('  You:            http://localhost:' + PORT);
  for (const a of addrs) console.log('  Friends (LAN):  http://' + a + ':' + PORT);
  console.log('  ----------------------------------------');
  console.log('  Up to ' + MAX_PLAYERS + ' players per room. Ctrl+C to stop.');
  console.log('');
});
