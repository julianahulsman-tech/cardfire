/* ============================================================
   textures.js — every surface is drawn procedurally at load.
   No image files, so the game still runs offline from a folder.
   Each generator returns a cached THREE.CanvasTexture.
   ============================================================ */

/* Treat every hex colour as sRGB and light in linear space. Must run before
   any THREE.Color is created, which is why it lives in the first file after three.js. */
if (THREE.ColorManagement) THREE.ColorManagement.enabled = true;

const TEX = {
  cache: {},
  SIZE: 256,

  _canvas() {
    const c = document.createElement('canvas');
    c.width = c.height = this.SIZE;
    return c;
  },
  _finish(canvas, noRepeat) {
    const t = new THREE.CanvasTexture(canvas);
    if (!noRepeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    t.encoding = THREE.sRGBEncoding;
    return t;
  },
  _sized(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  },
  _hex(n) { return '#' + (n >>> 0).toString(16).padStart(6, '0').slice(-6); },
  _rgb(hex) {
    return { r: (hex >> 16) & 255, g: (hex >> 8) & 255, b: hex & 255 };
  },
  _shade(hex, amt) {
    const c = this._rgb(hex);
    const f = v => U.clamp(Math.round(v + amt), 0, 255);
    return `rgb(${f(c.r)},${f(c.g)},${f(c.b)})`;
  },
  /* value noise, smoothed by averaging a few octaves of random blocks */
  _noise(ctx, amount, scale) {
    const S = this.SIZE;
    const img = ctx.getImageData(0, 0, S, S);
    const d = img.data;
    const grid = Math.max(1, Math.floor(S / scale));
    const vals = new Float32Array((grid + 2) * (grid + 2));
    for (let i = 0; i < vals.length; i++) vals[i] = Math.random();
    const at = (gx, gy) => vals[(gy % (grid + 2)) * (grid + 2) + (gx % (grid + 2))];
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const fx = x / scale, fy = y / scale;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const tx = fx - x0, ty = fy - y0;
        const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), e = at(x0 + 1, y0 + 1);
        const v = (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + e * sx) * sy;
        const n = (v - .5) * amount;
        const i = (y * S + x) * 4;
        d[i] = U.clamp(d[i] + n, 0, 255);
        d[i + 1] = U.clamp(d[i + 1] + n, 0, 255);
        d[i + 2] = U.clamp(d[i + 2] + n, 0, 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  },

  get(kind, a, b) {
    const key = kind + '|' + a + '|' + b;
    if (!this.cache[key]) this.cache[key] = this[kind](a, b);
    return this.cache[key];
  },

  /* ---------- industrial concrete ---------- */
  concrete(base) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = this._shade(base, 0); x.fillRect(0, 0, S, S);
    for (let i = 0; i < 40; i++) {                       // blotchy staining
      x.globalAlpha = U.rand(.03, .1);
      x.fillStyle = this._shade(base, U.rand(-30, 22));
      x.beginPath();
      x.ellipse(Math.random() * S, Math.random() * S, U.rand(12, 60), U.rand(12, 50), Math.random() * 3, 0, 7);
      x.fill();
    }
    x.globalAlpha = 1;
    this._noise(x, 10, 2);
    this._noise(x, 14, 9);
    x.globalAlpha = .22;                                  // hairline cracks
    x.strokeStyle = this._shade(base, -36);
    for (let i = 0; i < 5; i++) {
      x.lineWidth = U.rand(.5, 1.1);
      x.beginPath();
      let px = Math.random() * S, py = Math.random() * S;
      x.moveTo(px, py);
      for (let k = 0; k < 6; k++) { px += U.rand(-34, 34); py += U.rand(-34, 34); x.lineTo(px, py); }
      x.stroke();
    }
    x.globalAlpha = 1;
    return this._finish(c);
  },

  /* ---------- riveted metal panels ---------- */
  panel(base, accent) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, this._shade(base, 14));
    g.addColorStop(1, this._shade(base, -12));
    x.fillStyle = g; x.fillRect(0, 0, S, S);
    this._noise(x, 14, 2);

    const cell = S / 2;
    x.strokeStyle = this._shade(base, -46); x.lineWidth = 3;
    for (let i = 0; i <= 2; i++) {
      x.beginPath(); x.moveTo(i * cell, 0); x.lineTo(i * cell, S); x.stroke();
      x.beginPath(); x.moveTo(0, i * cell); x.lineTo(S, i * cell); x.stroke();
    }
    x.strokeStyle = this._shade(base, 26); x.lineWidth = 1;
    for (let i = 0; i <= 2; i++) {
      x.beginPath(); x.moveTo(i * cell + 2, 0); x.lineTo(i * cell + 2, S); x.stroke();
      x.beginPath(); x.moveTo(0, i * cell + 2); x.lineTo(S, i * cell + 2); x.stroke();
    }
    for (let gy = 0; gy < 2; gy++) {                      // bolts
      for (let gx = 0; gx < 2; gx++) {
        for (const [ox, oy] of [[14, 14], [cell - 14, 14], [14, cell - 14], [cell - 14, cell - 14]]) {
          const px = gx * cell + ox, py = gy * cell + oy;
          x.fillStyle = this._shade(base, -34);
          x.beginPath(); x.arc(px, py, 3.4, 0, 7); x.fill();
          x.fillStyle = this._shade(base, 30);
          x.beginPath(); x.arc(px - .8, py - .8, 2.1, 0, 7); x.fill();
        }
      }
    }
    if (accent !== undefined) {                            // painted stripe
      x.globalAlpha = .75;
      x.fillStyle = '#' + accent.toString(16).padStart(6, '0');
      x.fillRect(0, S * .62, S, S * .07);
      x.globalAlpha = 1;
    }
    x.globalAlpha = .25; x.strokeStyle = this._shade(base, 40);
    for (let i = 0; i < 18; i++) {                         // scuffs
      x.lineWidth = U.rand(.5, 1.4);
      x.beginPath();
      const px = Math.random() * S, py = Math.random() * S;
      x.moveTo(px, py); x.lineTo(px + U.rand(-26, 26), py + U.rand(-6, 6));
      x.stroke();
    }
    x.globalAlpha = 1;
    return this._finish(c);
  },

  /* ---------- desert sand ---------- */
  sand(base) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = this._shade(base, 0); x.fillRect(0, 0, S, S);
    this._noise(x, 16, 2);
    this._noise(x, 22, 11);
    x.globalAlpha = .16;                                   // wind ripples
    for (let i = 0; i < 26; i++) {
      x.strokeStyle = this._shade(base, i % 2 ? 26 : -26);
      x.lineWidth = U.rand(1.5, 4);
      x.beginPath();
      const y0 = (i / 26) * S + U.rand(-4, 4);
      x.moveTo(0, y0);
      for (let px = 0; px <= S; px += 16) x.lineTo(px, y0 + Math.sin(px * .05 + i) * 5);
      x.stroke();
    }
    x.globalAlpha = 1;
    return this._finish(c);
  },

  /* ---------- weathered rock ---------- */
  rock(base) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = this._shade(base, 0); x.fillRect(0, 0, S, S);
    for (let i = 0; i < 34; i++) {                         // angular facets
      x.globalAlpha = U.rand(.06, .18);
      x.fillStyle = this._shade(base, U.rand(-38, 30));
      x.beginPath();
      const px = Math.random() * S, py = Math.random() * S, r = U.rand(16, 54);
      x.moveTo(px, py);
      for (let k = 0; k < 5; k++) {
        x.lineTo(px + Math.cos(k / 5 * 6.28) * r * U.rand(.6, 1.3),
                 py + Math.sin(k / 5 * 6.28) * r * U.rand(.6, 1.3));
      }
      x.closePath(); x.fill();
    }
    x.globalAlpha = 1;
    this._noise(x, 16, 2);
    this._noise(x, 18, 7);
    return this._finish(c);
  },

  /* ---------- cut stone blocks ---------- */
  stone(base) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = this._shade(base, -34); x.fillRect(0, 0, S, S);
    const rows = 4, h = S / rows;
    for (let r = 0; r < rows; r++) {
      const offset = (r % 2) * (S / 6);
      for (let bx = -1; bx < 3; bx++) {
        const w = S / 3, px = bx * w + offset, py = r * h;
        x.fillStyle = this._shade(base, U.rand(-14, 16));
        x.fillRect(px + 2, py + 2, w - 4, h - 4);
        x.strokeStyle = this._shade(base, 22); x.lineWidth = 1;
        x.strokeRect(px + 2.5, py + 2.5, w - 5, h - 5);
      }
    }
    this._noise(x, 12, 2);
    x.globalAlpha = .13;                                    // age streaks
    for (let i = 0; i < 16; i++) {
      x.fillStyle = this._shade(base, -40);
      x.fillRect(Math.random() * S, 0, U.rand(1, 5), S);
    }
    x.globalAlpha = 1;
    return this._finish(c);
  },

  /* ---------- sci-fi deck plating with lit seams ---------- */
  tile(base, glow) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = this._shade(base, 0); x.fillRect(0, 0, S, S);
    this._noise(x, 12, 2);
    const cell = S / 2;
    x.strokeStyle = this._shade(base, -40); x.lineWidth = 6;
    for (let i = 0; i <= 2; i++) {
      x.beginPath(); x.moveTo(i * cell, 0); x.lineTo(i * cell, S); x.stroke();
      x.beginPath(); x.moveTo(0, i * cell); x.lineTo(S, i * cell); x.stroke();
    }
    x.strokeStyle = '#' + (glow || 0x45d7ff).toString(16).padStart(6, '0');
    x.lineWidth = 1.4; x.globalAlpha = .8;
    for (let i = 0; i <= 2; i++) {
      x.beginPath(); x.moveTo(i * cell, 0); x.lineTo(i * cell, S); x.stroke();
      x.beginPath(); x.moveTo(0, i * cell); x.lineTo(S, i * cell); x.stroke();
    }
    x.globalAlpha = .3;
    for (let i = 0; i < 4; i++) {                           // corner notches
      const px = (i % 2) * cell + cell / 2, py = Math.floor(i / 2) * cell + cell / 2;
      x.strokeRect(px - 16, py - 16, 32, 32);
    }
    x.globalAlpha = 1;
    return this._finish(c);
  },

  /* ---------- soft round glow, for additive sprites ---------- */
  glow() {
    const c = this._sized(128, 128), x = c.getContext('2d');
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(.25, 'rgba(255,255,255,.55)');
    g.addColorStop(.6, 'rgba(255,255,255,.12)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    const t = this._finish(c, true);
    t.encoding = THREE.LinearEncoding || t.encoding;
    return t;
  },

  /* ---------- billowing smoke puff ---------- */
  puff() {
    const c = this._sized(128, 128), x = c.getContext('2d');
    for (let i = 0; i < 14; i++) {
      const px = 64 + U.rand(-22, 22), py = 64 + U.rand(-22, 22), r = U.rand(18, 40);
      const g = x.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, 'rgba(255,255,255,.28)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    }
    return this._finish(c, true);
  },

  /* ---------- drifting cloud deck (skyfort abyss) ---------- */
  clouds() {
    const S = 512, c = this._sized(S, S), x = c.getContext('2d');
    for (let i = 0; i < 140; i++) {
      const px = Math.random() * S, py = Math.random() * S, r = U.rand(24, 90);
      for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {     // tile seamlessly
        const g = x.createRadialGradient(px + ox, py + oy, 0, px + ox, py + oy, r);
        g.addColorStop(0, 'rgba(255,255,255,.22)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        x.fillStyle = g; x.fillRect(px + ox - r, py + oy - r, r * 2, r * 2);
      }
    }
    return this._finish(c);
  },

  /* ---------- factory facade with a scatter of lit windows ---------- */
  windows(base, lit) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = this._shade(base, 0); x.fillRect(0, 0, S, S);
    this._noise(x, 14, 3);
    const cols = 6, rows = 8, w = S / cols, h = S / rows;
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) {
        const on = Math.random() < .32;
        x.fillStyle = on ? this._hex(lit) : this._shade(base, -34);
        x.globalAlpha = on ? U.rand(.55, 1) : 1;
        x.fillRect(k * w + w * .2, r * h + h * .25, w * .6, h * .5);
      }
    }
    x.globalAlpha = 1;
    return this._finish(c);
  },

  /* ---------- hanging banner with an emblem (not tiled) ---------- */
  banner(color, trim) {
    const W = 128, H = 320, c = this._sized(W, H), x = c.getContext('2d');
    x.fillStyle = this._hex(color); x.fillRect(0, 0, W, H);
    this._noiseAny(x, W, H, 18);
    x.fillStyle = this._hex(trim);
    x.fillRect(0, 0, W, 14); x.fillRect(0, 0, 10, H); x.fillRect(W - 10, 0, 10, H);
    /* swallowtail */
    x.globalCompositeOperation = 'destination-out';
    x.beginPath(); x.moveTo(0, H); x.lineTo(W / 2, H - 46); x.lineTo(W, H); x.closePath(); x.fill();
    x.globalCompositeOperation = 'source-over';
    /* emblem: a crowned ring */
    x.strokeStyle = this._hex(trim); x.lineWidth = 9;
    x.beginPath(); x.arc(W / 2, 130, 34, 0, 7); x.stroke();
    x.fillStyle = this._hex(trim);
    x.beginPath();
    x.moveTo(W / 2 - 30, 84); x.lineTo(W / 2 - 18, 62); x.lineTo(W / 2, 80);
    x.lineTo(W / 2 + 18, 62); x.lineTo(W / 2 + 30, 84); x.closePath(); x.fill();
    x.fillRect(W / 2 - 5, 175, 10, 70);
    return this._finish(c, true);
  },

  /* ---------- glowing sign text ---------- */
  sign(text, color) {
    const W = 512, H = 128, c = this._sized(W, H), x = c.getContext('2d');
    x.fillStyle = '#0b0e15'; x.fillRect(0, 0, W, H);
    x.strokeStyle = this._hex(color); x.lineWidth = 4; x.globalAlpha = .7;
    x.strokeRect(8, 8, W - 16, H - 16);
    x.globalAlpha = 1;
    x.font = 'bold 64px Segoe UI, Arial, sans-serif';
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.shadowColor = this._hex(color); x.shadowBlur = 18;
    x.fillStyle = this._hex(color);
    x.fillText(text, W / 2, H / 2 + 3);
    return this._finish(c, true);
  },

  /* noise for non-square canvases */
  _noiseAny(ctx, W, H, amount) {
    const img = ctx.getImageData(0, 0, W, H), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - .5) * amount;
      d[i] = U.clamp(d[i] + n, 0, 255); d[i + 1] = U.clamp(d[i + 1] + n, 0, 255); d[i + 2] = U.clamp(d[i + 2] + n, 0, 255);
    }
    ctx.putImageData(img, 0, 0);
  },

  /* ---------- sky dome: vertical gradient, optional stars (equirectangular) ---------- */
  sky(top, mid, horizon, below, stars) {
    const W = 1024, H = 512, c = this._sized(W, H), x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, this._hex(top));
    g.addColorStop(.32, this._hex(mid));
    g.addColorStop(.5, this._hex(horizon));
    g.addColorStop(.56, this._hex(horizon));
    g.addColorStop(1, this._hex(below));
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    for (let i = 0; i < (stars || 0); i++) {
      const py = Math.pow(Math.random(), 1.6) * H * .46;          // denser overhead
      const a = U.rand(.25, 1) * (1 - py / (H * .5));
      x.fillStyle = `rgba(255,255,255,${a.toFixed(2)})`;
      const s = Math.random() < .06 ? 2 : 1;
      x.fillRect(Math.random() * W, py, s, s);
    }
    const t = this._finish(c, true);
    t.wrapS = THREE.RepeatWrapping;
    return t;
  },

  /* ---------- banded gas giant ---------- */
  planet(a, b) {
    const W = 256, H = 128, c = this._sized(W, H), x = c.getContext('2d');
    for (let y = 0; y < H; y++) {
      const t = .5 + .5 * Math.sin(y * .19 + Math.sin(y * .05) * 3);
      x.fillStyle = t > .5 ? this._hex(a) : this._hex(b);
      x.globalAlpha = .55 + .45 * Math.abs(t - .5) * 2;
      x.fillRect(0, y, W, 1);
    }
    x.globalAlpha = 1;
    this._noiseAny(x, W, H, 16);
    return this._finish(c, true);
  },

  /* ---------- hazard stripes ---------- */
  hazard(a, b) {
    const S = this.SIZE, c = this._canvas(), x = c.getContext('2d');
    x.fillStyle = '#' + a.toString(16).padStart(6, '0'); x.fillRect(0, 0, S, S);
    x.fillStyle = '#' + b.toString(16).padStart(6, '0');
    x.save(); x.rotate(-Math.PI / 4);
    for (let i = -S; i < S * 2; i += 44) x.fillRect(i, -S, 22, S * 3);
    x.restore();
    x.globalAlpha = .25; this._noise(x, 26, 2); x.globalAlpha = 1;
    return this._finish(c);
  },
};
