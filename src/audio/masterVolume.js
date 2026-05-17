// masterVolume.js
// ----------------
// Tiny shared singleton that lets every audio source in the site —
// SomaFM, Web Audio click bleeps, puck detent ticks, future SFX — read
// the same master-volume value. The TV's volume up/down buttons drive it,
// so any sound that multiplies its output by getMasterVolume() will rise
// and fall together.
//
// Why a module variable instead of React state: most of these sounds are
// fired from imperative click handlers (`playClick()`) that run outside
// React's tree, and we want zero-latency reads. A plain getter on a
// module-scoped variable is the simplest possible API that still lets us
// notify the few places that care (e.g. the OSD bar) on change.
//
// Usage:
//   import { getMasterVolume, setMasterVolume } from './audio/masterVolume';
//   const gainNode = ctx.createGain();
//   gainNode.gain.value = 0.1 * getMasterVolume();
//
// Range: 0.0 .. 1.0. Clamped on every write.

let _volume = 0.6;
const _subscribers = new Set();

export function getMasterVolume() {
  return _volume;
}

export function setMasterVolume(v) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(v) ? v : _volume));
  if (clamped === _volume) return;
  _volume = clamped;
  for (const fn of _subscribers) {
    try { fn(_volume); } catch (_) { /* ignore subscriber errors */ }
  }
}

export function subscribeMasterVolume(fn) {
  _subscribers.add(fn);
  return () => _subscribers.delete(fn);
}
