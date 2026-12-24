// 2D "put that there": a paper sketch with written dimensions becomes an exact sketch on the screen.
//
// Hold up the printed sheet (a QR code in each corner; GET /api/sheet-template.pdf), say "put this" (or press
// Read sheet), then point at the scene and say "there" (or click). The helper (helper/sheetread.swift) finds the
// codes, flattens the page to true millimetres and reads the handwriting with Apple Vision. Here:
//   1. the pen strokes become line segments and circles (ink → skeleton → traced paths → fitted primitives),
//   2. each written number goes to the nearest edge or circle,
//   3. a small solver makes every dimensioned edge exactly its number, keeps near-horizontal / vertical edges
//      straight, and scales the undimensioned ones in proportion; dimensions that can't all hold are flagged,
//   4. "there" puts the result into the Sketch plane as ordinary sketch lines, so closed loops can be extruded.
//
// ?fakesheet in the URL swaps the webcam for a rendered photo of a sketched sheet (for testing without paper).

import * as THREE from 'three';

const HEADER_MM = 27;        // the printed instructions band, between the top codes
const CODE_ZONE_MM = 32;     // each corner code and its margin
// Hand drawing is forgiving: a stroke counts as straight unless it clearly bends, and near-square is square.
const JOIN_MM = 2.5;         // endpoints closer than this are one corner (further apart: GAP_MM joins them as an edge)
const TEE_MM = 5;            // an end this close to another edge's middle meets it there
const SIMPLIFY_MM = 2.5;     // how far a wobbly stroke may stray from its straight line (bigger bows: STRAIGHT_DEG)
const GAP_MM = 10;           // two loose ends this close are joined (a pen lift, a corner not quite closed)
const STRAIGHT_DEG = 15;     // two edges meeting this close to straight are one edge
const AXIS_DEG = 15;         // this close to horizontal / vertical snaps level / plumb
const SQUARE_DEG = 15;       // a corner this close to 90° becomes exactly 90°
const CHAMFER_MM = 8;        // a short edge cutting a corner (a rounded or overshot corner) collapses into it
const MATCH_MM = 20;         // a number further than this from every edge is left unmatched
const HARD = 100, SOFT = 1;  // solver weights: written dimensions and straightness vs. drawn proportions

if (new URLSearchParams(location.search).has('fakesheet')) installFakeSheet();

const viewport = document.querySelector('#cadCanvas');
const video = document.querySelector('#cameraMirror');
const sketch = document.querySelector('#gestureSketch');
const modelFrame = document.querySelector('.model-frame');
const handCursor = document.querySelector('#handCursor');
const $ = id => document.getElementById(id);
const ui = {
  status: $('sheetStatus'), preview: $('sheetPreview'), text: $('sheetText'), dims: $('sheetDims'),
  read: $('sheetReadButton'), there: $('sheetThereButton'), cancel: $('sheetCancelButton'),
  title: $('stateTitle'), copy: $('stateCopy'), label: $('stateLabel'), command: $('commandText'),
  timeline: document.querySelector('.timeline')
};

let pending = null;   // a read sheet waiting for "there": { result, geometry, solved, image }
let busy = false;
let sheetSeenAt = -Infinity;

function say(title, copy, label) {
  ui.title.textContent = title;
  ui.copy.textContent = copy;
  ui.label.textContent = label;
  ui.command.textContent = `${label} — ${copy}`;
  ui.text.textContent = copy;
}
function note(text) { ui.text.textContent = text; ui.command.textContent = text; }

// ---- is a sheet in view? (Chrome's BarcodeDetector; only for the status and routing "put this") -------------------
const detector = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
async function watchForSheet() {
  if (detector && video.srcObject && video.readyState >= 2 && !busy) {
    try {
      const codes = (await detector.detect(video)).filter(code => /^GC-(TL|TR|BR|BL)$/.test(code.rawValue));
      const corners = new Set(codes.map(code => code.rawValue)).size;
      if (corners >= 2) sheetSeenAt = performance.now();
      ui.status.textContent = corners ? `sheet ${corners}/4` : 'no sheet';
      ui.status.classList.toggle('ready', corners >= 3);
    } catch {}
  } else if (!video.srcObject) {
    ui.status.textContent = 'camera off';
    ui.status.classList.remove('ready');
  }
  setTimeout(watchForSheet, 500);
}
watchForSheet();

// ---- read ----------------------------------------------------------------------------------------------------------
async function readSheet() {
  if (busy) return;
  if (!video.srcObject || video.readyState < 2) return note('Start the camera first (Start, top left of the scene).');
  busy = true;
  const started = performance.now();
  say('Reading the sheet', 'Finding the corner codes and reading the dimensions…', 'READING');
  try {
    const frame = document.createElement('canvas');
    frame.width = video.videoWidth; frame.height = video.videoHeight;
    frame.getContext('2d').drawImage(video, 0, 0);
    const photo = await new Promise(resolve => frame.toBlob(resolve, 'image/jpeg', .95));
    const response = await fetch('/api/sheets', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: photo });
    const result = await response.json().catch(() => ({ ok: false, error: `helper said ${response.status}` }));
    if (!result.ok) {
      const hint = result.found ? ` (saw ${result.found.length ? result.found.join(', ') : 'none'})` : '';
      throw new Error((result.error || 'could not read the sheet') + hint);
    }
    const image = new Image();
    image.src = `/api/sheets/${result.id}/rectified.png`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const ink = canvas.getContext('2d', { willReadFrequently: true });
    ink.drawImage(image, 0, 0);
    const pixels = ink.getImageData(0, 0, canvas.width, canvas.height);

    const helperDone = performance.now();
    const numbers = parseNumbers(result.texts);
    const geometry = extractGeometry(pixels, result.px_per_mm, result.sheet_mm, result.texts);
    if (!geometry.segments.length && !geometry.circles.length) throw new Error('no lines found on the sheet');
    const matched = matchNumbers(geometry, numbers);
    const solved = solveGeometry(geometry, matched);
    pending = { result, geometry, numbers, matched, solved, image };
    window.groupcadSheet = pending; // for debugging in the console: the last sheet read
    pending.timing = `read in ${((performance.now() - started) / 1000).toFixed(1)} s (helper ${((helperDone - started) / 1000).toFixed(1)} s)`;
    drawPreview(pending);
    listDimensions(pending);
    const inferred = result.codes.inferred.length ? ' (one corner code was hidden; its place was estimated)' : '';
    say('Sketch read', `${geometry.segments.length} edges, ${geometry.circles.length} circles, ${matched.applied} dimensions${inferred}. Point at the scene and say “there” (or click).`, 'SKETCH READY');
  } catch (error) {
    pending = null;
    say('Sheet not read', error.message + '. Hold the whole sheet flat in view, in good light, and try again.', 'FAILED');
  } finally {
    busy = false;
  }
}

// ---- numbers -------------------------------------------------------------------------------------------------------
/** Each OCR result that reads as one dimension: 40, 40mm, 4cm, Ø16, R8 (Vision often reads Ø as 0, O, Ф or @). */
function parseNumbers(texts) {
  const numbers = [];
  for (const item of texts) {
    const [x, y, w, h] = item.box;
    const cx = x + w / 2, cy = y + h / 2;
    if (cy < HEADER_MM || inCodeZone(cx, cy)) continue;
    for (const raw of [item.text, ...(item.alternatives || [])]) {
      const s = raw.replace(/\s+/g, '').replace(/,/g, '.');
      const m = s.match(/^(Ø|ø|⌀|φ|Φ|Ф|ф|@|O|o|R|r)?(\d{1,4}(?:\.\d+)?)(mm|cm)?$/);
      if (!m) continue;
      let value = parseFloat(m[2]) * (m[3] === 'cm' ? 10 : 1);
      let kind = 'length';
      if (/^[RrR]$/.test(m[1] || '')) kind = 'radius';
      else if (m[1]) kind = 'diameter';
      else if (/^0\d/.test(m[2])) kind = 'diameter';   // "Ø16" read as "016"
      if (!(value > 0)) continue;
      numbers.push({ value, kind, text: raw, box: item.box, cx, cy });
      break;
    }
  }
  return numbers;
}

function inCodeZone(x, y, sheet = [215.9, 279.4]) {
  const nearX = x < CODE_ZONE_MM || x > sheet[0] - CODE_ZONE_MM, nearY = y < CODE_ZONE_MM || y > sheet[1] - CODE_ZONE_MM;
  return nearX && nearY;
}

// ---- strokes → segments and circles ---------------------------------------------------------------------------------
function extractGeometry({ data, width: w, height: h }, px, sheet, texts) {
  // Ink: clearly darker than the paper around it (8 mm box mean), so shadows and uneven light don't count.
  const lum = new Float32Array(w * h);
  for (let i = 0; i < lum.length; i++) lum[i] = .299 * data[i * 4] + .587 * data[i * 4 + 1] + .114 * data[i * 4 + 2];
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += lum[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.round(4 * px);
  const mask = new Uint8Array(w * h);
  const border = Math.round(3 * px);
  // Text the OCR found is writing, not geometry: blank it out (long thin boxes are probably lines misread as text).
  // Lone punctuation ("(", ")", "|") is usually part of a curve or line, so it stays.
  const blank = texts.filter(t => /[0-9A-Za-zØøФф⌀]/.test(t.text)).map(t => t.box);
  for (let y = border; y < h - border; y++) {
    const my = y / px;
    if (my < HEADER_MM) continue;
    for (let x = border; x < w - border; x++) {
      const mx = x / px;
      if (inCodeZone(mx, my, sheet)) continue;
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      const mean = (integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      if (lum[y * w + x] < mean - Math.max(28, mean * .2)) mask[y * w + x] = 1;
    }
  }
  for (const [bx, by, bw, bh] of blank) {
    if (bh > 15 || bw / Math.max(bh, .1) > 14) continue;
    const pad = 1.2;
    for (let y = Math.max(0, Math.floor((by - pad) * px)); y < Math.min(h, Math.ceil((by + bh + pad) * px)); y++)
      for (let x = Math.max(0, Math.floor((bx - pad) * px)); x < Math.min(w, Math.ceil((bx + bw + pad) * px)); x++) mask[y * w + x] = 0;
  }
  dropSpecks(mask, w, h, 4 * px);
  const thick = dilate(mask, w, h);
  thin(thick, w, h);
  const paths = trace(thick, w, h).map(path =>
    Object.assign(path.map(i => ({ x: (i % w + .5) / px, y: (Math.floor(i / w) + .5) / px })), { closed: path.closed }));

  // Paths that meet end to end are one stroke. The skeleton can split a circle into arcs at stray junction pixels,
  // so a stroke that is round all the way is a circle, however many pieces it came in.
  const circles = [], pieces = [];
  const group = paths.map((_, i) => i);
  const root = i => group[i] === i ? i : (group[i] = root(group[i]));
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
    const a = paths[i], b = paths[j];
    if ([a[0], a[a.length - 1]].some(p => [b[0], b[b.length - 1]].some(q => dist(p, q) < 1.5))) group[root(i)] = root(j);
  }
  const strokes = new Map();
  paths.forEach((path, i) => { const r = root(i); if (!strokes.has(r)) strokes.set(r, []); strokes.get(r).push(path); });
  const used = new Set();
  for (const stroke of strokes.values()) {
    if (stroke.length < 2 || stroke.reduce((sum, path) => sum + pathLength(path), 0) < 15) continue;
    const circle = fitCircle(stroke.flat());
    if (circle) { circles.push(circle); stroke.forEach(path => used.add(path)); }
  }

  // Each remaining stroke: a circle if it closes on itself round, otherwise a simplified polyline.
  for (const path of stitch(paths.filter(path => !used.has(path)))) {
    const length = pathLength(path);
    if (length < 3) continue;
    const closed = path.closed || (length > 15 && dist(path[0], path[path.length - 1]) < 3);
    const circle = closed && fitCircle(path);
    if (circle) { circles.push(circle); continue; }
    // A fixed tolerance per corner: a whole outline traced in one go must keep its corners where they are.
    const simple = path.closed ? simplifyClosed(path, SIMPLIFY_MM) : simplify(path, SIMPLIFY_MM);
    for (let i = 1; i < simple.length; i++) pieces.push([simple[i - 1], simple[i]]);
  }
  return { ...buildGraph(pieces.map(piece => piece.map(p => ({ ...p })))), circles, sheet, pieces }; // pieces: raw, for debugging
}

/**
 * Hand wobble makes the skeleton branch every few millimetres, cutting one stroke into many short paths whose ends
 * touch. Where exactly two ends meet, the paths are one stroke: join them, so corners are found on whole strokes.
 */
function stitch(paths) {
  const NEAR = 1.5;
  const list = paths.filter(path => path.length > 1).map(path => Object.assign(path.slice(), { closed: path.closed }));
  for (let changed = true; changed;) {
    changed = false;
    const ends = [];
    list.forEach((path, i) => { if (!path.closed) ends.push({ i, first: true, p: path[0] }, { i, first: false, p: path[path.length - 1] }); });
    for (let a = 0; a < ends.length && !changed; a++) {
      const near = ends.filter((e, b) => b !== a && dist(e.p, ends[a].p) < NEAR);
      if (near.length !== 1) continue; // a loose end, or a real junction of three or more
      const A = ends[a], B = near[0];
      if (A.i === B.i) { list[A.i].closed = true; changed = true; break; } // the stroke closes on itself
      const first = A.first ? list[A.i].slice().reverse() : list[A.i];  // ends where they meet
      const second = B.first ? list[B.i] : list[B.i].slice().reverse(); // starts where they meet
      const joined = Object.assign(first.concat(second), { closed: false });
      list.splice(Math.max(A.i, B.i), 1);
      list.splice(Math.min(A.i, B.i), 1, joined);
      changed = true;
    }
  }
  return list;
}

function dropSpecks(mask, w, h, minDiagonal) {
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    const members = [];
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w;
      members.push(i);
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, j = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && mask[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (Math.hypot(maxX - minX, maxY - minY) < minDiagonal) for (const i of members) mask[i] = 0;
  }
}

function dilate(mask, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (mask[i] || mask[i - 1] || mask[i + 1] || mask[i - w] || mask[i + w]) out[i] = 1;
  }
  return out;
}

/** Zhang–Suen thinning, in place: strokes become one pixel wide. */
function thin(img, w, h) {
  const remove = [];
  let ink = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (img[y * w + x]) ink.push(y * w + x);
  for (let changed = true; changed;) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      remove.length = 0;
      for (const i of ink) {
        if (!img[i]) continue;
        const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
        const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
        const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (b < 2 || b > 6) continue;
        const a = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
        if (a !== 1) continue;
        if (step === 0 ? (p2 && p4 && p6) || (p4 && p6 && p8) : (p2 && p4 && p8) || (p2 && p6 && p8)) continue;
        remove.push(i);
      }
      for (const i of remove) img[i] = 0;
      if (remove.length) changed = true;
    }
    ink = ink.filter(i => img[i]);
  }
}

/** Skeleton → pixel paths between ends and junctions, plus closed loops (circles drawn in one go). */
function trace(sk, w, h) {
  const around = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  const degree = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (sk[i]) for (const d of around) degree[i] += sk[i + d];
  }
  const isNode = i => degree[i] !== 2;
  const visited = new Uint8Array(w * h);
  const paths = [];
  const walk = (start, first) => {
    const path = [start];
    let prev = start, cur = first;
    for (;;) {
      path.push(cur);
      if (isNode(cur)) break;
      visited[cur] = 1;
      // A non-junction pixel has exactly two neighbours: where it came from, and the way on.
      let next = -1;
      for (const d of around) if (sk[cur + d] && cur + d !== prev) { next = cur + d; break; }
      if (next < 0) break;
      if (next === start) { path.push(start); break; } // came back round: a loop
      if (visited[next] && !isNode(next)) break;
      prev = cur; cur = next;
    }
    return path;
  };
  for (let i = 0; i < sk.length; i++) {
    if (!sk[i] || !isNode(i)) continue;
    for (const d of around) {
      const q = i + d;
      if (!sk[q]) continue;
      if (isNode(q)) { if (i < q) paths.push([i, q]); continue; }
      if (!visited[q]) paths.push(walk(i, q));
    }
  }
  for (let i = 0; i < sk.length; i++) {
    if (!sk[i] || visited[i] || isNode(i)) continue;
    visited[i] = 1;
    const first = around.map(d => i + d).find(q => sk[q]);
    const path = walk(i, first);
    path.closed = true;
    paths.push(path);
  }
  return paths.map(path => Object.assign(path.slice(), { closed: path.closed }));
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const pathLength = path => path.reduce((sum, p, i) => i ? sum + dist(path[i - 1], p) : 0, 0);

function simplify(points, tolerance) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = -1, index = -1;
    for (let i = a + 1; i < b; i++) {
      const d = pointSegment(points[i], points[a], points[b]).d;
      if (d > worst) { worst = d; index = i; }
    }
    if (worst > tolerance) { keep[index] = 1; stack.push([a, index], [index, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyClosed(points, tolerance) {
  let far = 0;
  points.forEach((p, i) => { if (dist(p, points[0]) > dist(points[far], points[0])) far = i; });
  const a = simplify(points.slice(0, far + 1), tolerance), b = simplify(points.slice(far).concat([points[0]]), tolerance);
  return a.concat(b.slice(1));
}

function pointSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  const c = Math.max(0, Math.min(1, t));
  return { t, d: Math.hypot(p.x - (a.x + c * dx), p.y - (a.y + c * dy)), x: a.x + c * dx, y: a.y + c * dy };
}

/** Least-squares circle (Kåsa). Round enough, and going all the way round, or it isn't a circle. */
function fitCircle(points) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  for (const { x, y } of points) {
    const z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;
  }
  const n = points.length;
  const solution = solveLinear([[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], [-sxz, -syz, -sz]);
  if (!solution) return null;
  const [D, E, F] = solution;
  const cx = -D / 2, cy = -E / 2, r = Math.sqrt(cx * cx + cy * cy - F);
  if (!(r > 2)) return null;
  const rms = Math.sqrt(points.reduce((sum, p) => sum + (Math.hypot(p.x - cx, p.y - cy) - r) ** 2, 0) / n);
  if (rms > .07 * r) return null;
  if (points.some(p => Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) > .18 * r)) return null; // a square isn't round
  const angles = points.map(p => Math.atan2(p.y - cy, p.x - cx)).sort((a, b) => a - b);
  let gap = angles[0] + 2 * Math.PI - angles[angles.length - 1];
  for (let i = 1; i < angles.length; i++) gap = Math.max(gap, angles[i] - angles[i - 1]);
  if (gap > Math.PI / 3) return null;
  return { x: cx, y: cy, r };
}

/** Pieces → a graph: corners joined, T-junctions split, straight runs merged, stubs dropped, axes snapped. */
function buildGraph(pieces) {
  // Join endpoints within JOIN_MM (union–find), each corner at their average.
  const ends = pieces.flat();
  const parent = ends.map((_, i) => i);
  const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    if (dist(ends[i], ends[j]) < JOIN_MM) parent[find(i)] = find(j);
  }
  const index = new Map(), vertices = [];
  ends.forEach((p, i) => {
    const root = find(i);
    if (!index.has(root)) { index.set(root, vertices.length); vertices.push({ x: 0, y: 0, n: 0 }); }
    const v = vertices[index.get(root)];
    v.x += p.x; v.y += p.y; v.n++;
  });
  for (const v of vertices) { v.x /= v.n; v.y /= v.n; }
  let segments = pieces.map((_, k) => ({ a: index.get(find(2 * k)), b: index.get(find(2 * k + 1)) }));

  const tidy = () => {
    const seen = new Set();
    segments = segments.filter(({ a, b }) => {
      const key = Math.min(a, b) + ':' + Math.max(a, b);
      if (a === b || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const degreeOf = () => {
    const degree = new Map();
    for (const { a, b } of segments) { degree.set(a, (degree.get(a) || 0) + 1); degree.set(b, (degree.get(b) || 0) + 1); }
    return degree;
  };
  tidy();
  // Loose ends close to each other are one stroke with a gap: join them, nearest pairs first.
  {
    const degree = degreeOf();
    const loose = [...degree].filter(([, d]) => d === 1).map(([v]) => v);
    const pairs = [];
    for (let i = 0; i < loose.length; i++) for (let j = i + 1; j < loose.length; j++) {
      const d = dist(vertices[loose[i]], vertices[loose[j]]);
      const linked = segments.some(s => (s.a === loose[i] && s.b === loose[j]) || (s.a === loose[j] && s.b === loose[i]));
      if (d < GAP_MM && !linked) pairs.push([d, loose[i], loose[j]]);
    }
    const joined = new Set();
    for (const [, a, b] of pairs.sort((x, y) => x[0] - y[0])) {
      if (joined.has(a) || joined.has(b)) continue;
      joined.add(a); joined.add(b);
      segments.push({ a, b });
    }
  }
  // An end that stops on another edge's middle is a T: split that edge there.
  for (const [v, d] of degreeOf()) {
    if (d !== 1) continue;
    for (const s of segments) {
      if (s.a === v || s.b === v) continue;
      const hit = pointSegment(vertices[v], vertices[s.a], vertices[s.b]);
      if (hit.d < TEE_MM && hit.t > .06 && hit.t < .94) {
        vertices[v].x = hit.x; vertices[v].y = hit.y;
        segments.push({ a: v, b: s.b });
        s.b = v;
        break;
      }
    }
  }
  tidy();
  // Merge two edges that meet in a straight line at a corner nothing else touches; drop short loose stubs.
  for (let changed = true; changed;) {
    changed = false;
    const degree = degreeOf();
    for (const [v, d] of degree) {
      const touching = segments.filter(s => s.a === v || s.b === v);
      if (d === 1 && touching.length === 1) {
        const s = touching[0];
        if (dist(vertices[s.a], vertices[s.b]) < TEE_MM) { segments.splice(segments.indexOf(s), 1); changed = true; break; }
      }
      if (d !== 2) continue;
      const [s1, s2] = touching;
      const p = s1.a === v ? s1.b : s1.a, q = s2.a === v ? s2.b : s2.a;
      if (p === q) continue;
      const a1 = Math.atan2(vertices[v].y - vertices[p].y, vertices[v].x - vertices[p].x);
      const a2 = Math.atan2(vertices[q].y - vertices[v].y, vertices[q].x - vertices[v].x);
      let turn = Math.abs(a1 - a2) % (2 * Math.PI);
      if (turn > Math.PI) turn = 2 * Math.PI - turn;
      if (turn < STRAIGHT_DEG * Math.PI / 180) {
        segments.splice(segments.indexOf(s1), 1);
        s2.a = p; s2.b = q;
        changed = true;
        break;
      }
    }
    tidy();
  }
  // A short edge between two half-turns (a corner drawn rounded, or cut across) is really one sharp corner:
  // replace it by the point where its neighbours' lines meet. A real small step turns ~90° at both ends, and stays.
  const direction = (from, to) => Math.atan2(vertices[to].y - vertices[from].y, vertices[to].x - vertices[from].x);
  const turnAt = (a, b, c) => { let t = Math.abs(direction(a, b) - direction(b, c)) % (2 * Math.PI); return t > Math.PI ? 2 * Math.PI - t : t; };
  for (let changed = true; changed;) {
    changed = false;
    const degree = degreeOf();
    for (const s of segments) {
      if (dist(vertices[s.a], vertices[s.b]) >= CHAMFER_MM || degree.get(s.a) !== 2 || degree.get(s.b) !== 2) continue;
      const before = segments.find(o => o !== s && (o.a === s.a || o.b === s.a));
      const after = segments.find(o => o !== s && (o.a === s.b || o.b === s.b));
      if (!before || !after || before === after) continue;
      const p = before.a === s.a ? before.b : before.a, q = after.a === s.b ? after.b : after.a;
      if (turnAt(p, s.a, s.b) > Math.PI / 3 || turnAt(s.a, s.b, q) > Math.PI / 3) continue;
      const corner = intersect(vertices[p], vertices[s.a], vertices[s.b], vertices[q]);
      const middle = { x: (vertices[s.a].x + vertices[s.b].x) / 2, y: (vertices[s.a].y + vertices[s.b].y) / 2 };
      const at = corner && dist(corner, middle) < 2 * CHAMFER_MM ? corner : middle;
      vertices[s.a].x = at.x; vertices[s.a].y = at.y;
      if (after.a === s.b) after.a = s.a; else after.b = s.a;
      segments.splice(segments.indexOf(s), 1);
      changed = true;
      break;
    }
  }
  tidy();
  // Renumber the vertices still in use, and describe each edge as drawn.
  const used = [...new Set(segments.flatMap(s => [s.a, s.b]))];
  const renumber = new Map(used.map((v, i) => [v, i]));
  const kept = used.map(v => ({ x: vertices[v].x, y: vertices[v].y }));
  const edges = segments.map(({ a, b }) => {
    const A = kept[renumber.get(a)], B = kept[renumber.get(b)];
    const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy);
    const angle = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI) % 180;
    const axis = Math.min(angle, 180 - angle) < AXIS_DEG ? 'h' : Math.abs(angle - 90) < AXIS_DEG ? 'v' : null;
    return { a: renumber.get(a), b: renumber.get(b), len, ux: dx / len, uy: dy / len, axis, dim: null };
  });
  // Corners that are nearly square become square (axis-snapped pairs are square already).
  const square = [];
  for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
    const e = edges[i], f = edges[j];
    if (e.axis && f.axis) continue;
    if (e.a !== f.a && e.a !== f.b && e.b !== f.a && e.b !== f.b) continue;
    const angle = Math.acos(Math.min(1, Math.abs(e.ux * f.ux + e.uy * f.uy))) * 180 / Math.PI;
    if (angle > 90 - SQUARE_DEG) square.push([i, j]);
  }
  return { vertices: kept, segments: edges, square };
}

/** Where line ab meets line cd (both extended), or null if they're parallel. */
function intersect(a, b, c, d) {
  const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: d.x - c.x, y: d.y - c.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
  return { x: a.x + t * r.x, y: a.y + t * r.y };
}

// ---- numbers → edges ------------------------------------------------------------------------------------------------
function matchNumbers(geometry, numbers) {
  const { vertices, segments, circles } = geometry;
  const pairs = [];
  numbers.forEach((n, k) => {
    const at = { x: n.cx, y: n.cy };
    if (n.kind !== 'radius' && n.kind !== 'diameter') segments.forEach((s, i) => {
      const hit = pointSegment(at, vertices[s.a], vertices[s.b]);
      if (hit.t > -.1 && hit.t < 1.1 && hit.d < MATCH_MM) pairs.push({ k, target: 'segment', i, cost: hit.d });
    });
    circles.forEach((c, i) => {
      const d = Math.max(0, Math.hypot(at.x - c.x, at.y - c.y) - c.r);
      // A plain number beside a circle is its diameter; Ø / R say so outright and win ties.
      if (d < MATCH_MM) pairs.push({ k, target: 'circle', i, cost: d - (n.kind === 'length' ? 0 : 3) });
    });
  });
  pairs.sort((a, b) => a.cost - b.cost);
  const usedNumber = new Set(), usedTarget = new Set();
  let applied = 0;
  for (const p of pairs) {
    const key = p.target + p.i;
    if (usedNumber.has(p.k) || usedTarget.has(key)) continue;
    usedNumber.add(p.k); usedTarget.add(key);
    const n = numbers[p.k];
    n.match = p;
    if (p.target === 'segment') segments[p.i].dim = n.value;
    else circles[p.i].dim = n.kind === 'radius' ? 2 * n.value : n.value;
    applied++;
  }
  return { applied, unmatched: numbers.filter(n => !n.match) };
}

// ---- the solver -----------------------------------------------------------------------------------------------------
/**
 * Moves the corners so every dimensioned edge is exactly its number and snapped edges stay level / plumb, while the
 * other edges keep their drawn direction and length × the drawing's own scale (the median of written ÷ drawn).
 * Damped Gauss–Newton (Levenberg–Marquardt) over the corners' x, y.
 */
function solveGeometry({ vertices, segments, circles, square = [] }) {
  const ratios = [
    ...segments.filter(s => s.dim).map(s => s.dim / s.len),
    ...circles.filter(c => c.dim).map(c => c.dim / (2 * c.r))
  ].sort((a, b) => a - b);
  const scale = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1; // no numbers: the sheet's own millimetres
  const n = vertices.length, N = 2 * n;
  const p = new Float64Array(N);
  vertices.forEach((v, i) => { p[2 * i] = v.x * scale; p[2 * i + 1] = v.y * scale; });
  const anchor = [p[0], p[1]];

  const rows = q => {
    const out = [];
    const add = (r, idx, val) => out.push({ r, idx, val });
    for (const s of segments) {
      const i = s.a, j = s.b, dx = q[2 * j] - q[2 * i], dy = q[2 * j + 1] - q[2 * i + 1];
      if (s.axis === 'h') add(HARD * dy, [2 * j + 1, 2 * i + 1], [HARD, -HARD]);
      else if (s.axis === 'v') add(HARD * dx, [2 * j, 2 * i], [HARD, -HARD]);
      else add(3 * (dx * s.uy - dy * s.ux), [2 * j, 2 * i, 2 * j + 1, 2 * i + 1], [3 * s.uy, -3 * s.uy, -3 * s.ux, 3 * s.ux]);
      const len = Math.hypot(dx, dy) || 1e-9, w = s.dim ? HARD : SOFT, target = s.dim ?? s.len * scale;
      add(w * (len - target), [2 * j, 2 * i, 2 * j + 1, 2 * i + 1], [w * dx / len, -w * dx / len, w * dy / len, -w * dy / len]);
    }
    // Square corners: the two edges' directions are perpendicular (dot product 0, scaled by their drawn lengths).
    for (const [e, f] of square) {
      const E = segments[e], F = segments[f];
      const ex = q[2 * E.b] - q[2 * E.a], ey = q[2 * E.b + 1] - q[2 * E.a + 1];
      const fx = q[2 * F.b] - q[2 * F.a], fy = q[2 * F.b + 1] - q[2 * F.a + 1];
      const k = HARD * 50 / (E.len * F.len * scale * scale);
      add(k * (ex * fx + ey * fy),
        [2 * E.b, 2 * E.a, 2 * E.b + 1, 2 * E.a + 1, 2 * F.b, 2 * F.a, 2 * F.b + 1, 2 * F.a + 1],
        [k * fx, -k * fx, k * fy, -k * fy, k * ex, -k * ex, k * ey, -k * ey]);
    }
    if (n) { add(.1 * (q[0] - anchor[0]), [0], [.1]); add(.1 * (q[1] - anchor[1]), [1], [.1]); }
    return out;
  };
  const cost = q => rows(q).reduce((sum, row) => sum + row.r * row.r, 0);

  let lambda = 1e-3, current = cost(p);
  for (let iteration = 0; iteration < 80 && n; iteration++) {
    const A = Array.from({ length: N }, () => new Float64Array(N)), g = new Float64Array(N);
    for (const { r, idx, val } of rows(p)) {
      for (let a = 0; a < idx.length; a++) {
        g[idx[a]] += val[a] * r;
        for (let b = 0; b < idx.length; b++) A[idx[a]][idx[b]] += val[a] * val[b];
      }
    }
    let improved = false;
    for (let attempt = 0; attempt < 8 && !improved; attempt++) {
      const M = A.map((row, i) => Array.from(row, (v, j) => i === j ? v * (1 + lambda) + 1e-9 : v));
      const step = solveLinear(M, Array.from(g, v => -v));
      if (!step) { lambda *= 10; continue; }
      const trial = p.map((v, i) => v + step[i]);
      const next = cost(trial);
      if (next < current) { p.set(trial); improved = current - next > 1e-12 * (1 + current); current = next; lambda = Math.max(1e-9, lambda / 3); if (!improved) break; }
      else lambda *= 4;
    }
    if (!improved) break;
  }

  const solved = vertices.map((_, i) => ({ x: p[2 * i], y: p[2 * i + 1] }));
  const conflicts = [];
  for (const s of segments) {
    const A = solved[s.a], B = solved[s.b], len = Math.hypot(B.x - A.x, B.y - A.y);
    s.solvedLen = len;
    if (s.dim && Math.abs(len - s.dim) > .05) conflicts.push(s);
    if (s.axis === 'h' && Math.abs(B.y - A.y) > .05) conflicts.push(s);
    if (s.axis === 'v' && Math.abs(B.x - A.x) > .05) conflicts.push(s);
  }
  // Circles keep their place relative to the corners around them (an x and a y fit of drawn → solved).
  const fit = axis => {
    if (n < 2) return v => v * scale;
    const xs = vertices.map(v => v[axis]), ys = solved.map(v => v[axis]);
    const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
    const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0), sxy = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0);
    const k = sxx > 1e-6 ? sxy / sxx : scale;
    return v => my + k * (v - mx);
  };
  const fx = fit('x'), fy = fit('y');
  const solvedCircles = circles.map(c => ({ x: fx(c.x), y: fy(c.y), r: c.dim ? c.dim / 2 : c.r * scale, dim: c.dim }));
  return { vertices: solved, circles: solvedCircles, scale, conflicts: [...new Set(conflicts)] };
}

function solveLinear(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[pivot][c])) pivot = r;
    if (Math.abs(M[pivot][c]) < 1e-14) return null;
    [M[c], M[pivot]] = [M[pivot], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let k = r + 1; k < n; k++) sum -= M[r][k] * x[k];
    x[r] = sum / M[r][r];
  }
  return x;
}

// ---- the card -------------------------------------------------------------------------------------------------------
function drawPreview({ image, geometry, numbers, result }) {
  const canvas = ui.preview, px = result.px_per_mm;
  const [W, H] = result.sheet_mm;
  // Crop to what was drawn (plus a margin) so the sketch is big enough to check.
  const xs = geometry.vertices.map(v => v.x).concat(geometry.circles.flatMap(c => [c.x - c.r, c.x + c.r]), numbers.flatMap(n => [n.box[0], n.box[0] + n.box[2]]));
  const ys = geometry.vertices.map(v => v.y).concat(geometry.circles.flatMap(c => [c.y - c.r, c.y + c.r]), numbers.flatMap(n => [n.box[1], n.box[1] + n.box[3]]));
  const x0 = Math.max(0, Math.min(...xs) - 10), x1 = Math.min(W, Math.max(...xs) + 10);
  const y0 = Math.max(0, Math.min(...ys) - 10), y1 = Math.min(H, Math.max(...ys) + 10);
  const cssWidth = canvas.parentElement.clientWidth || 260, k = cssWidth / (x1 - x0);
  canvas.width = Math.round(cssWidth * devicePixelRatio);
  canvas.height = Math.round((y1 - y0) * k * devicePixelRatio);
  canvas.style.height = (y1 - y0) * k + 'px';
  canvas.hidden = false;
  const g = canvas.getContext('2d');
  g.setTransform(devicePixelRatio * k, 0, 0, devicePixelRatio * k, -x0 * k * devicePixelRatio, -y0 * k * devicePixelRatio);
  g.globalAlpha = .55;
  g.drawImage(image, 0, 0, W * px, H * px, 0, 0, W, H);
  g.globalAlpha = 1;
  g.lineWidth = 2 / k;
  const conflicted = new Set(pending?.solved.conflicts || []);
  for (const s of geometry.segments) {
    const A = geometry.vertices[s.a], B = geometry.vertices[s.b];
    g.strokeStyle = conflicted.has(s) ? '#ff6b6b' : s.dim ? '#ff9d4d' : '#55d7ee';
    g.beginPath(); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); g.stroke();
  }
  for (const c of geometry.circles) {
    g.strokeStyle = c.dim ? '#ff9d4d' : '#55d7ee';
    g.beginPath(); g.arc(c.x, c.y, c.r, 0, 2 * Math.PI); g.stroke();
  }
  g.fillStyle = '#55d7ee';
  for (const v of geometry.vertices) { g.beginPath(); g.arc(v.x, v.y, 3 / k, 0, 2 * Math.PI); g.fill(); }
  for (const n of numbers) {
    g.strokeStyle = n.match ? '#ff9d4d' : '#ff6b6b';
    g.setLineDash([3 / k, 2 / k]);
    g.strokeRect(...n.box);
    g.setLineDash([]);
  }
}

function listDimensions({ geometry, numbers, solved, matched }) {
  const items = [];
  for (const n of numbers) {
    if (!n.match) { items.push(`<li class="bad">“${escape(n.text)}”: no edge near it</li>`); continue; }
    const what = n.match.target === 'circle' ? 'circle Ø' : 'edge';
    items.push(`<li>“${escape(n.text)}” → ${what} ${fmt(n.match.target === 'circle' ? geometry.circles[n.match.i].dim : n.value)} mm</li>`);
  }
  for (const s of solved.conflicts) {
    items.push(`<li class="bad">can't hold: edge ${s.dim ? fmt(s.dim) + ' mm' : ''} ends up ${fmt(s.solvedLen)} mm (check the other numbers)</li>`);
  }
  const free = geometry.segments.filter(s => !s.dim).length;
  if (free) items.push(`<li class="muted">${free} edge${free > 1 ? 's' : ''} without a number: kept in proportion (×${fmt(solved.scale, 2)} of drawn)</li>`);
  if (!matched.applied) items.push('<li class="muted">no numbers read: true size from the sheet</li>');
  items.push(`<li class="muted">${pending.timing}</li>`);
  ui.dims.innerHTML = items.join('');
}
const fmt = (v, digits = 1) => Number(v.toFixed(digits)).toString();
const escape = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---- "there": into the sketch plane -------------------------------------------------------------------------------
let lastPointer = { x: .5, y: .5 };
viewport.addEventListener('pointermove', event => {
  const rect = viewport.getBoundingClientRect();
  lastPointer = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
});
function aim() {
  if (!handCursor.hidden && handCursor.style.left) return { x: parseFloat(handCursor.style.left) / 100, y: parseFloat(handCursor.style.top) / 100 };
  return lastPointer;
}

const labels = new WeakMap();
new MutationObserver(records => {
  for (const record of records) for (const node of record.removedNodes) labels.get(node)?.remove();
}).observe(sketch, { childList: true });

function place(point = aim()) {
  if (!pending) return note('Hold up the sheet and say “put this” (or press Read sheet) first.');
  const { geometry, solved } = pending;
  // The sketch plane is face-on: switch to it, as drawing by hand would.
  const sketchTool = document.querySelector('.tool[data-tool="Sketch"]');
  if (!sketchTool.classList.contains('active')) sketchTool.click();
  const W = viewport.clientWidth, H = viewport.clientHeight;
  const xs = solved.vertices.map(v => v.x).concat(solved.circles.flatMap(c => [c.x - c.r, c.x + c.r]));
  const ys = solved.vertices.map(v => v.y).concat(solved.circles.flatMap(c => [c.y - c.r, c.y + c.r]));
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  // Screen pixels per mm: as large as fits comfortably (it's a view scale; the numbers stay in mm).
  const k = Math.min(.6 * W / Math.max(1, maxX - minX), .6 * H / Math.max(1, maxY - minY), 4);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const clampX = Math.min(Math.max(point.x * W, (maxX - minX) * k / 2 + 8), W - (maxX - minX) * k / 2 - 8);
  const clampY = Math.min(Math.max(point.y * H, (maxY - minY) * k / 2 + 8), H - (maxY - minY) * k / 2 - 8);
  // Screen position → sketch coordinates (0–1000), through the view's zoom about the centre.
  const zoom = parseFloat(getComputedStyle(viewport).getPropertyValue('--zoom')) || 1;
  const toX = x => Math.round((.5 + ((clampX + (x - cx) * k) / W - .5) / zoom) * 1000 * 100) / 100;
  const toY = y => Math.round((.5 + ((clampY + (y - cy) * k) / H - .5) / zoom) * 1000 * 100) / 100;
  const ns = 'http://www.w3.org/2000/svg';

  const lines = geometry.segments.map(s => {
    const A = solved.vertices[s.a], B = solved.vertices[s.b];
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', toX(A.x)); line.setAttribute('y1', toY(A.y));
    line.setAttribute('x2', toX(B.x)); line.setAttribute('y2', toY(B.y));
    line.dataset.mm = fmt(Math.hypot(B.x - A.x, B.y - A.y), 2);
    line.dataset.source = 'sheet';
    sketch.append(line);
    if (s.dim) {
      // Dimension label, just outside the edge.
      const label = document.createElement('span');
      label.className = 'sheet-dim' + (solved.conflicts.includes(s) ? ' conflict' : '');
      label.textContent = fmt(s.dim);
      const mx = (toX(A.x) + toX(B.x)) / 20, my = (toY(A.y) + toY(B.y)) / 20;
      // Outward: the edge's normal that points away from the middle of the sketch.
      let nx = -(B.y - A.y), ny = B.x - A.x;
      const nl = Math.hypot(nx, ny) || 1;
      if (nx * ((A.x + B.x) / 2 - cx) + ny * ((A.y + B.y) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
      label.style.left = mx + '%';
      label.style.top = my + '%';
      label.style.setProperty('--dx', (nx / nl) * 14 + 'px');
      label.style.setProperty('--dy', (ny / nl) * 14 + 'px');
      modelFrame.append(label);
      labels.set(line, label);
    }
    return line;
  });
  const circles = [];
  for (const c of solved.circles) {
    const circle = document.createElementNS(ns, 'ellipse');
    circle.setAttribute('cx', toX(c.x)); circle.setAttribute('cy', toY(c.y));
    circle.setAttribute('rx', Math.round(c.r * k / W / zoom * 1000 * 100) / 100);
    circle.setAttribute('ry', Math.round(c.r * k / H / zoom * 1000 * 100) / 100);
    circles.push(circle);
    circle.dataset.mm = fmt(2 * c.r, 2);
    circle.classList.add('sheet-circle');
    sketch.append(circle);
    if (c.dim) {
      const label = document.createElement('span');
      label.className = 'sheet-dim';
      label.textContent = 'Ø' + fmt(c.dim);
      label.style.left = toX(c.x) / 10 + '%';
      label.style.top = toY(c.y) / 10 + '%';
      modelFrame.append(label);
      labels.set(circle, label);
    }
  }
  // Closed outlines become faces, ready for Extrude (one call per loop is enough).
  const component = new Map();
  const root = v => component.get(v) === v ? v : (component.set(v, root(component.get(v))), component.get(v));
  geometry.segments.forEach(s => { if (!component.has(s.a)) component.set(s.a, s.a); if (!component.has(s.b)) component.set(s.b, s.b); });
  geometry.segments.forEach(s => component.set(root(s.a), root(s.b)));
  const done = new Set();
  geometry.segments.forEach((s, i) => {
    const r = root(s.a);
    if (done.has(r)) return;
    done.add(r);
    profiles.closeLoop(lines[i]); // eslint-disable-line no-undef -- profiles.js (a classic script) defines it
  });

  const item = document.createElement('div');
  item.className = 'timeline-item';
  item.textContent = `Sketch from sheet · ${lines.length} lines${solved.circles.length ? `, ${solved.circles.length} circles` : ''}`;
  ui.timeline.append(item);
  window.groupcadUndo?.push('sketch from sheet', () => {
    for (const line of lines) profiles.removeLine(line); // eslint-disable-line no-undef
    for (const circle of circles) circle.remove();         // their labels go with them (the MutationObserver)
    item.remove();
  });
  const conflicts = solved.conflicts.length ? ` ${solved.conflicts.length} dimension(s) couldn't all hold — shown in red.` : '';
  say('Sketch placed', `The sheet's sketch is on the sketch plane at its written dimensions.${conflicts} Choose Extrude to pull a closed face. Undo (↶ or ⌘Z) takes the whole sketch back.`, 'COMMITTED');
  pending = null;
}

function cancel() {
  if (!pending && !busy) return;
  pending = null;
  ui.preview.hidden = true;
  ui.dims.innerHTML = '';
  say('Ready to model', 'Sheet dropped. Hold it up and say “put this” to read it again.', 'IDLE');
}

// ---- input ----------------------------------------------------------------------------------------------------------
ui.read.addEventListener('click', readSheet);
ui.there.addEventListener('click', () => place());
ui.cancel.addEventListener('click', cancel);
window.addEventListener('pointerdown', event => {
  if (!pending || !viewport.contains(event.target) || event.target.closest('.camera-inset')) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  const rect = viewport.getBoundingClientRect();
  place({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
}, true);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && pending) cancel(); });

// Voice comes through scan.js's recognizer: take the words when they're about the sheet.
window.addEventListener('groupcad-voice', event => {
  const text = event.detail.text;
  const put = /\b(put|place|grab|take|read) (this|that|it|the sheet|the sketch)\b/.test(text);
  const aboutSheet = /\b(sheet|sketch|drawing|paper)\b/.test(text) || performance.now() - sheetSeenAt < 1500;
  if (put && aboutSheet) { event.preventDefault(); readSheet(); return; }
  if (pending && /\b(cancel|never ?mind)\b/.test(text)) { event.preventDefault(); cancel(); return; }
  if (pending && /\b(there|here)\b/.test(text)) { event.preventDefault(); place(); }
});

// ---- a rendered photo of a sketched sheet (?fakesheet) ----------------------------------------------------------------
async function installFakeSheet() {
  const template = new Image();
  template.src = '/api/sheet-template.png';
  await template.decode();
  const S = template.naturalWidth / 215.9; // px per mm
  const page = document.createElement('canvas');
  page.width = template.naturalWidth; page.height = template.naturalHeight;
  const g = page.getContext('2d');
  g.drawImage(template, 0, 0);
  // An L-shaped plate with a hole, drawn freehand and NOT to scale; the numbers are what it should be.
  let seed = 3;
  const wobble = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - .5) * .9 * S;
  const stroke = points => {
    g.beginPath();
    points.forEach(([x, y], i) => {
      const steps = i ? 24 : 1, [px, py] = i ? points[i - 1] : [x, y];
      const len = Math.hypot(x - px, y - py) || 1, bow = Math.min(2.2, len * .02) * (i % 2 ? 1 : -1);
      for (let t = 1; t <= steps; t++) {
        // each edge bows up to ~2 mm, as a freehand line does
        const u = t / steps, b = Math.sin(Math.PI * u) * bow;
        const X = (px + (x - px) * u - (y - py) / len * b) * S + wobble(), Y = (py + (y - py) * u + (x - px) / len * b) * S + wobble();
        if (i === 0) g.moveTo(X, Y); else g.lineTo(X, Y);
      }
    });
    g.stroke();
  };
  g.strokeStyle = '#1d2433'; g.lineWidth = .6 * S; g.lineJoin = g.lineCap = 'round';
  // Off by a few degrees everywhere, and the top-right corner drawn rounded (cut across).
  stroke([[51, 92], [156, 88], [161, 93], [164, 151], [119, 147], [123, 201], [47, 204], [51, 92]]);
  g.beginPath(); g.ellipse(85 * S, 125 * S, 10 * S, 10.4 * S, .2, 0, 2 * Math.PI); g.stroke();
  g.fillStyle = '#1d2433';
  g.font = `${7 * S}px "Bradley Hand", "Noteworthy", cursive`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const [text, x, y] of [['120', 105, 82], ['60', 172, 120], ['40', 140, 160], ['50', 132, 176], ['80', 85, 211], ['110', 36, 145], ['Ø16', 85, 106]]) g.fillText(text, x * S, y * S);

  // Seen by a webcam: the page tilted away a little and turned, under slightly warm light.
  const canvas = document.createElement('canvas');
  canvas.width = 1280; canvas.height = 960;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x3a3530);
  const texture = new THREE.CanvasTexture(page);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(.2159, .2794), new THREE.MeshBasicMaterial({ map: texture, color: 0xf2ece2 }));
  sheet.rotation.set(-.32, .12, .05);
  scene.add(sheet);
  const camera = new THREE.PerspectiveCamera(42, 4 / 3, .01, 5);
  camera.position.set(0, -.02, .4);
  camera.lookAt(0, 0, 0);
  (function frame() { renderer.render(scene, camera); requestAnimationFrame(frame); })();
  navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(30);
  console.info('groupCAD: fake sheet camera on (?fakesheet)');
}
