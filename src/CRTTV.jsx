import React, { Suspense, useMemo, useRef, useState, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import TVScreen, { PROJECT_COPY_RECT } from './TVScreen.jsx';
import {
  DEBUG_BUTTON_TARGETS,
  DEBUG_RING_OPACITY,
  DEBUG_RING_HOVER_OPACITY,
  DEBUG_RING_COLOR,
  getSoftRingTexture,
} from './debug.js';

/**
 * CRTTV
 * -----
 * A vintage CRT television, plus its embedded screen and two interactive
 * knobs. Bottom-anchored: the component's local origin is the BOTTOM-CENTER
 * of the TV body, so callers can drop position.y onto a shelf.
 *
 * The component also reports its measured height up via `onHeight(h)` once
 * the GLB loads (or immediately when using the placeholder), so parent
 * staging code (MediaStack) can place the tape pile on TOP of the TV
 * without guessing.
 *
 * Per-model knob/screen layout is constant; if you swap models in
 * /public/models/crt_tv.glb you may need to retune SCREEN_Z_OFFSET,
 * SCREEN_POS and the KNOB positions.
 */

// --- Tunable layout constants ---
export const TV_MODEL_ROTATION = [0, -Math.PI / 2, 0]; // GLB axis correction (front -> +Z)
export const TV_TARGET_SIZE    = 1.9;                  // longest-side target after auto-fit

// All internal positions (screen, knobs) are expressed RELATIVE TO THE
// CENTER of the TV body. The outer bottom-anchor wrapper handles the
// vertical shift so the bottom face sits at the component's local y=0.
//
// TV_SCREEN_OFFSET_Z places the digital screen plane just in front of the
// GLB's painted glass. We pair this with a polygonOffset and a high
// renderOrder so the plane never z-fights with the GLB's glass mesh.
// Diamond-shape cause: the crt_tv.glb glass front bulges to z ≈ 0.92
// (auto-fit puts its max-Z vertex at that depth). The previous 0.84 sat
// INSIDE that bulge, so the bulged glass occluded the centre of the
// screen plane — producing a diamond-shaped dark hole. We now sit at
// 0.99 (clearly outside the glass at every point) with curvature 0.05
// and a tight scale so the picture still tucks into the bezel.
// Laminated to the GLB glass. The glass's max-Z bulge is ~0.92 and its
// edges curve back to ~0.85. We match that shape: edges at z=0.85,
// centre at z=0.85+CURVATURE=0.925. The polygonOffsetFactor below
// pushes the screen "forward in depth" by enough to always win the
// depth test against the glass, eliminating both z-fighting AND the
// side-view air gap. The screen is now visually flush with the CRT.
// Screen Y nudged up to better centre vertically inside the bezel; Z
// pulled in micro-step.
export const TV_SCREEN_OFFSET_Z      = 0.838;
export const TV_SCREEN_OFFSET_Y      = 0.075;   // up from old 0.04
export const TV_SCREEN_CURVATURE     = 0.075;
export const TV_SCREEN_SCALE_X       = 1.25;
export const TV_SCREEN_SCALE_Y       = 0.94;
export const TV_SCREEN_CORNER_RADIUS = 0.11;
export const TV_SCREEN_RENDER_ORDER  = 4;
export const TV_SCREEN_POLYGON_OFFSET = -1.0;
const SCREEN_POS  = [0, TV_SCREEN_OFFSET_Y, TV_SCREEN_OFFSET_Z];
const SCREEN_SIZE = [TV_SCREEN_SCALE_X, TV_SCREEN_SCALE_Y];
// (Existing constant kept for legacy parity with older comments.)
const SCREEN_CURVATURE = TV_SCREEN_CURVATURE;

// Legacy first-gen "knob" positions. Pointer events are removed (see
// Knob() below) but the meshes + emissive + point light remain as
// decoration. Nudged +0.066 X (~30 px) per earlier visual review, then
// another +0.066 X (~30 px) to line up tighter with the painted
// button row on the front panel.
const CHANNEL_KNOB_POS = [0.852, -0.55, 0.55];
const ENTER_KNOB_POS   = [0.632, -0.55, 0.55];
const KNOB_RADIUS      = 0.055;
const KNOB_DEPTH       = 0.05;

// --- Physical TV button hit zones + visual indicators ---
// Six clickable hit zones aligned with the six real buttons rendered on
// the crt_tv.glb front panel (MENU, CH-, CH+, VOL-, VOL+, POWER).
// Positions are TV-center-relative (the bottom-anchor wrapper handles
// world Y).
//
// DEBUG_TV_BUTTONS: when true, renders the loud wireframe + fingerprint
// press overlay (useful for re-tuning placement). When false, renders
// only the soft glow markers (see SubtleButtonIndicator below). Hitbox
// is unchanged in both modes.
export const DEBUG_TV_BUTTONS         = false;
// Backwards-compat alias kept so any other references don't break.
export const TV_BUTTON_DEBUG          = DEBUG_TV_BUTTONS;
// Soft glow tuning — wide low-opacity bleed, no hard edges.
//   SIZE        : plane edge length (world units). Larger = wider bleed.
//   Z_OFFSET    : how far the plane sits in front of the bezel.
//   REST_OPACITY: idle alpha (barely visible).
//   HOVER_OPACITY: alpha when the pointer is over the hit volume.
export const TV_BUTTON_GLOW_SIZE          = 0.075;
export const TV_BUTTON_GLOW_Z_OFFSET      = 0.004;
export const TV_BUTTON_GLOW_REST_OPACITY  = 0.16;
export const TV_BUTTON_GLOW_HOVER_OPACITY = 0.42;
// Z pushed substantially forward so the rings sit proud of the bezel
// (instead of recessed inside the TV body). Y lowered slightly to land
// directly on the painted button strip.
// Shifted +0.18 right so the 1-2-2-1 group sits over the painted buttons.
// Z bumped +0.17 forward so the buttons sit proud of the body rather than
// recessed. Spacing tightened ~10% (wide 0.16→0.145, tight 0.085→0.075)
// to compress the total row width.
export const TV_BUTTON_PANEL_OFFSET_X = 0.18;
export const TV_BUTTON_PANEL_OFFSET_Y = -0.52;
// Pulled back to 0.87 (just behind the screen plane at z=0.85..0.925)
// and slabs are thinner so they sit flush on the painted button row
// rather than reading as floating cubes.
export const TV_BUTTON_PANEL_OFFSET_Z = 0.87;
export const TV_BUTTON_HITBOX_WIDTH   = 0.072;
export const TV_BUTTON_HITBOX_HEIGHT  = 0.060;
export const TV_BUTTON_HITBOX_DEPTH   = 0.02;
// X layout follows the physical "1 separate | 2 grouped | 2 grouped | 1 separate"
// pattern of the painted TV buttons:
//   MENU       (single)
//   CH- CH+    (pair)
//   VOL- VOL+  (pair)
//   POWER      (single)
const _GAP_WIDE = 0.145;  // gap between groups
const _GAP_TIGHT = 0.075; // gap within a pair
// Per-group X nudges — applied on top of the gap-chain. Values are micro
// corrections from visual inspection of the painted button row.
const _MENU_NUDGE_X   = +0.012;  // shift MENU slightly right
const _CH_NUDGE_X     = +0.005;  // channel pair slightly right
const _VOL_NUDGE_X    = -0.008;  // volume pair slightly left
const _POWER_NUDGE_X  = +0.003;  // power slightly right
const _PX = TV_BUTTON_PANEL_OFFSET_X - 0.30;
export const TV_BUTTON_MENU_POS     = [_PX + _MENU_NUDGE_X, TV_BUTTON_PANEL_OFFSET_Y, TV_BUTTON_PANEL_OFFSET_Z];
export const TV_BUTTON_CH_DOWN_POS  = [_PX + _GAP_WIDE + _CH_NUDGE_X, TV_BUTTON_PANEL_OFFSET_Y, TV_BUTTON_PANEL_OFFSET_Z];
export const TV_BUTTON_CH_UP_POS    = [_PX + _GAP_WIDE + _GAP_TIGHT + _CH_NUDGE_X, TV_BUTTON_PANEL_OFFSET_Y, TV_BUTTON_PANEL_OFFSET_Z];
export const TV_BUTTON_VOL_DOWN_POS = [_PX + _GAP_WIDE + _GAP_TIGHT + _GAP_WIDE + _VOL_NUDGE_X, TV_BUTTON_PANEL_OFFSET_Y, TV_BUTTON_PANEL_OFFSET_Z];
export const TV_BUTTON_VOL_UP_POS   = [_PX + _GAP_WIDE + _GAP_TIGHT + _GAP_WIDE + _GAP_TIGHT + _VOL_NUDGE_X, TV_BUTTON_PANEL_OFFSET_Y, TV_BUTTON_PANEL_OFFSET_Z];
export const TV_BUTTON_POWER_POS    = [_PX + _GAP_WIDE + _GAP_TIGHT + _GAP_WIDE + _GAP_TIGHT + _GAP_WIDE + _POWER_NUDGE_X, TV_BUTTON_PANEL_OFFSET_Y, TV_BUTTON_PANEL_OFFSET_Z];

// Placeholder body dimensions; also used as the initial height estimate
// before the GLB loads (so MediaStack can do its first reflow with a
// reasonable value).
const PLACEHOLDER_HEIGHT = 1.45;

const TV_MODEL_URL = '/models/crt_tv.glb';

function PlaceholderBody() {
  return (
    <group>
      <mesh castShadow receiveShadow>
        <boxGeometry args={[1.9, PLACEHOLDER_HEIGHT, 0.85]} />
        <meshStandardMaterial color="#cfc9b8" roughness={0.65} metalness={0.05} />
      </mesh>
      <mesh position={[0, 0, 0.36]}>
        <boxGeometry args={[1.78, 1.34, 0.18]} />
        <meshStandardMaterial color="#a8a293" roughness={0.7} metalness={0.05} />
      </mesh>
      <mesh position={[0, 0.04, 0.41]}>
        <boxGeometry args={[1.42, 1.06, 0.04]} />
        <meshStandardMaterial color="#1c1b18" roughness={0.95} />
      </mesh>
      <mesh position={[0.55, -0.58, 0.43]}>
        <boxGeometry args={[0.7, 0.18, 0.02]} />
        <meshStandardMaterial color="#2a2926" roughness={0.95} />
      </mesh>
    </group>
  );
}

/**
 * LoadedTV — fetches the GLB, auto-fits to TV_TARGET_SIZE, centers on
 * origin, and reports its fitted bbox height via `onHeight`.
 */
function LoadedTV({ url, onHeight }) {
  const { scene } = useGLTF(url);
  const cloned = useMemo(() => scene.clone(true), [scene]);

  const fit = useMemo(() => {
    const box = new THREE.Box3().setFromObject(cloned);
    const size = new THREE.Vector3();
    box.getSize(size);
    const longest = Math.max(size.x, size.y, size.z) || 1;
    const scale = TV_TARGET_SIZE / longest;
    const center = new THREE.Vector3();
    box.getCenter(center);
    return { scale, offset: center.multiplyScalar(-scale), size: size.clone().multiplyScalar(scale) };
  }, [cloned]);

  // After load, report the rotated bbox height so MediaStack can reflow.
  // TV_MODEL_ROTATION is around Y, so rotating doesn't change Y; we can
  // use fit.size.y directly. (If a future model needs an X-rotation
  // correction, recompute the rotated bbox here.)
  useEffect(() => {
    onHeight?.(fit.size.y);
  }, [fit, onHeight]);

  return (
    <group rotation={TV_MODEL_ROTATION}>
      <group scale={fit.scale} position={fit.offset.toArray()}>
        <primitive object={cloned} />
      </group>
    </group>
  );
}

/** Tiny error boundary used to fall back to placeholder if GLB fails to load. */
class ModelBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {}
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/**
 * Fingerprint press shader — green digital scan that expands from the
 * centre outward when the button is clicked. Uniforms:
 *   uTime          — wall-clock seconds
 *   uPressTime     — clock time at last click (negative = no press)
 *   uPressDuration — total animation length in seconds
 *   uColor         — accent colour
 */
const PRINT_VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const PRINT_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uPressTime;
  uniform float uPressDuration;
  uniform vec3 uColor;

  void main() {
    if (uPressTime < 0.0) { gl_FragColor = vec4(0.0); return; }
    float t = clamp((uTime - uPressTime) / uPressDuration, 0.0, 1.0);
    if (t >= 1.0) { gl_FragColor = vec4(0.0); return; }

    vec2 uv = vUv - 0.5;
    float r = length(uv * vec2(1.0, 1.18));
    // Press envelope: 0 → 1 → 0 over the duration (eased)
    float env = sin(t * 3.14159265);
    // Expanding ring (digital scan)
    float radius = mix(0.0, 0.55, t);
    float ring = exp(-pow((r - radius) * 14.0, 2.0));
    // Fingerprint-like concentric arcs (procedural)
    float arcs = 0.5 + 0.5 * sin(r * 60.0 - t * 18.0);
    arcs *= smoothstep(0.0, 0.10, r) * smoothstep(0.55, 0.30, r);
    // Central bloom
    float core = exp(-r * 8.0) * (0.6 + 0.4 * env);
    float intensity = (ring * 0.9 + arcs * 0.45 + core * 0.8) * env;
    intensity = clamp(intensity, 0.0, 1.0);
    gl_FragColor = vec4(uColor * intensity, intensity);
  }
`;

/**
 * TVButton — one debug hit zone over a single physical TV button.
 *
 * Visual treatment (TV_BUTTON_DEBUG=true): a bright outline ring + a
 * translucent filled face stacked just in front of the bezel, PLUS a
 * fingerprint press overlay that animates on click.
 *
 * Pointer events fire whether or not the wireframe is visible.
 */
function TVButton({ position, label, color = '#39ff8a', onClick, onHoverChange, debug, power = 1 }) {
  const [hover, setHover] = useState(false);
  const pressMatRef = useRef();
  const handleOver = (e) => {
    e.stopPropagation();
    setHover(true);
    document.body.style.cursor = 'pointer';
    onHoverChange?.(label, true);
  };
  const handleOut  = (e) => {
    e.stopPropagation();
    setHover(false);
    document.body.style.cursor = '';
    onHoverChange?.(label, false);
  };

  // Each click stamps the shader with the current time so the animation
  // restarts; uTime is updated every frame.
  const handleClick = (e) => {
    e.stopPropagation();
    console.log(`[tv-button] ${label}`);
    if (pressMatRef.current) pressMatRef.current.uniforms.uPressTime.value = performance.now() / 1000;
    onClick?.(label);
  };

  // Per-button shader uniforms — fresh object so each button animates
  // independently.
  const printUniforms = useMemo(() => ({
    uTime:          { value: 0 },
    uPressTime:     { value: -1 },          // no press yet
    uPressDuration: { value: 0.45 },
    uColor:         { value: new THREE.Color(color) },
  }), [color]);

  useFrame(() => {
    if (pressMatRef.current) {
      pressMatRef.current.uniforms.uTime.value = performance.now() / 1000;
    }
  });

  const ringColor = hover ? '#ff3aa8' : color;
  const fillColor = hover ? '#ffd0ec' : '#c8ffd6';
  const W = TV_BUTTON_HITBOX_WIDTH, Hh = TV_BUTTON_HITBOX_HEIGHT, D = TV_BUTTON_HITBOX_DEPTH;

  return (
    <group position={position}>
      {/* Invisible hit volume — always present so clicks register
          whether or not debug visuals are drawn. */}
      <mesh
        onPointerOver={handleOver}
        onPointerOut={handleOut}
        onClick={handleClick}
      >
        <boxGeometry args={[W * 1.25, Hh * 1.25, D * 1.4]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {!debug && (
        /* Soft button-location glow. Off-state behaviour:
            • power button: stays faintly lit in red (an "I can still
              be pressed" affordance)
            • every other button: fades to fully dark
           See SubtleButtonIndicator for the math. */
        <SubtleButtonIndicator
          hover={hover}
          color={color}
          power={power}
          isPowerButton={label === 'power'}
        />
      )}

      {debug && (
        <>
          {/* Filled translucent face */}
          <mesh renderOrder={5}>
            <boxGeometry args={[W, Hh, D * 0.4]} />
            <meshBasicMaterial
              color={fillColor}
              transparent
              opacity={hover ? 0.55 : 0.32}
              depthTest={false}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          {/* Wireframe ring */}
          <mesh renderOrder={6} position={[0, 0, D * 0.2]}>
            <boxGeometry args={[W * 1.05, Hh * 1.1, D * 0.05]} />
            <meshBasicMaterial
              color={ringColor}
              wireframe
              transparent
              opacity={hover ? 1.0 : 0.95}
              depthTest={false}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          {/* Fingerprint press animation plane (debug only — drew
              through the cabinet, so it's gated by DEBUG_TV_BUTTONS). */}
          <mesh renderOrder={7} position={[0, 0, D * 0.4]}>
            <planeGeometry args={[W * 1.4, Hh * 1.5, 1, 1]} />
            <shaderMaterial
              ref={pressMatRef}
              vertexShader={PRINT_VERT}
              fragmentShader={PRINT_FRAG}
              uniforms={printUniforms}
              transparent
              depthTest={false}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
        </>
      )}
    </group>
  );
}

/**
 * Soft radial-gradient sprite used by SubtleButtonIndicator. Built once
 * at module scope and reused across all six TV buttons (and shared in
 * spirit with the VCR's equivalent — each file builds its own copy).
 *
 * The gradient is white-to-transparent; the button accent colour is
 * applied via material.color so additive blending tints the bloom.
 */
let _tvSoftGlowTexture = null;
function getTvSoftGlowTexture() {
  if (_tvSoftGlowTexture) return _tvSoftGlowTexture;
  const SIZE = 128;
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const cx = c.getContext('2d');
  const r = SIZE / 2;
  const g = cx.createRadialGradient(r, r, 0, r, r, r);
  g.addColorStop(0.0,  'rgba(255,255,255,1.00)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.65)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.18)');
  g.addColorStop(0.75, 'rgba(255,255,255,0.04)');
  g.addColorStop(1.0,  'rgba(255,255,255,0.00)');
  cx.fillStyle = g;
  cx.fillRect(0, 0, SIZE, SIZE);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  _tvSoftGlowTexture = tex;
  return tex;
}

/**
 * SubtleButtonIndicator
 * ---------------------
 * A wide, low-opacity soft glow placed where each TV button lives.
 * Reads like light blooming through the plastic, not like a digital
 * UI element on top of the model:
 *   • billboarded plane (always faces camera) so the bloom is round
 *     from any angle
 *   • radial-gradient alpha so there is no hard edge
 *   • additive blending so it brightens the cabinet rather than
 *     painting an opaque colored disc
 *   • depthTest = true / depthWrite = false so the TV body occludes
 *     it from side / behind views, but the transparent edges don't
 *     write to the depth buffer (and therefore don't bleed)
 *   • hover only nudges alpha (no shape change, no rings, no wireframes)
 */
// Off-state alpha for the lone power button (faint red glow when TV is off).
const TV_BUTTON_GLOW_POWER_OFF_OPACITY = 0.18;
// Off-state colour for the power button — desaturated red, more "ember"
// than "rec light".
const _powerOffColor = new THREE.Color('#ff3a3a');
const _onColor = new THREE.Color('#ffffff');     // scratch / unused

function SubtleButtonIndicator({ hover, color, power = 1, isPowerButton = false }) {
  const meshRef = useRef();
  const matRef = useRef();
  const tex = useMemo(() => getTvSoftGlowTexture(), []);
  // Pre-build a Three.Color we can lerp toward the off-state tint
  // without allocating per frame.
  const baseColor = useMemo(() => new THREE.Color(color), [color]);
  const currentColor = useRef(new THREE.Color(color));

  useFrame((state) => {
    if (!matRef.current) return;
    const t = state.clock.elapsedTime;
    const p = THREE.MathUtils.clamp(power, 0, 1);

    // ── Target alpha ──
    // Off-state rules:
    //   • non-power buttons    → fully dark (0)
    //   • power button         → faint red ember (TV_BUTTON_GLOW_POWER_OFF_OPACITY),
    //                            with a slow breathing pulse so it
    //                            invites the user to click it back on.
    const onTarget  = hover ? TV_BUTTON_GLOW_HOVER_OPACITY : TV_BUTTON_GLOW_REST_OPACITY;
    const offTarget = isPowerButton ? TV_BUTTON_GLOW_POWER_OFF_OPACITY : 0;
    let targetA    = THREE.MathUtils.lerp(offTarget, onTarget, p);

    // POWER-OFF BREATH ──
    // When this is the master power indicator AND the TV is off, overlay
    // a slow sine pulse on top of the off-state ember. Hover boosts the
    // peak so the affordance is clear. 1.8 rad/sec is ~one breath every
    // 3.5 s — calm "tower light", not a strobe.
    if (isPowerButton && p < 0.5) {
      const breath = 0.5 + 0.5 * Math.sin(t * 1.8);
      const trough = hover ? 0.34 : TV_BUTTON_GLOW_POWER_OFF_OPACITY;
      const peak   = hover ? 0.70 : 0.42;
      targetA = trough + (peak - trough) * breath;
    }
    matRef.current.opacity = THREE.MathUtils.lerp(matRef.current.opacity, targetA, 0.15);

    // ── Target colour ──
    // Non-power buttons keep their accent colour (they just fade to 0
    // anyway). The power button eases between its on-state colour and
    // the off-state red ember.
    if (isPowerButton) {
      currentColor.current.copy(baseColor).lerp(_powerOffColor, 1 - p);
      matRef.current.color.copy(currentColor.current);
    }

    // Billboard so the bloom stays circular from any angle.
    if (meshRef.current) meshRef.current.quaternion.copy(state.camera.quaternion);
  });

  return (
    <>
      <mesh ref={meshRef} position={[0, 0, TV_BUTTON_GLOW_Z_OFFSET]}>
        <planeGeometry args={[TV_BUTTON_GLOW_SIZE, TV_BUTTON_GLOW_SIZE]} />
        <meshBasicMaterial
          ref={matRef}
          map={tex}
          color={color}
          transparent
          opacity={TV_BUTTON_GLOW_REST_OPACITY}
          depthTest={true}
          depthWrite={false}
          toneMapped={false}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
      {/* Debug halo — soft radial-gradient ring, depth-tested. Gated
          on the TV power transition: the halo fades to 0 when the TV
          is off, matching the production button glow behaviour. */}
      {DEBUG_BUTTON_TARGETS && (
        <mesh position={[0, 0, TV_BUTTON_GLOW_Z_OFFSET + 0.001]}>
          <planeGeometry args={[
            TV_BUTTON_HITBOX_WIDTH * 1.60,
            TV_BUTTON_HITBOX_WIDTH * 1.60,
          ]} />
          <meshBasicMaterial
            map={getSoftRingTexture()}
            color={DEBUG_RING_COLOR}
            transparent
            opacity={(hover ? DEBUG_RING_HOVER_OPACITY : DEBUG_RING_OPACITY)
              * THREE.MathUtils.clamp(power, 0, 1)}
            depthTest={true}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      )}
    </>
  );
}

/**
 * TVButtonDebugOverlays — six hit zones aligned over the painted TV
 * buttons on the crt_tv.glb. Each calls onPress(name) with one of:
 *   menu | channel-down | channel-up | volume-down | volume-up | power
 * and console-logs the press. Defaults route channel-up/power to the
 * existing channel/enter callbacks so the buttons are functionally live
 * without disturbing the original red/green knobs.
 */
function TVButtonDebugOverlays({ onPress, onHoverChange, debug, power = 1 }) {
  return (
    <group>
      <TVButton position={TV_BUTTON_MENU_POS}     label="menu"          power={power} debug={debug} onClick={onPress} onHoverChange={onHoverChange} />
      <TVButton position={TV_BUTTON_CH_DOWN_POS}  label="channel-down"  power={power} debug={debug} onClick={onPress} onHoverChange={onHoverChange} />
      <TVButton position={TV_BUTTON_CH_UP_POS}    label="channel-up"    power={power} debug={debug} onClick={onPress} onHoverChange={onHoverChange} />
      <TVButton position={TV_BUTTON_VOL_DOWN_POS} label="volume-down"   power={power} debug={debug} onClick={onPress} onHoverChange={onHoverChange} />
      <TVButton position={TV_BUTTON_VOL_UP_POS}   label="volume-up"     power={power} debug={debug} onClick={onPress} onHoverChange={onHoverChange} />
      <TVButton position={TV_BUTTON_POWER_POS}    label="power"         power={power} debug={debug} onClick={onPress} onHoverChange={onHoverChange} />
    </group>
  );
}

/**
 * IndicatorLights
 * ---------------
 * Two tiny physical LEDs embedded in the TV's front face — a green
 * "power" lamp and a red "active" lamp. They emit color while the TV is
 * powered on (power=1) and snuff out as the power transition eases to 0.
 *
 * Placement: RIGHT side of the TV body, GREEN on the left, RED on the
 * right. Pulled slightly INWARD on Z so the bezel ring sits a hair below
 * the painted front face — they read as recessed pinpricks rather than
 * orbs floating off the shell.
 *
 * Brightness: significantly toned down from the first pass. We keep just
 * enough emissive contribution + a small local point-light to justify
 * the soft reflection on the VCR top plate, but no more.
 */
function IndicatorLights({ power = 1 }) {
  const greenMatRef = useRef();
  const redMatRef   = useRef();
  const redLightRef   = useRef();
  const greenLightRef = useRef();

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    // Soft heartbeat on the red lamp so it visually distinguishes from the
    // steady-on green "power" lamp.
    const heartbeat = 0.75 + 0.25 * Math.sin(t * 2.1);
    const p = THREE.MathUtils.clamp(power, 0, 1);
    if (greenMatRef.current) {
      // Was 2.4 → toned to 0.9; still emissive enough to bloom subtly
      // without being distracting.
      greenMatRef.current.emissiveIntensity = THREE.MathUtils.lerp(
        greenMatRef.current.emissiveIntensity, 0.9 * p, 0.15
      );
      greenMatRef.current.color.setRGB(0.18 + 0.55 * p, 0.85, 0.42);
    }
    if (redMatRef.current) {
      // Was 2.0 → 0.75 with the heartbeat envelope retained.
      redMatRef.current.emissiveIntensity = THREE.MathUtils.lerp(
        redMatRef.current.emissiveIntensity, 0.75 * p * heartbeat, 0.15
      );
      redMatRef.current.color.setRGB(0.85, 0.16 + 0.05 * heartbeat, 0.20);
    }
    if (greenLightRef.current) {
      // Local point lights were 0.55 / 0.45 → trimmed to 0.22 / 0.18.
      // Enough to paint a soft reflection on the VCR top, not enough to
      // wash adjacent geometry.
      greenLightRef.current.intensity = THREE.MathUtils.lerp(
        greenLightRef.current.intensity, 0.22 * p, 0.15
      );
    }
    if (redLightRef.current) {
      redLightRef.current.intensity = THREE.MathUtils.lerp(
        redLightRef.current.intensity, 0.18 * p * heartbeat, 0.15
      );
    }
  });

  // Lamp geometry: a slim cylindrical bezel + a glowing convex lens that
  // sits FLUSH with the bezel. Bezel is a touch deeper so it reads as a
  // drilled hole in the chassis.
  //
  // Latest pass:
  //   • Whole lamp Z was 0.855 → moved back to 0.80 so the LEDs no
  //     longer feel like they're floating in front of the TV face; they
  //     read as recessed/embedded.
  //   • The pointLight inside each lamp is now offset INDEPENDENTLY in
  //     X by +REFLECTION_X_OFFSET, so the lit spot it casts on the VCR
  //     top plate lines up directly under each LED (it was drifting
  //     left because the lights were too far forward and casting
  //     down-and-back).
  const REFLECTION_X_OFFSET = 0.055;   // shift reflections right ~25 px

  const Lamp = ({ position, matRef, lightRef, baseColor, lightColor }) => (
    <group position={position}>
      {/* Dark plastic bezel ring */}
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.024, 0.022, 0.012, 24]} />
        <meshStandardMaterial color="#0a0a0a" roughness={0.88} metalness={0.05} />
      </mesh>
      {/* Glowing lens — flush with bezel */}
      <mesh position={[0, 0, 0.0005]}>
        <sphereGeometry args={[0.014, 18, 12]} />
        <meshStandardMaterial
          ref={matRef}
          color={baseColor}
          emissive={baseColor}
          emissiveIntensity={0.0}
          roughness={0.35}
          metalness={0.1}
          toneMapped={true}
        />
      </mesh>
      {/* Local point light — X-offset so its reflection lands directly
          under the LED on the VCR top plate. */}
      <pointLight
        ref={lightRef}
        position={[REFLECTION_X_OFFSET, 0, 0.015]}
        color={lightColor}
        intensity={0}
        distance={0.38}
        decay={2}
      />
    </group>
  );

  // RIGHT side of the TV. Green at -X (left), red at +X (right).
  // Z history:
  //   0.855 → 0.80   (push back into TV body)
  //   0.80  → 0.782  (-8 px more so the lamps sit truly flush against
  //                   the painted bezel instead of floating in front)
  return (
    <group>
      <Lamp
        position={[0.784, -0.52, 0.782]}
        matRef={greenMatRef}
        lightRef={greenLightRef}
        baseColor="#4dffa1"
        lightColor="#39ff8a"
      />
      <Lamp
        position={[0.864, -0.52, 0.782]}
        matRef={redMatRef}
        lightRef={redLightRef}
        baseColor="#ff3a3a"
        lightColor="#ff4060"
      />
    </group>
  );
}

/**
 * ProjectCopyHitbox — an invisible 3D plane positioned in exact
 * alignment with the painted "copy panel" inside the TV picture (see
 * PROJECT_COPY_RECT in TVScreen.jsx). Clicking it fires onClick(),
 * which routes through Scene.handleScreenClick to open the project URL.
 *
 * The math: TVScreen's plane sits at SCREEN_POS in CRTTV-inner coords
 * and spans `SCREEN_SIZE` in X/Y. The texture's normalized [0..1]
 * rectangle maps linearly to that plane, with texture-y inverted (canvas
 * y grows downward, world y grows upward).
 *
 * We render the hitbox a tiny bit FORWARD of the screen plane so
 * raycasts pick it up before the picture, and we add onPointerOver/Out
 * for a pointer cursor — the only on-screen affordance that the panel
 * is clickable.
 */
function ProjectCopyHitbox({ onClick }) {
  const r = PROJECT_COPY_RECT.norm;
  const sx = TV_SCREEN_SCALE_X;
  const sy = TV_SCREEN_SCALE_Y;
  const halfW = sx / 2;
  const halfH = sy / 2;

  // Texture-x → screen-local x: tx=0 → -halfW, tx=1 → +halfW.
  // Texture-y → screen-local y: ty=0 → +halfH (top), ty=1 → -halfH (bottom).
  const xMin = -halfW + r.xMin * sx;
  const xMax = -halfW + r.xMax * sx;
  const yTop = +halfH - r.yMin * sy;
  const yBot = +halfH - r.yMax * sy;
  const cx = (xMin + xMax) / 2;
  const cy = (yTop + yBot) / 2;
  const w  = xMax - xMin;
  const h  = yTop - yBot;

  // Add the screen plane's origin offset (SCREEN_POS) and sit a hair in
  // front of the picture so we win the raycast.
  const px = SCREEN_POS[0] + cx;
  const py = SCREEN_POS[1] + cy;
  const pz = SCREEN_POS[2] + 0.012;

  const handleOver = (e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; };
  const handleOut  = (e) => { e.stopPropagation(); document.body.style.cursor = ''; };
  const handleClick = (e) => { e.stopPropagation(); onClick?.(); };

  return (
    <mesh
      position={[px, py, pz]}
      onPointerOver={handleOver}
      onPointerOut={handleOut}
      onClick={handleClick}
      renderOrder={8}
    >
      <planeGeometry args={[w, h]} />
      <meshBasicMaterial
        transparent
        opacity={0}
        depthWrite={false}
        depthTest={false}
      />
    </mesh>
  );
}

// Legacy "Knob" component — kept for its visual + lighting contribution
// only. All pointer event handlers have been removed: the first-
// generation knob hitboxes were inside the TV cabinet and could be
// raycast through the body, occasionally firing `openCurrent` and
// opening a random project. Visuals (cylinder mesh + emissive cap +
// point light) remain so the red/green lighting on the TV stays.
//
// `onClick` is still accepted as a prop for API stability with the
// existing call sites but it is intentionally never invoked.
function Knob({ position, color, glowing, power = 1 /* onClick intentionally ignored */ }) {
  const meshRef = useRef();
  const lightRef = useRef();
  useFrame((state) => {
    const p = THREE.MathUtils.clamp(power, 0, 1);
    // Gate everything on power: when the TV is off, the emissive cap
    // and the point light both fade to zero. The new IndicatorLights
    // and these legacy knob lights now turn on/off together.
    if (meshRef.current) {
      const t = state.clock.elapsedTime;
      const pulse = glowing ? 0.6 + Math.sin(t * 3.4) * 0.4 : 0.15;
      const target = pulse * p;
      meshRef.current.material.emissiveIntensity = THREE.MathUtils.lerp(
        meshRef.current.material.emissiveIntensity, target, 0.15
      );
    }
    if (lightRef.current) {
      lightRef.current.intensity = THREE.MathUtils.lerp(
        lightRef.current.intensity, 0.8 * p, 0.15
      );
    }
  });
  return (
    <group position={position}>
      <mesh>
        <cylinderGeometry args={[KNOB_RADIUS * 1.25, KNOB_RADIUS * 1.3, 0.02, 24]} />
        <meshStandardMaterial color="#2a2926" roughness={0.9} />
      </mesh>
      {/* Decorative cap — NO pointer event handlers (legacy click path removed). */}
      <mesh
        ref={meshRef}
        rotation={[Math.PI / 2, 0, 0]}
      >
        <cylinderGeometry args={[KNOB_RADIUS, KNOB_RADIUS * 0.95, KNOB_DEPTH, 24]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.15} roughness={0.4} metalness={0.25} />
      </mesh>
      <mesh position={[0, KNOB_RADIUS * 0.55, KNOB_DEPTH * 0.55]}>
        <boxGeometry args={[0.012, 0.04, 0.008]} />
        <meshStandardMaterial color="#1a1a1a" />
      </mesh>
      {glowing && (
        <pointLight ref={lightRef} position={[0, 0, 0.12]} color={color} intensity={0} distance={0.7} decay={2} />
      )}
    </group>
  );
}

/**
 * CRTTV — bottom-anchored. Local y=0 is the bottom face of the TV body.
 * Renders the body, screen, and knobs. Calls `onHeight(h)` whenever the
 * measured/estimated body height changes so a parent stack can reposition
 * the elements above (the tape stack).
 */
export default function CRTTV({
  position = [0, 0, 0],
  channel,
  introComplete,
  glitch,
  onChannelKnobClick,
  onEnterKnobClick,
  onButtonPress,       // (name) => void — receives 'menu' | 'channel-down' | …
  onButtonHoverChange, // (name, isHover) => void
  onScreenClick,       // called when the user clicks the picture (opens project)
  onHeight,
  power = true,
  powerTransition = 1,
  volume = 0.6,
  showVolume = false,
  guideOpen = false,
}) {
  // Live height state — starts with placeholder estimate, replaced by the
  // GLB's measured height once it loads.
  const [height, setHeight] = useState(PLACEHOLDER_HEIGHT);

  const handleHeight = (h) => {
    setHeight(h);
    onHeight?.(h);
  };

  // Inner subgroup is centered at origin; the outer position lifts by
  // half-height so the BOTTOM face lines up with this component's local y=0.
  return (
    <group position={position}>
      <group position={[0, height / 2, 0]}>
        <ModelBoundary fallback={<PlaceholderBody />}>
          <Suspense fallback={<PlaceholderBody />}>
            <LoadedTV url={TV_MODEL_URL} onHeight={handleHeight} />
          </Suspense>
        </ModelBoundary>

        {/* The TV picture is NO LONGER a click target as a whole. The
            former wrapping <group onClick> was removed so the SMPTE
            base / ABEL CHARROW "home" appearance is non-interactive.
            Only the project copy panel at the bottom-left is clickable,
            via the dedicated <ProjectCopyHitbox/> below. */}
        <TVScreen
          position={SCREEN_POS}
          size={SCREEN_SIZE}
          curve={SCREEN_CURVATURE}
          cornerRadius={TV_SCREEN_CORNER_RADIUS}
          channel={channel}
          introComplete={introComplete}
          glitch={glitch}
          power={power}
          powerTransition={powerTransition}
          volume={volume}
          showVolume={showVolume}
          guideOpen={guideOpen}
        />

        {/* Click hitbox aligned pixel-for-pixel with the painted copy
            panel inside the screen. This is the ONLY place clicks open
            the project URL; the rest of the screen surface is inert.
            Hidden on:
              • boot static (no panel painted)
              • TV Guide (no panel painted)
              • Channel 0 / home (no panel painted — the SMPTE +
                ABEL CHARROW base is non-interactive). */}
        {introComplete && !guideOpen && channel > 0 && (
          <ProjectCopyHitbox onClick={onScreenClick} />
        )}

        {/* Legacy red/green "knob" lights were removed from the build
            per spec. The IndicatorLights pair (mounted below) supplies
            the only red/green indicator on the TV. */}

        {/* Physical TV button debug overlays. All press routing is now
            owned by Scene.jsx via onButtonPress; we still console.log inside
            TVButton for quick verification. */}
        <TVButtonDebugOverlays
          debug={TV_BUTTON_DEBUG}
          power={powerTransition}
          onPress={(name) => onButtonPress?.(name)}
          onHoverChange={onButtonHoverChange}
        />

        {/* Two physical indicator lights (green = power, red = active) on
            the TV's front face. They glow with the powered-on state and
            cast a small local point light each so the VCR top plate
            picks up a faint reflection — mirroring the VCR's own LED
            indicators. When power is off both lamps go dark. */}
        <IndicatorLights power={powerTransition} />
      </group>
    </group>
  );
}

try { useGLTF.preload(TV_MODEL_URL); } catch (_) { /* noop */ }
