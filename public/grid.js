// The illuminated line grid eases toward the pointer on hover-capable fine pointers without affecting UI behavior.
const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
const fineHover = window.matchMedia('(hover: hover) and (pointer: fine)');

let currentX = window.innerWidth / 2;
let currentY = window.innerHeight / 2;
let targetX = currentX;
let targetY = currentY;
let frame = 0;
let active = false;

function stopLoop() {
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
}

function hideSpotlight() {
  stopLoop();
  document.body?.style.setProperty('--grid-opacity', '0');
}

function followPointer() {
  if (!active) {
    frame = 0;
    return;
  }
  currentX += (targetX - currentX) * 0.14;
  currentY += (targetY - currentY) * 0.14;
  document.body.style.setProperty('--pointer-x', `${currentX}px`);
  document.body.style.setProperty('--pointer-y', `${currentY}px`);
  if (Math.abs(targetX - currentX) + Math.abs(targetY - currentY) > 0.6) {
    frame = requestAnimationFrame(followPointer);
  } else {
    currentX = targetX;
    currentY = targetY;
    document.body.style.setProperty('--pointer-x', `${currentX}px`);
    document.body.style.setProperty('--pointer-y', `${currentY}px`);
    frame = 0;
  }
}

function syncEnabled() {
  const next = !motion.matches && fineHover.matches && !document.hidden;
  if (next === active) return;
  active = next;
  if (!active) hideSpotlight();
}

document.addEventListener('pointermove', (event) => {
  if (!active) return;
  targetX = event.clientX;
  targetY = event.clientY;
  document.body.style.setProperty('--grid-opacity', '.65');
  if (!frame) frame = requestAnimationFrame(followPointer);
}, { passive: true });

document.addEventListener('pointerout', (event) => {
  if (!event.relatedTarget) hideSpotlight();
});

window.addEventListener('blur', hideSpotlight);
document.addEventListener('visibilitychange', syncEnabled);
motion.addEventListener('change', syncEnabled);
fineHover.addEventListener('change', syncEnabled);

if (document.body) syncEnabled();
else document.addEventListener('DOMContentLoaded', syncEnabled, { once: true });
