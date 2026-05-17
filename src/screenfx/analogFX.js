// analogFX.js
// ------------
// Layered, canvas-based analog-video FX for the CRT picture. Drawn as a
// post-pass after the base content has been rendered into the picture
// canvas (see TVScreen.jsx). The pass uses a back-buffer canvas so it can
// READ the unmodified base while it WRITES distortions back into the
// main canvas.
//
// Design goals (from spec):
//   * subtle and persistent baseline (always present)
//   * intermittent transient artifacts (tearing, tracking wobble)
//   * stronger artifacts during transitions (channel change, guide,
//     puck step, power transition) — controlled by the `intensity`
//     argument, which the caller spikes above 1.0 for short bursts
//   * never overpower readability — we scale per `mode` so the TV Guide
//     gets a lighter dose than the project / SMPTE base
//
// Architecture is intentionally simple: every effect is a self-contained
// canvas pass. No shaders, no extra geometry, no extra render targets.
// All tunables are exported as named constants below.

/* ─── Tunable constants ────────────────────────────────────────────── */

// Persistent baseline opacities. Each effect's runtime alpha = constant *
// modeScale * intensity.
//
// Tuning pass (latest): "more pronounced and more frequent, but not
// distracting". Bumped baseline opacities ~15–80% and roughly doubled
// most per-second event frequencies. Headroom kept below the point
// where small text in the TV Guide becomes hard to read — that mode
// still has its own scale multiplier in MODE_SCALE.
export const SCANLINE_OPACITY        = 0.22;     // was 0.18
export const NOISE_OPACITY           = 0.062;    // was 0.045
export const GHOST_OPACITY           = 0.092;    // was 0.075
export const GHOST_OFFSET_X          = 5;        // was 4 (a touch more drift)
export const GHOST_OFFSET_Y          = -2;
export const CHROMA_OFFSET           = 3;        // was 2 (slightly wider fringe)
export const CHROMA_OPACITY          = 0.13;     // was 0.11

// Luminance flutter intentionally stays off — the brief pass that
// enabled it read as "screen brightness pulse", which felt strobing.
// The dial is still here for anyone who wants to add a tiny amount.
export const FLICKER_INTENSITY       = 0.0;

// Tracking-style intermittent artifacts. Frequencies are events / sec.
export const TRACKING_LINE_OPACITY     = 0.18;   // was 0.10 — crawl lines now clearly visible
export const TRACKING_WOBBLE_FREQUENCY = 0.85;   // was 0.45
export const TRACKING_WOBBLE_INTENSITY = 0.60;   // was 0.55
export const LINE_WARP_FREQUENCY       = 1.10;   // was 0.55 (doubled)
export const LINE_WARP_INTENSITY       = 0.90;   // was 0.85
export const FRAME_SPLIT_FREQUENCY     = 0.32;   // was 0.18 — still rare, but ~2× more often
export const FRAME_SPLIT_INTENSITY     = 1.0;
export const GLITCH_BAND_FREQUENCY     = 0.95;   // was 0.50 (~2× more often)
export const GLITCH_BAND_INTENSITY     = 1.05;   // was 1.00
export const SYNC_DISTORT_FREQUENCY    = 0.18;   // was 0.12
export const SYNC_DISTORT_INTENSITY    = 0.45;   // was 0.40

// Prev-frame blue-tinted ghost (the "frame bleed" / tape afterimage).
// Always on, very subtle; intensifies during transition bursts.
export const FRAME_BLEED_OPACITY       = 0.065;  // was 0.05
export const FRAME_BLEED_TINT          = '#88aaff';

// Transitional events multiply baseline intensity by this much, for
// roughly half a second.
export const TRANSITION_GLITCH_MULTIPLIER = 3.4;

/* ─── Mode-aware readability scaling ───────────────────────────────── */
// Lower values mean lighter distortion for that mode (so text stays
// legible). 'guide' is the strictest — it's full of small type.
const MODE_SCALE = {
  boot:    1.25,  // boot static / NO SIGNAL — stylized distortion OK
  project: 1.00,  // SMPTE + name overlay — full baseline
  guide:   0.55,  // TV Guide — lighter so rows stay readable
  off:     0.85,  // during power-down collapse
};

/* ─── Noise tile (built once, reused) ──────────────────────────────── */

let _noiseTile = null;
function getNoiseTile() {
  if (_noiseTile) return _noiseTile;
  const SIZE = 192;
  const c = document.createElement('canvas');
  c.width = SIZE; c.height = SIZE;
  const cx = c.getContext('2d');
  const img = cx.createImageData(SIZE, SIZE);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = 120 + Math.floor(Math.random() * 135);
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  _noiseTile = c;
  return c;
}

/* ─── Internal helpers ─────────────────────────────────────────────── */

// Smooth-step random walk so wobble events feel mechanical rather than
// jittery. Per-frame: returns 0..1.
function smoothPulse(t, freq, phase = 0) {
  return 0.5 + 0.5 * Math.sin(t * freq * Math.PI * 2 + phase);
}

/**
 * Snapshot the current picture into the back-buffer so subsequent FX
 * passes (ghost, chroma, tearing, wobble) can read the unmodified base.
 *
 * Also rotates the prev-frame buffer: whatever was in `prevBackCanvas`
 * (the back-buffer from the LAST frame) is left intact for the caller
 * to read this frame; afterward the caller is expected to copy the
 * current back-buffer into `prevBackCanvas` for next frame. We do not
 * do that copy inside applyAnalogFX so we can reason about timing
 * cleanly (see TVScreen.jsx).
 */
export function snapshotBackBuffer(ctx, backCtx, backCanvas) {
  backCtx.clearRect(0, 0, backCanvas.width, backCanvas.height);
  backCtx.drawImage(ctx.canvas, 0, 0);
}

/**
 * Copy the back-buffer (current frame) into the prev-buffer for next
 * frame's frame-bleed effect.
 */
export function rotatePrevBackBuffer(prevCtx, prevCanvas, backCanvas) {
  prevCtx.clearRect(0, 0, prevCanvas.width, prevCanvas.height);
  prevCtx.drawImage(backCanvas, 0, 0);
}

/**
 * Compose the layered analog FX onto `ctx`. VHS-tape flavoured — emphasis
 * on tracking artifacts, frame bleed, and line warps instead of brightness
 * pulses (which the user explicitly didn't want).
 *
 * Render order:
 *   1. Frame bleed (blue-tinted prev-frame ghost — tape afterimage)
 *   2. Ghost (residual image persistence — current frame, offset)
 *   3. Chroma misregistration (RGB fringe)
 *   4. Line warp (a band bent sinusoidally in X — tracking wobble)
 *   5. Tracking wobble (whole-band horizontal slide — coarser variant)
 *   6. Frame split (top + bottom from different X offsets — tape tear)
 *   7. Horizontal tearing (a few thin bands shifted in X)
 *   8. Sync distortion (brief horizontal compression — transitional)
 *   9. Analog noise (animated tile)
 *  10. Persistent tracking-line band (a faint always-on tracking strip)
 *  11. Scanlines (thin horizontal lines + slow brightness roll)
 *  12. Luminance flutter (OFF by default — kept for tunability)
 */
export function applyAnalogFX(ctx, backCanvas, opts) {
  const W = opts.W ?? ctx.canvas.width;
  const H = opts.H ?? ctx.canvas.height;
  const t = opts.t ?? 0;
  const dt = opts.dt ?? 0.016;
  const intensity = Math.max(0, opts.intensity ?? 1);
  const mode = opts.mode ?? 'project';
  const ms = MODE_SCALE[mode] ?? 1.0;
  const prevBack = opts.prevBackCanvas ?? null;

  /* ── 1. Frame bleed — faint blue-tinted echo of the PREVIOUS frame.
        Gives a VHS "head not perfectly clean" afterimage. Subtle but
        always on; mildly intensifies during transitions. */
  if (prevBack && FRAME_BLEED_OPACITY > 0) {
    ctx.save();
    const a = FRAME_BLEED_OPACITY * ms * Math.min(2.5, intensity);
    ctx.globalAlpha = a;
    ctx.globalCompositeOperation = 'screen';
    // Slight upward + slow horizontal drift so the bleed feels analog
    const bx = Math.sin(t * 0.6) * 1.2;
    ctx.drawImage(prevBack, bx, -1);
    // Cool/blue overlay on the bleed using the same alpha
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = a * 0.45;
    ctx.fillStyle = FRAME_BLEED_TINT;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  /* ── 2. Ghost — faint horizontal-shifted echo of the base picture ── */
  if (GHOST_OPACITY > 0) {
    ctx.save();
    ctx.globalAlpha = GHOST_OPACITY * ms * Math.min(2.2, intensity);
    ctx.globalCompositeOperation = 'screen';
    // Tiny per-second drift so the ghost feels like analog wandering
    const drift = Math.sin(t * 0.7) * 1.5;
    ctx.drawImage(backCanvas, GHOST_OFFSET_X + drift, GHOST_OFFSET_Y);
    ctx.restore();
  }

  /* ── 3. Chroma misregistration ──
     Two cheap shifted copies of the base with `screen` blending. At
     high-contrast edges this reads as red/cyan fringing. Subtle. */
  if (CHROMA_OFFSET > 0 && CHROMA_OPACITY > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const a = CHROMA_OPACITY * ms * Math.min(2.0, intensity);
    const off = CHROMA_OFFSET * Math.max(1, intensity * 0.8);
    ctx.globalAlpha = a * 0.55;
    ctx.drawImage(backCanvas, +off, 0);
    ctx.drawImage(backCanvas, -off, 0);
    ctx.restore();
  }

  /* ── 4. Line warp — a horizontal band bent along a sine wave in X.
        Reads as tape tracking. Re-uses the back-buffer so the warp
        carries the actual picture content (not just darkness). */
  {
    const eventsThisFrame = LINE_WARP_FREQUENCY * dt * intensity * (mode === 'guide' ? 0.4 : 1);
    if (Math.random() < eventsThisFrame) {
      const bandH = 24 + Math.random() * 80;
      const bandY = Math.floor(Math.random() * (H - bandH));
      const amp = 8 * LINE_WARP_INTENSITY * intensity * ms;
      const period = 18 + Math.random() * 18;   // px per cycle
      const phase = Math.random() * Math.PI * 2;
      ctx.save();
      // Black out the original band so the warped copy reads on top.
      ctx.fillStyle = '#000';
      ctx.fillRect(0, bandY, W, bandH);
      // Draw the band line-by-line, each line shifted by sin(y)
      for (let y = 0; y < bandH; y++) {
        const shift = Math.sin(((bandY + y) / period) * Math.PI * 2 + phase) * amp;
        ctx.drawImage(backCanvas, 0, bandY + y, W, 1, shift, bandY + y, W, 1);
      }
      ctx.restore();
    }
  }

  /* ── 5. Tracking wobble — coarser whole-band slide for a single frame. */
  {
    const eventsThisFrame =
      TRACKING_WOBBLE_FREQUENCY * dt * intensity * (mode === 'guide' ? 0.4 : 1);
    if (Math.random() < eventsThisFrame) {
      const bandH = 16 + Math.random() * 60;
      const bandY = Math.random() * (H - bandH);
      const amp = 18 * TRACKING_WOBBLE_INTENSITY * intensity * ms;
      const shift = (Math.random() - 0.5) * amp;
      ctx.save();
      ctx.fillStyle = '#000';
      ctx.fillRect(0, bandY, W, bandH);
      ctx.drawImage(backCanvas, 0, bandY, W, bandH, shift, bandY, W, bandH);
      ctx.restore();
    }
  }

  /* ── 6. Frame split — picture cut in half horizontally; the top half
        comes from one shift, the bottom from another.  Strong VHS
        tape-snap feel.  Rare. */
  {
    const eventsThisFrame =
      FRAME_SPLIT_FREQUENCY * dt * intensity * (mode === 'guide' ? 0.35 : 1);
    if (Math.random() < eventsThisFrame) {
      const splitY = Math.floor(H * (0.25 + Math.random() * 0.5));
      const amp = 14 * FRAME_SPLIT_INTENSITY * intensity * ms;
      const topShift = (Math.random() - 0.5) * amp;
      const botShift = -topShift * (0.6 + Math.random() * 0.6);
      ctx.save();
      // Black out + redraw both halves from the back-buffer at their
      // shifts. Skip the bottom 38 px (button labels strip).
      const safeBot = Math.min(splitY + (H - splitY - 38), H);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, splitY);
      ctx.fillRect(0, splitY, W, safeBot - splitY);
      ctx.drawImage(backCanvas, 0, 0, W, splitY, topShift, 0, W, splitY);
      ctx.drawImage(backCanvas, 0, splitY, W, safeBot - splitY, botShift, splitY, W, safeBot - splitY);
      // Bright seam (one scanline) at the split
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(0, splitY, W, 1);
      ctx.restore();
    }
  }

  /* ── 7. Horizontal tearing — a few THIN bands shifted in X. */
  {
    const expectedBands =
      GLITCH_BAND_FREQUENCY * dt * intensity * 8 * (mode === 'guide' ? 0.45 : 1);
    const nBands = Math.floor(expectedBands + Math.random() * 0.5);
    for (let i = 0; i < nBands; i++) {
      const bandH = 1 + Math.floor(Math.random() * 4);
      const bandY = Math.floor(Math.random() * (H - bandH));
      const amp = 26 * GLITCH_BAND_INTENSITY * intensity * ms;
      const shift = (Math.random() - 0.5) * amp;
      ctx.save();
      // Skip the bottom 30px so the persistent button labels stay clean
      if (bandY > H - 38) { ctx.restore(); continue; }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, bandY, W, bandH);
      ctx.drawImage(backCanvas, 0, bandY, W, bandH, shift, bandY, W, bandH);
      ctx.restore();
    }
  }

  /* ── 8. Sync distortion — short horizontal compression/stretch. */
  if (intensity > 1.4) {
    const eventsThisFrame = SYNC_DISTORT_FREQUENCY * dt * (intensity - 1);
    if (Math.random() < eventsThisFrame) {
      const bandH = 30 + Math.random() * 90;
      const bandY = Math.random() * (H - bandH);
      const stretch = 1 + (Math.random() - 0.5) * 0.18 * SYNC_DISTORT_INTENSITY * intensity;
      ctx.save();
      ctx.fillStyle = '#000';
      ctx.fillRect(0, bandY, W, bandH);
      const newW = W * stretch;
      const xOff = (W - newW) / 2;
      ctx.drawImage(backCanvas, 0, bandY, W, bandH, xOff, bandY, newW, bandH);
      ctx.restore();
    }
  }

  /* ── 9. Analog noise — tile + per-frame UV shift. */
  if (NOISE_OPACITY > 0) {
    const tile = getNoiseTile();
    ctx.save();
    ctx.globalAlpha = NOISE_OPACITY * ms * Math.min(2.5, intensity);
    ctx.globalCompositeOperation = 'overlay';
    const ox = Math.floor(Math.random() * tile.width);
    const oy = Math.floor(Math.random() * tile.height);
    for (let y = -tile.height; y < H + tile.height; y += tile.height) {
      for (let x = -tile.width; x < W + tile.width; x += tile.width) {
        ctx.drawImage(tile, x - ox, y - oy);
      }
    }
    ctx.restore();
  }

  /* ── 10. Persistent tracking-line band — three faint horizontal
        tracking lines that crawl up the picture at different speeds,
        like a VHS tape with slightly off-spec tracking. Always on. */
  if (TRACKING_LINE_OPACITY > 0) {
    const crawlA = ((H + 60) - (t * 22)        % (H + 60));   // fast upward crawl
    const crawlB = ((H + 90) - (t * 13.5 + 80) % (H + 90));   // medium
    const crawlC = ((H + 120) - (t * 7.8 + 200) % (H + 120)); // slow
    ctx.save();
    ctx.globalAlpha = TRACKING_LINE_OPACITY * ms * Math.min(1.7, intensity);
    // Strongest line (3-pixel stack with a brighter middle)
    ctx.fillStyle = '#0c0c0c';
    ctx.fillRect(0, crawlA - 4, W, 2);
    ctx.fillRect(0, crawlA - 1, W, 1);
    ctx.fillRect(0, crawlA + 2, W, 1);
    // Medium line
    ctx.globalAlpha *= 0.75;
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(0, crawlB - 3, W, 1);
    ctx.fillRect(0, crawlB,     W, 1);
    // Slow faint third line — adds a sense of continuous drift
    ctx.globalAlpha *= 0.55;
    ctx.fillStyle = '#202020';
    ctx.fillRect(0, crawlC,     W, 1);
    ctx.restore();
  }

  /* ── 11. Scanlines + a very faint rolling band (NOT a luminance pulse;
        amplitude was reduced so it reads as a tracking scan rather
        than a brightness flicker). */
  if (SCANLINE_OPACITY > 0) {
    ctx.save();
    ctx.globalAlpha = SCANLINE_OPACITY * ms * Math.min(1.4, intensity);
    ctx.fillStyle = '#000';
    for (let y = 0; y < H; y += 3) ctx.fillRect(0, y, W, 1);
    ctx.restore();

    // Rolling brightness band — a touch stronger and a touch faster
    // than before, but still a soft scan, not a luminance pulse.
    const rollY = (t * 20) % H;                          // was 16
    const bandH = 100 + (intensity - 1) * 35;            // was 90 + (i-1)*30
    const grad = ctx.createLinearGradient(0, rollY - bandH / 2, 0, rollY + bandH / 2);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, `rgba(255,255,255,${0.032 * Math.min(2, intensity)})`);   // was 0.022
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save();
    ctx.fillStyle = grad;
    ctx.fillRect(0, rollY - bandH / 2, W, bandH);
    ctx.restore();
  }

  /* ── 12. Luminance flutter — disabled by default (FLICKER_INTENSITY=0).
        Code path kept so it's trivial to dial in a tiny amount later
        if desired. */
  if (FLICKER_INTENSITY > 0) {
    const flicker = (
      Math.sin(t * 17.3) * 0.55 +
      Math.sin(t * 23.7) * 0.45
    ) * FLICKER_INTENSITY * Math.min(2.0, intensity);
    if (flicker > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgba(255,255,255,${Math.min(0.45, Math.abs(flicker))})`;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }
}
