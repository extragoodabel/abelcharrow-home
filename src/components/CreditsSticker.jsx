import { useEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { DEBUG_BUTTON_TARGETS } from '../debug.js';

/**
 * CreditsSticker
 * --------------
 * "Product details" sticker on the underside of the VCR. Visible when
 * the user pans the camera below the rig and looks up.
 *
 * Implementation:
 *   • One canvas-backed plane carries the printed sticker face.
 *   • Invisible hit planes sit over each clickable text region (5
 *     sketchfab artist links + project partner + Girl Noise Press +
 *     Extra Good logo) and open URLs in new tabs.
 *   • Rotated so the plane's normal points -Y (down). Slight forward
 *     Z offset so the sticker sits proud of the chassis underside
 *     and reads from the typical viewing angle.
 *
 * Logo asset:
 *   The Extra Good wordmark is drawn from a `/extragood-logo.png`
 *   image if it exists in `/public/`. If the file is missing we fall
 *   back to a typographic placeholder. Drop a transparent PNG (or
 *   SVG-converted PNG) at `public/extragood-logo.png` to swap in the
 *   real mark.
 */

// ─── Canvas dimensions ────────────────────────────────────────────────
const TEX_W = 2048;
const TEX_H = 1200;

// ─── Sticker physical size (world units) ──────────────────────────────
export const STICKER_W = 1.7;
export const STICKER_H = STICKER_W * (TEX_H / TEX_W);   // ~1.00

// ─── Logo asset URLs to try (first that loads wins) ───────────────────
// The user dropped two files in /public — a namemark PNG (priority)
// and a mark-only SVG (fallback). Spaces in the filenames need to be
// URL-encoded so fetches don't 404.
const LOGO_URLS = [
  '/eg_logo2@3x%20copy.png',     // real Extra Good NAMEMARK (priority)
  '/eg_mark%20copy.svg',         // mark only — secondary fallback
];

// ─── Clickable link regions, in CANVAS px (top-left + size) ───────────
// IMPORTANT: each hitbox is sized to wrap ONLY the printed link text,
// not the full row. Non-linked text (section headers, body lines,
// borders, certification stamps, reserved area) intentionally has no
// hitbox, so the cursor stays default there and clicks fall through
// to OrbitControls.
const LINKS = [
  // ── Left column ──
  // JOHNZELEK.COM (tightened from 460 → 380 — only the link line, not the row)
  { id: 'johnzelek', cx:   85, cy:  398, w: 380, h: 50, url: 'https://johnzelek.com' },
  // GIRL NOISE PRESS — small secondary line inside the LITERARY REFERENCE
  // block; hitbox already only covers the press name, not "available through".
  { id: 'girlnoise', cx:  270, cy:  580, w: 280, h: 44, url: 'https://www.girlnoise.press/collections/our-books/products/hackles-by-makayla-danielle-gay' },
  // SOMAFM.COM — new clickable URL under the MUSIC section.
  { id: 'somafm',    cx:   85, cy:  820, w: 300, h: 50, url: 'https://somafm.com' },

  // ── Right column — Sketchfab credits ──
  // Hit areas now match the per-row text width (was a uniform 800 px).
  { id: 'sf-keon',     cx: 1070, cy: 370, w: 460, h: 50, url: 'https://sketchfab.com/Keon1x' },
  { id: 'sf-shader',   cx: 1070, cy: 430, w: 640, h: 50, url: 'https://sketchfab.com/Shaderbytes' },
  { id: 'sf-dolgov',   cx: 1070, cy: 490, w: 700, h: 50, url: 'https://sketchfab.com/Dolgov12' },
  { id: 'sf-artem',    cx: 1070, cy: 550, w: 540, h: 50, url: 'https://sketchfab.com/temp0.crazy' },
  { id: 'sf-ugar',     cx: 1070, cy: 610, w: 780, h: 50, url: 'https://sketchfab.com/ugarychev' },
  { id: 'sf-setsubou', cx: 1070, cy: 670, w: 500, h: 50, url: 'https://sketchfab.com/setsubou' },

  // ── Extra Good namemark (bottom-right) ──
  { id: 'egs',         cx: 1530, cy: 950, w: 460, h: 200, url: 'https://www.extragood.studio' },
];

/* ── Async logo loader ─────────────────────────────────────────────── */
function tryLoadLogo() {
  return new Promise((resolve) => {
    let idx = 0;
    const next = () => {
      if (idx >= LOGO_URLS.length) { resolve(null); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => { idx++; next(); };
      img.src = LOGO_URLS[idx];
    };
    next();
  });
}

/* ── Build the sticker face ────────────────────────────────────────── */
function buildStickerCanvas(logoImg) {
  const canvas = document.createElement('canvas');
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const c = canvas.getContext('2d');

  // Aged off-white base. Two-tone gradient + sparse grain noise.
  const baseGrad = c.createLinearGradient(0, 0, 0, TEX_H);
  baseGrad.addColorStop(0, '#f3ead7');
  baseGrad.addColorStop(1, '#e7dcc4');
  c.fillStyle = baseGrad;
  c.fillRect(0, 0, TEX_W, TEX_H);
  for (let i = 0; i < 1800; i++) {
    c.fillStyle = `rgba(120,100,70,${Math.random() * 0.045})`;
    c.fillRect(Math.random() * TEX_W, Math.random() * TEX_H, 2, 2);
  }
  // Subtle corner stains
  const stain = (cx, cy, r, alpha) => {
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(90,60,30,${alpha})`);
    g.addColorStop(1, 'rgba(90,60,30,0)');
    c.fillStyle = g;
    c.fillRect(cx - r, cy - r, r * 2, r * 2);
  };
  stain(120,         120,         220, 0.10);
  stain(TEX_W - 160, TEX_H - 200, 280, 0.08);
  stain(TEX_W / 2,   TEX_H - 80,  340, 0.06);

  // Outer borders
  c.strokeStyle = '#2a241d';
  c.lineWidth = 5;
  c.strokeRect(40, 40, TEX_W - 80, TEX_H - 80);
  c.strokeStyle = 'rgba(42,36,29,0.35)';
  c.lineWidth = 2;
  c.strokeRect(60, 60, TEX_W - 120, TEX_H - 120);

  // ── Header bar ──
  // Title is now "ASSET CREDITS" (was "EXTRA GOOD STUDIO — ARCHIVE
  // UNIT"). The Extra Good namemark moved exclusively to the bottom-
  // right corner of the sticker.
  c.fillStyle = '#1a1612';
  c.fillRect(40, 40, TEX_W - 80, 140);
  c.fillStyle = '#f3ead7';
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  c.font = 'bold 62px "Courier New", monospace';
  c.fillText('ASSET CREDITS', 80, 110);
  c.textAlign = 'right';
  c.font = '500 30px "Courier New", monospace';
  c.fillText('MODEL: ABEL-V2   ·   SER: 0000-EGS-001', TEX_W - 80, 110);

  // ── Compliance badges row ──
  const badgeY = 210;
  const drawBadge = (x, label) => {
    c.strokeStyle = '#2a241d';
    c.lineWidth = 2;
    c.strokeRect(x, badgeY, 110, 46);
    c.fillStyle = '#2a241d';
    c.font = 'bold 22px "Helvetica Neue", Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(label, x + 55, badgeY + 23);
  };
  drawBadge(85,  'FCC');
  drawBadge(210, 'CE');
  drawBadge(335, 'RoHS');
  drawBadge(460, '⚡ 12V');
  drawBadge(585, '○ NTSC');

  // ── Helpers ──
  const leftX = 85;
  const sectionHeader = (label, y) => {
    c.fillStyle = '#1a1612';
    c.font = 'bold 30px "Helvetica Neue", Arial, sans-serif';
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillText(label, leftX, y);
    c.strokeStyle = '#1a1612';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(leftX, y + 8);
    c.lineTo(leftX + 280, y + 8);
    c.stroke();
  };
  const drawLink = (text, x, y, w) => {
    c.fillStyle = '#1a1612';
    c.font = 'bold 30px "Courier New", monospace';
    c.textAlign = 'left';
    c.textBaseline = 'top';
    c.fillText(text, x, y);
    c.strokeStyle = '#1a1612';
    c.lineWidth = 2;
    c.setLineDash([6, 4]);
    c.beginPath();
    c.moveTo(x, y + 38);
    c.lineTo(x + w, y + 38);
    c.stroke();
    c.setLineDash([]);
  };

  // ── LEFT COLUMN ──
  // COLLABORATOR — combines the old PROJECT PARTNER section with the
  // requested copy "Collaborator, Extra Good projects — John Zelek".
  sectionHeader('COLLABORATOR — EXTRA GOOD PROJECTS', 340);
  c.fillStyle = '#1a1612';
  c.font = '28px "Helvetica Neue", Arial, sans-serif';
  c.textBaseline = 'top';
  c.fillText('John Zelek', leftX, 358);
  drawLink('▸  JOHNZELEK.COM', leftX, 400, 360);

  // LITERARY REFERENCE — re-hierarchied so the AUTHOR is the primary
  // emphasis, Hackles is secondary, Girl Noise Press is supporting.
  //   1. Bold author line   — "Hackles by Makayla Danielle Gay"
  //   2. Quiet support line — "available through Girl Noise Press"
  //      (still hyperlinked; styled small so it doesn't compete)
  sectionHeader('LITERARY REFERENCE', 510);
  // Main attribution — author front and centre.
  c.fillStyle = '#1a1612';
  c.font = 'bold 32px "Helvetica Neue", Arial, sans-serif';
  c.textBaseline = 'top';
  c.fillText('Hackles by Makayla Danielle Gay', leftX, 540);
  // Supporting line for Girl Noise Press — small + faint, with a
  // dashed underline only on the press name so the click affordance
  // is clear without overpowering the author credit.
  c.fillStyle = '#5c5247';
  c.font = '22px "Helvetica Neue", Arial, sans-serif';
  c.fillText('available through ', leftX, 590);
  const supportPrefixWidth = c.measureText('available through ').width;
  c.fillStyle = '#1a1612';
  c.font = 'bold 22px "Courier New", monospace';
  const pressX = leftX + supportPrefixWidth;
  c.fillText('GIRL NOISE PRESS', pressX, 590);
  // Hairline dashed underline under "GIRL NOISE PRESS" only.
  c.strokeStyle = '#1a1612';
  c.lineWidth = 1.5;
  c.setLineDash([4, 3]);
  c.beginPath();
  const pressW = c.measureText('GIRL NOISE PRESS').width;
  c.moveTo(pressX, 620);
  c.lineTo(pressX + pressW, 620);
  c.stroke();
  c.setLineDash([]);

  // ── MUSIC ──
  // Three stacked lines with the same hierarchy as the other sections:
  //   1. MUSIC          — section heading (sectionHeader helper draws underline)
  //   2. SomaFM         — credited entity, medium weight
  //   3. ▸ SOMAFM.COM   — the clickable URL, drawLink dashed underline
  // Generous vertical spacing prevents the underline from colliding
  // with the body line below it.
  sectionHeader('MUSIC', 735);
  c.fillStyle = '#1a1612';
  c.font = '28px "Helvetica Neue", Arial, sans-serif';
  c.textBaseline = 'top';
  c.fillText('SomaFM', leftX, 778);
  drawLink('▸  SOMAFM.COM', leftX, 825, 280);

  // RESERVED block — pushed down to clear the new MUSIC link.
  c.fillStyle = '#7a7065';
  c.font = 'bold 22px "Helvetica Neue", Arial, sans-serif';
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillText('RESERVED / ADDITIONAL CREDITS', leftX, 920);
  c.strokeStyle = 'rgba(122,112,101,0.7)';
  c.lineWidth = 1;
  for (let i = 0; i < 2; i++) {
    const y = 950 + i * 32;
    c.beginPath();
    c.moveTo(leftX, y);
    c.lineTo(leftX + 700, y);
    c.stroke();
  }

  // ── RIGHT COLUMN: 3D ASSETS / SKETCHFAB ──
  const rightX = 1070;
  c.fillStyle = '#1a1612';
  c.font = 'bold 30px "Helvetica Neue", Arial, sans-serif';
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillText('3D ASSETS / SKETCHFAB', rightX, 320);
  c.strokeStyle = '#1a1612';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(rightX, 328);
  c.lineTo(rightX + 380, 328);
  c.stroke();

  const sketchfabRows = [
    { y: 378, text: '▸  CRT TV — Keon1x' },
    { y: 438, text: '▸  Tv Retro V3 — Shaderbytes' },
    { y: 498, text: '▸  VHS — Ilgis (Dolgov) Fatykhov' },
    { y: 558, text: '▸  VHS player — Artem P' },
    { y: 618, text: '▸  Vinyl player Pioneer — ugarychev' },
    { y: 678, text: '▸  VHS Tape — Setsubou' },
  ];
  sketchfabRows.forEach((r) => {
    c.fillStyle = '#1a1612';
    c.font = '26px "Courier New", monospace';
    c.textBaseline = 'top';
    c.fillText(r.text, rightX, r.y);
    c.strokeStyle = '#1a1612';
    c.lineWidth = 1;
    c.setLineDash([5, 4]);
    c.beginPath();
    c.moveTo(rightX, r.y + 34);
    c.lineTo(rightX + 720, r.y + 34);
    c.stroke();
    c.setLineDash([]);
  });

  // ── Extra Good namemark (bottom-right) ──
  // No dark backing card — the logo sits directly on the off-white
  // sticker background. The previous design painted a black rectangle
  // here and drew the namemark on top, which produced a black-on-black
  // smear when the source PNG was also dark artwork on transparent.
  // Now the artwork is drawn straight onto the sticker, with alpha
  // transparency preserved. If the namemark turns out to be drawn in
  // a too-light tone (white on transparent), we have a re-tint
  // fallback below — see SAFE_NAMEMARK_TINT.
  const logoX = 1530;
  const logoY = 950;
  const logoW = 460;
  const logoH = 200;

  if (logoImg && logoImg.width > 0 && logoImg.height > 0) {
    // Fit the namemark into its allotted area with margin, centered.
    const margin = 18;
    const maxW = logoW - margin * 2;
    const maxH = logoH - margin * 2;
    const ratio = Math.min(maxW / logoImg.width, maxH / logoImg.height);
    const drawW = logoImg.width * ratio;
    const drawH = logoImg.height * ratio;
    const dx = logoX + (logoW - drawW) / 2;
    const dy = logoY + (logoH - drawH) / 2;

    // Re-tint the namemark to dark ink via a temp canvas + source-in
    // composite. This guarantees we get crisp DARK lettering on the
    // off-white sticker no matter whether the source PNG was drawn in
    // black or white — we keep ONLY the alpha shape and fill it with
    // our chosen ink colour.
    const tmp = document.createElement('canvas');
    tmp.width = Math.max(1, Math.ceil(drawW));
    tmp.height = Math.max(1, Math.ceil(drawH));
    const tc = tmp.getContext('2d');
    tc.drawImage(logoImg, 0, 0, tmp.width, tmp.height);
    tc.globalCompositeOperation = 'source-in';
    tc.fillStyle = '#1a1612';                    // dark ink, matches body text
    tc.fillRect(0, 0, tmp.width, tmp.height);
    c.drawImage(tmp, dx, dy);
  } else {
    // Typographic fallback — only renders if /eg_logo2@3x copy.png and
    // /eg_mark copy.svg both fail to load. Drawn in dark ink directly
    // on the off-white sticker (no contrast card).
    c.fillStyle = '#1a1612';
    c.font = 'bold 44px "Helvetica Neue", Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    c.fillText('EXTRA GOOD', logoX + logoW / 2, logoY + 90);
    c.font = '600 26px "Helvetica Neue", Arial, sans-serif';
    c.fillText('STUDIO  ▸', logoX + logoW / 2, logoY + 140);
    // small geometric mark
    c.strokeStyle = '#1a1612';
    c.lineWidth = 2;
    c.strokeRect(logoX + logoW / 2 - 14, logoY + 28, 28, 28);
    c.fillStyle = '#1a1612';
    c.fillRect(logoX + logoW / 2 - 8, logoY + 34, 16, 16);
  }

  // Small print. Bottom-left now reads exactly the copyright line
  // requested by the spec — no Extra Good text here (the namemark
  // lives in the bottom-right card).
  c.fillStyle = '#5c5247';
  c.font = '20px "Courier New", monospace';
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillText('Abel Charrow (c) copyright 2026', 85, TEX_H - 60);
  c.textAlign = 'right';
  c.fillText('REV 01', TEX_W - 85, TEX_H - 60);

  return canvas;
}

/* ── Component ─────────────────────────────────────────────────────── */

export default function CreditsSticker({
  // Position iteration:
  //   y=-0.005 → 0.215  (raise 100 px to clear the VCR feet)
  //   z= 0     → 0.30   (shift forward 135 px so the label reads from
  //                      the typical viewing angle)
  //   y=0.215  → 0.259  (raise another 20 px — the sticker was still
  //                      reading as floating just below the chassis,
  //                      now seats flush with the underside)
  position = [0, 0.259, 0.30],
}) {
  const [tex, setTex] = useState(null);
  // Tracks which link is currently hovered. Only the hovered link's
  // hitbox shows a highlight tint — the rest remain invisible so the
  // sticker reads as a static printed product label by default.
  const [hoverId, setHoverId] = useState(null);
  // We write to the canvas element's style.cursor directly because the
  // canvas's own `cursor: grab` CSS rule would otherwise win over a
  // body-level `cursor: pointer`. Going through gl.domElement is the
  // only reliable way to force a pointer over hyperlink hitboxes.
  const { gl } = useThree();

  useEffect(() => {
    let cancelled = false;
    let createdTex = null;
    // Try to fetch the logo first, then build the canvas. Either way
    // the sticker renders — falls back to typographic mark if the
    // image asset is missing.
    (async () => {
      const logoImg = await tryLoadLogo();
      if (cancelled) return;
      const canvas = buildStickerCanvas(logoImg);
      const t = new THREE.CanvasTexture(canvas);
      t.colorSpace = THREE.SRGBColorSpace;
      t.minFilter = THREE.LinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.anisotropy = 8;
      t.needsUpdate = true;
      createdTex = t;
      setTex(t);
    })();
    return () => {
      cancelled = true;
      if (createdTex) createdTex.dispose();
    };
  }, []);

  // Convert each link's canvas-pixel rect into plane-local meters.
  const linkBoxes = useMemo(() => LINKS.map((L) => {
    const cxc = L.cx + L.w / 2;
    const cyc = L.cy + L.h / 2;
    const px = (cxc / TEX_W - 0.5) * STICKER_W;
    const py = (0.5 - cyc / TEX_H) * STICKER_H;
    const ww = (L.w / TEX_W) * STICKER_W;
    const hh = (L.h / TEX_H) * STICKER_H;
    return { id: L.id, url: L.url, px, py, ww, hh };
  }), []);

  // rotation=[+π/2, 0, 0] makes the plane's normal point -Y (down) so
  // the sticker is visible only from below the VCR.

  if (!tex) return null;

  const handleOver = (id) => (e) => {
    e.stopPropagation();
    setHoverId(id);
    // Force pointer cursor on the actual canvas element. document.body
    // cursor is overridden by the canvas's own `cursor: grab` CSS rule
    // and would not display the pointer otherwise.
    if (gl?.domElement) gl.domElement.style.cursor = 'pointer';
  };
  const handleOut = (e) => {
    e.stopPropagation();
    setHoverId(null);
    // Restore to '' so the canvas's CSS rule takes over again (which
    // is `cursor: grab` for orbit/drag).
    if (gl?.domElement) gl.domElement.style.cursor = '';
  };
  const handleClick = (url) => (e) => {
    e.stopPropagation();
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <group position={position} rotation={[Math.PI / 2, 0, 0]}>
      <mesh>
        <planeGeometry args={[STICKER_W, STICKER_H]} />
        <meshStandardMaterial
          map={tex}
          roughness={0.78}
          metalness={0.04}
          side={THREE.FrontSide}
        />
      </mesh>

      {linkBoxes.map((b) => {
        // Hover-only highlight. At rest every hitbox is fully
        // transparent so the credits read as a static printed label.
        // The hovered link gets a faint yellow wash; non-link areas of
        // the sticker have no hitbox at all and so never highlight.
        const isHovered = hoverId === b.id;
        return (
          <mesh
            key={b.id}
            position={[b.px, b.py, 0.0015]}
            onPointerOver={handleOver(b.id)}
            onPointerOut={handleOut}
            onClick={handleClick(b.url)}
          >
            <planeGeometry args={[b.ww, b.hh]} />
            <meshBasicMaterial
              color="#ffcc44"
              transparent
              opacity={isHovered ? 0.22 : 0}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
        );
      })}
    </group>
  );
}
