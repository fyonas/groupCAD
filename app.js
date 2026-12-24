const ui = {
  title: document.querySelector('#stateTitle'), copy: document.querySelector('#stateCopy'), label: document.querySelector('#stateLabel'),
  dot: document.querySelector('#stateDot'), pressure: document.querySelector('#pressure'), squishy: document.querySelector('#squishy'),
  plane: document.querySelector('#targetPlane'), bracket: document.querySelector('#bracket'), command: document.querySelector('#commandText'),
  timeline: document.querySelector('#timelineGhost'), voice: document.querySelector('#voiceText'), mic: document.querySelector('#micButton')
};
let state = 'idle'; let acquired = false;
function setState(next) {
  state = next;
  const states = {
    idle: ['Ready to model', 'Select a top-bar tool, or use the squishy to bring a known physical component into the assembly.', 'IDLE'],
    armed: ['Squishy armed', 'Aim the controller at a known physical component, then acquire “this.”', 'SQUEEZING'],
    acquired: ['Component acquired', 'Now aim the squeezed controller at a CAD face to choose “there.”', 'OBJECT READY'],
    targeting: ['Placement preview', 'Release the squishy to place the bracket. Esc cancels the preview.', 'TARGET LOCKED'],
    placed: ['Component placed', 'The bracket is now an assembly occurrence. Continue modeling or ask to explode it.', 'COMMITTED'],
    exploded: ['Exploded view', 'Inspect a child component, then choose Collapse to restore the assembly.', 'EXPLODED']
  };
  const [title, copy, label] = states[next]; ui.title.textContent = title; ui.copy.textContent = copy; ui.label.textContent = label;
  ui.command.textContent = next === 'idle' ? 'Select a part or hold Space to arm the squishy' : `${label} — ${copy}`;
  ui.plane.classList.toggle('visible', next === 'targeting');
  ui.bracket.classList.toggle('ghost', next === 'targeting');
  ui.bracket.classList.toggle('exploded', next === 'exploded');
  ui.timeline.textContent = next === 'placed' ? 'Place component · L-bracket' : next === 'exploded' ? 'Exploded view · L-bracket' : 'Awaiting placement…';
}
function squeeze(on) { ui.squishy.classList.toggle('squeezed', on); ui.pressure.textContent = on ? '78%' : '0%'; }
document.addEventListener('keydown', (event) => { if (event.code === 'Space' && !event.repeat && state !== 'exploded') { event.preventDefault(); squeeze(true); if (state === 'idle') setState('armed'); } if (event.key === 'Escape') { acquired = false; squeeze(false); setState('idle'); } });
document.addEventListener('keyup', (event) => { if (event.code === 'Space') { squeeze(false); if (state === 'targeting') { setState('placed'); } else if (state === 'armed' || state === 'acquired') setState('idle'); } });
document.querySelector('#acquireButton').addEventListener('click', () => { acquired = true; squeeze(true); setState('acquired'); });
document.querySelector('#cadCanvas').addEventListener('mousemove', (event) => { if (state === 'acquired' || (state === 'armed' && acquired)) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientY > rect.top + rect.height * .28) setState('targeting'); } });
document.querySelector('#explodeButton').addEventListener('click', () => { squeeze(true); setState('exploded'); setTimeout(() => squeeze(false), 300); });
document.querySelectorAll('.tool').forEach((button) => button.addEventListener('click', () => { document.querySelector('.tool.active').classList.remove('active'); button.classList.add('active'); setState('idle'); ui.command.textContent = `${button.dataset.tool} selected — relevant controls will appear when you select geometry.`; }));
ui.mic.addEventListener('click', () => { ui.mic.classList.add('listening'); ui.voice.textContent = 'Listening… “put this there”'; setTimeout(() => { ui.mic.classList.remove('listening'); acquired = true; squeeze(true); setState('targeting'); ui.voice.textContent = 'Recognized: “put this there”'; }, 700); });
setState('idle');

const viewport = document.querySelector('#cadCanvas');
const cameraInset = document.querySelector('.camera-inset');
const cameraVideo = document.querySelector('#cameraMirror');
const cameraToggle = document.querySelector('#cameraToggle');
const cameraStatus = document.querySelector('#cameraStatus');
let cameraRequest = 0;

// Keep preview controls independent of workspace orbit and placement gestures.
for (const type of ['pointerdown', 'mousemove', 'dblclick']) {
  cameraInset.addEventListener(type, event => event.stopPropagation());
}
cameraToggle.addEventListener('keydown', event => event.stopPropagation());
cameraToggle.addEventListener('keyup', event => event.stopPropagation());

function stopCamera(message = 'Camera off') {
  window.dispatchEvent(new Event('gesture-camera-stop'));
  cameraRequest++;
  cameraVideo.srcObject?.getTracks().forEach(track => track.stop());
  cameraVideo.srcObject = null;
  cameraStatus.textContent = message;
  cameraToggle.textContent = 'Start';
  cameraToggle.setAttribute('aria-label', 'Start camera');
}

cameraToggle.addEventListener('click', async () => {
  if (cameraToggle.textContent !== 'Start') return stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) return stopCamera('Try localhost in Safari or Chrome');
  const request = ++cameraRequest;
  cameraStatus.textContent = 'Starting…';
  cameraToggle.textContent = 'Cancel';
  cameraToggle.setAttribute('aria-label', 'Cancel camera request');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      // Scans need detail: ask for HD (hand tracking downsamples on its own).
      video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: false
    });
    if (request !== cameraRequest) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    cameraVideo.srcObject = stream;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (request === cameraRequest) stopCamera('Camera disconnected');
    });
    await cameraVideo.play();
    if (request !== cameraRequest) return;
    cameraStatus.textContent = 'Live';
    cameraToggle.textContent = 'Stop';
    cameraToggle.setAttribute('aria-label', 'Stop camera');
    window.dispatchEvent(new Event('gesture-camera-start'));
  } catch (error) {
    if (request !== cameraRequest) return;
    const messages = {
      NotAllowedError: 'Allow camera access, then retry',
      NotFoundError: 'No camera found',
      NotReadableError: 'Camera busy or unavailable'
    };
    stopCamera(messages[error.name] || 'Could not start camera');
  }
});
window.addEventListener('pagehide', () => stopCamera());
let yaw = -32;
let pitch = -25;
let drag = null;

function showOrientation() {
  viewport.style.setProperty('--yaw', yaw + 'deg');
  viewport.style.setProperty('--pitch', pitch + 'deg');
}

viewport.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || ['armed', 'acquired', 'targeting'].includes(state)) return;
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw, pitch };
  viewport.setPointerCapture(event.pointerId);
});

viewport.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id) return;
  yaw = drag.yaw + (event.clientX - drag.x) * 0.5;
  pitch = Math.max(-90, Math.min(90, drag.pitch - (event.clientY - drag.y) * 0.5));
  showOrientation();
});

viewport.addEventListener('lostpointercapture', () => { drag = null; });
viewport.addEventListener('dblclick', () => {
  yaw = -32;
  pitch = -25;
  showOrientation();
});
