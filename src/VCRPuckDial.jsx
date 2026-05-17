import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { getMasterVolume } from './audio/masterVolume.js';
import {
  DEBUG_BUTTON_TARGETS,
  DEBUG_RING_OPACITY,
  DEBUG_RING_COLOR,
  getSoftRingTexture,
} from './debug.js';

/**
 * VCRPuckDial
 * -----------
 * Circular sticker mounted directly over the VCR's red dial face.
 * Loads /textures/hockey-puck.webp (or .png) at runtime; if either file is
 * missing it falls back to a procedural canvas texture so the dial still
 * has the right visual flavour without the asset.
 *
 * Mounted as a child of <VCR/> so it inherits all VCR transforms.
 *
 * Interactions (debug):
 *   • hover            — slight emissive brightening
 *   • click            — fires onSpin(+1) (next channel)
 *   • wheel            — fires onSpin(sign(deltaY)) and animates a small
 *                        rotation tick
 *   • OrbitControls do not fight the puck because we stopPropagation on
 *     pointer events.
 *
 * Console logs are emitted for every interaction so wiring can be
 * verified without UI.
 */

// --- Tunables ---
// Position relative to the VCR's local origin (the player is bottom-
// anchored, so y=0 is its floor). These match the visible red dial on
// the right side of vhs_player.glb's front face. After auto-fit the VCR
// is roughly 2.4 × 0.46 × 1.32 (w × h × d), so the dial sits near
// (+0.95, mid-height, just outside the front face at z=+0.66).
// Z pushed significantly forward (was 0.68) — the VCR's painted dial sits
// proud of the player's main front face, so the puck needs to extend out
// past z ≈ 0.85 to be flush with the dial face rather than embedded.
// Y nudged up a touch.
// Pushed forward (z 0.92 → 1.10) so the puck face is flush with the
// front of the right dial knob instead of buried inside the chassis.
// Raised slightly (y 0.36 → 0.42) so the puck no longer pokes below
// the VCR's bottom edge from low angles.
// Moderate nudge: X right by ~half the puck's own width (scale 0.135 →
// 0.5 * diameter ≈ 0.135), Y up by 0.04.
// Final micro-placement pass: nudged UP a touch (0.55 → 0.62) and LEFT a
// touch (0.92 → 0.84) so the puck face lands a little higher on the dial
// and pulls away from the right edge of the VCR.
// Walked back toward the right after going too far inboard:
// 0.84 → 0.82 → 0.70 (too far left) → 0.88.
export const VCR_PUCK_DIAL_POSITION_X      = 0.88;
export const VCR_PUCK_DIAL_POSITION_Y      = 0.62;
export const VCR_PUCK_DIAL_POSITION_Z      = 1.20;
export const VCR_PUCK_DIAL_SURFACE_OFFSET  = 0.006;
export const VCR_PUCK_DIAL_POSITION        = [
  VCR_PUCK_DIAL_POSITION_X,
  VCR_PUCK_DIAL_POSITION_Y,
  VCR_PUCK_DIAL_POSITION_Z,
];
export const VCR_PUCK_DIAL_ROTATION   = [0, 0, 0];
// Shrunk 8% (0.13 → 0.1196) per visual review; the centre of the puck
// stays at VCR_PUCK_DIAL_POSITION_{X,Y,Z}, only its radius changes.
export const VCR_PUCK_DIAL_SCALE      = 0.1196;
// Transparency experiment was reverted — back to fully opaque sticker.
// The weathered character now comes from the texture itself rather than
// from compositing alpha.
export const VCR_PUCK_DIAL_OPACITY    = 1.0;

const PUCK_URL_WEBP = '/textures/hockey-puck.webp';
const PUCK_URL_PNG  = '/textures/hockey-puck.png';

// --- Procedural fallback texture (drawn when no /textures/hockey-puck.* file) ---
function buildFallbackTexture() {
  const SIZE = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  const cx = SIZE / 2, cy = SIZE / 2;

  // Black puck face with a faint highlight ring
  const bgGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, SIZE / 2);
  bgGrad.addColorStop(0, '#1a1a1a');
  bgGrad.addColorStop(0.9, '#000');
  bgGrad.addColorStop(1, '#000');
  ctx.fillStyle = bgGrad;
  ctx.beginPath(); ctx.arc(cx, cy, SIZE / 2, 0, Math.PI * 2); ctx.fill();

  // Inner yellow medallion
  ctx.fillStyle = '#f8c800';
  ctx.beginPath(); ctx.arc(cx, cy, SIZE * 0.32, 0, Math.PI * 2); ctx.fill();

  // Stylised "scorpion" silhouette — abstract blue+cyan shape
  ctx.fillStyle = '#1f4eb5';
  ctx.beginPath();
  ctx.moveTo(cx - SIZE * 0.18, cy + SIZE * 0.04);
  ctx.lineTo(cx - SIZE * 0.06, cy - SIZE * 0.04);
  ctx.lineTo(cx + SIZE * 0.10, cy);
  ctx.lineTo(cx + SIZE * 0.16, cy + SIZE * 0.10);
  ctx.lineTo(cx + SIZE * 0.04, cy + SIZE * 0.16);
  ctx.lineTo(cx - SIZE * 0.10, cy + SIZE * 0.10);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#39f0c8';
  ctx.beginPath();
  ctx.arc(cx + SIZE * 0.12, cy + SIZE * 0.02, SIZE * 0.025, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ff3838';
  ctx.beginPath();
  ctx.arc(cx - SIZE * 0.18, cy + SIZE * 0.02, SIZE * 0.018, 0, Math.PI * 2);
  ctx.fill();

  // Yellow sun-cross border (New Mexico flag motif, simplified)
  ctx.strokeStyle = '#f8c800';
  ctx.lineWidth = SIZE * 0.012;
  ctx.beginPath(); ctx.arc(cx, cy, SIZE * 0.40, 0, Math.PI * 2); ctx.stroke();
  for (let a = 0; a < 4; a++) {
    const ang = a * Math.PI / 2;
    const x = cx + Math.cos(ang) * SIZE * 0.40;
    const y = cy + Math.sin(ang) * SIZE * 0.40;
    ctx.fillStyle = '#f8c800';
    ctx.fillRect(x - 6, y - 18, 12, 36);
    ctx.fillRect(x - 18, y - 6, 36, 12);
  }

  // "NEW MEXICO" arc
  ctx.fillStyle = '#f8c800';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${SIZE * 0.08}px "Helvetica Neue", Arial, sans-serif`;
  const text = 'NEW MEXICO';
  const radius = SIZE * 0.46;
  const angStep = Math.PI / 16;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-Math.PI / 2 - ((text.length - 1) * angStep) / 2);
  for (const ch of text) {
    ctx.save();
    ctx.translate(0, -radius);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    ctx.rotate(angStep);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Try to load WEBP, fallback to PNG, fallback to procedural.
function useResolvedPuckTexture() {
  const [tex, setTex] = useState(() => buildFallbackTexture());

  useEffect(() => {
    const loader = new THREE.TextureLoader();
    let cancelled = false;
    const tryLoad = (url) =>
      new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    (async () => {
      for (const url of [PUCK_URL_WEBP, PUCK_URL_PNG]) {
        try {
          const t = await tryLoad(url);
          if (cancelled) { t.dispose(); return; }
          t.colorSpace = THREE.SRGBColorSpace;
          t.anisotropy = 4;
          setTex((prev) => { prev.dispose?.(); return t; });
          return;
        } catch (_) { /* try next */ }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return tex;
}

// Rotary detent click — soft, tactile, mechanical. Replaces the older
// square-wave "zap" tone. Two-part sound:
//   1. a band-passed noise transient (the "click" of the detent surface)
//   2. a brief low-frequency sine body (the "chunk" of the mechanism)
// All gains scale through the shared master volume bus so the TV
// volume buttons govern this sound too.
let _puckAudio;
function playPuckTick() {
  try {
    _puckAudio = _puckAudio || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = _puckAudio;
    const now = ctx.currentTime;
    const mv = getMasterVolume();
    if (mv <= 0) return;

    // ── Noise transient (the "click") ──
    const noiseDur = 0.05;
    const samples = Math.floor(ctx.sampleRate * noiseDur);
    const buf = ctx.createBuffer(1, samples, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < samples; i++) {
      // Front-loaded random noise — sharper at the start, fades over
      // the buffer. Approximates a "tick" envelope inside the source.
      const decay = Math.pow(1 - i / samples, 1.6);
      data[i] = (Math.random() * 2 - 1) * decay;
    }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = buf;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = 1500;     // band-passed for a soft tick
    noiseFilter.Q.value = 0.9;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.00001, now);
    noiseGain.gain.exponentialRampToValueAtTime(Math.max(0.00001, 0.10 * mv), now + 0.003);
    noiseGain.gain.exponentialRampToValueAtTime(0.00001, now + 0.05);
    noiseSrc.connect(noiseFilter).connect(noiseGain).connect(ctx.destination);
    noiseSrc.start(now);
    noiseSrc.stop(now + noiseDur + 0.02);

    // ── Low body (the "chunk") ──
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(180, now);
    body.frequency.exponentialRampToValueAtTime(80, now + 0.07);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.00001, now);
    bodyGain.gain.exponentialRampToValueAtTime(Math.max(0.00001, 0.07 * mv), now + 0.005);
    bodyGain.gain.exponentialRampToValueAtTime(0.00001, now + 0.10);
    body.connect(bodyGain).connect(ctx.destination);
    body.start(now);
    body.stop(now + 0.12);
  } catch (_) { /* noop */ }
}

export const PUCK_STEP_ANGLE = Math.PI / 4;  // 8 detents per full turn

export default function VCRPuckDial({ onSpin, onHoverChange, power = 1 }) {
  const meshRef = useRef();
  const matRef = useRef();
  const texture = useResolvedPuckTexture();
  const [hover, setHover] = useState(false);
  const rotateTargetRef = useRef(0);

  // Tactile settle — quick snap into the next detent, plus a smooth
  // "room light falling off" dim when global power is cut.
  useFrame((state, dt) => {
    if (!matRef.current) return;
    const base = hover ? 1.0 : 0.65;
    matRef.current.opacity = THREE.MathUtils.lerp(matRef.current.opacity, base * VCR_PUCK_DIAL_OPACITY, 0.18);

    // Power-state shadow: when global power drops, multiply the puck
    // texture's effective colour by a darker grey so the disc reads
    // as "unpowered, ambient light only". Stays fully opaque, fully
    // positioned, fully clickable — only the brightness changes.
    //   power=1 → tint white  (1.00, 1.00, 1.00) — full brightness
    //   power=0 → tint grey   (0.32, 0.32, 0.32) — one more step
    //   darker than the previous 0.48 floor, to compensate for the
    //   puck texture's inherent brightness.
    // Lerp factor 0.045 ≈ ~550 ms full settle at 60fps — smooth fall-
    // off, no pop.
    const p = THREE.MathUtils.clamp(power, 0, 1);
    const tint = 0.32 + 0.68 * p;
    const c = matRef.current.color;
    c.r = THREE.MathUtils.lerp(c.r, tint, 0.045);
    c.g = THREE.MathUtils.lerp(c.g, tint, 0.045);
    c.b = THREE.MathUtils.lerp(c.b, tint, 0.045);

    if (meshRef.current) {
      const cur = meshRef.current.rotation.z;
      // Stronger lerp factor so each step "snaps" rather than glides smoothly
      meshRef.current.rotation.z = THREE.MathUtils.lerp(cur, rotateTargetRef.current, 0.42);
    }
  });

  const handleOver  = (e) => {
    e.stopPropagation();
    setHover(true);
    document.body.style.cursor = 'pointer';
    onHoverChange?.(true);
  };
  const handleOut   = (e) => {
    e.stopPropagation();
    setHover(false);
    document.body.style.cursor = '';
    onHoverChange?.(false);
  };

  const stepClockwise = (dir = 1) => {
    // dir > 0 = clockwise (next channel). One detent per call.
    rotateTargetRef.current -= dir * PUCK_STEP_ANGLE;
    playPuckTick();
    onSpin?.(dir);
  };

  const handleClick = (e) => {
    e.stopPropagation();
    console.log('[vcr-dial] step');
    stepClockwise(1);
  };
  const handleWheel = (e) => {
    e.stopPropagation();
    const dir = e.deltaY > 0 ? 1 : -1;
    console.log(`[vcr-dial] wheel ${dir > 0 ? 'cw' : 'ccw'}`);
    stepClockwise(dir);
  };

  // Use a thin cylinder so the puck has a tiny depth and a soft edge that
  // sits believably against the VCR's dial face.
  return (
    <group
      position={[
        VCR_PUCK_DIAL_POSITION[0],
        VCR_PUCK_DIAL_POSITION[1],
        VCR_PUCK_DIAL_POSITION[2] + VCR_PUCK_DIAL_SURFACE_OFFSET,
      ]}
      rotation={VCR_PUCK_DIAL_ROTATION}
      scale={VCR_PUCK_DIAL_SCALE}
    >
      {/* Hit volume — a flat disc facing +Z that COMPLETELY covers the
          visible puck, slightly oversized so there are no dead pixels at
          the rim. Previously this was a cylinder (axis along Y) so the
          front-projected hit area was only a thin horizontal band across
          the puck's centre — clicks near the top/bottom of the visible
          circle silently fell through to OrbitControls. */}
      <mesh
        onPointerOver={handleOver}
        onPointerOut={handleOut}
        onClick={handleClick}
        onWheel={handleWheel}
        position={[0, 0, 0.02]}
      >
        <circleGeometry args={[1.18, 48]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>

      {/* Visible puck disc — texture mapped, faces +Z. We render the puck
          as a flat circular disc (CircleGeometry) so the sticker reads as
          a printed label rather than a chunky cylinder. */}
      <mesh ref={meshRef} renderOrder={6}>
        <circleGeometry args={[1, 64]} />
        <meshBasicMaterial
          ref={matRef}
          map={texture}
          transparent={false}
          opacity={VCR_PUCK_DIAL_OPACITY}
          toneMapped={true}
          polygonOffset
          polygonOffsetFactor={-2}
          polygonOffsetUnits={-2}
          side={THREE.FrontSide}
        />
      </mesh>

      {/* Subtle hover rim — only visible when hovering */}
      {hover && (
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
          <torusGeometry args={[1.04, 0.025, 8, 48]} />
          <meshBasicMaterial color="#39ff8a" transparent opacity={0.55} toneMapped={false} />
        </mesh>
      )}
      {/* Debug halo — soft, feathered yellow ring around the puck's
          hit zone. Gated on TV power so it disappears with all the
          other button halos when the user powers down. */}
      {DEBUG_BUTTON_TARGETS && (
        <mesh position={[0, 0, 0.03]}>
          <planeGeometry args={[2.8, 2.8]} />
          <meshBasicMaterial
            map={getSoftRingTexture()}
            color={DEBUG_RING_COLOR}
            transparent
            opacity={DEBUG_RING_OPACITY * THREE.MathUtils.clamp(power, 0, 1)}
            depthTest={true}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      )}
    </group>
  );
}
