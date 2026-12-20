// Emberline input: keyboard first, mouse-as-stick when the pilot wants it.
// Held keys steer; single presses (camera, pause, restart) are queued so a
// fast tap between frames is never lost.

export function createInput(canvas) {
  const held = new Set();
  const pressedQueue = [];
  const mouse = { x: 0.5, y: 0.5, down: false, stickEnabled: false };
  let anyInputSeen = false;

  function noteInput() { anyInputSeen = true; }

  window.addEventListener('keydown', (event) => {
    noteInput();
    const code = event.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      event.preventDefault();
    }
    if (!event.repeat) pressedQueue.push(code);
    held.add(code);
  });
  window.addEventListener('keyup', (event) => held.delete(event.code));
  window.addEventListener('blur', () => held.clear());

  canvas.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    mouse.x = (event.clientX - rect.left) / rect.width;
    mouse.y = (event.clientY - rect.top) / rect.height;
  });
  canvas.addEventListener('pointerdown', (event) => {
    noteInput();
    mouse.down = true;
    pressedQueue.push('PointerDown');
    const rect = canvas.getBoundingClientRect();
    mouse.x = (event.clientX - rect.left) / rect.width;
    mouse.y = (event.clientY - rect.top) / rect.height;
  });
  window.addEventListener('pointerup', () => { mouse.down = false; });

  function axis(negativeCodes, positiveCodes) {
    let value = 0;
    for (const code of negativeCodes) if (held.has(code)) value -= 1;
    for (const code of positiveCodes) if (held.has(code)) value += 1;
    return value;
  }

  // Pilot intent for this frame: pitch +1 = pull up, roll +1 = bank right.
  function readControls() {
    let pitch = axis(['ArrowDown'], ['ArrowUp']);
    let roll = axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
    const usingMouse = mouse.stickEnabled || mouse.down;
    if (usingMouse && pitch === 0 && roll === 0) {
      roll = clampAxis((mouse.x - 0.5) * 2.4);
      pitch = clampAxis((0.5 - mouse.y) * 2.4);
    }
    return {
      pitch,
      roll,
      rudder: axis(['KeyQ'], ['KeyE']),
      throttleRate: axis(['KeyS', 'ControlLeft', 'ControlRight'], ['KeyW', 'ShiftLeft', 'ShiftRight']),
      brake: held.has('Space'),
    };
  }

  function clampAxis(v) {
    return Math.abs(v) < 0.06 ? 0 : Math.max(-1, Math.min(1, v));
  }

  function consumePressed() {
    const codes = pressedQueue.splice(0, pressedQueue.length);
    return codes;
  }

  return {
    readControls,
    consumePressed,
    mouse,
    get anyInputSeen() { return anyInputSeen; },
  };
}
