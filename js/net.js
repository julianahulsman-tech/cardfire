/* ============================================================
   net.js — multiplayer transport + match synchronisation.

   Model: one player is the HOST and owns the truth (health, kills,
   rounds, cards, bots). Everyone simulates their own body locally so
   movement and shooting feel instant, and reports it to the host.
   Fine for playing with friends; it trusts the people you invite.
   ============================================================ */

const SNAP_HZ = 20;      // host -> guests
const STATE_HZ = 30;     // guest -> host

class Net {
  constructor(game) {
    this.g = game;
    this.ws = null;
    this.id = 0;
    this.code = '';
    this.isHost = false;
    this.mode = 'off';            // 'off' | 'host' | 'guest'
    this.roster = [];
    this.settings = null;
    this.ping = 0;
    this.seq = 0;
    this.snapT = 0; this.stateT = 0; this.pingT = 0;
    this.pendingHits = [];
    this.netEnts = { gren: [], drone: [], field: [] };
    this.draftPicks = {};         // host: netId -> [cardIds]
    this.awaitPicks = new Set();
    this.draftQueue = [];         // guest: hands still to show
  }

  get on() { return this.mode !== 'off'; }
  get isGuest() { return this.mode === 'guest'; }

  /* ---------------- transport ---------------- */
  url() {
    if (this.customUrl) return this.customUrl;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host;
  }
  connect() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return Promise.resolve();
    return new Promise((res, rej) => {
      let ws;
      try { ws = new WebSocket(this.url()); }
      catch (e) { rej(new Error('Bad server address')); return; }
      this.ws = ws;
      const to = setTimeout(() => { try { ws.close(); } catch (e) {} rej(new Error('Could not reach the server')); }, 6000);
      ws.onopen = () => { clearTimeout(to); res(); };
      ws.onerror = () => { clearTimeout(to); rej(new Error('Could not reach the server')); };
      ws.onclose = () => { if (this.on) this.onClosed('Lost connection to the server.'); };
      ws.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        this.handle(m);
      };
    });
  }
  send(o) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o));
  }
  toHost(m) { this.send({ t: 'r', to: 'host', m }); }
  toAll(m) { this.send({ t: 'r', to: 'all', m }); }

  async create(name, settings) {
    await this.connect();
    this.send({ t: 'create', name, settings });
  }
  async join(code, name) {
    await this.connect();
    this.send({ t: 'join', code, name });
  }
  leave() {
    this.send({ t: 'leave' });
    this.mode = 'off';
    this.code = ''; this.roster = []; this.isHost = false;
    try { if (this.ws) this.ws.close(); } catch (e) {}
    this.ws = null;
  }

  /* ---------------- lobby / control messages ---------------- */
  handle(m) {
    const g = this.g;
    switch (m.t) {
      case 'joined':
        this.id = m.id; this.code = m.code; this.isHost = m.host;
        this.roster = m.roster; this.settings = m.settings;
        g.ui.lobbyEnter(this);
        break;
      case 'roster':
        this.roster = m.roster;
        g.ui.lobbyRoster(this);
        break;
      case 'joined-other':
        g.ui.lobbyNote(m.name + ' joined');
        break;
      case 'left':
        g.ui.lobbyNote((m.name || 'A player') + ' left');
        if (this.isHost && g.phase !== 'menu') this.hostTakeover(m.id, m.name);
        break;
      case 'settings':
        this.settings = m.settings;
        g.ui.lobbySettings(m.settings);
        break;
      case 'start':
        this.settings = m.settings;
        this.roster = m.roster;
        this.mode = this.isHost ? 'host' : 'guest';
        g.startNetMatch(m.settings, m.roster);
        break;
      case 'lobby':
        g.quitToLobby();
        break;
      case 'closed':
        this.onClosed(m.reason);
        break;
      case 'err':
        g.ui.lobbyError(m.msg);
        break;
      case 'pong': {
        const rtt = Math.round(U.now() * 1000 - m.ts);
        this.ping = this.ping ? Math.round(this.ping * .7 + rtt * .3) : rtt;
        this.send({ t: 'rtt', ms: this.ping });
        break;
      }
      case 'r':
        this.game(m.from, m.m);
        break;
    }
  }
  onClosed(reason) {
    const wasOn = this.on;
    this.mode = 'off';
    this.code = ''; this.roster = []; this.isHost = false;
    this.ws = null;
    if (wasOn) this.g.netDropped(reason);
    else this.g.ui.lobbyError(reason);
  }

  /* ---------------- per-frame ---------------- */
  tick(dt) {
    if (!this.on) return;
    this.pingT -= dt;
    if (this.pingT <= 0) { this.pingT = 2; this.send({ t: 'ping', ts: Math.round(U.now() * 1000) }); }

    if (this.mode === 'host') {
      this.snapT -= dt;
      if (this.snapT <= 0) { this.snapT = 1 / SNAP_HZ; this.sendSnapshot(); }
    } else {
      this.stateT -= dt;
      if (this.stateT <= 0) { this.stateT = 1 / STATE_HZ; this.sendState(); }
    }
  }

  /* ---------------- host -> guests ---------------- */
  sendSnapshot() {
    const g = this.g;
    const r2 = v => Math.round(v * 100) / 100;
    const f = g.fighters.map(x => [
      x.slot, r2(x.pos.x), r2(x.pos.y), r2(x.pos.z), r2(x.yaw), r2(x.pitch),
      Math.round(x.hp), Math.round(x.shield), Math.round(x.maxHp), Math.round(x.maxShield),
      (x.alive ? 1 : 0) | (x.cloaked() ? 2 : 0) | (x.shieldUp ? 4 : 0),
      x.score, x.clip, x.reloading ? 1 : 0,
      x.kills, Math.round(x.dmgDealt),
      r2(x.shieldT),
      r2(x.st.burn), r2(x.st.pois), r2(x.st.wet), r2(x.st.stun), Math.round(x.st.chill),
      r2(Math.max(0, x.shieldReady - U.now())), r2(x.st.lock), r2(x.st.blind),
    ]);
    this.toAll({
      k: 'snap', q: ++this.seq, ph: g.phase, pt: r2(g.phaseT || 0), rd: g.round, f,
      gr: g.grenades.map(x => [r2(x.pos.x), r2(x.pos.y), r2(x.pos.z)]),
      dr: g.drones.map(x => [r2(x.pos.x), r2(x.pos.y), r2(x.pos.z), x.owner.slot]),
      fd: g.fields.map(x => [r2(x.pos.x), r2(x.pos.z), x.radius]),
    });
  }

  /* ---------------- guest -> host ---------------- */
  sendState() {
    const p = this.g.player;
    if (!p) return;
    const r2 = v => Math.round(v * 100) / 100;
    this.toHost({
      k: 'st', x: r2(p.pos.x), y: r2(p.pos.y), z: r2(p.pos.z),
      yw: r2(p.yaw), pt: r2(p.pitch), cl: p.clip, rl: p.reloading ? 1 : 0,
      gd: p.shieldUp ? 1 : 0,
    });
  }

  /* bullets: one message carries the tracer and any hits it scored */
  sendShot(from, to, hits, slot) {
    const r2 = v => Math.round(v * 100) / 100;
    this.toAll({
      k: 'sh', a: [r2(from.x), r2(from.y), r2(from.z)], b: [r2(to.x), r2(to.y), r2(to.z)],
      s: slot === undefined ? (this.g.player ? this.g.player.slot : 0) : slot,
      h: hits && hits.length ? hits : undefined,
    });
  }

  /* ---------------- game messages ---------------- */
  game(from, m) {
    const g = this.g;
    if (!m || !m.k) return;
    switch (m.k) {
      /* ---- host -> guests ---- */
      case 'snap': if (this.isGuest) this.applySnapshot(m); break;
      case 'setup': if (this.isGuest) g.buildNetRoster(m.mode, m.map, m.roster, m.rounds); break;
      case 'round': if (this.isGuest) g.netStartRound(m); break;
      case 'rend':  if (this.isGuest) g.netEndRound(m); break;
      case 'draft': if (this.isGuest) g.netDraft(m); break;
      case 'cards': if (this.isGuest) g.netCards(m.list); break;
      case 'mend':  if (this.isGuest) g.netEndMatch(m.team); break;
      case 'feed':  g.ui.feed(m.x, m.c); break;
      case 'msg':   if (this.isGuest) g.ui.msg(m.x, m.s || '', m.d || 1.6); break;
      case 'fx':    g.netFx(m); break;
      case 'takeover': if (this.isGuest) g.netTakeover(m.slot, m.name); break;

      /* ---- guest -> host ---- */
      case 'st': {
        if (!this.isHost) break;
        const f = g.fighterByNet(from);
        if (f && f.alive) {
          f.pos.x = m.x; f.pos.y = m.y; f.pos.z = m.z;
          f.yaw = m.yw; f.pitch = m.pt; f.clip = m.cl; f.reloading = !!m.rl;
          /* run the real shield lifecycle on my copy, cooldown included */
          if (m.gd && !f.shieldUp && U.now() >= f.shieldReady && !ST.stunned(f)) f.raiseShield();
          else if (!m.gd && f.shieldUp) f.dropShield(false);
          f.netFresh = U.now();
        }
        break;
      }
      case 'ab': {
        if (!this.isHost) break;
        const f = g.fighterByNet(from);
        if (f && f.alive && ABILITIES[m.i]) {
          const slot = f.abilities.find(a => a.id === m.i);
          if (slot) { ABILITIES[m.i].cast(g, f); slot.ready = U.now() + f.abilityCd(slot); }
        }
        break;
      }
      case 'pick': {
        if (!this.isHost) break;
        this.hostPick(from, m.cardId);
        break;
      }
      case 'dead': {
        if (!this.isHost) break;
        const f = g.fighterByNet(from);
        if (f && f.alive) f.die(f.lastAttacker || null);
        break;
      }

      /* ---- anyone -> everyone ---- */
      case 'sh': {
        const shooter = g.fighters[m.s];
        g.fx.tracer({ x: m.a[0], y: m.a[1], z: m.a[2] }, { x: m.b[0], y: m.b[1], z: m.b[2] },
                    shooter ? shooter.color : 0xfff0a0);
        g.sfx('shot', { pos: { x: m.a[0], y: m.a[1], z: m.a[2] } });
        if (this.isHost && m.h) {
          const src = g.fighterByNet(from);
          for (const [slot, dmg, head] of m.h) {
            const tgt = g.fighters[slot];
            if (!tgt || !tgt.alive || !src || g.sameTeam(tgt, src)) continue;
            const capped = Math.min(dmg, 400);               // sanity clamp
            tgt.lastAttacker = src;
            tgt.takeDamage(capped, src);
          }
        }
        break;
      }
    }
  }

  /* ---------------- guest: apply authoritative state ---------------- */
  applySnapshot(s) {
    const g = this.g;
    if (s.q <= (this.lastSeq || 0)) return;        // ignore out-of-order
    this.lastSeq = s.q;

    if (g.phase !== s.ph) {
      const was = g.phase;
      g.phase = s.ph;
      if (s.ph === 'fight' && was === 'countdown') { g.ui.msg('FIGHT', '', .8); g.sfx('nova'); }
    }
    g.phaseT = s.pt; g.round = s.rd;

    for (const row of s.f) {
      const f = g.fighters[row[0]];
      if (!f) continue;
      const alive = (row[10] & 1) !== 0;
      const cloak = (row[10] & 2) !== 0;
      f.maxHp = row[8]; f.maxShield = row[9]; f.score = row[11];
      f.kills = row[14]; f.dmgDealt = row[15];
      /* the host owns elemental timers — my own movement depends on them */
      f.st.burn = row[17]; f.st.pois = row[18];
      f.st.wet = row[19]; f.st.stun = row[20]; f.st.chill = row[21];
      f.st.lock = row[23]; f.st.blind = row[24];
      if (f.isPlayer) {
        /* my own body: the host owns my health, I own my position */
        const wasAlive = f.alive;
        const before = f.hp + f.shield;
        f.hp = row[6]; f.shield = row[7];
        if (row[24] > 0 && !(f.st.blind > 0)) g.ui.blind(row[24]);
        const lost = before - (f.hp + f.shield);
        if (lost > 0 && wasAlive) {              // the host says I got hit
          f.lastHurt = U.now();
          g.ui.hurt(lost / Math.max(1, f.maxHp));
        }
        f.alive = alive;
        if (wasAlive && !alive) g.netLocalDeath();
        if (!wasAlive && alive) { f.alive = true; }
      } else {
        f.netTarget = { x: row[1], y: row[2], z: row[3], yaw: row[4], pitch: row[5] };
        if (!f.netStarted) { f.pos.x = row[1]; f.pos.y = row[2]; f.pos.z = row[3]; f.netStarted = true; }
        f.hp = row[6]; f.shield = row[7];
        f.clip = row[12]; f.reloading = !!row[13];
        const wasAlive = f.alive;
        f.alive = alive;
        f.cloakUntil = cloak ? U.now() + 1 : 0;
        f.shieldUp = (row[10] & 4) !== 0;
        f.shieldT = row[16];
        f.shieldReady = U.now() + row[22];
        if (wasAlive && !alive) { g.fx.death(f); }
        if (f.mesh) f.mesh.visible = alive;
        if (f.plate) f.plate.sprite.visible = alive;
      }
    }
    g.syncNetEntities(s);
  }

  /* ---------------- host: drafting ---------------- */
  hostBeginDraft(winnerTeam) {
    const g = this.g;
    this.draftPicks = {};
    this.awaitPicks = new Set();
    this.picksLeft = {};
    this.draftOpen = true;
    const hands = {};
    const picks = {};
    for (const f of g.fighters) {
      const n = (f.team === winnerTeam ? 1 : 2);
      if (f.netId && f.netId !== this.id) {
        const list = [];
        for (let i = 0; i < n; i++) list.push(draftHand(f, 3).map(c => c.id));
        hands[f.netId] = list;
        picks[f.netId] = n;
        this.picksLeft[f.netId] = n;          // wait for ALL of their picks, not just one
        this.awaitPicks.add(f.netId);
        this.draftPicks[f.netId] = [];
      }
    }
    this.toAll({ k: 'draft', w: winnerTeam, hands, picks });
    this.draftDeadline = U.now() + 30;
  }
  hostPick(netId, cardId) {
    const g = this.g;
    if (!this.draftOpen) return;                    // too late — it would never be broadcast
    const left = this.picksLeft[netId] || 0;
    if (left <= 0) return;                          // they already used their picks
    const f = g.fighterByNet(netId);
    const card = CARD_BY_ID[cardId];
    if (!f || !card) return;
    const owned = f.cardCount[card.id] || 0;
    if (owned >= card.max) return;                  // reject illegal pick
    f.takeCard(card);
    (this.draftPicks[netId] = this.draftPicks[netId] || []).push(cardId);
    this.picksLeft[netId] = left - 1;
    if (this.picksLeft[netId] <= 0) this.awaitPicks.delete(netId);
    g.hostNotePick(netId, f.slot, cardId);
  }

  /* host: a player vanished — hand their fighter to the AI */
  hostTakeover(netId, name) {
    const g = this.g;
    const f = g.fighterByNet(netId);
    if (!f) return;
    f.netId = null;
    f.remote = false;
    f.name = (name || f.name) + ' (BOT)';
    f.ai = new BotBrain(f);
    this.awaitPicks.delete(netId);
    this.toAll({ k: 'takeover', slot: f.slot, name: f.name });
    g.feed(f.name + ' took over for a dropped player', 0x8b95ad);
  }
}
