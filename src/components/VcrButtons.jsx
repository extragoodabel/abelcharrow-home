import { useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  DEBUG_BUTTON_TARGETS,
  DEBUG_RING_OPACITY,
  DEBUG_RING_HOVER_OPACITY,
  DEBUG_RING_COLOR,
  DEBUG_RING_RADIO_POWER_COLOR,
  getSoftRingTexture,
} from '../debug.js';

/**
 * VcrButtons
 * ----------
 * Two debug/interactive hit zones placed over the small painted buttons
 * just to the right of the VCR's LED display. They map to:
 *
 *   STATION DOWN (left of the pair)
 *   STATION UP   (right of the pair)
 *
 * Same debug treatment as the TV buttons: filled green slab + wireframe
 * ring + invisible oversized hit volume. Pointer events drive hover
 * hints and station change.
 */

// --- Tunables (VCR-local: bottom-anchored at the VCR floor) ---
// DEBUG_VCR_BUTTONS off by default: shows only the soft glow markers
// (no wireframes / fingerprint). Flip to true for the loud overlay if
// you need to re-tune button placement.
export const DEBUG_VCR_BUTTONS      = false;
export const VCR_BTN_DEBUG          = DEBUG_VCR_BUTTONS;
// Soft glow tuning — wide low-opacity bleed, no hard edges. Matches
// the TV button glow feel but at a slightly tighter size for the
// smaller VCR control area.
export const VCR_BTN_GLOW_SIZE          = 0.058;
export const VCR_BTN_GLOW_Z_OFFSET      = 0.005;
export const VCR_BTN_GLOW_REST_OPACITY  = 0.16;
export const VCR_BTN_GLOW_HOVER_OPACITY = 0.42;
// Station buttons live on the front face of the VCR alongside the LED
// panel. Latest pass:
//   • Whole system nudged 10 px up + right + back (matches the LED).
//   • Buttons are now STACKED vertically (one on top of the other) at
//     the same X, instead of sitting side-by-side. UP is on top, DOWN
//     is on the bottom — intuitive for a "channel-style" rocker.
//
// Z matches the LED so all controls share the same front-face plane.
// X is offset to the right of the LED panel by ~0.27 (LED panel half-
// width 0.31 + a small gap).
// Latest pass:
//   • Up another 10 px (Y matches the LED panel's new Y=0.399).
//   • Right another 20 px (the up/down rocker drifts further off the
//     LED panel so it reads as its own physical control).
//   • +10 px more right (final landing on the painted button column).
//   • Up 5 px + right another 15 px so both LED + buttons settle into
//     the painted display strip / button column on the front face.
//   • AGGRESSIVE nudge — small increments weren't getting there.
//        X: 0.494 → 0.584  (right by ~0.090 ≈ 40 px)
//        Y: 0.410 → 0.455  (up by ~0.045 ≈ 20 px)
//   • Walk-back correction: ~20 px left + ~10 px down.
//        X: 0.584 → 0.540  (left by ~0.044 ≈ 20 px)
//        Y: 0.455 → 0.433  (down by ~0.022 ≈ 10 px)
export const VCR_BTN_OFFSET_Z       = 1.158;
export const VCR_BTN_STACK_CENTER_X = 0.540;
export const VCR_BTN_STACK_CENTER_Y = 0.433;    // matches new LED Y
export const VCR_BTN_STACK_GAP_Y    = 0.070;    // vertical separation between button centres
export const VCR_BTN_HITBOX_WIDTH   = 0.04;
export const VCR_BTN_HITBOX_HEIGHT  = 0.055;
export const VCR_BTN_HITBOX_DEPTH   = 0.02;

// Derived positions: UP on top, DOWN on bottom.
export const VCR_BTN_STATION_UP_X   = VCR_BTN_STACK_CENTER_X;
export const VCR_BTN_STATION_UP_Y   = VCR_BTN_STACK_CENTER_Y + VCR_BTN_STACK_GAP_Y / 2;
export const VCR_BTN_STATION_DOWN_X = VCR_BTN_STACK_CENTER_X;
export const VCR_BTN_STATION_DOWN_Y = VCR_BTN_STACK_CENTER_Y - VCR_BTN_STACK_GAP_Y / 2;

// ── Radio power button ──
// Dedicated hitbox over the painted red on/off button at the FRONT-LEFT
// of the VCR. Toggles the SomaFM radio (user intent). Same depth as
// the station rocker so all three controls share the front-face plane.
// Position history:
//   1st pass: (-0.80, 0.13, 1.158)  — floated far below the VCR body
//   2nd pass: (-0.87, 0.41, 1.158)  — better but still drifting below
//   3rd pass: (-0.87, 0.55, 1.158)  — close but ~50 px low + 5 px right
//   4th pass: (-0.881, 0.66, 1.158) — UP 50 px, LEFT 5 px so the yellow
//             debug ring overlays the painted red power icon.
//   5th pass: (-0.899, 0.66, 1.158) — LEFT another 8 px to center over
//             the painted icon (debug ring confirmed on top of it).
export const VCR_BTN_RADIO_POWER_X = -0.899;
export const VCR_BTN_RADIO_POWER_Y =  0.66;
export const VCR_BTN_RADIO_POWER_Z =  VCR_BTN_OFFSET_Z;
// Red so the soft-glow indicator visually matches the painted red icon.
export const VCR_BTN_RADIO_POWER_COLOR = '#ff3a3a';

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
    float env = sin(t * 3.14159265);
    float radius = mix(0.0, 0.55, t);
    float ring = exp(-pow((r - radius) * 14.0, 2.0));
    float core = exp(-r * 8.0) * (0.6 + 0.4 * env);
    float intensity = clamp((ring * 0.9 + core * 0.8) * env, 0.0, 1.0);
    gl_FragColor = vec4(uColor * intensity, intensity);
  }
`;

function VcrButton({ position, label, color = '#39ff8a', onClick, onHoverChange, debug, power = 1, globalPower = 1 }) {
  const [hover, setHover] = useState(false);
  const pressMatRef = useRef(null);

  const printUniforms = useMemo(() => ({
    uTime:          { value: 0 },
    uPressTime:     { value: -1 },
    uPressDuration: { value: 0.4 },
    uColor:         { value: new THREE.Color(color) },
  }), [color]);

  useFrame(() => {
    if (pressMatRef.current) pressMatRef.current.uniforms.uTime.value = performance.now() / 1000;
  });

  const handleOver = (e) => {
    e.stopPropagation();
    setHover(true);
    document.body.style.cursor = 'pointer';
    onHoverChange?.(label, true);
  };
  const handleOut = (e) => {
    e.stopPropagation();
    setHover(false);
    document.body.style.cursor = '';
    onHoverChange?.(label, false);
  };
  const handleClick = (e) => {
    e.stopPropagation();
    console.log(`[vcr-button] ${label}`);
    if (pressMatRef.current) pressMatRef.current.uniforms.uPressTime.value = performance.now() / 1000;
    onClick?.(label);
  };

  const ringColor = hover ? '#ff3aa8' : color;
  const fillColor = hover ? '#ffd0ec' : '#c8ffd6';
  const W = VCR_BTN_HITBOX_WIDTH, H = VCR_BTN_HITBOX_HEIGHT, D = VCR_BTN_HITBOX_DEPTH;

  return (
    <group position={position}>
      {/* Invisible hit volume — always present regardless of debug. */}
      <mesh onPointerOver={handleOver} onPointerOut={handleOut} onClick={handleClick}>
        <boxGeometry args={[W * 1.4, H * 1.3, D * 1.6]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {!debug && (
        <SubtleVcrButtonIndicator hover={hover} color={color} power={power} globalPower={globalPower} label={label} />
      )}

      {debug && (
        <>
          <mesh renderOrder={5}>
            <boxGeometry args={[W, H, D * 0.4]} />
            <meshBasicMaterial
              color={fillColor}
              transparent
              opacity={hover ? 0.55 : 0.30}
              depthTest={false}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          <mesh renderOrder={6} position={[0, 0, D * 0.2]}>
            <boxGeometry args={[W * 1.06, H * 1.1, D * 0.06]} />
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
          <mesh renderOrder={7} position={[0, 0, D * 0.4]}>
            <planeGeometry args={[W * 1.4, H * 1.5, 1, 1]} />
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
 * Soft radial-gradient sprite for the VCR button glows. Built once.
 */
let _vcrSoftGlowTexture = null;
function getVcrSoftGlowTexture() {
  if (_vcrSoftGlowTexture) return _vcrSoftGlowTexture;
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
  _vcrSoftGlowTexture = tex;
  return tex;
}

/**
 * SubtleVcrButtonIndicator
 * ------------------------
 * Soft additive bloom marking each VCR station button. Same design
 * language as the TV: billboarded radial-gradient plane, additive
 * blending, depthTest=true / depthWrite=false. Reads as light catching
 * on the chassis, not as a UI dot. Hidden from behind by the cabinet.
 */
function SubtleVcrButtonIndicator({ hover, color, power = 1, globalPower = 1, label = '' }) {
  const meshRef = useRef();
  const matRef = useRef();
  const tex = useMemo(() => getVcrSoftGlowTexture(), []);
  // Debug halo (soft radial). Same yellow as every other ring now —
  // the placement pass is locked, so consistency reads better.
  const isRadioPower    = label === 'radio-power';
  const haloPlaneSize   = isRadioPower
    ? VCR_BTN_HITBOX_WIDTH * 2.10
    : VCR_BTN_HITBOX_WIDTH * 1.60;
  const haloColor       = DEBUG_RING_COLOR;

  useFrame((state) => {
    if (!matRef.current) return;
    // VCR station buttons fully go dark when the TV is powered off —
    // they're "satellite" controls, not master controls, so unlike the
    // TV's power button there's no ember.
    const p = THREE.MathUtils.clamp(power, 0, 1);
    const onTarget = hover ? VCR_BTN_GLOW_HOVER_OPACITY : VCR_BTN_GLOW_REST_OPACITY;
    const targetA = onTarget * p;
    matRef.current.opacity = THREE.MathUtils.lerp(matRef.current.opacity, targetA, 0.15);
    if (meshRef.current) meshRef.current.quaternion.copy(state.camera.quaternion);
  });

  return (
    <>
      <mesh ref={meshRef} position={[0, 0, VCR_BTN_GLOW_Z_OFFSET]}>
        <planeGeometry args={[VCR_BTN_GLOW_SIZE, VCR_BTN_GLOW_SIZE]} />
        <meshBasicMaterial
          ref={matRef}
          map={tex}
          color={color}
          transparent
          opacity={VCR_BTN_GLOW_REST_OPACITY}
          depthTest={true}
          depthWrite={false}
          toneMapped={false}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
      {/* Debug halo — soft feathered ring via shared texture. Gated
          on global (TV) power so all button halos disappear with the
          rest of the scene when the user powers down. */}
      {DEBUG_BUTTON_TARGETS && (
        <mesh position={[0, 0, VCR_BTN_GLOW_Z_OFFSET + 0.001]}>
          <planeGeometry args={[haloPlaneSize, haloPlaneSize]} />
          <meshBasicMaterial
            map={getSoftRingTexture()}
            color={haloColor}
            transparent
            opacity={(hover ? DEBUG_RING_HOVER_OPACITY : DEBUG_RING_OPACITY)
              * THREE.MathUtils.clamp(globalPower, 0, 1)}
            depthTest={true}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      )}
    </>
  );
}

export default function VcrButtons({ onPress, onHoverChange, debug = VCR_BTN_DEBUG, power = 1, radioOn = false }) {
  // `power` here IS the global TV power transition (passed through
  // from MediaStack). The radio power button's PRODUCTION indicator
  // reflects radio-state (radioOn), but its DEBUG halo follows
  // global power so all button halos turn off together when the TV
  // is powered down.
  return (
    <group>
      {/* Radio power — front-left of the VCR. */}
      <VcrButton
        position={[VCR_BTN_RADIO_POWER_X, VCR_BTN_RADIO_POWER_Y, VCR_BTN_RADIO_POWER_Z]}
        label="radio-power"
        color={VCR_BTN_RADIO_POWER_COLOR}
        debug={debug}
        power={radioOn ? 1 : 0.25}
        globalPower={power}
        onClick={onPress}
        onHoverChange={onHoverChange}
      />
      {/* Stacked station rocker: UP on top, DOWN on bottom, shared X. */}
      <VcrButton
        position={[VCR_BTN_STATION_UP_X, VCR_BTN_STATION_UP_Y, VCR_BTN_OFFSET_Z]}
        label="station-up"
        debug={debug}
        power={power}
        globalPower={power}
        onClick={onPress}
        onHoverChange={onHoverChange}
      />
      <VcrButton
        position={[VCR_BTN_STATION_DOWN_X, VCR_BTN_STATION_DOWN_Y, VCR_BTN_OFFSET_Z]}
        label="station-down"
        debug={debug}
        power={power}
        globalPower={power}
        onClick={onPress}
        onHoverChange={onHoverChange}
      />
    </group>
  );
}
