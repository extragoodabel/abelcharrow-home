import { useMemo, useRef, useEffect, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import projects from './ProjectData.js';
import {
  applyAnalogFX,
  snapshotBackBuffer,
  rotatePrevBackBuffer,
  TRANSITION_GLITCH_MULTIPLIER,
} from './screenfx/analogFX.js';

/**
 * TVScreen
 * --------
 * Renders the CRT picture as a CanvasTexture mapped onto a slightly bowed
 * plane (subtle screen curvature). The same Canvas is repainted every frame
 * with whichever "channel" content is active:
 *   - Boot/static (during the camera intro)
 *   - SMPTE color bars + "ABEL / CHARROW" title (channel 0 after intro)
 *   - Project preview (channels 1..N — actually we just always show preview
 *     for the current project; channel === 0 is the SMPTE title card)
 *
 * Scanlines, faint vignette, and analog noise are drawn on top of whichever
 * mode is active. A `glitch` prop (0..1) creates a momentary horizontal
 * tracking offset + extra static when a channel change is triggered.
 *
 * The screen plane uses a custom geometry so we can bow it slightly toward
 * the camera, mimicking a CRT face.
 */

const TEX_W = 1024;
const TEX_H = 768; // 4:3 ratio, classic CRT

// SMPTE color bar palette (top row of a SMPTE bars test pattern)
const SMPTE_TOP = [
  '#bfbfbf', // white/gray
  '#bfbf00', // yellow
  '#00bfbf', // cyan
  '#00bf00', // green
  '#bf00bf', // magenta
  '#bf0000', // red
  '#0000bf', // blue
];

// Bottom narrow bars (75% smaller stripe under the main bars)
const SMPTE_BOTTOM = [
  '#0000bf', // blue
  '#131313', // near-black
  '#bf00bf', // magenta
  '#131313',
  '#00bfbf', // cyan
  '#131313',
  '#bfbfbf',
];

function buildCurvedPlane(width, height, curve) {
  // Subdivided PlaneGeometry domed forward toward the camera at the
  // centre. We round the visible CORNERS by painting transparent pixels
  // in the canvas texture (see drawCornerMask below); this avoids the
  // ShapeGeometry approach which left back-faced interior triangles that
  // appeared as a dark polygon over the picture.
  const segX = 32, segY = 24;
  const geo = new THREE.PlaneGeometry(width, height, segX, segY);
  const pos = geo.attributes.position;
  const w = width / 2;
  const h = height / 2;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = x / w;
    const ny = y / h;
    const r2 = Math.min(1, nx * nx + ny * ny);
    pos.setZ(i, (1 - r2) * curve);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

export default function TVScreen({
  position,
  size,
  curve,
  cornerRadius = 0.07,
  channel,
  introComplete,
  glitch,
  power = true,
  powerTransition = 1,          // 1=on, 0=fully off; eased in/out by parent
  volume = 0.6,
  showVolume = false,
  guideOpen = false,
}) {
  const meshRef = useRef();
  const matRef = useRef();
  const canvasRef = useRef(null);
  const ctxRef = useRef(null);
  // Back-buffer canvas — same size as the main picture canvas. The analog
  // FX pass uses this to snapshot the un-distorted base before it begins
  // writing ghost / chroma / tearing artifacts back into the main canvas.
  const backCanvasRef = useRef(null);
  const backCtxRef = useRef(null);
  // Previous-frame back-buffer — drives the "frame bleed" tape afterimage.
  // We keep a copy of last frame's clean picture so we can composite it
  // back as a blue-tinted ghost layer.
  const prevBackCanvasRef = useRef(null);
  const prevBackCtxRef = useRef(null);
  // Texture lives in state so the material re-renders once it exists.
  const [texture, setTexture] = useState(null);

  // Transition-driven intensity. We track:
  //   • prevChannel, prevGuide, prevPower — so we can fire a burst on
  //     change.
  //   • burstUntil (ref) — wall-clock time at which the burst expires;
  //     until then, the effective intensity is multiplied by
  //     TRANSITION_GLITCH_MULTIPLIER * envelope.
  //   • burstStrength (ref) — peak strength of the current burst (so
  //     stacked transitions don't decay to less than they peaked at).
  const prevChannelRef = useRef(channel);
  const prevGuideRef   = useRef(guideOpen);
  const prevPowerRef   = useRef(power);
  const burstUntilRef  = useRef(0);
  const burstStartRef  = useRef(0);
  const burstStrengthRef = useRef(1);

  // Trigger a glitch burst (called on transitions). `mult` is the peak
  // intensity multiplier; the burst eases out over ~`durationS` seconds.
  const fireBurst = (mult, durationS = 0.55) => {
    const now = performance.now() / 1000;
    const end = now + durationS;
    // Keep whichever burst is longer / stronger
    if (end > burstUntilRef.current) {
      burstUntilRef.current = end;
      burstStartRef.current = now;
    }
    burstStrengthRef.current = Math.max(burstStrengthRef.current, mult);
  };

  const geometry = useMemo(
    () => buildCurvedPlane(size[0], size[1], curve),
    [size, curve]
  );

  // Create the offscreen canvases once
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = TEX_W;
    canvas.height = TEX_H;
    canvasRef.current = canvas;
    ctxRef.current = canvas.getContext('2d');
    // Back-buffer for analog-FX snapshotting
    const back = document.createElement('canvas');
    back.width = TEX_W;
    back.height = TEX_H;
    backCanvasRef.current = back;
    backCtxRef.current = back.getContext('2d');
    // Prev-frame back-buffer (for frame-bleed)
    const prevBack = document.createElement('canvas');
    prevBack.width = TEX_W;
    prevBack.height = TEX_H;
    prevBackCanvasRef.current = prevBack;
    prevBackCtxRef.current = prevBack.getContext('2d');

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    setTexture(tex);
    return () => { tex.dispose(); };
  }, []);

  // Fire glitch bursts on cross-prop transitions. Each is a tiny edge
  // detector that runs on every render. We never reach for "channel
  // change" / "guide toggle" / "power toggle" by listening to events —
  // we just notice the prop changed.
  useEffect(() => {
    if (prevChannelRef.current !== channel) {
      // Channel up/down (including puck step). Slightly less intense
      // than a power flip so it doesn't dominate.
      fireBurst(TRANSITION_GLITCH_MULTIPLIER, 0.5);
      prevChannelRef.current = channel;
    }
  }, [channel]);
  useEffect(() => {
    if (prevGuideRef.current !== guideOpen) {
      // TV Guide open/close — moderate burst so the rows ease into legibility.
      fireBurst(TRANSITION_GLITCH_MULTIPLIER * 0.85, 0.45);
      prevGuideRef.current = guideOpen;
    }
  }, [guideOpen]);
  useEffect(() => {
    if (prevPowerRef.current !== power) {
      // Power toggle — biggest burst, lasts a little longer.
      fireBurst(TRANSITION_GLITCH_MULTIPLIER * 1.25, 0.75);
      prevPowerRef.current = power;
    }
  }, [power]);

  // Track elapsed time locally for animation
  const timeRef = useRef(0);

  // Repaint the screen every frame
  useFrame((state, dt) => {
    timeRef.current += dt;
    const ctx = ctxRef.current;
    const tex = texture;
    if (!ctx || !tex) return;

    const t = timeRef.current;
    // Drawing mode hierarchy:
    //   intro        → analog static + tracking lines (handled by 'boot')
    //   guide        → TV Guide cable spreadsheet
    //   normal       → SMPTE bars + ABEL CHARROW name overlay,
    //                  with a project copy panel only on channels 1..N.
    const drawMode = !introComplete ? 'boot' : (guideOpen ? 'guide' : 'project');
    // Channel 0 = ABEL CHARROW home (no project). Channels 1..N map to
    // projects[channel - 1].
    const project = channel > 0 ? projects[channel - 1] : null;

    // --- Base layer ---
    if (drawMode === 'boot') {
      drawStatic(ctx, t, 1.0);
      drawTrackingLines(ctx, t);
    } else if (drawMode === 'guide') {
      drawTVGuide(ctx, t, dt);
    } else {
      drawSMPTE(ctx, t);
      drawNameOverlay(ctx, t);
      // Project copy panel is ONLY drawn on project channels (1..N).
      // On the Channel 0 home screen we leave the SMPTE + ABEL CHARROW
      // composition clean — no panel, no CH tag, no VISIT prompt.
      if (project) drawProjectCopy(ctx, project, t);
    }

    // The legacy "channel change" inline glitch (white bands + magenta /
    // cyan stripes + static splash) was removed — it read as a hard
    // brightness pulse. Channel/menu/power transitions now drive the
    // analog FX pass via the burst envelope (see fireBurst), which
    // produces tape-style artifacts (line warp, frame split, frame
    // bleed) instead of luminance flashes.

    // --- Analog signal degradation pass ---
    // 1) Snapshot the clean base content into the back-buffer.
    // 2) Read prev-frame back-buffer for the frame-bleed afterimage.
    // 3) Compute transient intensity from any in-flight burst.
    // 4) Apply layered VHS-style FX (line warp, frame split, frame
    //    bleed, ghost, chroma, tracking wobble, tearing, noise, etc.).
    // 5) Rotate the current back-buffer into the prev-buffer slot so
    //    next frame's frame-bleed has fresh material.
    // Mode tells the FX module how aggressively to scale — TV Guide
    // gets a lighter dose so its small type stays readable.
    if (backCtxRef.current && backCanvasRef.current) {
      snapshotBackBuffer(ctx, backCtxRef.current, backCanvasRef.current);

      // Burst envelope: linear decay from peak strength → 1.0 over the
      // burst window, then settle.
      const now = performance.now() / 1000;
      let burstIntensity = 1.0;
      if (now < burstUntilRef.current) {
        const startedAt = burstStartRef.current;
        const dur = Math.max(0.001, burstUntilRef.current - startedAt);
        const k = Math.max(0, Math.min(1, 1 - (now - startedAt) / dur));
        // ease the decay so it ramps fast and tails out
        const eased = k * k;
        burstIntensity = 1 + (burstStrengthRef.current - 1) * eased;
      } else {
        burstStrengthRef.current = 1;
      }
      // Add a steady extra contribution while the power transition is
      // mid-flight, so power-on/off carries elevated FX on its own.
      const powerInFlight = powerTransition > 0.001 && powerTransition < 0.999
        ? 1.2 + (1 - powerTransition) * 0.6
        : 1.0;
      // Combine — multiplicatively so the two boost sources stack.
      const fxIntensity = Math.max(burstIntensity, powerInFlight);

      // Choose mode for readability scaling
      const fxMode = (powerTransition < 0.999 && powerTransition > 0.02)
        ? 'off'
        : (!introComplete ? 'boot' : (guideOpen ? 'guide' : 'project'));

      applyAnalogFX(ctx, backCanvasRef.current, {
        t,
        dt,
        intensity: fxIntensity,
        mode: fxMode,
        W: TEX_W,
        H: TEX_H,
        prevBackCanvas: prevBackCanvasRef.current,
      });

      // Rotate current → prev so the next frame's "frame bleed" reads
      // from this frame.
      if (prevBackCtxRef.current && prevBackCanvasRef.current) {
        rotatePrevBackBuffer(prevBackCtxRef.current, prevBackCanvasRef.current, backCanvasRef.current);
      }
    }

    // --- Volume OSD ---
    // Drawn OVER the analog FX because it's a CRT-generated overlay
    // (locally rasterized OSD bar, not part of the broadcast signal).
    if (showVolume) drawVolumeBar(ctx, volume);

    // --- CRT-physical overlay layers (these sit on the glass, not in the
    //     signal — so they're drawn after the analog FX pass). ---
    drawVignette(ctx);
    drawBloomEdges(ctx, t);
    drawGlassGlare(ctx, t);
    // Persistent thin button-group labels along the bottom of the picture.
    // These describe the four button groups on the TV body (MENU, CHANNEL,
    // VOLUME, POWER) and are drawn after the gloss so they stay readable
    // through any base layer (SMPTE / TV Guide / static).
    drawButtonLabels(ctx);

    // --- Power-off CRT collapse animation ---
    // powerTransition: 1 = on, 0 = fully off. Below ~0.9 we draw a
    // collapsing-to-centre overlay (a black rectangle that shrinks).
    if (powerTransition < 0.999) {
      const p = 1 - powerTransition;     // 0..1 (off-ness)
      // Phase 1 (p < 0.6): vertical collapse — black masks top & bottom
      // Phase 2 (p >= 0.6): horizontal collapse — black masks left & right
      const vCol = Math.min(1, p / 0.6);
      const vBand = (TEX_H / 2) * vCol;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, TEX_W, vBand);
      ctx.fillRect(0, TEX_H - vBand, TEX_W, vBand);
      if (p >= 0.55) {
        const hCol = Math.min(1, (p - 0.55) / 0.45);
        const hBand = (TEX_W / 2) * hCol;
        ctx.fillRect(0, 0, hBand, TEX_H);
        ctx.fillRect(TEX_W - hBand, 0, hBand, TEX_H);
      }
      // Very faint horizontal "scanline closure" bright bar at the seam
      if (p > 0.1 && p < 0.65) {
        const seamY = TEX_H / 2;
        ctx.fillStyle = `rgba(255,255,255,${0.6 * (1 - Math.abs(p - 0.4) * 2)})`;
        ctx.fillRect(0, seamY - 1, TEX_W, 2);
      }
    }

    // --- Rounded-corner alpha mask ---
    drawCornerMask(ctx, cornerRadius);

    tex.needsUpdate = true;
  });

  return (
    <mesh
      ref={meshRef}
      position={position}
      geometry={geometry}
      renderOrder={4}                  /* draw after the TV body */
    >
      <meshBasicMaterial
        ref={matRef}
        toneMapped={true}               /* clamp HDR so bloom doesn't blow out the picture */
        map={texture ?? undefined}
        transparent                     /* allow rounded-corner alpha cutout */
        alphaTest={0.02}                /* discard near-zero alpha pixels for clean edges */
        polygonOffset
        polygonOffsetFactor={-8}        /* aggressively win depth test vs. GLB glass */
        polygonOffsetUnits={-8}
        side={THREE.DoubleSide}
        depthWrite
      />
    </mesh>
  );
}

/* -------------------- Drawing helpers -------------------- */

function drawSMPTE(ctx, t) {
  const W = TEX_W, H = TEX_H;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  // Top 2/3 — seven main color bars
  const topH = Math.floor(H * 0.7);
  const barW = W / SMPTE_TOP.length;
  for (let i = 0; i < SMPTE_TOP.length; i++) {
    ctx.fillStyle = SMPTE_TOP[i];
    ctx.fillRect(i * barW, 0, barW + 1, topH);
  }

  // Bottom 1/3 — narrow reversed pattern (classic SMPTE)
  const bottomY = topH;
  const bottomH = H - topH;
  for (let i = 0; i < SMPTE_BOTTOM.length; i++) {
    ctx.fillStyle = SMPTE_BOTTOM[i];
    ctx.fillRect(i * barW, bottomY, barW + 1, bottomH);
  }

  // Very subtle live wobble in the bars (saturation pulse)
  ctx.globalAlpha = 0.04 + Math.sin(t * 1.2) * 0.02;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;
}

/**
 * ABEL / CHARROW — strictly column-aligned to the SMPTE bars.
 *
 *   Columns: 0  1  2  3  4  5  6
 *   Top row:           A  B  E  L
 *   Bottom row: C  H  A  R  R  O  W
 *
 * "CHARROW" defines the full 7-column width; "ABEL" occupies the
 * rightmost 4 columns. Phosphor-green CRT broadcast styling with a
 * subtle outer glow.
 */
function drawNameOverlay(ctx, t) {
  const W = TEX_W, H = TEX_H;
  const cols = 7;
  const colW = W / cols;
  const topRowY = Math.floor(H * 0.16);
  const bottomRowY = Math.floor(H * 0.42);
  // Bold blocky technical font stack — falls back to a heavy sans.
  const family = '"Courier New", "Consolas", "Menlo", monospace';
  const letterPx = Math.floor(colW * 0.88);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `900 ${letterPx}px ${family}`;

  // Phosphor palette — bright core, soft green glow
  const drawLetter = (ch, col, row) => {
    const x = col * colW + colW / 2;
    // Multi-pass glow: blur via repeated shadow draws
    ctx.shadowColor = 'rgba(120,255,170,0.55)';
    ctx.shadowBlur = 22;
    ctx.fillStyle = 'rgba(190,255,210,0.9)';
    ctx.fillText(ch, x, row);
    ctx.shadowBlur = 6;
    ctx.fillStyle = '#f6fff0';
    ctx.fillText(ch, x, row);
    // Subtle dark drop so it reads on light bars too
    ctx.shadowColor = 'rgba(0,0,0,0)';
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(20,30,20,0.35)';
    ctx.fillText(ch, x + 3, row + 4);
    ctx.fillStyle = '#f6fff0';
    ctx.fillText(ch, x, row);
  };

  // Top: "ABEL" → cols 3, 4, 5, 6
  ['A', 'B', 'E', 'L'].forEach((ch, i) => drawLetter(ch, 3 + i, topRowY));

  // Bottom: "CHARROW" → cols 0..6
  'CHARROW'.split('').forEach((ch, i) => drawLetter(ch, i, bottomRowY));

  ctx.restore();
}

/**
 * Project card: full-screen treatment for non-home channels. The title
 * sits centred, the description sits below it, and the channel number +
 * "click to visit" prompt live in the lower corners.
 */
function drawProjectCard(ctx, project, t) {
  const W = TEX_W, H = TEX_H;
  const family = '"Courier New", "Consolas", "Menlo", monospace';
  ctx.save();

  // Big title, vertically split into 1-2 lines if needed.
  const title = project.title || '';
  const wordList = title.split(' ');
  let line1 = title, line2 = '';
  if (title.length > 12 && wordList.length > 1) {
    const mid = Math.ceil(wordList.length / 2);
    line1 = wordList.slice(0, mid).join(' ');
    line2 = wordList.slice(mid).join(' ');
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${line2 ? 96 : 130}px ${family}`;
  const titleY = line2 ? H * 0.35 : H * 0.42;
  // Halo
  ctx.shadowColor = 'rgba(120,255,170,0.55)';
  ctx.shadowBlur = 22;
  ctx.fillStyle = 'rgba(190,255,210,0.95)';
  ctx.fillText(line1, W / 2, titleY);
  if (line2) ctx.fillText(line2, W / 2, titleY + 110);
  ctx.shadowBlur = 6;
  ctx.fillStyle = '#f6fff0';
  ctx.fillText(line1, W / 2, titleY);
  if (line2) ctx.fillText(line2, W / 2, titleY + 110);

  // Description
  ctx.shadowBlur = 0;
  ctx.font = `500 38px ${family}`;
  ctx.fillStyle = 'rgba(190,255,210,0.95)';
  ctx.fillText(project.description || '', W / 2, line2 ? H * 0.66 : H * 0.6);

  // Corner tags
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.font = `bold 22px ${family}`;
  ctx.fillStyle = 'rgba(190,255,210,0.85)';
  ctx.fillText(`CH ${project.channel}`, 26, H - 22);

  ctx.restore();
}

/**
 * TV Guide channel — scrolling cable-guide spreadsheet. Blue background,
 * white rows, larger type and slower upward scroll for readability.
 */
const _guideScrollState = { offset: 0 };
function drawTVGuide(ctx, t, dt) {
  const W = TEX_W, H = TEX_H;
  // Background — classic cable-guide blue
  ctx.fillStyle = '#0a1078';
  ctx.fillRect(0, 0, W, H);

  // Top region geometry. The header is split into:
  //   • TITLE_H  — the band that holds the "TV GUIDE CHANNEL" text
  //   • BUFFER_H — a solid blue strip directly under the title that
  //                occludes rows as they scroll past the top edge.
  // Before the buffer existed, rows scrolled UP through the header
  // (pixels of a row would briefly appear inside the title band before
  // being clipped), which read as visual jumping. By drawing the title
  // + buffer LAST, on top of the row layer, any row touching the top
  // region is cleanly covered.
  const TITLE_H  = 78;
  const BUFFER_H = 22;
  const HEADER_TOTAL_H = TITLE_H + BUFFER_H;   // = 100

  // Larger rows — drawn FIRST so the header strip can occlude them.
  const rowH = 86;
  // Frame-rate independent scroll: ~24 px/sec (much slower than before).
  _guideScrollState.offset = (_guideScrollState.offset + (dt || 0.016) * 24)
    % (rowH * (projects.length + 4));
  const startY = HEADER_TOTAL_H + 8 - _guideScrollState.offset;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (let i = 0; i < Math.ceil((H - HEADER_TOTAL_H) / rowH) + 4; i++) {
    const projIdx = ((i % projects.length) + projects.length) % projects.length;
    const p = projects[projIdx];
    const y = startY + i * rowH;
    if (y < HEADER_TOTAL_H - rowH || y > H) continue;
    // Alternating cell tint
    ctx.fillStyle = (i % 2 === 0) ? '#f6fff0' : '#dde7ff';
    ctx.fillRect(20, y, W - 40, rowH - 10);
    // Channel number column
    ctx.fillStyle = '#0a1078';
    ctx.font = `900 38px "Courier New", monospace`;
    ctx.fillText(`CH ${p.channel}`, 36, y + (rowH - 10) / 2);
    // Title column
    ctx.font = `bold 34px "Courier New", monospace`;
    ctx.fillText(p.title, 220, y + (rowH - 10) / 2);
    // Description column (right side) — classic TV-guide one-phrase
    // synopsis from ProjectData.description. Placeholder rows still show
    // "COMING SOON" because they have no live destination yet. The word
    // "CLICK" / "VISIT" / "BROWSER" is intentionally absent — this is
    // listings copy, not link copy.
    ctx.font = `400 26px "Courier New", monospace`;
    ctx.fillStyle = '#3a3f88';
    ctx.textAlign = 'right';
    const synopsis = p.placeholder ? 'COMING SOON' : (p.description || '');
    ctx.fillText(synopsis.toUpperCase(), W - 36, y + (rowH - 10) / 2);
    ctx.textAlign = 'left';
  }

  // Header layer — drawn AFTER the rows so it occludes anything that
  // would otherwise visibly appear/disappear at the top of the list.
  // The title band and the buffer strip share the same blue so the top
  // of the page reads as one cohesive bar with text in the upper half.
  ctx.fillStyle = '#1c2db0';
  ctx.fillRect(0, 0, W, HEADER_TOTAL_H);
  // A 1 px hairline at the bottom edge of the buffer to separate header
  // from rows — very subtle, doesn't break the "one bar" read.
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(0, HEADER_TOTAL_H - 1, W, 1);
  // Title text in the upper TITLE_H portion (vertically centred there)
  ctx.font = `bold 40px "Courier New", monospace`;
  ctx.fillStyle = '#f6fff0';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText('TV GUIDE CHANNEL', 22, TITLE_H / 2);

  // Right-side corner: live clock on top + WEATHER label with an
  // umbrella pictogram below. The static "ABEL CHARROW · CONT" line
  // used to live here and was replaced per spec.
  drawGuideClockAndWeather(ctx, W, TITLE_H);

  // The TV Guide used to draw its own MENU · EXIT / CH ▲▼ footer here,
  // but the persistent button-group labels at the very bottom of the
  // screen (drawButtonLabels) now serve that role everywhere — so the
  // guide-specific strip was removed to avoid double labels.
}

/**
 * Right-corner clock + weather pictogram on the TV Guide title bar.
 * Two stacked lines, both right-aligned to (W - 22).
 *   Top:    HH:MM AM/PM  (live, ticks every render)
 *   Bottom: "WEATHER:" + a small drawn umbrella with rain drops
 *
 * The umbrella is drawn from canvas primitives (not a font glyph) so it
 * renders identically across platforms.
 */
function drawGuideClockAndWeather(ctx, W, TITLE_H) {
  const family = '"Courier New", monospace';
  const padX = 22;
  const xRight = W - padX;

  // ── Live clock ───────────────────────────────────────────────────
  const now = new Date();
  let h = now.getHours();
  const m = now.getMinutes();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  const timeStr = `${h}:${String(m).padStart(2, '0')} ${ampm}`;
  ctx.save();
  ctx.fillStyle = '#f6fff0';
  ctx.font = `bold 24px ${family}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  const clockY = TITLE_H * 0.32;
  ctx.fillText(timeStr, xRight, clockY);

  // ── "WEATHER:" + umbrella icon ───────────────────────────────────
  // Draw the icon first (so we know its width) then position the
  // label to its left. Both share a single baseline.
  const weatherY = TITLE_H * 0.72;
  const iconRight = xRight;            // umbrella anchored at the right edge
  const iconCenterX = iconRight - 12;  // canopy radius is 11 px
  drawUmbrellaIcon(ctx, iconCenterX, weatherY, 11, '#fff5b0');

  // The text "WEATHER:" placed just left of the umbrella.
  ctx.fillStyle = '#f6fff0';
  ctx.font = `400 20px ${family}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.fillText('WEATHER:', iconCenterX - 18, weatherY);

  ctx.restore();
}

/**
 * Tiny umbrella + rain pictogram. (cx, cy) is the centre of the
 * canopy's diameter line; the stick + raindrops extend below.
 */
function drawUmbrellaIcon(ctx, cx, cy, size, color = '#fff5b0') {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Canopy — filled half-disc
  ctx.beginPath();
  ctx.arc(cx, cy, size, Math.PI, 0, false);
  ctx.lineTo(cx - size, cy);
  ctx.closePath();
  ctx.fill();
  // Ribs: 3 thin radial lines for the umbrella seams
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#0a1078';   // dark blue against the yellow canopy
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + i * size * 0.55, cy - size * 0.85);
    ctx.stroke();
  }
  // Stick + hook
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx, cy + size * 0.95);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx - size * 0.18, cy + size * 0.95, size * 0.18, 0, Math.PI, false);
  ctx.stroke();
  // Two raindrops falling beside the umbrella
  ctx.fillStyle = '#a5d8ff';
  ctx.beginPath();
  ctx.arc(cx + size * 0.55, cy + size * 0.35, 1.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx + size * 0.85, cy + size * 0.85, 1.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Vertical OSD volume bar on the right side, segmented like an old TV.
 */
function drawVolumeBar(ctx, volume) {
  const W = TEX_W, H = TEX_H;
  const segs = 16;
  const filled = Math.round(THREE.MathUtils.clamp(volume, 0, 1) * segs);
  const x = W - 64;
  const yTop = H * 0.18;
  const yBot = H * 0.78;
  const totalH = yBot - yTop;
  const segH = totalH / segs;
  ctx.save();
  // Background panel
  ctx.fillStyle = 'rgba(0, 18, 8, 0.65)';
  ctx.fillRect(x - 8, yTop - 10, 48, totalH + 20);
  ctx.strokeStyle = 'rgba(120,255,170,0.6)';
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 8, yTop - 10, 48, totalH + 20);
  // Segments (top = high, bottom = low)
  for (let i = 0; i < segs; i++) {
    const fillIdx = segs - 1 - i;  // top is segment 15
    const segY = yTop + i * segH + 2;
    const on = fillIdx < filled;
    ctx.fillStyle = on
      ? `rgba(120, 255, 170, ${0.85})`
      : `rgba(120, 255, 170, ${0.18})`;
    ctx.fillRect(x, segY, 32, segH - 4);
  }
  // Label
  ctx.fillStyle = '#bcffd0';
  ctx.font = 'bold 16px "Courier New", monospace';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  ctx.fillText('VOL', x + 16, yTop - 14);
  ctx.restore();
}

/**
 * Subtle glass glare — diagonal soft sheen suggesting the curved CRT
 * glass catching ambient light.
 *
 * IMPORTANT: this is painted directly into the picture canvas — it is
 * NOT a separate 3D plane. That's deliberate. A second slab would
 * z-fight with the GLB glass and read as a "floating glossy rectangle".
 * Drawing it into the same texture means the gloss is physically a
 * property of the picture itself, with no extra geometry to artifact.
 *
 * Three layers, all kept faint enough that on a busy SMPTE/colour frame
 * the eye reads them as glass, not as overlay:
 *   1. A soft top-left highlight blob (the room's key light)
 *   2. A thin, slowly-drifting diagonal streak (ambient refraction)
 *   3. A faint top-edge brightening band (the curved bezel catching light)
 */
function drawGlassGlare(ctx, t) {
  const W = TEX_W, H = TEX_H;

  // 1) Soft top-left highlight blob — drifts a little so it feels alive.
  const cx = W * 0.18 + Math.sin(t * 0.2) * 10;
  const cy = H * 0.22 + Math.cos(t * 0.18) * 8;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, W * 0.55);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.085)');
  grad.addColorStop(0.4, 'rgba(255, 255, 255, 0.030)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 2) Thin diagonal sheen streak. Dimmer than before so it doesn't read
  //    as an obvious painted line on white test-pattern frames.
  ctx.save();
  ctx.translate(W * 0.3, H * 0.0);
  ctx.rotate(-Math.PI / 6);
  const lg = ctx.createLinearGradient(0, 0, 0, H);
  lg.addColorStop(0, 'rgba(255,255,255,0.0)');
  lg.addColorStop(0.5, 'rgba(255,255,255,0.04)');
  lg.addColorStop(1, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = lg;
  ctx.fillRect(-40, -200, 80, H * 1.6);
  ctx.restore();

  // 3) Top-edge highlight band — the curved CRT glass catches light along
  //    its upper rim. Vertical gradient, very faint.
  const topGrad = ctx.createLinearGradient(0, 0, 0, H * 0.12);
  topGrad.addColorStop(0, 'rgba(255,255,255,0.055)');
  topGrad.addColorStop(1, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, H * 0.12);
}

/**
 * Persistent button-group labels along the very bottom of the picture.
 *
 * Four labels — MENU, CHANNEL, VOLUME, POWER — describe the four physical
 * button GROUPS on the TV body. They are intentionally thin, low-contrast
 * white so they read as a HUD overlay and never compete with the picture.
 * Drawn after the gloss so they stay legible regardless of the base
 * content (SMPTE, TV Guide, static, etc.).
 *
 * Layout: four cells evenly distributed across the bottom edge, label
 * centered in each cell, baseline ~22px from the bottom. A faint
 * 1px hairline above the labels reads as a console-style status bar.
 */
/**
 * Mapping from physical TV button GROUP centres (in screen-local X,
 * measured in screen-plane world units where the screen spans
 * [-SCREEN_HALF_X .. +SCREEN_HALF_X]) to the corresponding texture-x
 * fractions. These are derived from CRTTV's TV_BUTTON_*_POS constants
 * and the screen width TV_SCREEN_SCALE_X.
 *
 * Physical button X centres (CRTTV.jsx):
 *   MENU         _PX + _MENU_NUDGE_X                                      = -0.108
 *   CHANNEL mid  (CH_DOWN + CH_UP) / 2                                    = +0.0795
 *   VOLUME  mid  (VOL_DOWN + VOL_UP) / 2                                  = +0.2915
 *   POWER        _PX + _GAP_WIDE×3 + _GAP_TIGHT×2 + _POWER_NUDGE_X        = +0.477
 *
 * SCREEN_HALF_X = 1.25 / 2 = 0.625, so the screen plane spans world X
 * [-0.625 .. +0.625]. Texture x fraction = (worldX + 0.625) / 1.25.
 *
 * Result (fractional, then multiplied by W=1024):
 *   MENU     0.414  → 423 px
 *   CHANNEL  0.564  → 577 px
 *   VOLUME   0.733  → 751 px
 *   POWER    0.882  → 903 px
 */
const BUTTON_GROUP_LABELS = [
  { label: 'MENU',    xFrac: 0.414 },
  { label: 'CHANNEL', xFrac: 0.564 },
  { label: 'VOLUME',  xFrac: 0.733 },
  { label: 'POWER',   xFrac: 0.882 },
];
function drawButtonLabels(ctx) {
  const W = TEX_W, H = TEX_H;
  ctx.save();
  // Hairline above the labels — spans only the range covered by the
  // actual button group labels so it doesn't extend into empty screen.
  const hairlineXMin = BUTTON_GROUP_LABELS[0].xFrac * W - 60;
  const hairlineXMax = BUTTON_GROUP_LABELS[BUTTON_GROUP_LABELS.length - 1].xFrac * W + 60;
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(hairlineXMin, H - 38, hairlineXMax - hairlineXMin, 1);
  // Thin white labels positioned in screen-X to match the physical
  // button group centres below the screen.
  ctx.font = `300 18px "Courier New", "Helvetica Neue", Helvetica, Arial, sans-serif`;
  ctx.fillStyle = 'rgba(245,250,240,0.78)';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';
  const y = H - 14;
  for (const { label, xFrac } of BUTTON_GROUP_LABELS) {
    ctx.fillText(label, xFrac * W, y);
  }
  ctx.restore();
}

/**
 * Project COPY panel at the bottom-left of the screen.
 *
 * This is now the ONLY clickable region of the picture — the CRTTV
 * places an invisible click hitbox in exact alignment with this panel
 * (see PROJECT_COPY_RECT below). The SMPTE + ABEL CHARROW base remains
 * a non-interactive "home screen".
 *
 * Layout (texture px):
 *   CH ##           y = H-130
 *   PROJECT TITLE   y = H-94
 *   ▸ VISIT / COMING SOON   y = H-58
 *
 * Coordinates exported as PROJECT_COPY_RECT so CRTTV can position the
 * hitbox mesh in screen-local 3D units that line up pixel-perfect with
 * the painted text.
 */
export const PROJECT_COPY_RECT = {
  // Texture-space rectangle (px) — used inside this module for drawing.
  px: { x: 18, y: 768 - 156, w: 462, h: 110 },
  // Normalized (0..1) screen-space rectangle — CRTTV converts to world units.
  // (mirrors the px rect into the 1024x768 texture)
  norm: {
    xMin: 18 / 1024,
    xMax: (18 + 462) / 1024,
    yMin: (768 - 156) / 768,
    yMax: (768 - 156 + 110) / 768,
  },
};

function drawProjectCopy(ctx, project, t) {
  const W = TEX_W, H = TEX_H;
  const family = '"Courier New", "Consolas", "Menlo", monospace';
  const { x, y, w, h } = PROJECT_COPY_RECT.px;
  ctx.save();

  // Faint backing panel — translucent dark so the text reads cleanly
  // over any SMPTE colour. Rounded-rect look without using roundRect()
  // (Safari support).
  ctx.fillStyle = 'rgba(6, 10, 6, 0.62)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(125, 240, 170, 0.32)';
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);

  // CH ## (top-left of the panel)
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `bold 26px ${family}`;
  ctx.fillStyle = 'rgba(10,20,10,0.7)';
  ctx.fillText(`CH ${project.channel}`, x + 18, y + 32);
  ctx.fillStyle = 'rgba(190,255,210,0.95)';
  ctx.fillText(`CH ${project.channel}`, x + 16, y + 30);

  // Project title (middle)
  ctx.font = `bold 28px ${family}`;
  const title = project.title || '';
  ctx.fillStyle = 'rgba(10,20,10,0.7)';
  ctx.fillText(title, x + 18, y + 66);
  ctx.fillStyle = 'rgba(245,255,235,0.96)';
  ctx.fillText(title, x + 16, y + 64);

  // Action prompt (bottom)
  const prompt = project.placeholder ? '▸ COMING SOON' : '▸ VISIT PROJECT';
  ctx.font = `bold 22px ${family}`;
  ctx.fillStyle = 'rgba(10,20,10,0.7)';
  ctx.fillText(prompt, x + 18, y + 98);
  ctx.fillStyle = project.placeholder
    ? 'rgba(255,200,120,0.92)'
    : 'rgba(120,255,170,0.96)';
  ctx.fillText(prompt, x + 16, y + 96);

  // Subtle hover cursor hint — a tiny pulsing dot at the top-right of
  // the panel
  const pulse = 0.6 + 0.4 * Math.sin(t * 3.2);
  ctx.fillStyle = project.placeholder
    ? `rgba(255,180,90,${0.45 * pulse})`
    : `rgba(120,255,170,${0.55 * pulse})`;
  ctx.beginPath();
  ctx.arc(x + w - 14, y + 14, 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

// Module-scoped reusable static buffer — avoids allocating a canvas per frame.
let _staticBuffer = null;
let _staticCtx = null;
let _staticImage = null;
const STATIC_W = 256;
const STATIC_H = 192;
function getStaticBuffer() {
  if (_staticBuffer) return { canvas: _staticBuffer, ctx: _staticCtx, img: _staticImage };
  _staticBuffer = document.createElement('canvas');
  _staticBuffer.width = STATIC_W;
  _staticBuffer.height = STATIC_H;
  _staticCtx = _staticBuffer.getContext('2d');
  _staticImage = _staticCtx.createImageData(STATIC_W, STATIC_H);
  return { canvas: _staticBuffer, ctx: _staticCtx, img: _staticImage };
}

function drawStatic(ctx, t, intensity = 1) {
  const W = TEX_W, H = TEX_H;
  const { canvas, ctx: bctx, img } = getStaticBuffer();
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const v = (Math.random() * 255) | 0;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  bctx.putImageData(img, 0, 0);
  ctx.globalAlpha = intensity;
  ctx.drawImage(canvas, 0, 0, W, H);
  ctx.globalAlpha = 1;
}

function drawTrackingLines(ctx, t) {
  const W = TEX_W, H = TEX_H;
  // A few horizontal bright bands that drift down
  for (let i = 0; i < 3; i++) {
    const y = ((t * 80 + i * 240) % H);
    const grad = ctx.createLinearGradient(0, y - 20, 0, y + 20);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.35)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, y - 20, W, 40);
  }
  // Center title flash
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.font = 'bold 36px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('NO SIGNAL', W / 2, H / 2);
}

// drawScanlines (the legacy in-screen pass) was retired in favour of the
// analog FX module's own scanline layer (src/screenfx/analogFX.js). All
// scanline behaviour — dark lines + slow rolling brightness band — is
// now driven by SCANLINE_OPACITY in that module, so we have a single
// place to tune the look. Function intentionally removed.

function drawVignette(ctx) {
  const W = TEX_W, H = TEX_H;
  const grad = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.7);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.6)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
}

/**
 * Carve transparent rounded corners out of the painted screen texture.
 * `cornerRadius` is in world units (matches the screen plane); we convert
 * to pixels using the texture / plane aspect.
 */
function drawCornerMask(ctx, cornerRadius) {
  const W = TEX_W, H = TEX_H;
  // Pick a pixel radius that visually corresponds to ~7% of width.
  const rPx = Math.max(8, Math.floor(W * Math.min(0.16, Math.max(0.04, cornerRadius / 1.2))));
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.beginPath();
  // Manual rounded-rect path (roundRect not universally supported)
  ctx.moveTo(rPx, 0);
  ctx.lineTo(W - rPx, 0);
  ctx.quadraticCurveTo(W, 0, W, rPx);
  ctx.lineTo(W, H - rPx);
  ctx.quadraticCurveTo(W, H, W - rPx, H);
  ctx.lineTo(rPx, H);
  ctx.quadraticCurveTo(0, H, 0, H - rPx);
  ctx.lineTo(0, rPx);
  ctx.quadraticCurveTo(0, 0, rPx, 0);
  ctx.closePath();
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.restore();
  ctx.globalCompositeOperation = 'source-over';
}

function drawBloomEdges(ctx, t) {
  // Faint colored RGB-fringe at the very edges to suggest CRT chromatic shift
  const W = TEX_W, H = TEX_H;
  ctx.save();
  ctx.globalAlpha = 0.15;
  ctx.fillStyle = '#ff3060';
  ctx.fillRect(0, 0, 4, H);
  ctx.fillStyle = '#30b0ff';
  ctx.fillRect(W - 4, 0, 4, H);
  ctx.restore();
}
