// Shared button-target debug flag + soft-halo texture.
//
// When DEBUG_BUTTON_TARGETS is true, every interactive control in the
// scene renders a subtle yellow halo on top of its normal soft-glow
// indicator so you can see exactly where the hit zones live. The halo
// uses a shared radial-gradient texture (feathered donut) so the edges
// fade out softly rather than terminating in a hard ring.
//
// All consumers read these constants/texture, so the look stays
// consistent across TV buttons, VCR station buttons, VCR radio power,
// hockey puck, and credits-sticker link hitboxes. Set
// DEBUG_BUTTON_TARGETS to false before shipping.
import * as THREE from 'three';

export const DEBUG_BUTTON_TARGETS         = true;

// Visual feel — kept soft and atmospheric. Hover lifts opacity a touch
// so the user gets a gentle "I can interact with this" cue.
// Dimmed 50% from the previous pass (0.16/0.28 → 0.08/0.14) so the
// rings read as a barely-there bloom rather than a hard UI cue.
export const DEBUG_RING_OPACITY           = 0.08;
export const DEBUG_RING_HOVER_OPACITY     = 0.14;
export const DEBUG_RING_COLOR             = '#ffcc44';
// Same yellow as every other ring — the radio-power button used to
// have a warmer orange tint so it stood out for placement, but the
// pass is done and consistency reads better.
export const DEBUG_RING_RADIO_POWER_COLOR = DEBUG_RING_COLOR;

// Soft halo texture — a wide, low-peak radial blur that fades over a
// long tail. The earlier version had a 0.90-alpha peak which read as
// a hard-edged gradient. This profile lowers the peak to ~0.45 and
// extends the outer falloff so the ring feels more like atmospheric
// bloom than a printed outline.
let _softRingTex = null;
export function getSoftRingTexture() {
  if (_softRingTex) return _softRingTex;
  const SIZE = 256;
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const ctx = c.getContext('2d');
  const cx = SIZE / 2;
  const r = SIZE / 2;
  const grad = ctx.createRadialGradient(cx, cx, 0, cx, cx, r);
  grad.addColorStop(0.00, 'rgba(255,255,255,0.00)');  // hollow centre
  grad.addColorStop(0.30, 'rgba(255,255,255,0.00)');  // dead zone
  grad.addColorStop(0.52, 'rgba(255,255,255,0.45)');  // soft peak (was 0.90)
  grad.addColorStop(0.70, 'rgba(255,255,255,0.22)');  // long falloff
  grad.addColorStop(0.86, 'rgba(255,255,255,0.06)');  // bleed tail
  grad.addColorStop(1.00, 'rgba(255,255,255,0.00)');  // fully transparent
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SIZE, SIZE);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  _softRingTex = tex;
  return tex;
}
