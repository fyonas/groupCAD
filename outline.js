// Trace the outside of a contrasting object against a plain background.
function traceObjectOutline({data, width, height}) {
  const border = [[], [], []];
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (x > 2 && y > 2 && x < width-3 && y < height-3) continue;
      border.forEach((channel,c) => channel.push(data[4*(y*width+x)+c]));
    }
  }
  const bg = border.map(channel => channel.sort((a,b)=>a-b)[channel.length >> 1]);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = Math.hypot(data[4*i]-bg[0],data[4*i+1]-bg[1],data[4*i+2]-bg[2]) > 76;
  }
  const stride = width + 1;
  const edges = new Map();
  function edge(a,b) {
    if (!edges.has(a)) edges.set(a,[]);
    edges.get(a).push(b);
  }
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i/width), a = y*stride+x;
    if (!mask[i-width]) edge(a,a+1);
    if (x === width-1 || !mask[i+1]) edge(a+1,a+1+stride);
    if (!mask[i+width]) edge(a+1+stride,a+stride);
    if (!x || !mask[i-1]) edge(a+stride,a);
  }
  let best = [], maxArea = width*height*.012;
  while (edges.size) {
    const start = edges.keys().next().value;
    let at = start, area = 0, clipped = false;
    const loop = [];
    do {
      const nexts = edges.get(at);
      if (!nexts) break;
      const next = nexts.pop();
      if (!nexts.length) edges.delete(at);
      const x = at%stride, y = Math.floor(at/stride);
      clipped ||= x===0 || y===0 || x===width || y===height;
      loop.push([x,y]);
      area += (x*Math.floor(next/stride)-y*(next%stride))/2;
      at = next;
    } while (at !== start);
    if (!clipped && area > maxArea) { best = loop; maxArea = area; }
  }
  if (!best.length) return [];
  // Average short runs of boundary pixels before fitting. The window follows the
  // contour so concave features remain part of the silhouette.
  const span = Math.sqrt(maxArea);
  const radius = Math.max(2, Math.min(8, Math.round(span * .045)));
  const smooth = best.map((_, i) => {
    let x = 0, y = 0;
    for (let j = -radius; j <= radius; j++) {
      const p = best[(i + j + best.length) % best.length];
      x += p[0]; y += p[1];
    }
    return [x / (2*radius+1), y / (2*radius+1)];
  });
  function simplify(path) {
    const [x,y] = path[0], [ex,ey] = path.at(-1);
    const dx=ex-x, dy=ey-y;
    let split=0, farthest=Math.max(2.4, span * .022);
    for (let i=1; i<path.length-1; i++) {
      const [px,py]=path[i];
      const t=Math.max(0,Math.min(1,((px-x)*dx+(py-y)*dy)/(dx*dx+dy*dy || 1)));
      const gap=Math.hypot(px-x-t*dx,py-y-t*dy);
      if (gap>farthest) { farthest=gap; split=i; }
    }
    return split ? simplify(path.slice(0,split+1)).slice(0,-1).concat(simplify(path.slice(split))) : [path[0],path.at(-1)];
  }
  // Split at distant supports so the arbitrary first boundary pixel cannot
  // introduce a kink halfway along a straight edge.
  function farthestFrom(point) {
    let index = 0, longest = -1;
    smooth.forEach(([x,y], i) => {
      const distance = Math.hypot(x-point[0], y-point[1]);
      if (distance > longest) { index = i; longest = distance; }
    });
    return index;
  }
  const first = farthestFrom(smooth[0]), second = farthestFrom(smooth[first]);
  const ring = smooth.slice(first).concat(smooth.slice(0,first));
  const mid = (second - first + ring.length) % ring.length;
  const corners = simplify(ring.slice(0,mid+1)).slice(0,-1)
    .concat(simplify(ring.slice(mid).concat([ring[0]])).slice(0,-1));
  if (corners.length < 3) return [];

  // Fit each long side to the middle of its observed boundary run, clear of
  // corner curvature. Intersect neighboring fitted lines to recover the apex.
  const sides = corners.map((a,i) => {
    const b = corners[(i+1)%corners.length];
    const dx=b[0]-a[0], dy=b[1]-a[1], length=Math.hypot(dx,dy);
    const samples = smooth.filter(([x,y]) => {
      const t=((x-a[0])*dx+(y-a[1])*dy)/(length*length);
      return t>.18 && t<.82 && Math.abs((x-a[0])*dy-(y-a[1])*dx)/length < Math.max(3,span*.03);
    });
    if (samples.length < 4) return {x:a[0],y:a[1],dx:dx/length,dy:dy/length};
    const x=samples.reduce((s,p)=>s+p[0],0)/samples.length;
    const y=samples.reduce((s,p)=>s+p[1],0)/samples.length;
    let xx=0, xy=0, yy=0;
    for (const [px,py] of samples) { xx+=(px-x)**2; xy+=(px-x)*(py-y); yy+=(py-y)**2; }
    const angle=.5*Math.atan2(2*xy,xx-yy);
    return {x,y,dx:Math.cos(angle),dy:Math.sin(angle)};
  });
  const fitted = corners.map((p,i) => {
    const a=sides[(i+sides.length-1)%sides.length], b=sides[i];
    const cross=a.dx*b.dy-a.dy*b.dx;
    if (Math.abs(cross)<.12) return p;
    const t=((b.x-a.x)*b.dy-(b.y-a.y)*b.dx)/cross;
    const q=[a.x+t*a.dx,a.y+t*a.dy];
    return Math.hypot(q[0]-p[0],q[1]-p[1])<Math.max(5,span*.13) ? q : p;
  });
  return fitted.flatMap(([x,y],i) => {
    const prev=fitted[(i+fitted.length-1)%fitted.length], next=fitted[(i+1)%fitted.length];
    const before=Math.hypot(prev[0]-x,prev[1]-y), after=Math.hypot(next[0]-x,next[1]-y);
    if (!before || !after) return [[x,y]];
    const u=[(prev[0]-x)/before,(prev[1]-y)/before], v=[(next[0]-x)/after,(next[1]-y)/after];
    const angle=Math.acos(Math.max(-1,Math.min(1,u[0]*v[0]+u[1]*v[1])));
    if (angle<.35 || angle>3.08) return [[x,y]];
    let gap=Infinity;
    for (const p of best) gap=Math.min(gap,Math.hypot(p[0]-x,p[1]-y));
    // A sharp intersection reaches the observed silhouette. Shallow turns
    // usually subdivide one broad curve and can share longer tangent blends.
    if (gap<1.7 && angle<2.25) return [[x,y]];
    const trim=Math.min(.48*before,.48*after,angle>2.25 ? Infinity : gap/Math.tan((Math.PI-angle)/4));
    const weight=Math.sin(angle/2);
    const points=[];
    for(let k=0;k<=6;k++) {
      const t=k/6, a=(1-t)**2, b=t*t, den=a+2*weight*t*(1-t)+b;
      points.push([x+trim*(a*u[0]+b*v[0])/den,y+trim*(a*u[1]+b*v[1])/den]);
    }
    return points;
  });
}

(() => {
  const get = id => document.getElementById(id);
  const dialog=get('outlineEditor'), photo=get('outlinePhoto'), form=get('outlineForm');
  const ctx=photo.getContext('2d',{willReadFrequently:true}), help=get('outlineHelp');
  const video=get('cameraMirror'), sketch=get('gestureSketch');
  let pending, editing;
  function capture() {
    pending=null;
    get('outlineApply').disabled=true;
    ctx.clearRect(0,0,photo.width,photo.height);
    if (!video.srcObject || video.readyState<2) {
      help.textContent='Close this panel and start the camera first.';
      return;
    }
    photo.width=256; photo.height=Math.max(1,Math.round(256*video.videoHeight/video.videoWidth));
    ctx.drawImage(video,0,0,photo.width,photo.height);
    const points=traceObjectOutline(ctx.getImageData(0,0,photo.width,photo.height));
    if (points.length<3) {
      help.textContent='Center one object against a contrasting plain background. Leave a clear border and retake.';
      return;
    }
    ctx.beginPath();
    points.forEach(([x,y],i)=>i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    ctx.closePath(); ctx.strokeStyle='#52edda'; ctx.lineWidth=2; ctx.stroke();
    const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
    const left=Math.min(...xs), top=Math.min(...ys);
    const w=Math.max(...xs)-left, h=Math.max(...ys)-top;
    pending={points:points.map(([x,y])=>[(x-left)/w-.5,(y-top)/h-.5]),ratio:h/w};
    form.elements.width.value='';
    form.elements.height.value='';
    help.textContent='Check the outline. Enter its real width to set scale. Adjust the height if needed.';
    get('outlineApply').disabled=false;
  }
  form.elements.width.oninput=()=>{
    if (pending && !editing && form.elements.width.valueAsNumber>0)
      form.elements.height.value=Math.max(.1,+(form.elements.width.valueAsNumber*pending.ratio).toFixed(2));
  };
  function applySize(record,w,h) {
    record.w=w; record.h=h;
    const vertices=record.points.map(([x,y])=>[500+x*w*record.kx,500+y*h*record.ky]);
    record.lines.forEach((line,i)=>{
      const a=vertices[i], b=vertices[(i+1)%vertices.length];
      for (const [key,val] of Object.entries({x1:a[0],y1:a[1],x2:b[0],y2:b[1]})) line.setAttribute(key,val);
    });
    if (record.face) {
      record.face.vertices=vertices;
      for (const cap of [record.face.polygon,record.face.lid]) cap.setAttribute('points',vertices.join(' '));
      profiles.render(record.face,record.face.depth);
    }
    record.item.textContent='Outline · '+w+' × '+h+' mm';
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const w=form.elements.width.valueAsNumber, h=form.elements.height.valueAsNumber;
    if (editing) {
      const record=editing, old=[record.w,record.h];
      applySize(record,w,h);
      groupcadUndo.push('outline dimensions',()=>applySize(record,...old));
    } else if (pending) {
      document.querySelector('[data-tool="Sketch"]').click();
      const bounds=sketch.getBoundingClientRect();
      const scale=Math.min(bounds.width*.55/w,bounds.height*.55/h,4);
      const record={...pending,kx:scale*1000/bounds.width,ky:scale*1000/bounds.height,
        item:document.createElement('button'), lines:pending.points.map(()=>{
          const line=document.createElementNS('http://www.w3.org/2000/svg','line');
          sketch.append(line);
          return line;
        })};
      applySize(record,w,h);
      record.face=profiles.closeLoop(record.lines.at(-1));
      // closeLoop may traverse edges in reverse order. Both caps share the refreshed winding.
      applySize(record,w,h);
      record.item.className='timeline-item';
      record.item.title='Edit captured outline dimensions';
      document.querySelector('.timeline').append(record.item);
      record.item.onclick=()=>{
        if (record.lines.some(line=>!line.isConnected)) {
          document.getElementById('commandText').textContent='Restore erased outline edges before resizing.';
          return;
        }
        editing=record; pending=null;
        photo.hidden=true; get('outlineRetake').hidden=true;
        help.textContent='Edit the overall dimensions of this outline.';
        form.elements.width.value=record.w; form.elements.height.value=record.h;
        get('outlineApply').disabled=false; get('outlineApply').textContent='Apply dimensions';
        dialog.showModal();
      };
      groupcadUndo.push('captured outline',()=>{
        record.lines.forEach(line=>profiles.removeLine(line));
        record.item.remove();
      });
    }
    dialog.close();
  };
  get('captureOutline').onclick=()=>{
    editing=null; photo.hidden=false; get('outlineRetake').hidden=false;
    get('outlineApply').textContent='Place sketch';
    dialog.showModal(); capture();
  };
  get('outlineRetake').onclick=capture;
  get('outlineCancel').onclick=()=>dialog.close();
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.addEventListener('keyup',event=>event.stopPropagation());
})();
