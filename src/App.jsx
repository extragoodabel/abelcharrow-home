import { Suspense, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import Scene from './Scene.jsx';
import IntroStaticOverlay from './IntroStaticOverlay.jsx';

/**
 * Top-level app. Renders the R3F canvas, postprocessing, and a small HTML
 * overlay (broadcast-style corners + ephemeral hint). The 3D content lives
 * inside <Scene />.
 */
export default function App() {
  const [introComplete, setIntroComplete] = useState(false);
  // channel = 0 → ABEL CHARROW home screen (no project, no link).
  // channel = 1..projects.length → that project (projects[channel - 1]).
  const [channel, setChannel] = useState(0);
  // Intro static overlay opacity driven by CameraIntro progress (0..1).
  // Stored in a ref + a sister state so we don't re-render the React tree
  // every frame — only the overlay's inline style changes via ref.
  const overlayRef = useRef(null);

  // Drive the overlay's mask + opacity from the camera's intro progress.
  // The mask shrinks the visible circle of static from 120% → -20% so the
  // outer edges peel away first; opacity follows to clean up the centre
  // and hand off to the TV's own static.
  //
  // Fast edge-to-center dissolve. The mask collapses inward through 50%
  // of the intro; opacity falls off steeply after that. By t ~= 0.55 the
  // outer static is gone and the TV frame should already be reading
  // clearly with its own in-screen static carrying the handoff.
  //   t = 0.00  →  mask 110%   opacity 1.0
  //   t = 0.25  →  mask  55%   opacity 0.85
  //   t = 0.45  →  mask  11%   opacity 0.45
  //   t = 0.55  →  mask  -11%  opacity 0.18
  //   t ≥ 0.65 →  mask off     opacity 0.0
  const handleIntroProgress = (t) => {
    if (!overlayRef.current) return;
    const mask = 110 - t * 220;             // shrink fast: 110% → 0% by t=0.5
    const opacity = Math.max(0, 1 - Math.pow(t / 0.65, 1.5));
    overlayRef.current.style.setProperty('--static-mask-radius', `${mask}%`);
    overlayRef.current.style.setProperty('--static-opacity', String(opacity));
    if (opacity === 0) overlayRef.current.style.pointerEvents = 'none';
  };

  return (
    <>
      <Canvas
        dpr={[1, 2]}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        camera={{ fov: 38, position: [0, 0, 1.05], near: 0.01, far: 100 }}
      >
        {/* Background color is a fallback if the Backdrop shader ever fails;
            fog color matches the backdrop sky so distant objects fade into it. */}
        <color attach="background" args={["#080414"]} />
        {/* Fog pushed far so the new animated dome isn't crushed. */}
        <fog attach="fog" args={["#080414", 12, 60]} />
        <Suspense fallback={null}>
          <Scene
            introComplete={introComplete}
            onIntroComplete={() => setIntroComplete(true)}
            onIntroProgress={handleIntroProgress}
            channel={channel}
            setChannel={setChannel}
          />
        </Suspense>
        <EffectComposer multisampling={0}>
          <Bloom
            intensity={0.65}
            luminanceThreshold={0.62}
            luminanceSmoothing={0.45}
            mipmapBlur
          />
          <Vignette eskil={false} offset={0.32} darkness={0.65} />
        </EffectComposer>
      </Canvas>

      <div className="vignette" />

      {/* Full-screen analog static overlay, opaque at intro start and faded
          out by the time the camera has pulled back enough to clearly
          frame the TV. The fade is driven by CameraIntro's onProgress. */}
      <IntroStaticOverlay overlayRef={overlayRef} />

      <div className="ui-overlay">
        {/* REC indicator removed per spec — only the channel id remains
            in the top-left corner. Channel 0 is the ABEL CHARROW "home"
            screen (no project), so we display its raw index — CH 00 on
            home, CH 01..CH 07 for the seven project channels. */}
        <div className="corner tl">CH {String(channel).padStart(2, '0')}</div>
        <div className={`corner tr corner-copy ${introComplete ? 'is-visible' : ''}`}>
          {/* Single <p> so every visual gap (natural word-wraps AND
              explicit <br/> breaks) is exactly one line-height — the
              old multi-<p> layout mixed line-height spacing with an 8px
              paragraph margin, which read as inconsistent. The block
              fades in only after the camera intro completes — see the
              `.corner-copy` / `.is-visible` CSS rules. */}
          <p>
            Abel Charrow is a multidisciplinary artist and a partner at{' '}
            <a
              href="https://www.extragood.studio"
              target="_blank"
              rel="noopener noreferrer"
              className="corner-link"
            >Extra Good Studio</a>.
            <br />
            He holds an MBA in Technology Management from the University of Washington
            <br />
            and a film degree from the University
            <br />
            of Southern California.
          </p>
        </div>
        <div className="corner bl">SP &nbsp;&nbsp; 00:00:14</div>
        <div className="corner br">NTSC // VOID</div>
      </div>

      {/* The "drag to orbit · click puck …" hint was removed — the
          experience now relies entirely on the in-world TV labels and
          the visible interactive elements. */}
    </>
  );
}
