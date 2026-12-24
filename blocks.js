// Axis-aligned solids in millimeters, drawn in a fixed isometric assembly view.
(() => {
  const studio = document.querySelector('#blockStudio');
  const scene = document.querySelector('#blockScene');
  const form = document.querySelector('#blockTools');
  const hint = document.querySelector('#blockHint');
  const blocks = [];
  // Drawing a footprint starts from "Draw block"; otherwise dragging empty space pans the view.
  let selected, draft, action, snap, nextId = 1, drawing = false;
  const fields = ['w','d','h'];
  // The view: zoom (screen px per projected mm) and pan (px), applied around the scene's centre.
  const view = {zoom:1, panX:0, panY:0};
  const point = (x,y,z=0) => ({
    x:scene.clientWidth/2 + view.panX + (x-y)*2*view.zoom,
    y:scene.clientHeight*.58 + view.panY + (x+y-z*2.3)*view.zoom
  });
  function ground(p,z=0) {
    const diff=(p.x-scene.clientWidth/2-view.panX)/(2*view.zoom), sum=(p.y-scene.clientHeight*.58-view.panY)/view.zoom+z*2.3;
    return {x:(sum+diff)/2,y:(sum-diff)/2};
  }
  // Zoom by `factor`, keeping the ground point under `at` (scene px) where it is.
  function zoomAt(factor,at={x:scene.clientWidth/2,y:scene.clientHeight/2}) {
    const g=ground(at);
    view.zoom=Math.max(.3,Math.min(5,view.zoom*factor));
    const moved=point(g.x,g.y,0);
    view.panX+=at.x-moved.x; view.panY+=at.y-moved.y;
    render();
  }
  function panTo(start,origin,p) {
    view.panX=origin.panX+p.x-start.x; view.panY=origin.panY+p.y-start.y;
    render();
  }
  function svg(tag,attrs,parent=scene) {
    const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [name,value] of Object.entries(attrs)) el.setAttribute(name,value);
    parent.append(el);
    return el;
  }
  function anchors(b) {
    const {x,y,z,w,d,h}=b;
    return [
      {x:x+w/2,y:y+d/2,z:z+h,key:'top'},
      {x:x+w,y:y+d/2,z:z+h/2,key:'right'},
      {x,y:y+d/2,z:z+h/2,key:'left'},
      {x:x+w/2,y:y+d,z:z+h/2,key:'front'},
      {x:x+w/2,y,z:z+h/2,key:'back'}
    ];
  }
  function mate(b,a) {
    let x=a.x-b.w/2,y=a.y-b.d/2,z=a.z-b.h/2;
    if (a.key==='top') z=a.z;
    if (a.key==='left') x=a.x-b.w;
    if (a.key==='right') x=a.x;
    if (a.key==='back') y=a.y-b.d;
    if (a.key==='front') y=a.y;
    return {x,y,z};
  }
  function partGeometry(b,project,parent,active=false) {
    const part=robotParts[b.part];
    for (const face of part.faces) {
      const points=face.map(([u,v,t])=>project(b.x+b.w*u,b.y+b.d*v,b.z+b.h*t));
      const side=face.every(vertex=>vertex[0]===face[0][0]);
      svg('polygon',{points:points.map(p=>p.x+','+p.y).join(' '),
        fill:part.color, stroke:active || '#26333d',
        'fill-opacity':1, 'stroke-width':active?1:.65,
        style:side?'filter:brightness(.78)':'', 'data-id':b.id},parent);
    }
  }
  const tiles=document.querySelector('#robotTiles');
  for (const [name,part] of Object.entries(robotParts)) {
    const button=document.createElement('button');
    button.type='button'; button.dataset.part=name;
    const [w,d,h]=part.size;
    const icon=svg('svg',{'aria-hidden':'true',viewBox:[-d*2-2,-h*2.3-2,(w+d)*2+4,w+d+h*2.3+4].join(' ')},button);
    partGeometry({part:name,id:0,x:0,y:0,z:0,w,d,h},(x,y,z)=>({x:2*(x-y),y:x+y-2.3*z}),icon);
    button.append(name); tiles.append(button);
  }
  function pickPart(button) {
    if (draft || action) return false;
    const part=button.dataset.part;
    const [w,d,h]=robotParts[part].size;
    action={kind:'place',part:{part,id:0,x:0,y:0,z:0,w,d,h},visible:false};
    confirmButton(button);
    hint.textContent='Release in the workspace to place the '+part.toLowerCase()+'.';
    return true;
  }
  function snapAt(p,exclude) {
    let closest=18, hit=null;
    for (const b of blocks.filter(b=>b!==exclude)) for (const a of anchors(b)) {
      const screen=point(a.x,a.y,a.z), dist=Math.hypot(screen.x-p.x,screen.y-p.y);
      if (dist<closest) { closest=dist; hit={...a,owner:b}; }
    }
    return hit;
  }
  function previewPlacement(p,target) {
    action.visible=scene.contains(target);
    snap=action.visible?snapAt(p,null):null;
    const b=action.part, pos=ground(p);
    Object.assign(b,snap?mate(b,snap):{x:pos.x-b.w/2,y:pos.y-b.d/2,z:0});
    render();
  }
  function releasePlacement(p,target) {
    previewPlacement(p,target);
    if (action.visible) {
      const b=action.part;
      b.id=nextId++; blocks.push(b); selected=b; drawing=false;
      groupcadUndo.push('place '+b.part,()=>{
        blocks.splice(blocks.indexOf(b),1);
        if (selected===b) selected=null;
        sync();
      });
    }
    action=null; snap=null; sync();
  }
  // Floor grid on z = 0, moving and zooming with the view (so a pan visibly moves the space, not the parts).
  // Spacing grows as you zoom out, keeping lines at least ~22 px apart; every 5th line is stronger.
  function drawGrid() {
    const W=scene.clientWidth, H=scene.clientHeight;
    const corners=[[0,0],[W,0],[0,H],[W,H]].map(([x,y])=>ground({x,y}));
    const minX=Math.min(...corners.map(c=>c.x)), maxX=Math.max(...corners.map(c=>c.x));
    const minY=Math.min(...corners.map(c=>c.y)), maxY=Math.max(...corners.map(c=>c.y));
    let step=10;
    while (step*2*view.zoom<22) step*=2;
    const group=svg('g',{class:'block-grid','pointer-events':'none'});
    const line=(a,b,major)=>{
      const p=point(a.x,a.y,0), q=point(b.x,b.y,0);
      svg('line',{x1:p.x,y1:p.y,x2:q.x,y2:q.y,class:major?'major':''},group);
    };
    for (let x=Math.floor(minX/step)*step; x<=maxX; x+=step) line({x,y:minY},{x,y:maxY},Math.round(x/step)%5===0);
    for (let y=Math.floor(minY/step)*step; y<=maxY; y+=step) line({x:minX,y},{x:maxX,y},Math.round(y/step)%5===0);
    const o=point(0,0,0);
    svg('circle',{cx:o.x,cy:o.y,r:3,class:'origin'},group);
  }
  function render() {
    scene.replaceChildren();
    drawGrid();
    const all=draft ? [...blocks,draft] : [...blocks];
    if (action?.kind==='place' && action.visible) all.push(action.part);
    for (const player of team.players) {
      const drag=player.drag;
      if (drag?.kind==='place' && drag.visible) all.push(drag.block);
    }
    all.sort((a,b)=>(a.x+a.w/2+a.y+a.d/2+a.z+a.h/2)-(b.x+b.w/2+b.y+b.d/2+b.z+b.h/2));
    for (const b of all) {
      const holder=team.players.find(p=>p.drag?.block===b);
      const ink=holder?.color || b.owner?.color || (b===selected || b===action?.part ? '#ffb367':null);
      const {x,y,z,w,d,h}=b;
      if (b.part) { partGeometry(b,point,scene,ink); continue; }
      const cap=[[x,y],[x+w,y],[x+w,y+d],[x,y+d]].map(([u,v])=>point(u,v,z+h));
      const low=[[x+w,y],[x+w,y+d],[x,y+d]].map(([u,v])=>point(u,v,z));
      const faces=[[cap[1],cap[2],low[1],low[0]],[cap[2],cap[3],low[2],low[1]],cap];
      faces.forEach((face,i)=>svg('polygon',{
        points:face.map(p=>p.x+','+p.y).join(' '), fill:['#264553','#345765','#496b79'][i],
        stroke:ink || (b===selected || b===draft ? '#55d7ee':'#8899a8'),'data-id':b.id
      }));
    }
    const teamDrags=team.players.map(p=>p.drag).filter(Boolean);
    if (teamDrags.some(d=>d.block) || (action?.kind==='move' && action.moved) || (action?.kind==='place' && action.visible)) {
      for (const b of blocks.filter(b=>!teamDrags.some(d=>d.block===b) && (action?.kind!=='move' || b!==selected))) for (const a of anchors(b)) {
        const p=point(a.x,a.y,a.z);
        const hot=[snap,...teamDrags.map(d=>d.snap)].some(hit=>hit?.owner===b && hit.key===a.key);
        svg('circle',{cx:p.x,cy:p.y,r:hot?7:4,fill:hot?'#ff9d4d':'#55d7ee','pointer-events':'none'});
      }
    }
  }
  function sync() {
    const b=draft || selected;
    form.querySelector('#drawBlock').setAttribute('aria-pressed', String(drawing));
    for (const key of fields) {
      form.elements[key].disabled=!b;
      form.elements[key].value=b?.[key] ?? '';
    }
    for (const button of tiles.children) button.disabled=Boolean(draft);
    form.querySelector('#applyBlock').disabled=!b;
    form.querySelector('#applyBlock').textContent=draft?'Extrude':'Apply size';
    hint.textContent=draft?'Set height and choose Extrude.':drawing?'Drag two opposite corners of the footprint.':
      'Drag a part onto a cyan point to snap · Drag empty space to pan · Flick fingers open/shut or scroll to zoom · Draw block to add one';
    render();
  }
  function cancelAction() {
    if (action?.kind==='move') Object.assign(selected,action.origin);
    if (action?.kind==='pan') Object.assign(view,action.origin);
    if (action?.kind==='draw') draft=null;
    action=null; snap=null;
    sync();
  }
  function start(p,id) {
    if (action) return;
    if (team.players.some(p=>p.drag && p.drag.block.id===Number(id))) return;
    if (drawing) {
      action={kind:'draw',start:ground(p)};
      draft={id:0,...action.start,z:0,w:1,d:1,h:0};
    } else {
      selected=blocks.find(b=>b.id===Number(id));
      if (selected) action={kind:'move',start:p,origin:{x:selected.x,y:selected.y,z:selected.z},moved:false};
      else action={kind:'pan',start:p,origin:{...view}};
    }
    sync();
  }
  function move(p) {
    if (!action) return;
    if (action.kind==='pan') { panTo(action.start,action.origin,p); hint.textContent='Panning the view'; return; }
    if (action.kind==='draw') {
      const end=ground(p), a=action.start;
      Object.assign(draft,{x:Math.min(a.x,end.x),y:Math.min(a.y,end.y),
        w:Math.min(500,Math.max(1,Math.round(Math.abs(end.x-a.x)))),
        d:Math.min(500,Math.max(1,Math.round(Math.abs(end.y-a.y))))});
      sync();
    } else {
      if (!action.moved && Math.hypot(p.x-action.start.x,p.y-action.start.y)<4) return;
      action.moved=true;
      const from=ground(action.start), to=ground(p);
      Object.assign(selected,{x:action.origin.x+to.x-from.x,y:action.origin.y+to.y-from.y,z:action.origin.z});
      snap=snapAt(p,selected);
      if (snap) Object.assign(selected,mate(selected,snap));
      hint.textContent=snap?'Snap · '+snap.key+' of block '+snap.owner.id:'Aim at a cyan point to join blocks.';
      render();
    }
  }
  function finish() {
    if (!action) return;
    if (action.kind==='pan') { action=null; sync(); return; }
    if (action.kind==='draw') {
      if (draft.w<2 || draft.d<2) draft=null;
      else { drawing=false; draft.h=15; }
    } else if (action.moved) {
      const b=selected, original=action.origin;
      groupcadUndo.push('move block',()=>{Object.assign(b,original); sync();});
    }
    action=null; snap=null; sync();
  }
  form.onsubmit=e=>{
    e.preventDefault();
    const b=draft || selected;
    if (!b || action || team.players.some(p=>p.drag?.block===b)) return;
    confirmButton(form.querySelector('#applyBlock'));
    const previous={w:b.w,d:b.d,h:b.h};
    for (const key of fields) b[key]=form.elements[key].valueAsNumber;
    if (draft) {
      b.id=nextId++; blocks.push(b); selected=b; draft=null;
      groupcadUndo.push('add block',()=>{
        blocks.splice(blocks.indexOf(b),1);
        if (selected===b) selected=null;
        drawing=false; sync();
      });
    } else groupcadUndo.push('resize block',()=>{Object.assign(b,previous); sync();});
    sync();
  };
  let confirmationTimer;
  let confirmedButton;
  function confirmButton(button) {
    clearTimeout(confirmationTimer);
    confirmedButton?.classList.remove('confirmed');
    confirmedButton=button;
    button.classList.add('confirmed');
    confirmationTimer=setTimeout(()=>button.classList.remove('confirmed'),650);
  }
  form.querySelector('#drawBlock').onclick=e=>{
    confirmButton(e.currentTarget);
    cancelAction(); selected=null; draft=null; drawing=true; sync();
  };
  function local(e) {
    const r=scene.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top};
  }
  tiles.onpointerdown=e=>{
    const button=e.target.closest('button:enabled');
    if (button && e.isPrimary && e.button===0 && pickPart(button)) {
      tiles.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
  };
  tiles.onpointermove=e=>{
    if (tiles.hasPointerCapture(e.pointerId) && action?.kind==='place')
      previewPlacement(local(e),document.elementFromPoint(e.clientX,e.clientY));
  };
  tiles.onpointerup=e=>{
    if (tiles.hasPointerCapture(e.pointerId) && action?.kind==='place')
      releasePlacement(local(e),document.elementFromPoint(e.clientX,e.clientY));
  };
  tiles.onpointercancel=()=>{ if (action?.kind==='place') cancelAction(); };
  studio.onpointerdown=e=>e.stopPropagation();
  studio.ondblclick=e=>e.stopPropagation();
  scene.onpointerdown=e=>{
    if (e.button!==0 || !e.isPrimary || draft) return;
    scene.setPointerCapture(e.pointerId); start(local(e),e.target.dataset.id);
  };
  scene.onpointermove=e=>{if(scene.hasPointerCapture(e.pointerId)) move(local(e));};
  scene.onpointerup=e=>{if(scene.hasPointerCapture(e.pointerId)) finish();};
  scene.onpointercancel=cancelAction;
  studio.addEventListener('wheel',e=>{
    if (e.target.closest('#blockTools, #robotTray, #teamPanel, .team-card')) return;
    e.preventDefault();
    zoomAt(Math.exp(-e.deltaY*.0015),local(e));
  },{passive:false});
  scene.ondblclick=()=>{ Object.assign(view,{zoom:1,panX:0,panY:0}); render(); };
  document.querySelector('.tool-tabs').addEventListener('click',()=>{
    team.reset();
    window.blockHand(null);
    cancelAction();
    studio.hidden=document.querySelector('.tool.active').dataset.tool!=='Block CAD';
    if (!studio.hidden) sync();
  });
  document.addEventListener('keydown',e=>{
    if (studio.hidden || e.key!=='Escape') return;
    team.reset(); cancelAction(); draft=null; drawing=false; sync();
  });
  new ResizeObserver(render).observe(scene);
  let handDown=false, armed=false, openFrames=0, aim=null;
  let hoveredControl=null;
  function highlight(control) {
    if (control===hoveredControl) return;
    hoveredControl?.classList.remove('finger-hover');
    hoveredControl=control;
    hoveredControl?.classList.add('finger-hover');
  }
  window.blockHand=(hand)=>{
    if (!hand) {
      if (handDown) cancelAction();
      highlight(null);
      document.querySelector('#handCursor').hidden=true;
      handDown=armed=false; return;
    }
    let p={x:hand.point.x*scene.clientWidth,y:hand.point.y*scene.clientHeight};
    // The fingertip slides toward the thumb as a pinch closes: keep aiming where it was while the hand was open.
    if (!handDown) {
      if (hand.pinch>=.55) aim={...p};
      else if (aim && Math.hypot(p.x-aim.x,p.y-aim.y)<30) p={...aim};
    }
    // Flick all fingers open / snap them shut to zoom (about the pointer). A flick or a fist never arms a pinch.
    const zooming=hand.zoom?.zooming;
    if (hand.zoom?.factor && hand.zoom.factor!==1 && !handDown) zoomAt(hand.zoom.factor,p);
    if (zooming || hand.open<1.3) armed=false;
    openFrames=hand.pinch>.43 ? openFrames+1 : 0;
    const cursor=document.querySelector('#handCursor');
    cursor.hidden=false; cursor.style.left=p.x+'px'; cursor.style.top=p.y+'px';
    const r=scene.getBoundingClientRect();
    const x=r.left+p.x, y=r.top+p.y;
    const target=document.elementFromPoint(x,y);
    let control=target?.closest('#blockTools button:enabled, #blockTools input:enabled, #robotTiles button:enabled');
    // Keep the highlighted target through a small fingertip shift while closing.
    if (!control && hoveredControl && !hoveredControl.disabled && hand.pinch<.55) {
      const box=hoveredControl.getBoundingClientRect();
      if (x>=box.left-10 && x<=box.right+10 && y>=box.top-10 && y<=box.bottom+10) control=hoveredControl;
    }
    highlight(handDown || action ? null : control);
    if (hand.pinch>.43) {
      // Let go only after two open frames in a row: one noisy frame shouldn't drop what you're holding.
      if (handDown && openFrames<2) { if (action?.kind==='place') previewPlacement(p,target); else move(p); }
      else {
        if (handDown && action?.kind==='place') releasePlacement(p,target);
        else if (handDown) finish();
        handDown=false;
        if (!zooming && hand.open>=1.3) armed=true;
      }
    } else if (armed && !handDown && hand.pinch<.30 && !action) {
      armed=false;
      if (hoveredControl) {
        if (hoveredControl.dataset.part) handDown=pickPart(hoveredControl);
        else if (hoveredControl.tagName==='INPUT') {
          hoveredControl.focus();
          hoveredControl.select();
        } else hoveredControl.click();
      } else if (!draft && scene.contains(target)) {
        start(p,target.dataset.id); handDown=true;
      }
    } else if (handDown && action?.kind==='place') previewPlacement(p,target);
    else if (handDown) move(p);
    cursor.classList.toggle('pinched',handDown);
  };
  let teamDirty=false;
  const team=createBlockTeam(studio,scene,{
    grab(player,p,target) {
      const button=target?.closest('#robotTiles button:enabled');
      const control=target?.closest('#blockTools button:enabled');
      if (control) { control.click(); return; }
      const field=target?.closest('#blockTools input:enabled');
      if (field) { field.focus(); field.select(); return; }
      // Drawing a new footprint on empty ground works as it does for one person (one drawing at a time).
      if (scene.contains(target) && !target.dataset.id && drawing && !draft && !action) {
        start(p);
        if (action?.kind==='draw') player.drag={kind:'shared'};
        return;
      }
      // Pinching empty space pans the view (one person at a time).
      if (scene.contains(target) && !target.dataset.id) {
        if (action?.kind==='pan' || team.players.some(o=>o.drag?.kind==='pan')) return;
        player.drag={kind:'pan',start:p,origin:{...view}};
        return;
      }
      if (button) {
        const part=button.dataset.part;
        const [w,d,h]=robotParts[part].size;
        player.drag={kind:'place',block:{part,id:0,x:0,y:0,z:0,w,d,h},visible:false};
        confirmButton(button);
      } else if (scene.contains(target)) {
        const b=blocks.find(b=>b.id===Number(target.dataset.id));
        if (!b) return;
        const holder=team.players.find(other=>other.drag?.block===b);
        if (holder || (action?.kind==='move' && selected===b)) { team.flash(player,(holder?holder.name:'Someone')+' is holding it'); return; }
        // Each person moves their own parts; parts nobody placed by hand (mouse, earlier) are free for anyone.
        if (b.owner && b.owner!==player) { team.flash(player,b.owner.name+'’s part'); return; }
        player.drag={kind:'move',block:b,start:p,origin:{x:b.x,y:b.y,z:b.z},visible:true};
      }
      teamDirty=true;
    },
    move(player,p,target) {
      if (player.drag.kind==='pan') { panTo(player.drag.start,player.drag.origin,p); hint.textContent=player.name+' is panning the view'; }
      else if (player.drag.kind==='shared') move(p);
      else teamMove(player,p,target);
    },
    release(player,p,target) {
      if (player.drag.kind==='pan') { player.drag=null; return; }
      if (player.drag.kind==='shared') { move(p); finish(); player.drag=null; return; }
      teamMove(player,p,target);
      const {block,kind,origin,visible}=player.drag;
      if (!visible) { cancelTeamDrag(player); return; }
      if (kind==='place') {
        block.id=nextId++; block.owner=player;
        blocks.push(block); drawing=false;
        groupcadUndo.push(player.name+' · place '+block.part,()=>{
          blocks.splice(blocks.indexOf(block),1);
          if (selected===block) selected=null;
          sync();
        });
      } else if (block.x!==origin.x || block.y!==origin.y || block.z!==origin.z) {
        groupcadUndo.push(player.name+' · move block',()=>{Object.assign(block,origin); sync();});
      }
      player.drag=null;
      if (!action && !draft) selected=block;
      sync();
    },
    cancel:cancelTeamDrag,
    // A removed player's parts become free for anyone.
    zoom(factor,p){ zoomAt(factor,p); },
    playerRemoved(player){ for (const b of blocks) if (b.owner===player) b.owner=null; },
    paint(force){ if (teamDirty || force) { render(); teamDirty=false; } }
  });
  function cancelTeamDrag(player) {
    const drag=player.drag;
    if (drag.kind==='shared') { player.drag=null; cancelAction(); return; }
    if (drag.kind==='pan') { player.drag=null; return; }
    if (drag.kind==='move') Object.assign(drag.block,drag.origin);
    player.drag=null; render();
  }
  function teamMove(player,p,target) {
    const d=player.drag, b=d.block;
    d.visible=scene.contains(target);
    d.snap=null;
    if (d.visible) {
      const to=ground(p);
      if (d.kind==='move') {
        const from=ground(d.start);
        Object.assign(b,{x:d.origin.x+to.x-from.x,y:d.origin.y+to.y-from.y,z:d.origin.z});
      } else Object.assign(b,{x:to.x-b.w/2,y:to.y-b.d/2,z:0});
      if (d.kind==='place' || Math.hypot(p.x-d.start.x,p.y-d.start.y)>4) d.snap=snapAt(p,b);
      if (d.snap) Object.assign(b,mate(b,d.snap));
    }
    teamDirty=true;
  }
  window.addEventListener('groupcad-before-undo',e=>{
    if (team.players.some(p=>p.drag)) { team.reset(); e.preventDefault(); }
  });
  window.addEventListener('gesture-camera-stop',()=>window.blockHand(null));
})();
