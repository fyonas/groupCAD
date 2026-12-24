// One undo history for the whole app: each change that adds to the model pushes how to take itself back.
//   groupcadUndo.push('line', () => …)    then the Undo button or ⌘Z / Ctrl Z undoes the latest.
// Before undoing, a cancelable 'groupcad-before-undo' event lets an unfinished gesture cancel itself instead.
const groupcadUndo = (() => {
  const stack = [];
  const button = document.querySelector('#undoButton');
  const command = document.querySelector('#commandText');

  function update() {
    button.disabled = !stack.length;
    button.title = stack.length ? `Undo ${stack[stack.length - 1].label} (⌘Z)` : 'Nothing to undo';
  }
  function push(label, undo) {
    const item = { label, undo };
    stack.push(item);
    if (stack.length > 200) stack.shift();
    update();
    return item;
  }
  // Take an entry back out without running it (true if it was still there). The caller decides whether to undo it.
  function drop(item) {
    const at = stack.lastIndexOf(item);
    if (at < 0) return false;
    stack.splice(at, 1);
    update();
    return true;
  }
  function undo() {
    if (!window.dispatchEvent(new Event('groupcad-before-undo', { cancelable: true }))) return;
    const item = stack.pop();
    if (!item) return;
    try { item.undo(); } catch (error) { console.warn('Undo failed', error); }
    command.textContent = `Undid ${item.label}`;
    update();
  }

  button.addEventListener('click', undo);
  document.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return;
    if (event.target.closest?.('input, textarea, [contenteditable]')) return;
    event.preventDefault();
    undo();
  });
  update();
  return { push, drop, undo };
})();
window.groupcadUndo = groupcadUndo;
