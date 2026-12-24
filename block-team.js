// Several people, one hand each, sharing the Block CAD workspace.
//   Join: raise an open hand into the top half of the camera view and hold it still for a moment (pointing at the
//   screen happens lower and moves, so it doesn't join anyone). A card next to the new pointer offers names (the
//   session's people, plus Guest) and colors: pinch one of each, then Ready. Anything another player took is greyed.
//   Identity: each player's hand is followed from frame to frame by where its wrist is heading. Where two hands are
//   too close to tell apart, both players pause (nothing is dropped) until they separate. A hand gone for a while
//   leaves its player away (name, color and parts kept); raising an open hand again takes that place back.
//   Later, face recognition can replace the "who is this hand" guess; everything else stays.
function createBlockTeam(studio, scene, handlers) {
  const MAX_PLAYERS = 2, PAUSE_MS = 1000, DUPLICATE = .06, JOIN_MS = 800, JOIN_HEIGHT = .5, JOIN_STILL = .04, AWAY_MS = 2500, MATCH = .22, TIE = .05;
  const COLORS = ['#46ddbf', '#c398ff', '#ffb347', '#ff6b8b', '#6fa8ff', '#b5e655'];
  const panel = document.querySelector('#teamPanel');
  const roster = document.querySelector('#teamRoster');
  const count = document.querySelector('#teamCount');
  for (const type of ['keydown', 'keyup']) panel.addEventListener(type, e => e.stopPropagation());
  const players = [];
  let joiners = [], hovered = new Set(), nextNumber = 1;

  const sessionNames = () => [...document.querySelectorAll('.person > span:nth-child(2)')].map(el => el.textContent.trim()).filter(Boolean);
  const others = p => players.filter(o => o !== p);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const local = point => ({ x: point.x * scene.clientWidth, y: point.y * scene.clientHeight });
  const elementAt = pos => {
    const r = scene.getBoundingClientRect();
    return document.elementFromPoint(r.left + pos.x, r.top + pos.y);
  };

  function createPlayer() {
    const number = nextNumber++;
    const color = COLORS.find(c => !players.some(o => o.color === c)) || COLORS[0];
    const cursor = document.createElement('span');
    cursor.className = 'team-pointer';
    cursor.hidden = true;
    const label = document.createElement('b');
    cursor.append(label);
    studio.append(cursor);
    const card = document.createElement('div');
    card.className = 'team-card';
    card.hidden = true;
    studio.append(card);
    const player = { number, name: 'Player ' + number, named: false, color, cursor, label, card, drag: null,
      state: 'setup', wrist: null, vel: { x: 0, y: 0 }, point: null, lastSeen: 0, armed: false, flashUntil: 0 };
    card.addEventListener('click', e => {
      const button = e.target.closest('button:enabled');
      if (button) choose(player, button);
    });
    players.push(player);
    return player;
  }

  // ---- name and color card --------------------------------------------------------------------------------------
  function buildCard(p) {
    const names = [...new Set([...sessionNames(), 'Guest ' + p.number])];
    p.card.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = p.named ? 'Change name or color' : 'Who are you?';
    const nameRow = document.createElement('div');
    nameRow.className = 'team-card-names';
    for (const name of names) {
      const chip = document.createElement('button');
      chip.type = 'button'; chip.dataset.name = name; chip.textContent = name;
      chip.disabled = others(p).some(o => o.named && o.name === name);
      chip.classList.toggle('chosen', p.named && p.name === name);
      nameRow.append(chip);
    }
    const colorRow = document.createElement('div');
    colorRow.className = 'team-card-colors';
    for (const color of COLORS) {
      const swatch = document.createElement('button');
      swatch.type = 'button'; swatch.dataset.color = color; swatch.style.background = color;
      swatch.setAttribute('aria-label', 'Color ' + color);
      swatch.disabled = others(p).some(o => o.color === color);
      swatch.classList.toggle('chosen', p.color === color);
      colorRow.append(swatch);
    }
    const ready = document.createElement('button');
    ready.type = 'button'; ready.dataset.ready = '1'; ready.className = 'team-card-ready';
    ready.textContent = p.named ? 'Ready ✓' : 'Pick a name';
    ready.disabled = !p.named;
    p.card.append(title, nameRow, colorRow, ready);
    p.card.style.setProperty('--player', p.color);
  }
  function openCard(p, pos) {
    p.state = 'setup';
    buildCard(p);
    p.card.hidden = false;
    // Next to where they joined, kept inside the workspace.
    const w = p.card.offsetWidth || 230, h = p.card.offsetHeight || 140;
    const x = Math.min(Math.max(8, pos.x + 22), scene.clientWidth - w - 8);
    const y = Math.min(Math.max(8, pos.y - h / 2), scene.clientHeight - h - 8);
    Object.assign(p.card.style, { left: x + 'px', top: y + 'px' });
  }
  function choose(p, button) {
    if (button.dataset.name) { p.name = button.dataset.name; p.named = true; }
    else if (button.dataset.color) p.color = button.dataset.color;
    else if (button.dataset.ready) { p.state = 'active'; p.card.hidden = true; }
    refresh();
  }

  // ---- roster panel ---------------------------------------------------------------------------------------------
  function refresh() {
    for (const p of players) {
      p.label.textContent = p.flashUntil > performance.now() ? p.flash : p.name;
      p.cursor.style.setProperty('--player', p.color);
      p.cursor.classList.toggle('away', p.state === 'away');
      if (!p.card.hidden) buildCard(p);
    }
    roster.replaceChildren(...players.map(p => {
      const row = document.createElement('div');
      row.className = 'team-row';
      const color = document.createElement('input');
      color.type = 'color'; color.value = p.color;
      color.setAttribute('aria-label', p.name + ' pointer color');
      color.oninput = () => { p.color = color.value; refresh(); handlers.paint(true); };
      const name = document.createElement('input');
      name.value = p.name; name.maxLength = 18;
      name.setAttribute('aria-label', 'Player ' + p.number + ' name');
      name.onchange = () => { p.name = name.value.trim() || p.name; p.named = true; refresh(); };
      const status = document.createElement('span');
      status.textContent = { setup: 'choosing…', active: 'joined', away: 'away', paused: 'hands crossing…' }[p.state];
      const edit = document.createElement('button');
      edit.type = 'button'; edit.textContent = '✎'; edit.title = 'Name and color card';
      edit.onclick = () => openCard(p, p.point || { x: scene.clientWidth / 2, y: scene.clientHeight / 2 });
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = '×'; remove.title = 'Remove ' + p.name;
      remove.onclick = () => removePlayer(p);
      row.append(color, name, status, edit, remove);
      return row;
    }));
    count.textContent = players.length ? `Players (${players.filter(p => p.state !== 'away').length}/${players.length})` : 'Players';
  }
  function removePlayer(p) {
    if (p.drag) handlers.cancel(p);
    p.cursor.remove(); p.card.remove();
    players.splice(players.indexOf(p), 1);
    handlers.playerRemoved?.(p);
    refresh(); handlers.paint(true);
  }
  function goAway(p) {
    if (p.drag) handlers.cancel(p);
    p.state = 'away'; p.cursor.hidden = true; p.card.hidden = true; p.armed = false;
    refresh();
  }
  // Cancel every drag in progress (Escape, undo, switching tools). Players stay joined.
  function reset() {
    for (const p of players) if (p.drag) handlers.cancel(p);
    for (const p of players) p.armed = false;
  }
  function flash(p, text) {
    p.flash = text; p.flashUntil = performance.now() + 1200;
    p.label.textContent = text;
    setTimeout(() => { if (performance.now() >= p.flashUntil) p.label.textContent = p.name; }, 1250);
  }

  // ---- each camera frame --------------------------------------------------------------------------------------
  // hands: [{ wrist, point, pinch, open, raised }] in mirrored 0–1 camera coordinates. Returns true if the team is
  // using the hands (someone joined or joining), so the one-person gesture path should stand aside.
  function frame(hands, time) {
    if (studio.hidden) return false;
    // With several hands allowed, the tracker sometimes reports one hand twice, almost on top of itself.
    // Keep the first of each such pair, or the player would look like two hands crossing and freeze.
    hands = hands.filter((h, i) => !hands.slice(0, i).some(o =>
      distance(o.wrist, h.wrist) < DUPLICATE && distance(o.point, h.point) < DUPLICATE));
    const live = players.filter(p => p.state !== 'away' && p.wrist);
    // Where each player's wrist should be now, from how it was moving.
    const predict = p => ({ x: p.wrist.x + p.vel.x * (time - p.lastSeen), y: p.wrist.y + p.vel.y * (time - p.lastSeen) });
    const pairs = [];
    for (const p of live) for (const h of hands) {
      const d = distance(predict(p), h.wrist);
      if (d < MATCH) pairs.push({ p, h, d });
    }
    // Too close to tell apart: a hand that two players could equally claim, or a player near two hands.
    let unsure = new Set();
    for (const h of hands) {
      const near = pairs.filter(x => x.h === h).sort((a, b) => a.d - b.d);
      if (near.length > 1 && near[1].d - near[0].d < TIE) near.forEach(x => unsure.add(x.p));
    }
    for (const p of live) {
      const near = pairs.filter(x => x.p === p).sort((a, b) => a.d - b.d);
      if (near.length > 1 && near[1].d - near[0].d < TIE) unsure.add(p);
    }
    // A real crossing is over in a moment; past PAUSE_MS, go with the nearest hand rather than stay frozen.
    unsure = new Set([...unsure].filter(p => !(p.pausedSince && time - p.pausedSince > PAUSE_MS)));
    for (const p of live) p.pausedSince = unsure.has(p) ? p.pausedSince ?? time : null;
    const matched = new Map(), taken = new Set();
    for (const { p, h } of pairs.sort((a, b) => a.d - b.d)) {
      if (unsure.has(p) || matched.has(p) || taken.has(h)) continue;
      matched.set(p, h); taken.add(h);
    }
    for (const p of unsure) for (const x of pairs) if (x.p === p) taken.add(x.h); // nobody else may claim those hands
    // A named player whose hand went missing (moved too fast, dropped out of tracking, walked off) takes the nearest
    // free hand back, wherever it reappears: once named, you stay named. Most recently seen players choose first.
    for (const p of players.filter(p => !matched.has(p) && !unsure.has(p) && p.wrist).sort((a, b) => b.lastSeen - a.lastSeen)) {
      const h = hands.filter(h => !taken.has(h)).sort((a, b) => distance(p.wrist, a.wrist) - distance(p.wrist, b.wrist))[0];
      if (!h) continue;
      matched.set(p, h); taken.add(h);
      if (p.state === 'away') { p.state = p.named ? 'active' : 'setup'; p.armed = false; if (!p.named) p.card.hidden = false; flash(p, 'Welcome back, ' + p.name); refresh(); }
    }

    let changed = false;
    for (const p of players) {
      if (p.state === 'away') continue;
      const h = matched.get(p);
      if (unsure.has(p)) {
        // Hold still: keep the drag where it is and wait for the hands to separate.
        p.cursor.classList.add('paused'); p.lastSeen = time;
        continue;
      }
      p.cursor.classList.remove('paused');
      if (!h) {
        if (time - p.lastSeen > AWAY_MS) { goAway(p); changed = true; }
        else p.cursor.classList.add('lost');
        continue;
      }
      p.cursor.classList.remove('lost');
      const dt = Math.max(1, time - p.lastSeen);
      if (p.wrist) {
        p.vel.x = .5 * p.vel.x + .5 * (h.wrist.x - p.wrist.x) / dt;
        p.vel.y = .5 * p.vel.y + .5 * (h.wrist.y - p.wrist.y) / dt;
      }
      p.wrist = h.wrist; p.lastSeen = time;
      const raw = local(h.point);
      let pos = p.point ? { x: .7 * raw.x + .3 * p.point.x, y: .7 * raw.y + .3 * p.point.y } : raw;
      p.point = pos;
      // The fingertip slides toward the thumb as a pinch closes: keep aiming where it was while the hand was open.
      if (!p.drag) {
        if (h.pinch >= .55) p.aim = pos;
        else if (p.aim && distance(pos, p.aim) < 30) pos = p.aim;
      }
      p.cursor.hidden = false;
      Object.assign(p.cursor.style, { left: pos.x + 'px', top: pos.y + 'px' });
      const target = elementAt(pos);
      Object.assign(p.cursor.style, { left: pos.x + 'px', top: pos.y + 'px' });
      if (p.state === 'setup') { cardHand(p, h, target); continue; }
      // Flick all fingers open / snap them shut to zoom, with this player's own detector. A flick or a fist (thumb and
      // index meet on the way) never arms a pinch.
      p.zoomer ??= window.groupcadGestures.createZoomTracker();
      const zoom = p.drag ? (p.zoomer.reset(), { zooming: false, factor: 1 }) : p.zoomer.track(h.points, h.aspect, time);
      if (zoom.factor !== 1) handlers.zoom?.(zoom.factor, pos);
      if (zoom.zooming || h.open < 1.3) p.armed = false;
      p.openFrames = h.pinch > .43 ? (p.openFrames || 0) + 1 : 0;
      if (h.pinch > .43) {
        // Let go only after two open frames in a row: one noisy frame shouldn't drop what you're holding.
        if (p.drag && p.openFrames < 2) handlers.move(p, pos, target);
        else {
          if (p.drag) handlers.release(p, pos, target);
          if (!zoom.zooming && h.open >= 1.3) p.armed = true;
        }
      } else if (p.drag) handlers.move(p, pos, target);
      else if (p.armed && h.pinch < .30) {
        p.armed = false;
        handlers.grab(p, pos, target);
      }
      p.cursor.classList.toggle('holding', Boolean(p.drag));
    }

    // Unclaimed open hands raised high and held still for a moment join (or take back an away player's place).
    const free = hands.filter(h => !taken.has(h) && h.raised && h.pinch > .43 && h.open > 1.5 && h.wrist.y < JOIN_HEIGHT);
    joiners = free.map(h => {
      const was = joiners.find(j => distance(j.wrist, h.wrist) < .15);
      // Moving restarts the count: only a hand held up still joins.
      const still = was && distance(was.start, h.wrist) < JOIN_STILL;
      return { wrist: h.wrist, point: h.point, start: still ? was.start : h.wrist, since: still ? was.since : time, ring: was?.ring };
    });
    for (const j of joiners) {
      j.ring ??= Object.assign(document.createElement('span'), { className: 'team-joining' });
      if (!j.ring.isConnected) studio.append(j.ring);
      const pos = local(j.point);
      Object.assign(j.ring.style, { left: pos.x + 'px', top: pos.y + 'px' });
      j.ring.style.setProperty('--progress', Math.min(1, (time - j.since) / JOIN_MS));
      if (time - j.since < JOIN_MS) continue;
      const away = players.filter(p => p.state === 'away')
        .sort((a, b) => distance(a.wrist || j.wrist, j.wrist) - distance(b.wrist || j.wrist, j.wrist))[0];
      const p = away || (players.length < MAX_PLAYERS ? createPlayer() : null);
      if (!p) { j.ring.classList.add('full'); continue; }
      j.done = true;
      Object.assign(p, { wrist: j.wrist, vel: { x: 0, y: 0 }, lastSeen: time, point: pos, armed: false });
      p.cursor.hidden = false;
      Object.assign(p.cursor.style, { left: pos.x + 'px', top: pos.y + 'px' });
      if (p.named) { p.state = 'active'; flash(p, 'Welcome back, ' + p.name); }
      else openCard(p, pos);
      changed = true;
    }
    for (const ring of studio.querySelectorAll('.team-joining')) {
      if (!joiners.some(j => j.ring === ring && !j.done)) ring.remove();
    }
    joiners = joiners.filter(j => !j.done);

    // Hover highlight on whatever each pointer is over (card buttons, parts, toolbar).
    const now = new Set();
    for (const p of players) {
      if (p.state === 'away' || p.cursor.hidden || p.drag || !p.point) continue;
      const el = elementAt(p.point)?.closest(p.state === 'setup'
        ? '.team-card button:enabled' : '#robotTiles button:enabled, #blockTools button:enabled');
      if (el && (p.state !== 'setup' || p.card.contains(el))) now.add(el);
    }
    for (const el of hovered) if (!now.has(el)) el.classList.remove('finger-hover');
    for (const el of now) el.classList.add('finger-hover');
    hovered = now;

    if (changed) refresh();
    handlers.paint();
    // Only once someone has joined do the hands belong to the team; until then the one-person pointer keeps working.
    return players.some(p => p.state !== 'away');
  }
  // While choosing, a pinch presses the card button under the pointer (only their own card).
  function cardHand(p, h, target) {
    p.cursor.classList.remove('holding');
    if (h.pinch > .43) { p.armed = true; return; }
    if (!p.armed || h.pinch >= .30) return;
    p.armed = false;
    const button = target?.closest('.team-card button:enabled');
    if (button && p.card.contains(button)) choose(p, button);
  }

  window.blockTeamFrame = frame;
  window.groupcadTeam = { players, reset, removePlayer };
  window.addEventListener('gesture-camera-stop', () => players.forEach(goAway));
  document.addEventListener('visibilitychange', () => { if (document.hidden) players.forEach(goAway); });
  refresh();
  return { players, reset, flash };
}
