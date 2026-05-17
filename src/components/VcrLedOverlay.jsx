import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * VcrLedOverlay
 * -------------
 * A small 3D plane that sits flush over the VCR's painted display panel
 * and emulates a retro VFD / segmented-LED readout. The text is drawn to
 * a CanvasTexture every frame so it can render anything from station
 * names to volume meters to hover hints.
 *
 * Display priority (from `props`):
 *   1. transientActionMessage  (after a click; auto-fades upstream)
 *   2. hoverHint               (while a control is hovered)
 *   3. idle radio status       (SOMA FM ON/OFF + current station name)
 *
 * Long line-2 text auto-marquees horizontally if it overflows.
 *
 * Tunables (TV-local coordinates relative to the VCR's local origin —
 * which is the bottom-centre of the player thanks to anchorBottom):
 */
// Placement correction (not a redesign).
// Iteration history:
//   1. Originally Y=0.10, Z=0.69 — buried in the chassis.
//   2. Bumped UP/FORWARD to Y=0.30, Z=1.18.
//   3. Y=0.355, X=-0.125 (25 px up + right) — still slightly low-left.
//   4. Latest pass (user feedback): nudge the entire LED + button system
//      10 px up, 10 px right, 10 px back so the panel reads as recessed
//      flush with the painted display window.
//        X: -0.125 → -0.103  (right by ~0.022 ≈ 10 px)
//        Y:  0.355 →  0.377  (up by ~0.022 ≈ 10 px)
//        Z:  1.18  →  1.158  (back by ~0.022 ≈ 10 px)
//   5. Additional pass: LED screen ONLY moves 10 px right (panel was
//      slightly left of the painted display window) AND the whole radio
//      system moves another 10 px up.
//        X: -0.103 → -0.081  (right by ~0.022 ≈ 10 px)
//        Y:  0.377 →  0.399  (up by ~0.022 ≈ 10 px)
//   6. Another 10 px right for both LED and buttons.
//        X: -0.081 → -0.059
//   7. Up 5 px + right another 15 px for both LED and buttons.
//        X: -0.059 → -0.026  (right by ~0.033 ≈ 15 px)
//        Y:  0.399 →  0.410  (up by ~0.011 ≈ 5 px)
//   8. AGGRESSIVE nudge — small increments weren't getting there.
//        X: -0.026 → +0.064  (right by ~0.090 ≈ 40 px)
//        Y:  0.410 →  0.455  (up by ~0.045 ≈ 20 px)
//   9. Split-the-difference correction: aggressive pass overshot, walk
//      back ~20 px left + ~10 px down for both LED and buttons. Also
//      shrink the LED panel height by 15% (0.18 → 0.153) so it fits
//      the painted display strip more snugly.
//        X: +0.064 → +0.020  (left by ~0.044 ≈ 20 px)
//        Y:  0.455 →  0.433  (down by ~0.022 ≈ 10 px)
export const VCR_LED_POSITION_X = 0.020;
export const VCR_LED_POSITION_Y = 0.433;
export const VCR_LED_POSITION_Z = 1.158;
export const VCR_LED_WIDTH      = 0.62;
export const VCR_LED_HEIGHT     = 0.153;   // 0.18 × 0.85 (−15%)

const TEX_W = 768;
const TEX_H = 192;

// Pad on the texture canvas around the displayed text
const PADDING_X = 22;

export default function VcrLedOverlay({
  hoverHint,          // { line1, line2 } | null
  actionMessage,      // { line1, line2 } | null
  radioPower,         // boolean
  stationName,        // string
  volume,             // 0..1
  power = true,
  powerTransition = 1, // 1 = on, 0 = fully off (smoothed)
}) {
  const canvasRef = useRef(null);
  const ctxRef = useRef(null);
  const [texture, setTexture] = useState(null);
  const matRef = useRef(null);
  const meshRef = useRef(null);

  // Marquee state for long line-2 text
  const marqueeRef = useRef({ key: '', offsetPx: 0, widthPx: 0 });
  const timeRef = useRef(0);

  // Initialise the offscreen canvas + CanvasTexture once
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = TEX_W;
    canvas.height = TEX_H;
    canvasRef.current = canvas;
    ctxRef.current = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    setTexture(tex);
    return () => { tex.dispose(); };
  }, []);

  // Resolve which lines to show based on priority.
  // Idle state when radio is OFF reads as a single "RADIO OFF" line —
  // no station name (avoids implying that something is queued up to
  // play). When radio is ON, the station name dominates and "SOMA FM"
  // sits as a secondary tag underneath.
  const lines = useMemo(() => {
    if (actionMessage) {
      return { line1: actionMessage.line1 || '', line2: actionMessage.line2 || '' };
    }
    if (hoverHint) {
      return { line1: hoverHint.line1 || '', line2: hoverHint.line2 || '' };
    }
    const stationIsOff = !stationName || /off/i.test(stationName);
    if (radioPower && !stationIsOff) {
      return {
        line1: (stationName || 'SOMA FM').toUpperCase(),
        line2: 'SOMA FM',
      };
    }
    return { line1: 'RADIO OFF', line2: '' };
  }, [actionMessage, hoverHint, radioPower, stationName]);

  // Repaint every frame
  useFrame((_state, dt) => {
    timeRef.current += dt;
    const ctx = ctxRef.current;
    const tex = texture;
    if (!ctx || !tex) return;

    // ── OFF state: paint the panel pure black and skip the rest ──
    // Once powerTransition has eased below a threshold we treat the
    // panel as unlit hardware: no background tint, no scanlines, no
    // glow, no text, no border, no volume meter. This matches the
    // user expectation that the LED "screen" turns off with the TV.
    if (powerTransition <= 0.02) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, TEX_W, TEX_H);
      tex.needsUpdate = true;
      return;
    }

    // --- Background ---
    // VFD-style: deep teal-black with a faint horizontal scanline pattern.
    ctx.fillStyle = '#02080a';
    ctx.fillRect(0, 0, TEX_W, TEX_H);
    // Subtle scanlines
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    for (let y = 0; y < TEX_H; y += 4) ctx.fillRect(0, y, TEX_W, 1);
    // Soft inner glow
    const innerGlow = ctx.createRadialGradient(TEX_W / 2, TEX_H / 2, 30, TEX_W / 2, TEX_H / 2, TEX_W * 0.65);
    innerGlow.addColorStop(0, 'rgba(40, 230, 140, 0.08)');
    innerGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = innerGlow;
    ctx.fillRect(0, 0, TEX_W, TEX_H);

    // --- Text ---
    // Phosphor VFD green, slightly larger and brighter for line 1 (status).
    const family = '"Courier New", "Consolas", "Menlo", monospace';
    const line1Color = power ? '#9dffc1' : '#3a5a48';
    const line2Color = power ? '#7df0a9' : '#2d4a3a';
    const glowColor  = power ? 'rgba(80,255,160,0.55)' : 'rgba(40,80,60,0.25)';

    ctx.shadowColor = glowColor;
    ctx.shadowBlur = power ? 14 : 4;
    ctx.fillStyle = line1Color;
    ctx.font = `bold 56px ${family}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(lines.line1 || '', PADDING_X, TEX_H * 0.32);

    // Line 2 (smaller, with optional marquee)
    ctx.shadowBlur = power ? 10 : 3;
    ctx.fillStyle = line2Color;
    ctx.font = `500 40px ${family}`;
    const line2 = lines.line2 || '';
    const measured = ctx.measureText(line2).width;
    const usableW = TEX_W - PADDING_X * 2;
    if (measured <= usableW) {
      ctx.fillText(line2, PADDING_X, TEX_H * 0.72);
      marqueeRef.current = { key: line2, offsetPx: 0, widthPx: measured };
    } else {
      // Marquee — scroll the text leftward and loop with a gap
      const gap = 80;
      if (marqueeRef.current.key !== line2) {
        marqueeRef.current = { key: line2, offsetPx: 0, widthPx: measured };
      }
      marqueeRef.current.offsetPx += dt * 60; // px/sec
      const off = marqueeRef.current.offsetPx % (measured + gap);
      ctx.save();
      ctx.beginPath();
      ctx.rect(PADDING_X, TEX_H * 0.5, usableW, TEX_H * 0.5);
      ctx.clip();
      ctx.fillText(line2, PADDING_X - off, TEX_H * 0.72);
      ctx.fillText(line2, PADDING_X - off + measured + gap, TEX_H * 0.72);
      ctx.restore();
    }
    ctx.shadowBlur = 0;

    // --- Tiny volume meter on the right edge ---
    // Only visible when radio is on. 6 thin segments.
    if (radioPower) {
      const v = Math.max(0, Math.min(1, volume ?? 0));
      const filled = Math.round(v * 6);
      const baseX = TEX_W - 16;
      const segH = 12;
      const gap = 4;
      for (let i = 0; i < 6; i++) {
        const lit = (6 - 1 - i) < filled;
        ctx.fillStyle = lit ? 'rgba(125,240,170,0.95)' : 'rgba(125,240,170,0.18)';
        ctx.fillRect(baseX, 26 + i * (segH + gap), 8, segH);
      }
    }

    // --- Border (subtle, baked into the canvas so it reads even at distance) ---
    ctx.strokeStyle = 'rgba(125,240,170,0.18)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, TEX_W - 4, TEX_H - 4);

    tex.needsUpdate = true;
  });

  if (!texture) return null;

  return (
    <mesh
      ref={meshRef}
      position={[VCR_LED_POSITION_X, VCR_LED_POSITION_Y, VCR_LED_POSITION_Z]}
      renderOrder={5}
    >
      <planeGeometry args={[VCR_LED_WIDTH, VCR_LED_HEIGHT, 1, 1]} />
      <meshBasicMaterial
        ref={matRef}
        map={texture}
        toneMapped={false}
        transparent
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={-4}
        polygonOffsetUnits={-4}
      />
    </mesh>
  );
}
