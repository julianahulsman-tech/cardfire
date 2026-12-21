/* ============================================================
   online.js — play with anyone, anywhere.
   Starts the normal server, then opens a free Cloudflare "quick
   tunnel" to it: a temporary public https:// address that works from
   any country. No account and no router settings. The address
   changes every time, and stops working when this is closed.
   ============================================================ */
'use strict';
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const game = require('./server.js');

const PORT = +(process.argv[2] || process.env.PORT || 8080);
const TOOLS = path.resolve(__dirname, '..', 'tools');

/* Cloudflare's own tunnel client, pinned to one release and checked by hash. */
const VERSION = '2026.12.2';
const BUILDS = {
  'win32-x64':    ['cloudflared-windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
  'linux-x64':    ['cloudflared-linux-amd64',       '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
  'darwin-x64':   ['cloudflared-darwin-amd64.tgz',  'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97'],
  'darwin-arm64': ['cloudflared-darwin-arm64.tgz',  '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3'],
};
const say = (...a) => console.log(' ', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getCloudflared() {
  const probe = spawnSync('cloudflared', ['--version'], { windowsHide: true });
  if (!probe.error && probe.status === 0) return 'cloudflared';        // already installed

  const bin = path.join(TOOLS, `cloudflared-${VERSION}` + (process.platform === 'win32' ? '.exe' : ''));
  if (fs.existsSync(bin)) return bin;

  const build = BUILDS[process.platform + '-' + process.arch];
  if (!build) throw new Error('No tunnel program for this computer. Install "cloudflared" yourself and try again.');
  const [asset, sha] = build;
  say('First run: downloading the tunnel program from Cloudflare (about 60 MB)...');
  const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${asset}`);
  if (!res.ok) throw new Error('Download failed (' + res.status + '). Check your internet and try again.');
  const data = Buffer.from(await res.arrayBuffer());
  if (crypto.createHash('sha256').update(data).digest('hex') !== sha) {
    throw new Error('The download did not match its expected fingerprint, so it was thrown away. Try again.');
  }
  fs.mkdirSync(TOOLS, { recursive: true });
  if (asset.endsWith('.tgz')) {
    const tgz = path.join(TOOLS, asset);
    fs.writeFileSync(tgz, data);
    const r = spawnSync('tar', ['-xzf', tgz, '-C', TOOLS]);
    fs.unlinkSync(tgz);
    if (r.status !== 0) throw new Error('Could not unpack the tunnel program.');
    fs.renameSync(path.join(TOOLS, 'cloudflared'), bin);
  } else {
    fs.writeFileSync(bin + '.part', data);
    fs.renameSync(bin + '.part', bin);
  }
  fs.chmodSync(bin, 0o755);
  return bin;
}

/* resolves with the public address once Cloudflare has accepted the connection */
function openTunnel(bin) {
  const child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', 'http://localhost:' + PORT],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = new Promise((resolve, reject) => {
    let out = '', url = '', done = false;
    const timer = setTimeout(() => fail('Cloudflare did not answer in time.'), 60000);
    const fail = why => {
      if (done) return;
      done = true; clearTimeout(timer);
      reject(new Error(why + '\n' + out.split('\n').filter(l => /ERR|error/i.test(l)).slice(-3).join('\n')));
    };
    const read = d => {
      if (done) return;
      out += d;
      const m = !url && out.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
      if (m) url = m[0];
      if (url && out.includes('Registered tunnel connection')) { done = true; clearTimeout(timer); resolve(url); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', e => fail(e.message));
    child.on('exit', () => fail('The tunnel program closed.'));
  });
  return { child, ready };
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch (e) {}
}

(async () => {
  console.log('');
  say('CARDFIRE ONLINE');
  try { await game.start(PORT); }
  catch (e) { game.explain(e, PORT); process.exit(1); }

  let tunnel;
  const stop = () => { if (tunnel) try { tunnel.child.kill(); } catch (e) {} };
  process.on('exit', stop);
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0));

  try {
    const bin = await getCloudflared();
    say('Opening a public address...');
    tunnel = openTunnel(bin);
    const url = await tunnel.ready;
    await sleep(5000);                 // a brand-new address takes a few seconds to exist everywhere
    game.setPublicUrl(url);
    tunnel.child.on('exit', () => {
      console.log('');
      say('The public address went down. Close this window and start it again for a new one.');
      game.setPublicUrl('');
    });
    console.log('');
    say('----------------------------------------------------------------');
    say('You are online. Friends anywhere in the world can open:');
    console.log('');
    say('    ' + url);
    console.log('');
    say('Easiest way: PLAY ONLINE > HOST A GAME > COPY INVITE LINK.');
    say('Keep this window open while you play. Closing it ends the game.');
    say('----------------------------------------------------------------');
    console.log('');
  } catch (e) {
    console.log('');
    say('Could not get a public address: ' + e.message);
    say('The game still works for people on your wifi.');
    console.log('');
  }
  if (!process.env.NO_BROWSER) openBrowser('http://localhost:' + PORT);
})();
