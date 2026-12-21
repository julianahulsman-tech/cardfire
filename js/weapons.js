/* ============================================================
   weapons.js — base weapon + the meshes for gun and fighters
   ============================================================ */

const WEAPON = {
  name: 'PULSE RIFLE',
  dmg: 16,          // per bullet before multipliers
  interval: 0.115,  // seconds between shots
  mag: 14,
  reload: 1.75,     // seconds
  spread: 0.013,    // radians, hip
  moveSpread: 0.022,
  range: 170,
  headMul: 1.9,
  recoil: 0.016,
};

/* ---- first person view model ---------------------------------- */
function buildViewModel() {
  const g = new THREE.Group();
  const dark = new THREE.MeshLambertMaterial({ color: 0x23293a });
  const mid = new THREE.MeshLambertMaterial({ color: 0x39425c });
  const glow = new THREE.MeshBasicMaterial({ color: 0x45d7ff });

  const body = new THREE.Mesh(new THREE.BoxGeometry(.13, .15, .72), dark);
  body.position.set(0, -.02, -.3); g.add(body);

  const rail = new THREE.Mesh(new THREE.BoxGeometry(.08, .05, .4), mid);
  rail.position.set(0, .08, -.42); g.add(rail);

  const barrel = new THREE.Mesh(new THREE.BoxGeometry(.06, .06, .5), mid);
  barrel.position.set(0, -.01, -.82); g.add(barrel);

  const cell = new THREE.Mesh(new THREE.BoxGeometry(.1, .055, .16), glow);
  cell.position.set(0, .06, -.14); g.add(cell);

  const mag = new THREE.Mesh(new THREE.BoxGeometry(.1, .26, .14), dark);
  mag.position.set(0, -.18, -.22); g.add(mag);

  const grip = new THREE.Mesh(new THREE.BoxGeometry(.1, .22, .12), dark);
  grip.position.set(0, -.16, .02); grip.rotation.x = .22; g.add(grip);

  const muzzle = new THREE.Mesh(new THREE.ConeGeometry(.17, .3, 7), glow);
  muzzle.rotation.x = -Math.PI / 2;
  muzzle.position.set(0, -.01, -1.12);
  muzzle.visible = false;
  g.add(muzzle);
  g.userData.muzzle = muzzle;
  g.userData.cell = cell;

  /* the guard plate, raised on right mouse */
  const guard = new THREE.Group();
  const pane = new THREE.Mesh(new THREE.BoxGeometry(.86, .74, .04),
    new THREE.MeshBasicMaterial({ color: 0x45d7ff, transparent: true, opacity: .26, depthWrite: false }));
  const frame = new THREE.Mesh(new THREE.BoxGeometry(.92, .8, .03),
    new THREE.MeshBasicMaterial({ color: 0x8fe9ff, transparent: true, opacity: .55, wireframe: true }));
  guard.add(pane, frame);
  guard.position.set(-.1, .04, -.62);
  guard.rotation.y = .12;
  guard.visible = false;
  g.add(guard);
  g.userData.guard = guard;

  g.position.set(.19, -.19, -.1);
  return g;
}

/* third-person guard plate, parented to the scene and placed each frame */
function buildGuardPlate(color) {
  const grp = new THREE.Group();
  const pane = new THREE.Mesh(new THREE.BoxGeometry(1.15, .95, .06),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .22, depthWrite: false }));
  const frame = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1, .05),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .6, wireframe: true }));
  grp.add(pane, frame);
  grp.visible = false;
  return grp;
}

/* ---- third person fighter avatar ------------------------------- */
function buildFighterMesh(color) {
  const g = new THREE.Group();
  const body = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1b2030 });
  const visor = new THREE.MeshBasicMaterial({ color: 0xffffff });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(.62, .78, .38), body);
  torso.position.y = 1.15; g.add(torso);

  const hips = new THREE.Mesh(new THREE.BoxGeometry(.5, .28, .34), dark);
  hips.position.y = .68; g.add(hips);

  const head = new THREE.Mesh(new THREE.BoxGeometry(.36, .36, .36), dark);
  head.position.y = 1.72; g.add(head);
  g.userData.head = head;

  const vz = new THREE.Mesh(new THREE.BoxGeometry(.3, .1, .04), visor);
  vz.position.set(0, 1.74, -.19); g.add(vz);

  const legL = new THREE.Mesh(new THREE.BoxGeometry(.2, .62, .22), dark);
  legL.position.set(-.15, .3, 0); g.add(legL);
  const legR = legL.clone(); legR.position.x = .15; g.add(legR);
  g.userData.legs = [legL, legR];

  const armL = new THREE.Mesh(new THREE.BoxGeometry(.16, .6, .18), body);
  armL.position.set(-.39, 1.15, 0); g.add(armL);
  const armR = new THREE.Mesh(new THREE.BoxGeometry(.16, .22, .55), body);
  armR.position.set(.36, 1.26, -.2); g.add(armR);
  g.userData.armR = armR;

  const gun = new THREE.Mesh(new THREE.BoxGeometry(.12, .14, .66), dark);
  gun.position.set(.36, 1.24, -.55); g.add(gun);
  g.userData.gun = gun;

  for (const c of g.children) { c.castShadow = true; }
  return g;
}

/* ---- floating health bar above a fighter ----------------------- */
function buildNamePlate(color) {
  const cvs = document.createElement('canvas');
  cvs.width = 256; cvs.height = 64;
  const tex = new THREE.CanvasTexture(cvs);
  tex.encoding = THREE.sRGBEncoding;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  spr.scale.set(2.4, .6, 1);
  spr.renderOrder = 999;
  return { sprite: spr, canvas: cvs, tex, color };
}

function drawNamePlate(np, name, hpFrac, shFrac, st) {
  const c = np.canvas.getContext('2d');
  c.clearRect(0, 0, 256, 64);
  c.font = 'bold 26px Segoe UI, sans-serif';
  c.textAlign = 'center';
  c.fillStyle = 'rgba(0,0,0,.65)';
  c.fillText(name, 128, 26);
  c.fillStyle = '#' + np.color.toString(16).padStart(6, '0');
  c.fillText(name, 128, 24);
  // bars
  c.fillStyle = 'rgba(0,0,0,.6)';   c.fillRect(38, 36, 180, 10);
  c.fillStyle = '#3ddc84';          c.fillRect(40, 38, 176 * U.clamp(hpFrac, 0, 1), 6);
  if (shFrac > 0) { c.fillStyle = '#45d7ff'; c.fillRect(40, 38, 176 * U.clamp(shFrac, 0, 1), 2.5); }
  if (st) {                                   // little dots for burn / poison / wet / frozen
    let x = 40;
    const dot = col => { c.fillStyle = col; c.beginPath(); c.arc(x, 55, 4, 0, 6.3); c.fill(); x += 12; };
    if (st.burn > 0) dot('#ff6a2a');
    if (st.pois > 0) dot('#7ddc3d');
    if (st.wet > 0) dot('#4aa8ff');
    if (st.stun > 0) dot('#8fdcff');
  }
  np.tex.needsUpdate = true;
}
