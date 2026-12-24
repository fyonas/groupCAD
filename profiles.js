// Sketch coordinates use the same 1000 x 1000 viewBox as the line tool.
const profiles = (() => {
  const frame = document.querySelector('.model-frame');
  const faces = new Map();
  const ns = 'http://www.w3.org/2000/svg';

  function ends(line) {
    return [1, 2].map(i => ['x','y'].map(axis =>
      Math.round(Number(line.getAttribute(axis + i)) * 100) / 100).join(','));
  }

  function closeLoop(line) {
    const sketch=line.ownerSVGElement;
    const layer=sketch.parentElement;
    const [start, end] = ends(line);
    const neighbors = new Map();
    for (const other of sketch.querySelectorAll('line')) {
      if (other === line) continue;
      const [a,b] = ends(other);
      for (const [from,to] of [[a,b],[b,a]]) {
        if (!neighbors.has(from)) neighbors.set(from, []);
        neighbors.get(from).push(to);
      }
    }
    const parents = new Map([[start,null]]);
    const queue = [start];
    for (let i = 0; i < queue.length && !parents.has(end); i++) {
      for (const next of neighbors.get(queue[i]) || []) {
        if (parents.has(next)) continue;
        parents.set(next,queue[i]);
        queue.push(next);
      }
    }
    if (!parents.has(end)) return;
    const vertices = [];
    for (let key = end; key !== null; key = parents.get(key)) vertices.push(key.split(',').map(Number));
    if (vertices.length < 3) return;
    const twiceArea = vertices.reduce((sum, [x,y], i) => {
      const [nx,ny] = vertices[(i+1) % vertices.length];
      return sum + x*ny - y*nx;
    },0);
    if (Math.abs(twiceArea) < 1) return;
    const polygon = document.createElementNS(ns,'polygon');
    polygon.setAttribute('points',vertices.join(' '));
    polygon.classList.add('profile');
    sketch.prepend(polygon);
    const top = sketch.cloneNode(false);
    top.removeAttribute('id');
    top.setAttribute('class','profile-cap');
    const lid = polygon.cloneNode(false);
    top.append(lid);
    layer.append(top);
    const walls = vertices.map(() => {
      const wall = document.createElement('div');
      wall.className = 'profile-wall';
      layer.append(wall);
      return wall;
    });
    const face = {line, sketch, layer, polygon, vertices, top, lid, walls, depth:0};
    faces.set(polygon,face);
    faces.set(lid,face);
    render(face,0);
    return face;
  }

  function render(face,depth) {
    face.depth = depth;
    face.top.style.display = depth ? 'block' : 'none';
    face.top.style.transform = 'translateZ(' + depth + 'px)';
    const w = frame.clientWidth / 1000, h = frame.clientHeight / 1000;
    face.vertices.forEach(([x,y],i) => {
      const [nx,ny] = face.vertices[(i+1) % face.vertices.length];
      const dx = (nx-x)*w, dy = (ny-y)*h;
      Object.assign(face.walls[i].style,{
        display:depth ? 'block' : 'none', left:x*w+'px', top:y*h+'px',
        width:Math.hypot(dx,dy)+'px', height:depth+'px',
        transform:'rotateZ('+Math.atan2(dy,dx)+'rad) rotateX(90deg)'
      });
    });
  }
  new ResizeObserver(() => {
    for (const face of new Set(faces.values())) render(face,face.depth);
  }).observe(frame);

  function removeLine(line) {
    for (const face of faces.values()) {
      if (face.line !== line) continue;
      faces.delete(face.polygon);
      faces.delete(face.lid);
      for (const node of [face.polygon,face.top,...face.walls]) node.remove();
      break;
    }
    line?.remove();
  }
  // Erase one line and every face that uses it as an edge. Returns a function that puts all of it back (for undo).
  function eraseLine(line) {
    const [a, b] = ends(line);
    const key = ([x, y]) => Math.round(x * 100) / 100 + ',' + Math.round(y * 100) / 100;
    const gone = [...new Set(faces.values())].filter(face => face.line === line || (face.sketch===line.ownerSVGElement && face.vertices.some((v, i) => {
      const p = key(v), q = key(face.vertices[(i + 1) % face.vertices.length]);
      return (p === a && q === b) || (p === b && q === a);
    })));
    for (const face of gone) {
      faces.delete(face.polygon);
      faces.delete(face.lid);
      for (const node of [face.polygon, face.top, ...face.walls]) node.remove();
    }
    const parent = line.parentNode, next = line.nextSibling;
    line.remove();
    return () => {
      parent.insertBefore(line, next?.parentNode === parent ? next : null);
      for (const face of gone) {
        face.sketch.prepend(face.polygon);
        face.layer.append(face.top, ...face.walls);
        faces.set(face.polygon, face);
        faces.set(face.lid, face);
        render(face, face.depth);
      }
    };
  }
  function hit(point) {
    const rect = viewport.getBoundingClientRect();
    const elements = document.elementsFromPoint(rect.left+point.x*rect.width,rect.top+point.y*rect.height);
    return faces.get(elements.find(el => faces.has(el)));
  }
  return { closeLoop, render, removeLine, eraseLine, hit, hasFaces:() => faces.size > 0 };
})();
