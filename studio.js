(() => {
  const root=document.documentElement;
  const theme=document.querySelector('#themeToggle');
  function setTheme(dark) {
    root.dataset.theme=dark?'dark':'light';
    theme.setAttribute('aria-pressed',String(dark));
    theme.textContent=dark?'☀ Light':'☾ Dark';
  }
  setTheme(root.dataset.theme==='dark');
  theme.onclick=()=>{
    setTheme(root.dataset.theme!=='dark');
    try { localStorage.setItem('groupcad-v2-theme',root.dataset.theme); } catch {}
  };
  const inspector=document.querySelector('#inspector');
  const toggle=document.querySelector('#inspectorToggle');
  function showInspector(show) {
    inspector.hidden=!show;
    toggle.setAttribute('aria-pressed',String(show));
    root.classList.toggle('inspector-closed',!show);
  }
  showInspector(!matchMedia('(max-width: 850px)').matches);
  toggle.onclick=()=>showInspector(inspector.hidden);
  for (const button of inspector.querySelectorAll('[data-pane]')) button.onclick=()=>{
    const capture=button.dataset.pane==='capture';
    for (const tab of inspector.querySelectorAll('[data-pane]')) tab.setAttribute('aria-pressed',String(tab===button));
    for (const card of inspector.querySelectorAll('section')) card.hidden=capture!==card.matches('.scan-card,.sheet-card');
  };
  const grid=document.querySelector('#gridToggle');
  grid.onclick=()=>{
    const hidden=document.querySelector('#cadCanvas').classList.toggle('grid-hidden');
    grid.setAttribute('aria-pressed',String(!hidden));
  };
})();
