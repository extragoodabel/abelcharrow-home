import { useEffect, useRef } from 'react';

/**
 * IntroStaticOverlay
 * ------------------
 * A full-screen HTML overlay painted with analog-TV static, fading from
 * fully opaque to invisible over the intro pullback. The fade is driven
 * by `CameraIntro`'s onProgress callback (App.jsx writes
 * `overlayRef.current.style.opacity` per frame).
 *
 * The static is drawn into an internal canvas every frame using a small
 * noise buffer scaled up — the same approach as the in-scene TV's screen,
 * so the look matches when the overlay is fading out.
 */

const NOISE_W = 320;
const NOISE_H = 200;
const NOISE_FPS = 30; // capped repaint frequency for cheaper static
const FRAME_MS = 1000 / NOISE_FPS;

export default function IntroStaticOverlay({ overlayRef }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const overlay = canvasRef.current;
    if (!overlay) return;

    // Match canvas resolution to viewport for crisp pixels at any size.
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      overlay.width = window.innerWidth * dpr;
      overlay.height = window.innerHeight * dpr;
      overlay.style.width = '100%';
      overlay.style.height = '100%';
    };
    fit();
    window.addEventListener('resize', fit);

    const ctx = overlay.getContext('2d');

    // Internal small-resolution buffer of random pixels, blown up to fill.
    const buffer = document.createElement('canvas');
    buffer.width = NOISE_W;
    buffer.height = NOISE_H;
    const bctx = buffer.getContext('2d');
    const img = bctx.createImageData(NOISE_W, NOISE_H);

    let lastDraw = 0;
    let raf = 0;
    let stopped = false;

    const tick = (now) => {
      if (stopped) return;
      if (now - lastDraw >= FRAME_MS) {
        lastDraw = now;
        const data = img.data;
        for (let i = 0; i < data.length; i += 4) {
          const v = (Math.random() * 255) | 0;
          data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
        }
        bctx.putImageData(img, 0, 0);
        ctx.drawImage(buffer, 0, 0, overlay.width, overlay.height);

        // Occasional thick tracking band travelling top→bottom
        const bandY = ((now * 0.4) % overlay.height);
        const bandH = Math.max(8, overlay.height * 0.012);
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(0, bandY, overlay.width, bandH);
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(0, bandY + bandH * 2, overlay.width, 2);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Once opacity hits 0 we can stop painting to save battery — the parent
    // sets `pointer-events: none` and we observe via attribute mutation.
    const stopWhenInvisible = new MutationObserver(() => {
      if (parseFloat(getComputedStyle(overlayRef.current).opacity) <= 0.001) {
        stopped = true;
        cancelAnimationFrame(raf);
        stopWhenInvisible.disconnect();
      }
    });
    if (overlayRef.current) {
      stopWhenInvisible.observe(overlayRef.current, { attributes: true, attributeFilter: ['style'] });
    }

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', fit);
      stopWhenInvisible.disconnect();
    };
  }, [overlayRef]);

  return (
    <div ref={overlayRef} className="intro-static">
      <canvas ref={canvasRef} />
      <div className="intro-static__scanlines" />
      <div className="intro-static__vignette" />
    </div>
  );
}
