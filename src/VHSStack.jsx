import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import VCRPuckDial from './VCRPuckDial.jsx';
import VcrLedOverlay from './components/VcrLedOverlay.jsx';
import VcrButtons from './components/VcrButtons.jsx';
import CreditsSticker from './components/CreditsSticker.jsx';

/**
 * Two independently-placeable components, both bottom-anchored:
 *
 *   <VCR position={[x,y,z]} onHeight={fn} />
 *   <TapeStack position={[x,y,z]} count={3} onHeight={fn} />
 *
 * The default export (legacy combo component) has been REMOVED so the
 * MediaStack parent has exactly one rendering path for each model and we
 * don't accidentally render duplicate stacks.
 *
 * Both components report their measured fitted-height via `onHeight(h)`
 * once their GLB resolves, so MediaStack can reflow positions to avoid
 * intersections regardless of the actual model proportions.
 */

const PLAYER_URL = '/models/vhs_player.glb';
const TAPE_URL   = '/models/vhs.glb';

// --- Tunables ---
export const PLAYER_TARGET         = 2.4;                      // longest-side target
// VCR axis correction. Rotated +90° CCW from the previous orientation so
// the player's front face now points toward +Z (the camera).
//   was: [0, -Math.PI / 2, 0]
//   now: [0, 0, 0]
// Exposed as separate axes so individual rotations are easy to flip if a
// future model has different native axes.
export const VCR_MODEL_ROTATION_X  = 0;
export const VCR_MODEL_ROTATION_Y  = 0;
export const VCR_MODEL_ROTATION_Z  = 0;
export const VCR_MODEL_ROTATION    = [VCR_MODEL_ROTATION_X, VCR_MODEL_ROTATION_Y, VCR_MODEL_ROTATION_Z];

// IMPORTANT: vhs.glb is a Sketchfab model that contains THREE prebuilt
// tapes inside a single scene. Rendering this GLB once is therefore
// rendering "one stack of three tapes" — looping it would multiply.
// VHS_STACK_SCALE multiplies on top of the auto-fit so we can size it
// against the TV without changing the underlying target.
// Flipped 180° from the previous -π/2 orientation so the tape labels face
// the camera correctly. Was [-π/2], now [+π/2].
export const VHS_MODEL_ROTATION_X  = 0;
export const VHS_MODEL_ROTATION_Y  = Math.PI / 2;
export const VHS_MODEL_ROTATION_Z  = 0;
export const VHS_MODEL_ROTATION    = [VHS_MODEL_ROTATION_X, VHS_MODEL_ROTATION_Y, VHS_MODEL_ROTATION_Z];
export const TAPE_TARGET           = 1.2;                      // longest-side target
export const VHS_STACK_SCALE       = 2.4;                      // extra 2.4× over auto-fit
// Initial height estimates (used until the GLB measures itself).
const PLAYER_PLACEHOLDER_HEIGHT    = PLAYER_TARGET * 0.19;     // ≈ 0.46
// The vhs.glb prebuilt stack is roughly the same proportions as a single
// tape — height ≈ 35% of longest side after auto-fit.
const TAPE_PLACEHOLDER_HEIGHT      = TAPE_TARGET * 0.35 * VHS_STACK_SCALE;

function fitObject(scene, target, { anchorBottom = false } = {}) {
  const cloned = scene.clone(true);
  const box = new THREE.Box3().setFromObject(cloned);
  const size = new THREE.Vector3();
  box.getSize(size);
  const longest = Math.max(size.x, size.y, size.z) || 1;
  const scale = target / longest;
  const center = new THREE.Vector3();
  box.getCenter(center);
  const offset = new THREE.Vector3(
    -center.x * scale,
    anchorBottom ? -box.min.y * scale : -center.y * scale,
    -center.z * scale
  );
  return { scene: cloned, scale, offset, fittedSize: size.clone().multiplyScalar(scale) };
}

function LoadedGLB({ url, target, rotation = [0, 0, 0], anchorBottom = false, onHeight }) {
  const { scene } = useGLTF(url);
  const fit = useMemo(() => fitObject(scene, target, { anchorBottom }), [scene, target, anchorBottom]);
  useEffect(() => {
    onHeight?.(fit.fittedSize.y);
  }, [fit, onHeight]);
  return (
    <group rotation={rotation}>
      <group scale={fit.scale} position={fit.offset.toArray()}>
        <primitive object={fit.scene} />
      </group>
    </group>
  );
}

class GLBBoundary extends React.Component {
  constructor(p) { super(p); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {}
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function PlayerPlaceholder() {
  const w = PLAYER_TARGET, h = PLAYER_PLACEHOLDER_HEIGHT, d = w * 0.55;
  return (
    <group position={[0, h / 2, 0]}>
      <mesh>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial color="#1d1d1d" roughness={0.5} metalness={0.2} />
      </mesh>
      <mesh position={[-w * 0.35, 0, d / 2 + 0.001]}>
        <boxGeometry args={[w * 0.18, h * 0.32, 0.005]} />
        <meshStandardMaterial color="#3a1a1a" emissive="#ff5a5a" emissiveIntensity={0.7} />
      </mesh>
    </group>
  );
}

function TapePlaceholder() {
  const w = TAPE_TARGET, h = TAPE_PLACEHOLDER_HEIGHT, d = w * 0.55;
  return (
    <group position={[0, h / 2, 0]}>
      <mesh>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial color="#0e0e0e" roughness={0.5} />
      </mesh>
      <mesh position={[0, h / 2 + 0.001, 0]}>
        <boxGeometry args={[w * 0.85, 0.002, d * 0.7]} />
        <meshStandardMaterial color="#e9e1cf" roughness={0.95} />
      </mesh>
    </group>
  );
}

/**
 * VCR — VHS player, bottom-anchored. Reports measured fitted height.
 */
export function VCR({
  position = [0, 0, 0],
  rotation = [0, 0, 0],
  onHeight,
  onDialSpin,
  onDialHoverChange,
  // SomaFM + LED display props
  ledHoverHint,
  ledActionMessage,
  radioPower,
  stationName,
  volume,
  power,
  powerTransition = 1,
  onStationButtonPress,
  onStationButtonHoverChange,
}) {
  return (
    <group position={position} rotation={rotation}>
      <GLBBoundary fallback={<PlayerPlaceholder />}>
        <Suspense fallback={<PlayerPlaceholder />}>
          <LoadedGLB
            url={PLAYER_URL}
            target={PLAYER_TARGET}
            rotation={VCR_MODEL_ROTATION}
            anchorBottom
            onHeight={onHeight}
          />
        </Suspense>
      </GLBBoundary>
      {/* Hockey-puck sticker that sits over the red VCR dial. */}
      <VCRPuckDial onSpin={onDialSpin} onHoverChange={onDialHoverChange} power={powerTransition} />
      {/* Retro LED overlay on the VCR's painted display panel. */}
      <VcrLedOverlay
        hoverHint={ledHoverHint}
        actionMessage={ledActionMessage}
        radioPower={radioPower}
        stationName={stationName}
        volume={volume}
        power={power}
        powerTransition={powerTransition}
      />
      {/* Front-panel buttons: RADIO POWER (red, far left) +
          stacked STATION UP/DOWN rocker. Station buttons are gated by
          global power; radio power is always live so the user can
          toggle their music intent even while the TV is off. */}
      <VcrButtons
        onPress={onStationButtonPress}
        onHoverChange={onStationButtonHoverChange}
        power={powerTransition}
        radioOn={radioPower}
      />
      {/* Product-details sticker glued to the underside of the VCR.
          Acts as an in-world credits panel — visible when the user
          ducks the camera below the rig and looks up. */}
      <CreditsSticker />
    </group>
  );
}

/**
 * TapeStack — the VHS stack, bottom-anchored. Renders /models/vhs.glb
 * EXACTLY ONCE because that GLB already contains a stack of three tapes
 * baked into a single scene. Rendering it more than once produced the
 * duplicated/quadrupled stacks seen in earlier passes.
 *
 * VHS_STACK_SCALE applies an extra multiplier so the stack reads at a
 * believable size next to the TV without changing the underlying auto-fit
 * target. Reports the post-scale fitted height via `onHeight`.
 */
export function TapeStack({ position = [0, 0, 0], rotation = [0, 0, 0], onHeight }) {
  const [tapeH, setTapeH] = useState(TAPE_PLACEHOLDER_HEIGHT);

  // Adjust the measurement for VHS_STACK_SCALE before reporting upward.
  const handleHeight = (rawH) => {
    const scaled = rawH * VHS_STACK_SCALE;
    if (Math.abs(scaled - tapeH) > 0.005) setTapeH(scaled);
  };

  useEffect(() => { onHeight?.(tapeH); }, [tapeH, onHeight]);

  return (
    <group position={position} rotation={rotation} scale={VHS_STACK_SCALE}>
      <GLBBoundary fallback={<TapePlaceholder />}>
        <Suspense fallback={<TapePlaceholder />}>
          <LoadedGLB
            url={TAPE_URL}
            target={TAPE_TARGET}
            rotation={VHS_MODEL_ROTATION}
            anchorBottom
            onHeight={handleHeight}
          />
        </Suspense>
      </GLBBoundary>
    </group>
  );
}

try { useGLTF.preload(PLAYER_URL); } catch (_) {}
try { useGLTF.preload(TAPE_URL); } catch (_) {}
