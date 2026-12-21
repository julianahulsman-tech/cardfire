/* ============================================================
   ws.js — minimal RFC6455 WebSocket server. No dependencies.
   Text frames only (what the game needs), with correct handling
   of all three length forms, masking, fragments and control frames.
   ============================================================ */
'use strict';
const crypto = require('crypto');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const MAX_MSG = 64 * 1024;       // the largest real message is a few KB
const PING_MS = 10000;           // also keeps proxies from closing a quiet connection
const DEAD_MS = 35000;           // nothing heard for this long = the link is dead

const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xA };

function accept(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

function encode(data, opcode = OP.TEXT) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  header[0] = 0x80 | opcode;            // FIN + opcode
  return Buffer.concat([header, payload]);
}

/* A single connection. Emits via the callbacks you assign. */
class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.frags = [];
    this.fragOp = 0;
    this.open = true;
    this.onmessage = null;
    this.onclose = null;
    socket.on('data', c => this.feed(c));
    socket.on('close', () => this.shutdown('socket closed'));
    socket.on('error', () => this.shutdown('socket error'));
    socket.setNoDelay(true);
    this.heard = Date.now();
    this.aliveT = setInterval(() => {
      if (!this.open) return;
      if (Date.now() - this.heard > DEAD_MS) { this.shutdown('timed out'); return; }
      try { this.socket.write(encode(Buffer.alloc(0), OP.PING)); } catch (e) { this.shutdown('ping failed'); }
    }, PING_MS);
  }
  send(str) {
    if (!this.open) return false;
    try { this.socket.write(encode(str)); return true; }
    catch (e) { this.shutdown('write failed'); return false; }
  }
  /* bytes accepted but not yet on the wire: grows when the player's link is slow */
  queued() { return this.socket.writableLength || 0; }
  close(code = 1000) {
    if (!this.open) return;
    const b = Buffer.alloc(2); b.writeUInt16BE(code, 0);
    try { this.socket.write(encode(b, OP.CLOSE)); } catch (e) {}
    this.shutdown('closed by server');
  }
  shutdown(reason) {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.aliveT);
    try { this.socket.destroy(); } catch (e) {}
    if (this.onclose) this.onclose(reason);
  }

  feed(chunk) {
    if (!this.open) return;
    this.heard = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    /* parse every complete frame currently buffered */
    while (this.open) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < off + 2) return;
        len = b.readUInt16BE(off); off += 2;
      } else if (len === 127) {
        if (b.length < off + 8) return;
        const hi = b.readUInt32BE(off), lo = b.readUInt32BE(off + 4);
        if (hi !== 0) { this.close(1009); return; }        // > 4GB: refuse
        len = lo; off += 8;
      }
      if (len > MAX_MSG) { this.close(1009); return; }      // checked before buffering it
      let mask = null;
      if (masked) {
        if (b.length < off + 4) return;
        mask = b.slice(off, off + 4); off += 4;
      }
      if (b.length < off + len) return;                     // frame still arriving
      let payload = b.slice(off, off + len);
      if (mask) {
        payload = Buffer.from(payload);                     // copy before unmasking
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this.buf = b.slice(off + len);

      /* control frames may interleave and are never fragmented */
      if (opcode === OP.CLOSE) { this.close(1000); return; }
      if (opcode === OP.PING) {
        try { this.socket.write(encode(payload, OP.PONG)); } catch (e) {}
        continue;
      }
      if (opcode === OP.PONG) continue;

      if (opcode === OP.CONT) {
        this.frags.push(payload);
        if (this.frags.reduce((n, p) => n + p.length, 0) > MAX_MSG) { this.close(1009); return; }
      } else {
        this.frags = [payload];
        this.fragOp = opcode;
      }
      if (fin) {
        const full = this.frags.length === 1 ? this.frags[0] : Buffer.concat(this.frags);
        this.frags = [];
        if (this.fragOp === OP.TEXT && this.onmessage) {
          this.onmessage(full.toString('utf8'));
        }
      }
    }
  }
}

/* Attach to an http.Server. onConnection(conn, req) */
function attach(server, onConnection) {
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const key = req.headers['sec-websocket-key'];
    if ((req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept(key) + '\r\n\r\n');
    onConnection(new Conn(socket), req);
  });
}

module.exports = { attach, Conn, encode, accept, OP };
