// Normalized component geometry shared by the palette previews and assembly.
const robotParts = (() => {
  const prism = (profile, x0, x1) => {
    const end = profile.map(([y,z]) => [x1,y,z]);
    const start = profile.map(([y,z]) => [x0,y,z]);
    const faces = [end];
    for (let i=0; i<profile.length; i++) {
      const j=(i+1)%profile.length;
      const dy=profile[j][0]-profile[i][0], dz=profile[j][1]-profile[i][1];
      if (dz-1.15*dy>0) faces.push([start[i],start[j],end[j],end[i]]);
    }
    return faces;
  };
  const box = (x,y,z,w,d,h) => prism([[y,z],[y+d,z],[y+d,z+h],[y,z+h]],x,x+w);
  const cylinder = (x0,x1,y,z,ry,rz) => prism(Array.from({length:24},(_,i)=>{
    const a=i*Math.PI/12;
    return [y+ry*Math.cos(a),z+rz*Math.sin(a)];
  }),x0,x1);
  const frame = t => [
    ...box(0,0,0,1,t,1), ...box(0,t,0,t,1-2*t,1),
    ...box(1-t,t,0,t,1-2*t,1), ...box(0,1-t,0,1,t,1)
  ];
  const parts = {
    Chassis: [[80,68,6],'#82939d',frame(.09)],
    Bumper: [[92,80,10],'#496ac2',frame(.11)],
    Intake: [[52,25,20],'#78aa66',[
      ...box(0,0,0,.09,1,1), ...cylinder(.09,.91,.23,.54,.19,.29),
      ...cylinder(.09,.91,.76,.38,.19,.29), ...box(.91,0,0,.09,1,1)]],
    Roller: [[46,10,10],'#56a5a4',cylinder(0,1,.5,.5,.5,.5)],
    Tube: [[54,8,8],'#9aa8b6',[
      ...box(0,0,0,1,1,.12), ...box(0,0,.12,1,.12,.76),
      ...box(0,.88,.12,1,.12,.76), ...box(0,0,.88,1,1,.12)]],
    Hook: [[5,17,29],'#d19853',prism([[0,0],[.74,0],[1,.4],[.78,.49],[.58,.21],[.24,.21],[.24,1],[0,1]],0,1)],
    Motor: [[22,16,16],'#a9806b',[
      ...cylinder(0,.76,.5,.5,.5,.5), ...cylinder(.76,.84,.5,.5,.4,.4),
      ...cylinder(.84,1,.5,.5,.14,.14)]]
  };
  return Object.fromEntries(Object.entries(parts).map(([name,[size,color,faces]])=>[name,{size,color,faces}]));
})();
