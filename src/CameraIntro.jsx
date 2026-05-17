import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Camera intro
 * ------------
 * Holds the camera inside the screen at the start ("inside the signal"),
 * then eases backwards to a settled position that frames the entire
 * MediaStack rig. The settle distance is derived from `rigHeight` so the
 * camera always backs off far enough to fit the whole composition.
 *
 * The static → SMPTE handoff is gated by the parent's `introComplete`
 * state — we only call `onIntroComplete` once the easing reaches t=1.
 * That means the static fills the screen for the entire pullback and only
 * switches once the camera has fully landed.
 */

// Camera FOV (vertical, degrees) — must match the <Canvas camera={fov}/>
// in App.jsx. Used to derive END distance from rig height.
const CAMERA_FOV_DEG = 38;
// Extra padding around the rig at intro end (1 = no padding, 1.3 = 30%).
// Bumped because the VHS stack now sits to the right of the TV/VCR column,
// widening the composition — we need extra horizontal room.
export const INTRO_FIT_PADDING = 1.85;
// Pullback animation duration (seconds).
export const CAMERA_INTRO_DURATION = 4.2;
// Start position — sits just OUTSIDE the TV's front glass (well clear of
// the cabinet interior). The full-screen HTML static overlay in App.jsx
// fills the viewport during the early pullback so the viewer feels
// immersed in static, not inside the empty model. `targetY` is added at
// runtime so we start centered on the rig.
const START_LOCAL = new THREE.Vector3(0, 0, 1.05);

// Smooth cubic ease-in-out
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function fitDistance(rigHeight, fovDeg, padding = INTRO_FIT_PADDING) {
  const halfFov = (fovDeg / 2) * (Math.PI / 180);
  // Distance d such that 2 * d * tan(halfFov) = rigHeight * padding
  return (rigHeight * padding) / (2 * Math.tan(halfFov));
}

export default function CameraIntro({
  introComplete,
  onIntroComplete,
  onProgress,
  controlsRef,
  target = [0, 0, 0],
  rigHeight = 2.5,
}) {
  const { camera } = useThree();
  const elapsedRef = useRef(0);
  const completedRef = useRef(false);

  const targetVec = useMemo(
    () => new THREE.Vector3(target[0], target[1], target[2]),
    [target[0], target[1], target[2]]
  );

  // Memoised start/end positions so the easing is stable across renders.
  const { start, end } = useMemo(() => {
    const s = new THREE.Vector3(START_LOCAL.x, targetVec.y + START_LOCAL.y, START_LOCAL.z);
    const dist = fitDistance(rigHeight, CAMERA_FOV_DEG);
    const e = new THREE.Vector3(0, targetVec.y, dist);
    return { start: s, end: e };
  }, [targetVec, rigHeight]);

  useEffect(() => {
    // Position the camera at start on mount and aim straight at the rig.
    // The HTML static overlay fills the viewport during the early pullback
    // so we never need to point the camera "inside" the cabinet.
    camera.position.copy(start);
    camera.lookAt(targetVec.x, targetVec.y, targetVec.z);
  }, [camera, start, targetVec]);

  useFrame((state, dt) => {
    if (introComplete || completedRef.current) return;
    elapsedRef.current += dt;
    const t = Math.min(elapsedRef.current / CAMERA_INTRO_DURATION, 1);
    const e = ease(t);

    camera.position.lerpVectors(start, end, e);
    // Always look directly at the rig — no flipping mid-pullback.
    camera.lookAt(targetVec);

    onProgress?.(t);

    if (t >= 1 && !completedRef.current) {
      completedRef.current = true;
      if (controlsRef?.current) {
        controlsRef.current.target.copy(targetVec);
        controlsRef.current.update();
      }
      onIntroComplete?.();
    }
  });

  return null;
}
