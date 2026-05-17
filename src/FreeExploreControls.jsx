import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * FreeExploreControls
 * -------------------
 * True FPS-style free-look controller. Replaces OrbitControls after the
 * camera intro completes so the user can ROTATE THEIR VIEWING DIRECTION
 * instead of orbiting around a fixed target (the TV). With this:
 *
 *   • dragging rotates yaw + pitch directly on the camera
 *     (no target — the camera looks wherever its quaternion points)
 *   • wheel moves the camera forward / backward along its facing axis
 *   • WASD / arrows drift relative to the camera
 *   • Q / Shift = down,  E / Space = up
 *   • H or R    = ease back to the home position
 *
 * Movement is velocity-based with per-frame damping so input feels
 * floaty rather than instantaneous. Position is soft-clamped inside a
 * sphere around `boundsCenter` so the user can't fly off forever.
 *
 * Initialization: on the first frame `enabled` becomes true the
 * controller pulls yaw/pitch out of the camera's current quaternion so
 * we hand off cleanly from the intro without a snap.
 */

// ─── Tunables ───────────────────────────────────────────────────────
// Drag → look
export const FREE_LOOK_SENSITIVITY = 0.0022;
// Wheel forward / back
export const WHEEL_SPEED           = 0.0018;
export const MAX_WHEEL_STEP        = 0.12;
// Keyboard
export const KEY_MOVE_SPEED        = 1.6;
// Damping (per-frame multiplier on velocity)
export const VELOCITY_DAMPING      = 0.88;
// Pitch clamp (don't allow gimbal flips)
export const PITCH_MIN             = -Math.PI * 0.47;
export const PITCH_MAX             =  Math.PI * 0.47;
// Soft exploration bounds
export const MAX_DISTANCE_FROM_RIG = 18.0;
export const MIN_Y                 = -10;
export const MAX_Y                 =  12;
// Home-return ease (when user presses H/R)
export const HOME_LERP             = 0.06;

export default function FreeExploreControls({
  enabled = false,
  boundsCenter = [0, 0, 0],
  homePosition,      // optional Vector3-like [x,y,z]; if absent we capture
                     // the camera's position on first enable.
  homeTarget,        // optional Vector3-like; the point the camera looks
                     // at when "home" is pressed.
}) {
  const { camera, gl } = useThree();

  const yawRef        = useRef(0);
  const pitchRef      = useRef(0);
  const velocityRef   = useRef(new THREE.Vector3());
  const pointerDownRef = useRef(false);
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const keysRef       = useRef({});
  const initializedRef = useRef(false);
  const easingHomeRef = useRef(false);

  // Captured home position (camera pose at handoff). Used by H/R reset.
  const homePosRef    = useRef(null);
  const homeYawRef    = useRef(0);
  const homePitchRef  = useRef(0);

  // ── Initialization on first enable ─────────────────────────────────
  useEffect(() => {
    if (!enabled || initializedRef.current) return;
    // Pull current yaw/pitch out of the camera quaternion so handoff is seamless.
    const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
    yawRef.current   = e.y;
    pitchRef.current = THREE.MathUtils.clamp(e.x, PITCH_MIN, PITCH_MAX);

    // Capture home pose
    if (homePosition) {
      homePosRef.current = new THREE.Vector3(homePosition[0], homePosition[1], homePosition[2]);
    } else {
      homePosRef.current = camera.position.clone();
    }
    homeYawRef.current   = yawRef.current;
    homePitchRef.current = pitchRef.current;

    initializedRef.current = true;
  }, [enabled, camera, homePosition]);

  // ── Pointer + wheel + keyboard input ───────────────────────────────
  useEffect(() => {
    if (!enabled) return;
    const dom = gl.domElement;

    const onPointerDown = (e) => {
      if (e.button !== 0) return;     // left mouse / primary touch only
      pointerDownRef.current = true;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
    };
    const onPointerMove = (e) => {
      if (!pointerDownRef.current) return;
      const dx = e.clientX - lastPointerRef.current.x;
      const dy = e.clientY - lastPointerRef.current.y;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      // Drag direction: dragging right turns the view RIGHT (yaw decreases),
      // dragging up looks UP (pitch increases). Inverted Y is standard FPS.
      yawRef.current   -= dx * FREE_LOOK_SENSITIVITY;
      pitchRef.current -= dy * FREE_LOOK_SENSITIVITY;
      pitchRef.current = THREE.MathUtils.clamp(pitchRef.current, PITCH_MIN, PITCH_MAX);
      easingHomeRef.current = false;   // any input cancels the home ease
    };
    const onPointerUp = () => {
      pointerDownRef.current = false;
    };
    const onWheel = (e) => {
      // Forward / back along camera facing axis.
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      // Scroll up (deltaY < 0) = forward; clamp per-event magnitude.
      let step = -e.deltaY * WHEEL_SPEED;
      step = THREE.MathUtils.clamp(step, -MAX_WHEEL_STEP, MAX_WHEEL_STEP);
      velocityRef.current.addScaledVector(dir, step);
      easingHomeRef.current = false;
    };
    const onKeyDown = (e) => {
      const k = e.key.toLowerCase();
      keysRef.current[k] = true;
      if (k === 'h' || k === 'r') {
        easingHomeRef.current = true;
        velocityRef.current.set(0, 0, 0);
      } else {
        easingHomeRef.current = false;
      }
    };
    const onKeyUp = (e) => {
      keysRef.current[e.key.toLowerCase()] = false;
    };

    // We listen on the WINDOW for pointer events so R3F's onClick events
    // on meshes (project copy hitbox, puck, TV buttons) continue to work
    // — we never call setPointerCapture / stopPropagation.
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup',   onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    // Wheel on the canvas only — we don't want page scroll outside the canvas.
    dom.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup',   onKeyUp);

    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup',   onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup',   onKeyUp);
    };
  }, [enabled, gl, camera]);

  // ── Per-frame update ───────────────────────────────────────────────
  const _forward = useRef(new THREE.Vector3()).current;
  const _right   = useRef(new THREE.Vector3()).current;
  const _up      = useRef(new THREE.Vector3(0, 1, 0)).current;
  const _euler   = useRef(new THREE.Euler(0, 0, 0, 'YXZ')).current;
  const _center  = useRef(new THREE.Vector3()).current;
  const _offset  = useRef(new THREE.Vector3()).current;

  useFrame((_state, dt) => {
    if (!enabled) return;

    // 1) Apply yaw/pitch directly to camera orientation.
    _euler.set(pitchRef.current, yawRef.current, 0, 'YXZ');
    camera.quaternion.setFromEuler(_euler);

    // 2) If user requested "home", ease position + orientation back.
    if (easingHomeRef.current && homePosRef.current) {
      camera.position.lerp(homePosRef.current, HOME_LERP);
      yawRef.current   = THREE.MathUtils.lerp(yawRef.current,   homeYawRef.current,   HOME_LERP);
      pitchRef.current = THREE.MathUtils.lerp(pitchRef.current, homePitchRef.current, HOME_LERP);
      if (camera.position.distanceTo(homePosRef.current) < 0.01) {
        easingHomeRef.current = false;
      }
      return;
    }

    // 3) Keyboard movement — relative to the camera.
    camera.getWorldDirection(_forward);
    _right.crossVectors(_forward, _up).normalize();
    const keys = keysRef.current;
    const step = KEY_MOVE_SPEED * dt;
    if (keys['w'] || keys['arrowup'])    velocityRef.current.addScaledVector(_forward,  step);
    if (keys['s'] || keys['arrowdown'])  velocityRef.current.addScaledVector(_forward, -step);
    if (keys['a'] || keys['arrowleft'])  velocityRef.current.addScaledVector(_right,   -step);
    if (keys['d'] || keys['arrowright']) velocityRef.current.addScaledVector(_right,    step);
    if (keys[' '] || keys['e'])          velocityRef.current.addScaledVector(_up,       step);
    if (keys['shift'] || keys['q'])      velocityRef.current.addScaledVector(_up,      -step);

    // 4) Integrate velocity (scaled so the feel is framerate-independent
    //    around a 60 fps baseline).
    camera.position.addScaledVector(velocityRef.current, dt * 60);

    // 5) Per-frame damping so motion eases out.
    velocityRef.current.multiplyScalar(VELOCITY_DAMPING);

    // 6) Soft clamp — radius + Y.
    _center.set(boundsCenter[0], boundsCenter[1], boundsCenter[2]);
    _offset.copy(camera.position).sub(_center);
    const d = _offset.length();
    if (d > MAX_DISTANCE_FROM_RIG) {
      _offset.multiplyScalar(MAX_DISTANCE_FROM_RIG / d);
      camera.position.copy(_center).add(_offset);
      velocityRef.current.set(0, 0, 0);
    }
    if (camera.position.y < MIN_Y) {
      camera.position.y = MIN_Y;
      if (velocityRef.current.y < 0) velocityRef.current.y = 0;
    }
    if (camera.position.y > MAX_Y) {
      camera.position.y = MAX_Y;
      if (velocityRef.current.y > 0) velocityRef.current.y = 0;
    }
  });

  return null;
}
