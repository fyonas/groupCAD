// Scan to CAD: point at a real object and say "put this", spin it so the camera sees every side, then point at the
// scene and say "there". Frames go to the local helper (helper/server.mjs), which runs Apple Object Capture on this
// Mac; the mesh replaces a placeholder at the spot you pointed to.
//
// The scanned meshes live in a three.js layer over the CSS scene; its camera follows the same --yaw / --pitch orbit.
// ?fakecam in the URL swaps the webcam for a rendered, slowly turning object (for testing without a camera).

import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';

const TARGET_FRAMES = 40;   // a full, slow turn
const MIN_FRAMES = 20;      // fewer than this rarely reconstructs
const MAX_FRAMES = 90;
const KEEP_EVERY_MS = 350;  // at most ~3 frames a second
const PERSPECTIVE = 950;    // .orbit-stage { perspective } in styles.css
const MODEL_SIZE = 160;     // scene px for the largest side of a placed scan (the bracket is ~143)

if (new URLSearchParams(location.search).has('fakecam')) installFakeCamera();

const viewport = document.querySelector('#cadCanvas');
const video = document.querySelector('#cameraMirror');
const cameraFrame = document.querySelector('.camera-frame');
const handCursor = document.querySelector('#handCursor');
const $ = id => document.getElementById(id);
const ui = {
  helper: $('helperStatus'), meter: $('scanMeter'), text: $('scanText'), heard: $('scanHeard'),
  listen: $('listenButton'), putThis: $('putThisButton'), there: $('thereButton'),
  turnX: $('turnXButton'), turnZ: $('turnZButton'), cancel: $('scanCancelButton'),
  title: $('stateTitle'), copy: $('stateCopy'), label: $('stateLabel'), command: $('commandText'),
  timeline: document.querySelector('.timeline'), tree: document.querySelector('.left-panel section')
};

// ---- the three.js layer --------------------------------------------------------------------------------------
const layer = document.createElement('canvas');
layer.id = 'scanLayer';
viewport.append(layer);
const renderer = new THREE.WebGLRenderer({ canvas: layer, alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 1, 6000);
camera.position.set(0, 0, PERSPECTIVE);
scene.add(camera, new THREE.HemisphereLight(0xffffff, 0x334455, 1.6));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
keyLight.position.set(300, 500, 400);
camera.add(keyLight);
// The CSS scene: x right, y down, z toward you, rotated by rotateX(pitch) rotateY(yaw). Here y is up, so pitch flips.
const world = new THREE.Group();
scene.add(world);

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = 2 * Math.atan(h / 2 / PERSPECTIVE) * 180 / Math.PI; // 1 unit = 1 CSS px on the picture plane
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
resize();

function followOrbit() {
  const style = getComputedStyle(viewport);
  const yaw = parseFloat(style.getPropertyValue('--yaw')) || 0;
  const pitch = parseFloat(style.getPropertyValue('--pitch')) || 0;
  world.rotation.set(-pitch * Math.PI / 180, yaw * Math.PI / 180, 0, 'XYZ');
  world.scale.setScalar(parseFloat(style.getPropertyValue('--zoom')) || 1); // the CSS scene's zoom (gestures.js)
  world.updateMatrixWorld(true);
}

/** A viewport point (0–1 fractions) → a point on the ground plane, in world-local coordinates. */
function groundPoint({ x, y }) {
  followOrbit();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera);
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(world.matrixWorld);
  const hit = ray.ray.intersectPlane(ground, new THREE.Vector3());
  if (!hit) return new THREE.Vector3();
  const local = world.worldToLocal(hit);
  return local.clampLength(0, 900);
}

const placed = [];
let lastPlaced = null;

function render(time) {
  followOrbit();
  for (const item of placed) {
    if (item.placeholder) item.placeholder.material.opacity = .45 + .35 * Math.sin(time / 260);
    if (item.label) {
      const p = item.holder.localToWorld(new THREE.Vector3(0, item.model ? item.height + 18 : 150, 0)).project(camera);
      item.label.style.left = (p.x + 1) * 50 + '%';
      item.label.style.top = (1 - p.y) * 50 + '%';
    }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(render);
}
requestAnimationFrame(render);

function addPlaceholder(point) {
  const holder = new THREE.Group();
  holder.position.copy(point);
  const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(110, 110, 110)),
    new THREE.LineBasicMaterial({ color: 0xff9d4d, transparent: true, opacity: .8 }));
  box.position.y = 55;
  const ring = new THREE.Mesh(new THREE.RingGeometry(70, 76, 48),
    new THREE.MeshBasicMaterial({ color: 0xff9d4d, transparent: true, opacity: .5, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  holder.add(box, ring);
  world.add(holder);
  const label = document.createElement('div');
  label.className = 'scan-label';
  viewport.append(label);
  const item = { holder, placeholder: box, ring, label, model: null, pivot: null, height: 0 };
  placed.push(item);
  return item;
}

function removeItem(item) {
  item.holder.removeFromParent();
  item.holder.traverse(node => { node.geometry?.dispose(); [node.material].flat().forEach(m => m?.dispose()); });
  item.label?.remove();
  placed.splice(placed.indexOf(item), 1);
  if (lastPlaced === item) lastPlaced = null;
}

async function loadModel(item, scanId, model) {
  const base = `/api/scans/${scanId}/files/`;
  const objPath = model.obj.split('/'), objFile = objPath.pop(), dir = base + objPath.join('/') + '/';
  const loader = new OBJLoader().setPath(dir);
  if (model.mtl) {
    try {
      const materials = await new MTLLoader().setPath(dir).setResourcePath(dir).loadAsync(model.mtl.split('/').pop());
      materials.preload();
      loader.setMaterials(materials);
    } catch (error) { console.warn('Scan materials unavailable, using a plain material', error); }
  }
  const object = await loader.loadAsync(objFile);
  object.traverse(node => {
    if (!node.isMesh) return;
    if (!model.mtl) node.material = new THREE.MeshStandardMaterial({ color: 0xb9c7d4, roughness: .7 });
    for (const m of [node.material].flat()) { m.side = THREE.DoubleSide; if (m.map) m.map.colorSpace = THREE.SRGBColorSpace; }
  });
  // Centre it, scale it to the scene, stand it on the ground.
  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  const scale = MODEL_SIZE / Math.max(size.x, size.y, size.z, 1e-6);
  object.scale.setScalar(scale);
  object.position.copy(centre).multiplyScalar(-scale);
  const pivot = new THREE.Group();
  pivot.add(object);
  item.holder.remove(item.placeholder, item.ring);
  item.placeholder.geometry.dispose(); item.ring.geometry.dispose();
  item.placeholder = item.ring = null;
  item.holder.add(pivot);
  item.model = object;
  item.pivot = pivot;
  standOnGround(item);
}

/** Object Capture can't know which way is up from webcam frames alone: let people turn it, and keep it grounded. */
function standOnGround(item) {
  item.pivot.position.set(0, 0, 0);
  const box = new THREE.Box3();
  item.pivot.updateMatrix();
  item.model.updateMatrix();
  const matrix = item.pivot.matrix.clone().multiply(item.model.matrix);
  item.model.traverse(node => {
    if (!node.isMesh) return;
    node.geometry.computeBoundingBox();
    const local = node.geometry.boundingBox.clone();
    // child meshes of an OBJ group sit at identity under it
    box.union(local.applyMatrix4(matrix.clone().multiply(node.matrix)));
  });
  item.pivot.position.y = -box.min.y;
  item.height = box.max.y - box.min.y;
}

function turn(axis) {
  if (!lastPlaced?.pivot) return note('Place a scan first, then turn it upright.');
  lastPlaced.pivot.rotation[axis] += Math.PI / 2;
  standOnGround(lastPlaced);
}

// ---- helper ---------------------------------------------------------------------------------------------------
let helperOnline = false;
async function checkHelper() {
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    helperOnline = response.ok && (await response.json()).ok;
  } catch { helperOnline = false; }
  ui.helper.textContent = helperOnline ? 'helper ready' : 'helper offline';
  ui.helper.classList.toggle('ready', helperOnline);
  ui.helper.title = helperOnline ? 'Object Capture runs on this Mac' : 'Run: node helper/server.mjs, then open http://localhost:5181';
}
checkHelper();
setInterval(checkHelper, 15000);

async function api(route, options = {}) {
  const response = await fetch('/api/' + route, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `helper said ${response.status}`);
  return body;
}

// ---- the flow -------------------------------------------------------------------------------------------------
/** null | { id, phase: 'starting'|'scanning'|'building'|'failed', kept, crop, timer, uploads, item, … } */
let scan = null;
const work = document.createElement('canvas');
const small = document.createElement('canvas');
small.width = small.height = 96;
const smallInk = small.getContext('2d', { willReadFrequently: true });
const cropBox = document.createElement('div');
cropBox.id = 'scanCrop';
cropBox.hidden = true;
cameraFrame.append(cropBox);

function say(title, copy, label) {
  ui.title.textContent = title;
  ui.copy.textContent = copy;
  ui.label.textContent = label;
  ui.command.textContent = `${label} — ${copy}`;
  ui.text.textContent = copy;
}
function note(text) { ui.text.textContent = text; ui.command.textContent = text; }
function meter(fraction, warm) {
  ui.meter.style.width = Math.round(Math.max(0, Math.min(1, fraction)) * 100) + '%';
  ui.meter.classList.toggle('warm', Boolean(warm));
}

function cursorPoint() {
  if (!handCursor.hidden && handCursor.style.left) {
    return { x: parseFloat(handCursor.style.left) / 100, y: parseFloat(handCursor.style.top) / 100, hand: true };
  }
  return null;
}

async function putThis() {
  if (!helperOnline) return note('The scan helper is offline. Run node helper/server.mjs and open http://localhost:5181.');
  if (!video.srcObject || video.readyState < 2) return note('Start the camera first (Start, top left of the scene).');
  if (scan?.phase === 'building') return note('Still reconstructing the last scan — one at a time.');
  if (scan) await cancel(true);
  const { videoWidth: vw, videoHeight: vh } = video;
  // The camera preview is mirrored, so a fingertip at cursor x sits at 1 − x in the raw frame.
  const aim = cursorPoint();
  const size = Math.round(Math.min(vw, vh) * .9);
  const cx = aim ? (1 - aim.x) * vw : vw / 2, cy = aim ? aim.y * vh : vh / 2;
  const crop = {
    size, x: Math.round(Math.max(0, Math.min(vw - size, cx - size / 2))), y: Math.round(Math.max(0, Math.min(vh - size, cy - size / 2)))
  };
  scan = { id: null, phase: 'starting', kept: 0, sent: 0, crop, uploads: Promise.resolve(), lastAt: 0, lastSmall: null, sharpest: 0 };
  const mine = scan;
  try {
    mine.id = (await api('scans', { method: 'POST' })).id;
  } catch (error) {
    if (scan === mine) scan = null;
    return note('Could not start a scan: ' + error.message);
  }
  if (scan !== mine) return api('scans/' + mine.id, { method: 'DELETE' }).catch(() => {});
  mine.phase = 'scanning';
  window.groupcadScanning = true;
  showCrop(crop);
  say('Scanning “this”', 'Turn the object slowly so the camera sees every side. Then point at the scene and say “there” (or click where it goes).', 'SCANNING');
  meter(0);
  mine.timer = setInterval(() => capture(mine), 120);
}

function showCrop(crop) {
  const fw = cameraFrame.clientWidth, fh = cameraFrame.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
  const s = Math.min(fw / vw, fh / vh), ox = (fw - vw * s) / 2, oy = (fh - vh * s) / 2;
  Object.assign(cropBox.style, {
    left: ox + (vw - crop.x - crop.size) * s + 'px', top: oy + crop.y * s + 'px',
    width: crop.size * s + 'px', height: crop.size * s + 'px'
  });
  cropBox.hidden = false;
}

function capture(mine) {
  if (scan !== mine || mine.phase !== 'scanning' || video.readyState < 2) return;
  const now = performance.now();
  if (now - mine.lastAt < KEEP_EVERY_MS || mine.kept >= MAX_FRAMES) return;
  const { x, y, size } = mine.crop;
  smallInk.drawImage(video, x, y, size, size, 0, 0, 96, 96);
  const { data } = smallInk.getImageData(0, 0, 96, 96);
  const gray = new Float32Array(96 * 96);
  for (let i = 0; i < gray.length; i++) gray[i] = .299 * data[i * 4] + .587 * data[i * 4 + 1] + .114 * data[i * 4 + 2];
  // Sharpness: variance of the Laplacian. Change: mean difference from the last frame kept.
  let sum = 0, sumSq = 0, n = 0, change = 0;
  for (let r = 1; r < 95; r++) for (let c = 1; c < 95; c++) {
    const i = r * 96 + c;
    const lap = gray[i - 96] + gray[i + 96] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
    sum += lap; sumSq += lap * lap; n++;
  }
  const sharpness = sumSq / n - (sum / n) ** 2;
  if (mine.lastSmall) {
    for (let i = 0; i < gray.length; i++) change += Math.abs(gray[i] - mine.lastSmall[i]);
    change /= gray.length;
  }
  mine.sharpest = Math.max(sharpness, mine.sharpest * .995);
  if (mine.lastSmall && change < 2) return;          // nothing moved: a duplicate view
  if (sharpness < mine.sharpest * .45) return;        // motion blur
  mine.lastAt = now;
  mine.lastSmall = gray;
  mine.kept++;
  work.width = work.height = size;
  work.getContext('2d').drawImage(video, x, y, size, size, 0, 0, size, size);
  // toBlob copies the canvas now, so the next frame can reuse it. Uploads stay in order (the session reads them in sequence).
  const blob = new Promise(resolve => work.toBlob(resolve, 'image/jpeg', .92));
  mine.uploads = mine.uploads.then(async () => {
    if (scan !== mine) return;
    const body = await blob;
    await api(`scans/${mine.id}/frames`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body });
    mine.sent++;
  }).catch(error => console.warn('frame upload failed', error));
  meter(mine.kept / TARGET_FRAMES);
  if (mine.kept === MIN_FRAMES) note(`Enough to build (${MIN_FRAMES} views). Keep turning for detail, or point and say “there”.`);
  if (mine.kept === TARGET_FRAMES) note('Full turn captured. Point at the scene and say “there”.');
}

async function there(point = cursorPoint() || lastPointer) {
  if (!scan) return note('Say “put this” (pointing at the object) first.');
  if (scan.phase !== 'scanning') return;
  if (scan.kept < MIN_FRAMES) return note(`Keep turning: ${MIN_FRAMES - scan.kept} more views needed.`);
  const mine = scan;
  clearInterval(mine.timer);
  mine.phase = 'building';
  window.groupcadScanning = false;
  cropBox.hidden = true;
  mine.item = addPlaceholder(groundPoint(point));
  lastPlaced = mine.item;
  mine.item.label.textContent = 'sending views…';
  mine.ghost = document.createElement('div');
  mine.ghost.className = 'timeline-item ghost';
  mine.ghost.textContent = 'Scan · reconstructing…';
  ui.timeline.append(mine.ghost);
  say('Building the scan', 'Object Capture is reconstructing it on this Mac. Keep modelling — the mesh replaces the placeholder when it’s ready.', 'RECONSTRUCTING');
  meter(0, true);
  const started = performance.now();
  try {
    await mine.uploads;
    if (scan !== mine) return;
    await api(`scans/${mine.id}/reconstruct`, { method: 'POST', body: JSON.stringify({ detail: 'reduced' }) });
    let status;
    do {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (scan !== mine) return;
      status = await api('scans/' + mine.id);
      const seconds = Math.round((performance.now() - started) / 1000);
      mine.item.label.textContent = `reconstructing ${Math.round(status.progress * 100)}% · ${seconds}s`;
      mine.ghost.textContent = `Scan · ${Math.round(status.progress * 100)}%`;
      meter(status.progress, true);
    } while (status.status === 'reconstructing');
    if (status.status !== 'ready') throw new Error(status.error || 'reconstruction failed');
    mine.item.label.textContent = 'loading mesh…';
    await loadModel(mine.item, mine.id, status.model);
    const name = `Scan ${mine.id.slice(0, 4)}`;
    mine.item.label.textContent = name;
    mine.ghost.className = 'timeline-item';
    mine.ghost.textContent = `Place component · ${name}`;
    const tree = document.createElement('div');
    tree.className = 'tree-item indent';
    tree.textContent = '▸ ' + name;
    ui.tree.insertBefore(tree, ui.tree.querySelector('.muted'));
    const { item, ghost } = mine;
    window.groupcadUndo?.push('scan placement', () => { if (placed.includes(item)) removeItem(item); ghost.remove(); tree.remove(); });
    say('Scan placed', `${name} is in the assembly. If it’s lying on its side, use Turn X / Turn Z.`, 'COMMITTED');
    meter(1);
    scan = null;
  } catch (error) {
    if (scan !== mine) return;
    mine.phase = 'failed';
    mine.item.label.textContent = 'scan failed';
    mine.item.label.classList.add('failed');
    mine.ghost.textContent = 'Scan · failed';
    say('Scan failed', `${error.message}. Try a plain background, more light, and a slower turn. Cancel clears it.`, 'FAILED');
  }
}

async function cancel(quiet) {
  const mine = scan;
  scan = null;
  window.groupcadScanning = false;
  cropBox.hidden = true;
  if (!mine) return;
  clearInterval(mine.timer);
  if (mine.item) removeItem(mine.item);
  mine.ghost?.remove();
  if (mine.id) await api('scans/' + mine.id, { method: 'DELETE' }).catch(() => {});
  meter(0);
  if (!quiet) say('Ready to model', 'Scan cancelled. Point at an object and say “put this” to try again.', 'IDLE');
}

// ---- pointing with the mouse: clicking the scene while scanning is "there" ------------------------------------
let lastPointer = { x: .5, y: .62 };
viewport.addEventListener('pointermove', event => {
  const rect = viewport.getBoundingClientRect();
  lastPointer = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
});
window.addEventListener('pointerdown', event => {
  if (scan?.phase !== 'scanning' || !viewport.contains(event.target) || event.target.closest('.camera-inset')) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  const rect = viewport.getBoundingClientRect();
  there({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
}, true);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && scan) cancel(); });

ui.putThis.addEventListener('click', putThis);
ui.there.addEventListener('click', () => there());
ui.cancel.addEventListener('click', () => scan ? cancel() : lastPlaced && removeItem(lastPlaced));
ui.turnX.addEventListener('click', () => turn('x'));
ui.turnZ.addEventListener('click', () => turn('z'));

// ---- voice: "put this" … "there" -------------------------------------------------------------------------------
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let listening = false, recognizer = null;
function setListening(on) {
  listening = on;
  ui.listen.textContent = on ? 'Voice on' : 'Voice off';
  ui.listen.setAttribute('aria-pressed', String(on));
  if (on) startRecognizer(); else recognizer?.stop();
}
function startRecognizer() {
  recognizer = new Recognition();
  recognizer.continuous = true;
  recognizer.interimResults = false;
  recognizer.lang = 'en-US';
  recognizer.onresult = event => {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      if (event.results[i].isFinal) heard(event.results[i][0].transcript);
    }
  };
  recognizer.onerror = event => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'network') {
      ui.heard.textContent = `voice unavailable here (${event.error}) — use the buttons`;
      setListening(false);
    }
  };
  recognizer.onend = () => { if (listening) setTimeout(() => listening && startRecognizer(), 250); };
  try { recognizer.start(); } catch {}
}
function heard(raw) {
  const text = raw.toLowerCase();
  ui.heard.textContent = `heard: “${raw.trim()}”`;
  // Other modes (the 2D sheet, sheet.js) get the first say: one that takes the words calls preventDefault.
  if (!window.dispatchEvent(new CustomEvent('groupcad-voice', { detail: { text }, cancelable: true }))) return;
  if (/\b(cancel|never ?mind|stop scanning)\b/.test(text)) return cancel();
  const put = text.match(/\b(put|place|scan|grab|take) (this|that|it)\b/);
  if (put) return putThis(); // "put this there" in one breath: there still waits for the turn
  if (/\b(there|here)\b/.test(text)) there();
}
if (Recognition) ui.listen.addEventListener('click', () => setListening(!listening));
else {
  ui.listen.disabled = true;
  ui.listen.title = 'Speech recognition needs Chrome';
  ui.heard.textContent = 'voice needs Chrome — use the buttons';
}

// ---- a rendered stand-in for the webcam (?fakecam) ----------------------------------------------------------------
function installFakeCamera() {
  const canvas = document.createElement('canvas');
  canvas.width = 1280; canvas.height = 960;
  const fake = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  fake.outputColorSpace = THREE.SRGBColorSpace;
  const stage = new THREE.Scene();
  stage.background = new THREE.Color(0xe8e5de);
  const eye = new THREE.PerspectiveCamera(32, 4 / 3, .1, 50);
  eye.position.set(0, 1.7, 4.4);
  eye.lookAt(0, .45, 0);
  stage.add(new THREE.HemisphereLight(0xffffff, 0x888070, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(2, 4, 3);
  stage.add(sun);
  // Busy, non-repeating textures give photogrammetry plenty to match, like a real printed or painted object.
  function speckle(seed, hue) {
    const c = document.createElement('canvas'); c.width = c.height = 1024;
    const g = c.getContext('2d');
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    g.fillStyle = `hsl(${hue} 45% 55%)`; g.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = `hsl(${(hue + rnd() * 160 - 80 + 360) % 360} ${40 + rnd() * 50}% ${15 + rnd() * 70}%)`;
      const r = 3 + rnd() * 22;
      if (rnd() < .5) { g.beginPath(); g.arc(rnd() * 1024, rnd() * 1024, r, 0, 7); g.fill(); }
      else g.fillRect(rnd() * 1024, rnd() * 1024, r * 1.6, r * .8);
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  const mat = (seed, hue) => new THREE.MeshStandardMaterial({ map: speckle(seed, hue), roughness: .85 });
  const thing = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(.45, .52, 1.0, 48), mat(7, 200));
  body.position.y = .5;
  const handle = new THREE.Mesh(new THREE.TorusGeometry(.28, .08, 16, 40), mat(11, 20));
  handle.position.set(.55, .55, 0);
  const lid = new THREE.Mesh(new THREE.SphereGeometry(.3, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), mat(23, 110));
  lid.position.y = 1.0;
  const block = new THREE.Mesh(new THREE.BoxGeometry(.32, .32, .32), mat(31, 300));
  block.position.set(-.48, .16, .25);
  thing.add(body, handle, lid, block);
  stage.add(thing);
  let last = performance.now();
  (function spin(now) {
    thing.rotation.y += Math.min(.1, (now - last) / 1000) * .38; // ~17 s a turn
    last = now;
    fake.render(stage, eye);
    requestAnimationFrame(spin);
  })(last);
  navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(30);
  console.info('groupCAD: fake camera on (?fakecam)');
}
