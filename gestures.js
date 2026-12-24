// The camera feed stays on device. Only runtime files and model weights are downloaded.
(() => {
  const toolkit = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
  const model = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  let sketch = document.querySelector('#gestureSketch');
  const cursor = document.querySelector('#handCursor');
  const hint = document.querySelector('.canvas-hint');
  const defaultHint = hint.textContent;
  const overlay = document.querySelector('#handOverlay');
  const ink = overlay.getContext('2d');
  const chains = [[0,1,2,3,4], [0,5,6,7,8], [5,9,10,11,12], [9,13,14,15,16], [13,17,18,19,20], [17,0]];

  function drawHands(hands, activeIndex = -1) {
    const { videoWidth: w, videoHeight: h } = cameraVideo;
    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w;
      overlay.height = h;
    }
    ink.clearRect(0, 0, w, h);
    const unit = w / 200;
    hands.forEach((points, index) => {
      const active = index === activeIndex;
      const pinched = active && Boolean(grip);
      ink.strokeStyle = active ? '#55d7ee' : '#adbbc6';
      ink.fillStyle = ink.strokeStyle;
      ink.lineWidth = unit;
      ink.beginPath();
      for (const chain of chains) {
        chain.forEach((joint, step) => {
          const { x, y } = points[joint];
          if (step === 0) ink.moveTo(x * w, y * h);
          else ink.lineTo(x * w, y * h);
        });
      }
      ink.stroke();
      points.forEach(({ x, y }, joint) => {
        const tip = pinched && (joint === 4 || joint === 8);
        ink.fillStyle = tip ? '#ff9d4d' : ink.strokeStyle;
        ink.beginPath();
        ink.arc(x * w, y * h, (tip ? 4 : 1.9) * unit, 0, Math.PI * 2);
        ink.fill();
      });
    });
    const pinched = activeIndex >= 0 && Boolean(grip);
    const label = (selection ? 'Selecting' : pinched ? 'Pinching' : 'Live') + ' · ' + Math.round(detectMs) + ' ms';
    if (cameraStatus.textContent !== label) cameraStatus.textContent = label;
    cameraStatus.toggleAttribute('data-pinched', pinched);
  }
  let generation = 0;
  let detectMs = 0;

  // 1€ filter: smooth when the hand is still, almost no lag when it moves fast.
  function oneEuro(minCutoff = 1.5, beta = 6, dCutoff = 1) {
    let value = null, slope = 0, last = 0;
    const alpha = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    return (x, t) => {
      if (value === null) { value = x; last = t; return x; }
      const dt = Math.max(.001, (t - last) / 1000);
      last = t;
      slope += alpha(dCutoff, dt) * ((x - value) / dt - slope);
      value += alpha(minCutoff + beta * Math.abs(slope), dt) * (x - value);
      return value;
    };
  }
  let smoothX = oneEuro(), smoothY = oneEuro();
  let calibratedSide, candidateSide, stableFrames, lastPoint, grip, draft, ready;
  let savedView = null;
  const handPreference = document.querySelector('#handPreference');
  let leftHanded = false;
  try { leftHanded = localStorage.getItem('groupCAD.leftHanded') === 'true'; } catch {}
  const gestureHand = () => leftHanded ? 'right' : 'left';
  const calibrationHint = () => 'Hold up only your open ' + gestureHand().toUpperCase() + ' hand to calibrate';
  function showPreference() {
    handPreference.textContent = leftHanded ? 'Left hand' : 'Right hand';
    handPreference.setAttribute('aria-pressed', String(leftHanded));
    handPreference.title = 'Gesture control uses your ' + gestureHand() + ' hand';
  }
  showPreference();
  for (const type of ['keydown', 'keyup']) {
    handPreference.addEventListener(type, event => {
      if (event.code === 'Space') event.stopPropagation();
    });
  }
  handPreference.addEventListener('click', () => {
    abortActiveGesture();
    leftHanded = !leftHanded;
    try { localStorage.setItem('groupCAD.leftHanded', String(leftHanded)); } catch {}
    // Once calibrated, the opposite detector label identifies the other hand.
    if (calibratedSide) calibratedSide = calibratedSide === 'Left' ? 'Right' : 'Left';
    candidateSide = null;
    stableFrames = 0;
    showPreference();
    if (cameraVideo.srcObject) hint.textContent = calibratedSide
      ? 'Show your open ' + gestureHand() + ' hand' : calibrationHint();
  });
  let hoverAnchor = null;
  const sketching = () => document.querySelector('.tool.active').dataset.tool === 'Sketch';

  // All hit distances are measured in screen pixels, including on wide viewports.
  function sketchSnap(point, start) {
    const bounds = viewport.getBoundingClientRect();
    const { width, height } = bounds;
    const px = point.x * width, py = point.y * height;
    let vertex, edge;
    function segment(ax, ay, bx, by) {
      for (const [x, y] of [[ax, ay], [bx, by]]) {
        const distance = Math.hypot(px - x, py - y);
        if (distance <= (start ? 13 : 21) && (!vertex || distance < vertex.distance)) {
          vertex = { x: x / width, y: y / height, distance, label: 'Endpoint' };
        }
      }
      const dx = bx - ax, dy = by - ay;
      const lengthSquared = dx * dx + dy * dy;
      if (!lengthSquared) return;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
      const x = ax + t * dx, y = ay + t * dy;
      const distance = Math.hypot(px - x, py - y);
      if (distance <= (start ? 9 : 16) && (!edge || distance < edge.distance)) {
        edge = { x: x / width, y: y / height, distance, label: 'Edge' };
      }
    }
    segment(width/2,height/2,width/2,height/2);
    for (const line of sketch.querySelectorAll('line:not(.pending)')) {
      segment(toScreen(line.x1.baseVal.value / 1000) * width, toScreen(line.y1.baseVal.value / 1000) * height,
        toScreen(line.x2.baseVal.value / 1000) * width, toScreen(line.y2.baseVal.value / 1000) * height);
    }
    // The demo's plate and bracket are rectangular faces in the front sketch view.
    for (const face of viewport.querySelectorAll('.base-part, .bracket-back, .bracket-foot')) {
      const rect = face.getBoundingClientRect();
      const l = rect.left - bounds.left, r = rect.right - bounds.left;
      const t = rect.top - bounds.top, b = rect.bottom - bounds.top;
      segment(l,t,r,t); segment(r,t,r,b); segment(r,b,l,b); segment(l,b,l,t);
    }
    if (vertex || edge) return vertex || edge;
    if (start) {
      const dx = Math.abs(px - start.x * width), dy = Math.abs(py - start.y * height);
      if (dx > 14 && dy < Math.min(12, dx * .12)) return { x: point.x, y: start.y, label: 'Horizontal' };
      if (dy > 14 && dx < Math.min(12, dy * .12)) return { x: start.x, y: point.y, label: 'Vertical' };
    }
    return point;
  }

  function cancel() {
    if (grip?.face) profiles.render(grip.face, grip.initialDepth);
    hoverAnchor = null;
    ink.clearRect(0, 0, overlay.width, overlay.height);
    if (cameraStatus.hasAttribute('data-pinched')) {
      cameraStatus.removeAttribute('data-pinched');
      cameraStatus.textContent = 'Live';
    }
    draft?.remove();
    draft = grip = lastPoint = null;
    ready = false;
    cursor.hidden = true;
    delete cursor.dataset.snap;
    cursor.classList.remove('pinched');
  }

  function abortActiveGesture() {
    if (grip && !draft) {
      yaw = grip.yaw;
      pitch = grip.pitch;
      showOrientation();
    }
    cancel();
  }

  // Require three alternating horizontal strokes inside one short window.
  // Measuring palm travel avoids treating a finger opening as a shake.
  function isShake(samples, x, y, time, span) {
    samples.push({ x, y, time });
    while (time - samples[0].time > 480) samples.shift();
    const threshold = Math.max(.025, Math.min(.085, span * .40));
    let pivot = samples[0], direction = 0, strokes = 0;
    for (const point of samples) {
      const dx = point.x - pivot.x;
      if (direction && dx * direction > 0) {
        pivot = point;
      } else if (Math.abs(dx) >= threshold) {
        if (Math.abs(point.y - pivot.y) > Math.abs(dx) * .8) {
          strokes = 0;
          direction = 0;
        } else {
          direction = Math.sign(dx);
          strokes++;
        }
        pivot = point;
      }
    }
    return strokes >= 3;
  }

  const planeTools=document.querySelector('#planeTools');
  const planeStatus=document.querySelector('#planeStatus');
  const layers=[...viewport.querySelectorAll('.sketch-layer')];
  let activePlane=null, mouseLine=null, planeArmed=false;
  function clearMouseLine() { mouseLine?.line.remove(); mouseLine=null; }
  function choosePlane(name) {
    cancel(); clearMouseLine();
    activePlane=name;
    for (const layer of layers) {
      layer.classList.toggle('editing',layer.dataset.plane===name);
      if (layer.dataset.plane===name) sketch=layer.querySelector('.sketch-ink');
    }
    for (const button of planeTools.querySelectorAll('[data-view]'))
      button.setAttribute('aria-pressed',String(button.dataset.view===name));
    viewport.dataset.sketchMode=name?'edit':'choose';
    yaw=name==='Right'?-90:name?0:-32;
    pitch=name==='Top'?-90:name?0:-25;
    planeStatus.textContent=name?name+' · Line':'Sketch plane';
    hint.textContent=name?'Pinch or drag to draw · Snap to the origin or an endpoint':'Select a reference plane';
    showOrientation();
  }
  function changePlane() {
    cancel(); clearMouseLine(); planeArmed=false;
    planeTools.hidden=!sketching();
    if (erasing && !sketching()) setErasing(false);
    if (sketching()) {
      savedView??={yaw,pitch};
      choosePlane(null);
    } else if (savedView) {
      delete viewport.dataset.sketchMode;
      activePlane=null;
      layers.forEach(layer=>layer.classList.remove('editing'));
      ({ yaw, pitch } = savedView);
      savedView = null;
      hint.textContent=defaultHint;
      showOrientation();
    }
  }
  document.querySelector('.tool-tabs').addEventListener('click', changePlane);
  for (const button of planeTools.querySelectorAll('[data-view]'))
    button.onclick=()=>choosePlane(button.dataset.view);
  for (const layer of layers)
    layer.querySelector('button').onclick=()=>choosePlane(layer.dataset.plane);
  document.querySelector('#finishPlane').onclick=()=>document.querySelector('.tool[data-tool="Select"]').click();
  function mousePoint(e) {
    const r=viewport.getBoundingClientRect();
    return sketchSnap({x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height},mouseLine?.start);
  }
  function endPoint(line,i,p) {
    line.setAttribute('x'+i,toSketch(p.x)*1000);
    line.setAttribute('y'+i,toSketch(p.y)*1000);
  }
  viewport.addEventListener('pointerdown',e=>{
    if (!sketching() || cameraInset.contains(e.target)) return;
    if (e.target.closest('#planeTools,.plane-sheet')) return;
    e.stopImmediatePropagation();
    if (!activePlane || e.button!==0 || !e.isPrimary || grip) return;
    const start=mousePoint(e);
    const line=document.createElementNS('http://www.w3.org/2000/svg','line');
    line.classList.add('pending'); sketch.append(line);
    endPoint(line,1,start); endPoint(line,2,start);
    mouseLine={start,line,id:e.pointerId}; viewport.setPointerCapture(e.pointerId);
  },true);
  viewport.addEventListener('pointermove',e=>{
    if (mouseLine?.id===e.pointerId) endPoint(mouseLine.line,2,mousePoint(e));
  });
  viewport.addEventListener('pointerup',e=>{
    if (mouseLine?.id!==e.pointerId) return;
    const {line}=mouseLine; endPoint(line,2,mousePoint(e)); mouseLine=null;
    if (line.getTotalLength()<5) { line.remove(); return; }
    line.classList.remove('pending'); profiles.closeLoop(line);
    groupcadUndo.push('line',()=>profiles.removeLine(line));
  });
  viewport.addEventListener('lostpointercapture',clearMouseLine);
  viewport.addEventListener('dblclick',e=>{ if(sketching()) e.stopImmediatePropagation(); },true);
  for (const el of [planeTools,...layers.map(l=>l.querySelector('button'))])
    el.addEventListener('pointerdown',e=>e.stopPropagation());
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { clearMouseLine(); abortActiveGesture(); clearSelection(); }
  });
  // Undo (button or ⌘Z): a line still being drawn is cancelled rather than undoing the one before it.
  window.addEventListener('groupcad-before-undo', event => {
    hoverAnchor = null;
    if (draft || mouseLine) { event.preventDefault(); clearMouseLine(); cancel(); }
  });

  // ---- zoom: the scene scales about its centre (--zoom, read by styles.css, scan.js and sheet.js) ---------------
  let zoom = 1;
  function setZoom(next) {
    zoom = Math.max(.35, Math.min(4, next));
    viewport.style.setProperty('--zoom', zoom.toFixed(4));
  }
  // Sketch lines live inside the zoomed frame: convert between screen and sketch fractions.
  const toSketch = v => .5 + (v - .5) / zoom;
  const toScreen = v => .5 + (v - .5) * zoom;
  viewport.addEventListener('wheel', event => {
    if (cameraInset.contains(event.target)) return;
    event.preventDefault();
    setZoom(zoom * Math.exp(-event.deltaY * .0015));
  }, { passive: false });
  viewport.addEventListener('dblclick', () => setZoom(1)); // app.js resets the orbit on double-click as well

  // Flick all five fingers open = zoom in; snap them shut = zoom out. Only quick motions where every finger moves
  // the same way count, so a hand relaxing slowly (or a pinch) never zooms: reopen slowly to flick again.
  const ZOOM_SPEED = 2.2;   // finger spread (in palm lengths) per second
  const ZOOM_GAIN = .8;     // a full flick (≈1.1 palm lengths) zooms ≈2.4×
  // One detector per hand: track(points, aspect, time) → { zooming, factor } (factor ≠ 1 on frames that zoom).
  function createZoomTracker() {
    let spreadTrack = [], zoomBase = null, zoomUntil = 0;
    return {
      reset() { spreadTrack = []; zoomBase = null; },
      track(points, aspect, time) {
        const at = i => ({ x: points[i].x * aspect, y: points[i].y });
        const centre = [0, 5, 9, 13, 17].map(at).reduce((sum, p) => ({ x: sum.x + p.x / 5, y: sum.y + p.y / 5 }), { x: 0, y: 0 });
        const size = Math.hypot(at(0).x - at(9).x, at(0).y - at(9).y) || .001;
        const tips = [4, 8, 12, 16, 20].map(i => Math.hypot(at(i).x - centre.x, at(i).y - centre.y) / size);
        const spread = tips.reduce((a, b) => a + b) / 5;
        spreadTrack.push({ t: time, tips, spread });
        while (spreadTrack.length > 2 && time - spreadTrack[0].t > 160) spreadTrack.shift();
        const old = spreadTrack[0], dt = (time - old.t) / 1000;
        const change = spread - old.spread;
        // A pinch moves only the thumb and index: the middle, ring and little fingers must all travel well, the same way.
        const moved = i => tips[i] - old.tips[i];
        const together = dt > .05 && [2, 3, 4].every(i => Math.sign(moved(i)) === Math.sign(change) && Math.abs(moved(i)) > .18)
          && Math.sign(moved(1)) === Math.sign(change);
        let factor = 1;
        if (together && Math.abs(change) / dt > ZOOM_SPEED) {
          zoomBase ??= old.spread; // count the start of the flick too
          factor = Math.exp(ZOOM_GAIN * (spread - zoomBase));
          zoomBase = spread;
          zoomUntil = time + 350; // and no pinch can start until the flick is well over
        } else zoomBase = null;
        return { zooming: time < zoomUntil, factor };
      }
    };
  }
  const sketchZoom = createZoomTracker(), blockZoom = createZoomTracker();
  function trackZoom(points, aspect, time) {
    const { zooming, factor } = sketchZoom.track(points, aspect, time);
    if (factor !== 1) setZoom(zoom * factor);
    return zooming;
  }

  // ---- two hands pinching = a selection box between them ---------------------------------------------------------
  let selection = null, selected = [];
  const selectBox = document.createElement('div');
  selectBox.id = 'selectBox';
  selectBox.hidden = true;
  viewport.append(selectBox);
  const SELECTABLE = '.base-part, .bracket-part, .sketch-ink line:not(.pending), .sketch-ink ellipse, .sketch-ink polygon.profile';
  // Pinch and openness, measured in 3D (MediaPipe's z is in the same units as x) against a hand size that survives
  // tilting: pointing at the screen tips the hand toward the camera and makes the palm look short, which used to make
  // a real pinch read as open. The knuckle width (index to little finger) stands in when the palm is foreshortened.
  function measureHand(points, aspect) {
    const d = (a, b) => Math.hypot((points[a].x - points[b].x) * aspect, points[a].y - points[b].y,
      ((points[a].z ?? 0) - (points[b].z ?? 0)) * aspect);
    const palm = Math.max(.001, d(0, 9), 1.25 * d(5, 17));
    return {
      pinch: d(4, 8) / palm,
      open: (d(12, 0) + d(16, 0) + d(20, 0)) / 3 / palm, // ≈1.9 fingers out, ≈1 curled into a fist
      point: { x: 1 - (points[4].x + points[8].x) / 2, y: (points[4].y + points[8].y) / 2 }
    };
  }
  function clearSelection() {
    for (const el of selected) el.classList.remove('gc-selected');
    selected = [];
    window.groupcadSelection = selected;
  }
  function drawSelection(a, b) {
    const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x), top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y);
    Object.assign(selectBox.style, { left: left * 100 + '%', top: top * 100 + '%', width: (right - left) * 100 + '%', height: (bottom - top) * 100 + '%' });
    selectBox.hidden = false;
    // Everything the box touches is selected (its on-screen bounds, so it works at any orbit and zoom).
    const view = viewport.getBoundingClientRect();
    const box = { l: view.left + left * view.width, r: view.left + right * view.width, t: view.top + top * view.height, b: view.top + bottom * view.height };
    const hits = [...viewport.querySelectorAll(SELECTABLE)].filter(el => {
      const r = el.getBoundingClientRect();
      return r.right >= box.l && r.left <= box.r && r.bottom >= box.t && r.top <= box.b;
    });
    for (const el of selected) if (!hits.includes(el)) el.classList.remove('gc-selected');
    for (const el of hits) el.classList.add('gc-selected');
    selected = hits;
    window.groupcadSelection = selected;
  }
  function finishSelection() {
    selection = null;
    selectBox.hidden = true;
    hint.textContent = selected.length ? `${selected.length} selected · Esc clears` : 'Nothing selected';
  }

  // For testing and debugging from the console.
  window.groupcadGestures = { setZoom, trackZoom, createZoomTracker, measureHand, drawSelection, finishSelection, clearSelection, setErasing, processHand: (...args) => processHand(...args), get zoom() { return zoom; }, get erasing() { return erasing; } };

  // ---- double tap (two quick pinch-and-release taps) switches the Sketch tool between drawing and erasing ----------
  const TAP_MS = 280, TAP_PX = 25, DOUBLE_MS = 450, DOUBLE_PX = 60, ERASE_PX = 14;
  let erasing = false, lastTap = null, pinchFrames = 0;
  function setErasing(on) {
    erasing = on;
    cursor.classList.toggle('erasing', erasing);
    viewport.classList.toggle('erase-mode', erasing);
    for (const el of sketch.querySelectorAll('.erase-hover')) el.classList.remove('erase-hover');
    document.querySelector('#commandText').textContent = erasing ? 'Erase mode · double tap to draw again' : 'Draw mode';
  }
  // The sketch line or circle under a screen point (fractions of the viewport), within ERASE_PX.
  function erasable(point) {
    const view = viewport.getBoundingClientRect();
    const px = view.left + point.x * view.width, py = view.top + point.y * view.height;
    let best = null, bestDistance = ERASE_PX;
    for (const line of sketch.querySelectorAll('line:not(.pending)')) {
      const ax = view.left + toScreen(line.x1.baseVal.value / 1000) * view.width, ay = view.top + toScreen(line.y1.baseVal.value / 1000) * view.height;
      const bx = view.left + toScreen(line.x2.baseVal.value / 1000) * view.width, by = view.top + toScreen(line.y2.baseVal.value / 1000) * view.height;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      const distance = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (distance < bestDistance) { best = line; bestDistance = distance; }
    }
    for (const circle of sketch.querySelectorAll('ellipse')) {
      const r = circle.getBoundingClientRect(), rx = r.width / 2, ry = r.height / 2;
      const nx = (px - r.left - rx) / (rx || 1), ny = (py - r.top - ry) / (ry || 1);
      const distance = Math.abs(Math.hypot(nx, ny) - 1) * Math.min(rx, ry);
      if (distance < bestDistance) { best = circle; bestDistance = distance; }
    }
    return best;
  }
  function erase(el) {
    if (el.tagName === 'line') return profiles.eraseLine(el);
    const parent = el.parentNode, next = el.nextSibling;
    el.remove();
    return () => parent.insertBefore(el, next?.parentNode === parent ? next : null);
  }

  // With several hands allowed, the tracker sometimes reports one hand twice, almost on top of itself. Drop the
  // copies (same wrist and same fingertip) so calibration, pointing and the Block CAD team see one hand.
  function withoutDuplicates(result) {
    const keep = result.landmarks.map((points, i) => !result.landmarks.slice(0, i).some(other =>
      Math.hypot(other[0].x - points[0].x, other[0].y - points[0].y) < .06 &&
      Math.hypot(other[8].x - points[8].x, other[8].y - points[8].y) < .06));
    if (keep.every(Boolean)) return result;
    return { ...result, landmarks: result.landmarks.filter((_, i) => keep[i]), handedness: result.handedness.filter((_, i) => keep[i]) };
  }

  function processHand(result, time) {
    result = withoutDuplicates(result);
    if (document.getElementById('outlineEditor').open) {
      cancel();
      return;
    }
    const hands = result.handedness;
    // Block CAD: every hand in view goes to the team first (anyone can raise an open hand to join). Until someone
    // has joined, the one-person path below keeps working as before.
    if (document.querySelector('.tool.active').dataset.tool==='Block CAD') {
      const aspect=cameraVideo.videoWidth/cameraVideo.videoHeight;
      const observations=result.landmarks.map(points=>({
        ...measureHand(points,aspect),
        wrist:{x:1-points[0].x,y:points[0].y},
        point:{x:1-points[8].x,y:points[8].y},
        points, aspect,
        raised:[8,12,16,20].every(i=>points[i].y < points[i-2].y) && points[9].y<points[0].y
      }));
      if (window.blockTeamFrame(document.hidden?[]:observations,time)) {
        cursor.hidden=true;
        window.blockHand(null);
        drawHands(result.landmarks);
        hint.textContent='Shared workspace · Raise an open hand to join · Pinch your parts to move them';
        return;
      }
    }
    if (!calibratedSide) {
      const side = hands.length === 1 && hands[0][0].score >= .8 && hands[0][0].categoryName;
      stableFrames = side && side === candidateSide ? stableFrames + 1 : 0;
      candidateSide = side;
      if (stableFrames < 7) {
        drawHands(result.landmarks);
        return;
      }
      calibratedSide = side;
    }
    if (document.querySelector('.tool.active').dataset.tool === 'Block CAD') {
      const index = hands.findIndex(hand => hand[0].categoryName === calibratedSide && hand[0].score >= .7);
      const points = result.landmarks[index];
      if (points && !document.hidden) {
        const aspect = cameraVideo.videoWidth / cameraVideo.videoHeight;
        const hand = measureHand(points, aspect);
        hand.point = { x: 1 - points[8].x, y: points[8].y };
        hand.zoom = blockZoom.track(points, aspect, time);
        window.blockHand(hand);
      } else window.blockHand(null);
      if (index < 0) cursor.hidden = true;
      drawHands(result.landmarks, index);
      return;
    }
    if (sketching() && (!activePlane || !grip)) {
      const i=hands.findIndex(hand=>hand[0].categoryName===calibratedSide);
      const points=result.landmarks[i];
      if (!points) planeArmed=false;
      if (points) {
        const r=viewport.getBoundingClientRect(), x=1-points[8].x, y=points[8].y;
        const target=document.elementFromPoint(r.left+x*r.width,r.top+y*r.height)?.closest('#planeTools button,.plane-sheet');
        const {pinch}=measureHand(points,cameraVideo.videoWidth/cameraVideo.videoHeight);
        if (pinch>.43) planeArmed=true;
        if (target || !activePlane) {
          cursor.hidden=false; cursor.style.left=x*100+'%'; cursor.style.top=y*100+'%';
          if (target && planeArmed && pinch<.30) { planeArmed=false; target.click(); }
          ready=false; drawHands(result.landmarks,i); return;
        }
      }
      if (!activePlane || mouseLine) { cursor.hidden=true; return; }
    }
    // Both hands pinching: the box between the two pinches selects. It takes over from any one-hand gesture.
    if (result.landmarks.length === 2 && !drag && !document.hidden) {
      const aspect = cameraVideo.videoWidth / cameraVideo.videoHeight;
      const [a, b] = result.landmarks.map(points => measureHand(points, aspect));
      const holding = selection
        ? a.pinch < .43 && b.pinch < .43
        : a.pinch < .30 && b.pinch < .30 && a.open > 1.3 && b.open > 1.3;
      if (holding) {
        if (!selection) { abortActiveGesture(); clearSelection(); selection = {}; }
        drawSelection(a.point, b.point);
        drawHands(result.landmarks);
        hint.textContent = `${selected.length} selected · Open either hand to keep it`;
        return;
      }
    }
    if (selection) finishSelection();
    const index = hands.findIndex(hand => hand[0].categoryName === calibratedSide && hand[0].score >= .7);
    if (index < 0 || drag || document.hidden) {
      cancel();
      drawHands(result.landmarks);
      hint.textContent = 'Show your ' + gestureHand() + ' hand with fingers open';
      return;
    }
    const points = result.landmarks[index];
    const aspect = cameraVideo.videoWidth / cameraVideo.videoHeight;
    const distance = (a, b) => Math.hypot((points[a].x - points[b].x) * aspect, points[a].y - points[b].y);
    const measured = measureHand(points, aspect);
    const pinch = measured.pinch;
    if (!lastPoint) { smoothX = oneEuro(); smoothY = oneEuro(); }
    const point = { x: smoothX(1 - points[8].x, time), y: smoothY(points[8].y, time) };
    lastPoint = point;
    cursor.hidden = false;
    const palmX = 1 - (points[0].x + points[5].x + points[17].x) / 3;
    const palmY = (points[0].y + points[5].y + points[17].y) / 3;
    if (grip && isShake(grip.samples, palmX, palmY / aspect, time, distance(0, 9) / aspect)) {
      abortActiveGesture();
      drawHands(result.landmarks, index);
      hint.textContent = 'Canceled · Open your hand to start again';
      return;
    }
    // A fist also brings thumb and index together: only a pinch with the other fingers out counts as one.
    const open = measured.open;
    const zooming = grip ? (sketchZoom.reset(), false) : trackZoom(points, aspect, time);
    const released = pinch > .43;
    // A pinch only arms once thumb and index have been apart with the hand open: closing into a fist (zoom out) and
    // opening from one (zoom in) bring thumb and index together on the way, and must never count as a pinch.
    if (zooming || open < 1.3) ready = false;
    else if (released) ready = true;
    pinchFrames = pinch < .30 ? pinchFrames + 1 : 0;
    // Commit the last displayed preview before the opening fingers move the pointer.
    if (grip && released) {
      const view = viewport.getBoundingClientRect();
      const travel = Math.hypot((point.x - grip.startX) * view.width, (point.y - grip.startY) * view.height);
      const tap = grip.sketch && time - grip.time < TAP_MS && travel < TAP_PX;
      let undoItem = null;
      if (grip.erased?.length) {
        const restores = grip.erased;
        undoItem = groupcadUndo.push(restores.length > 1 ? `erase ${restores.length} items` : 'erase', () => restores.reverse().forEach(put => put()));
      }
      if (tap) {
        draft?.remove();
        draft = null;
        if (lastTap && grip.time - lastTap.time < DOUBLE_MS && Math.hypot((point.x - lastTap.x) * view.width, (point.y - lastTap.y) * view.height) < DOUBLE_PX) {
          // Double tap: anything the two taps erased on the way comes back, and the mode flips.
          for (const item of [undoItem, lastTap.undoItem]) if (item && groupcadUndo.drop(item)) item.undo();
          lastTap = null;
          setErasing(!erasing);
        } else lastTap = { time, x: point.x, y: point.y, undoItem };
      } else lastTap = null;
      if (draft && draft.getTotalLength() < 5) draft.remove();
      else if (draft) {
        profiles.closeLoop(draft);
        const line = draft;
        groupcadUndo.push('line', () => profiles.removeLine(line));
      } else if (grip.face && Math.abs(grip.face.depth - grip.initialDepth) > 1) {
        const { face, initialDepth } = grip;
        groupcadUndo.push('extrude', () => profiles.render(face, initialDepth));
      }
      draft?.removeAttribute('class');
      draft = grip = null;
    }
    const extruding = document.querySelector('.tool.active').dataset.tool === 'Extrude';
    const face = extruding ? grip?.face || profiles.hit(point) : null;
    const rubbing = sketching() && erasing;
    let target = sketching() && !erasing ? sketchSnap(point, grip) : point;
    // Erase mode: show what a pinch here would erase.
    const under = rubbing ? erasable(point) : null;
    for (const el of sketch.querySelectorAll('.erase-hover')) if (el !== under) el.classList.remove('erase-hover');
    under?.classList.add('erase-hover');
    if (sketching() && !grip && !erasing) {
      if (hoverAnchor) {
        const drift = Math.hypot((point.x - hoverAnchor.x) * viewport.clientWidth,
          (point.y - hoverAnchor.y) * viewport.clientHeight);
        // Retain the exact highlighted coordinates through the pinch transition.
        // With an open hand, allow deliberate sliding along an edge or onto a closer vertex.
        const closing = pinch < .55;
        const retain = closing || !target.label ||
          (hoverAnchor.label === 'Endpoint' && target.label !== 'Endpoint');
        if (drift <= 34 && retain) target = hoverAnchor;
      }
      hoverAnchor = target.label ? target : null;
    }
    cursor.style.left = target.x * 100 + '%';
    cursor.style.top = target.y * 100 + '%';
    if (rubbing) cursor.dataset.snap = 'Erase';
    else if (target.label) cursor.dataset.snap = target.label;
    else if (face) cursor.dataset.snap = 'Face';
    else delete cursor.dataset.snap;
    // Palm position stays stable as the thumb and index finger open or close.
    // While a scan is capturing, the hand is turning the object: keep pointing, but don't grab.
    // Two frames in a row below the threshold, so one noisy frame mid-flick can't start a pinch.
    if (!grip && ready && pinchFrames >= 2 && open > 1.3 && !zooming && (!extruding || face) && !window.groupcadScanning) {
      hoverAnchor = null;
      grip = { ...target, yaw, pitch, palmX, palmY, dx: 0, dy: 0, samples: [{ x: palmX, y: palmY / aspect, time }],
        time, startX: point.x, startY: point.y, sketch: sketching() };
      if (face) Object.assign(grip, {face, initialDepth:face.depth});
      if (rubbing) grip.erased = [];
      else if (sketching()) {
        draft = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        draft.setAttribute('class', 'pending');
        draft.setAttribute('x1', toSketch(target.x) * 1000);
        draft.setAttribute('y1', toSketch(target.y) * 1000);
        sketch.append(draft);
      }
    }
    if (grip) {
      if (grip.erased) {
        // Pinch and drag across lines to erase each one touched.
        if (under) { under.classList.remove('erase-hover'); grip.erased.push(erase(under)); }
      } else if (draft) {
        draft.setAttribute('x2', toSketch(target.x) * 1000);
        draft.setAttribute('y2', toSketch(target.y) * 1000);
      } else if (grip.face) {
        const depth = Math.max(0, Math.min(350, grip.initialDepth + (grip.palmY-palmY)*viewport.clientHeight/zoom));
        profiles.render(grip.face,depth);
      } else {
        grip.dx += .75 * (palmX - grip.palmX - grip.dx);
        grip.dy += .75 * (palmY - grip.palmY - grip.dy);
        const gain = .35 + .65 * Math.min(1, Math.hypot(grip.dx, grip.dy) / .22);
        yaw = grip.yaw + grip.dx * gain * 230;
        pitch = Math.max(-90, Math.min(90, grip.pitch - grip.dy * gain * 150));
        showOrientation();
      }
    }
    cursor.classList.toggle('pinched', Boolean(grip));
    drawHands(result.landmarks, index);
    if (zooming) hint.textContent = `Zoom ${zoom.toFixed(1)}×`;
    else if (grip?.face) hint.textContent = 'Depth ' + Math.round(grip.face.depth) + ' px · Open to finish · Shake to cancel';
    else if (grip) hint.textContent = 'Open to finish · Shake side to side to cancel';
    else if (extruding) hint.textContent = 'Pinch inside a filled face and pull upward to extrude';
    else if (sketching() && profiles.hasFaces()) hint.textContent = 'Closed face available · Choose Extrude to pull it';
    else if (selected.length) hint.textContent = `${selected.length} selected · Esc clears`;
    else if (rubbing) hint.textContent = 'Erase mode · Pinch over lines to erase (drag to erase several) · Double tap to draw';
    else if (ready) hint.textContent = sketching() ? 'Pinch to start a line · Double tap to erase · Undo ↶' : 'Pinch and move your ' + gestureHand() + ' hand to orbit · Flick fingers open/shut to zoom';
  }

  window.addEventListener('gesture-camera-stop', () => {
    generation++;
    cancel();
    hint.textContent = defaultHint;
  });
  window.addEventListener('gesture-camera-start', async () => {
    const session = ++generation;
    let tracker;
    try {
      hint.textContent = 'Loading hand tracking…';
      const { FilesetResolver, HandLandmarker } = await import(toolkit + '/vision_bundle.mjs');
      const files = await FilesetResolver.forVisionTasks(toolkit + '/wasm');
      if (session !== generation) return;
      // The GPU delegate is several times faster than the CPU one; fall back if this browser can't.
      const options = delegate => ({ baseOptions: { modelAssetPath: model, delegate }, runningMode: 'VIDEO', numHands: 4 });
      try { tracker = await HandLandmarker.createFromOptions(files, options('GPU')); }
      catch (error) { console.warn('GPU hand tracking unavailable, using CPU', error); tracker = await HandLandmarker.createFromOptions(files, options('CPU')); }
      calibratedSide = candidateSide = null;
      stableFrames = 0;
      let previousTime = -1, frames = 0;
      if (session === generation) hint.textContent = calibrationHint();
      // Run on every new camera frame as soon as it's decoded (not on the next screen refresh, and not throttled).
      const nextFrame = () => new Promise(resolve => cameraVideo.requestVideoFrameCallback
        ? cameraVideo.requestVideoFrameCallback(() => resolve()) : requestAnimationFrame(() => resolve()));
      while (session === generation) {
        await nextFrame();
        if (session !== generation) break;
        if (cameraVideo.readyState < 2 || cameraVideo.currentTime === previousTime) continue;
        previousTime = cameraVideo.currentTime;
        const now = performance.now();
        const result = tracker.detectForVideo(cameraVideo, now);
        // The first frames include the GPU's one-off warm-up: leave them out of the average.
        const spent = performance.now() - now;
        detectMs = ++frames <= 3 ? spent : detectMs + .2 * (spent - detectMs);
        processHand(result, now);
      }
    } catch (error) {
      if (session === generation) {
        cancel();
        hint.textContent = 'Tracking unavailable · Check connection and restart camera';
        window.blockTeamFrame([], performance.now());
        console.warn('Hand tracking unavailable', error);
      }
    } finally {
      tracker?.close();
    }
  });
})();
