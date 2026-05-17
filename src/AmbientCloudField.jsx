import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * AmbientCloudField
 * -----------------
 * A halo of soft, translucent "Miami candy" cloud wisps surrounding the
 * media stack. Each cloud is a billboard plane painted by a fragment
 * shader (soft elliptical gradient + low-frequency noise + chromatic
 * tint). The whole halo rotates slowly around the Y axis so the clouds
 * drift around the camera; each cloud also has its own tiny vertical
 * bob so the motion isn't a stiff carousel.
 *
 * Lives in the far background only, behind the rig — kept dim & soft.
 */

// --- Tunables ---
// The cloud field is now a dome / hemispherical band — clouds wrap around
// the viewer at varied heights, angles, and depths instead of all sitting
// on a flat ring.
export const CLOUD_COUNT             = 28;       // ring around the horizon
export const CLOUD_OVERHEAD_COUNT    = 14;       // upper hemisphere clouds
export const CLOUD_DOME_RADIUS       = 16;
export const CLOUD_DEPTH_VARIATION   = 7.5;
export const CLOUD_DOME_HEIGHT_MIN   = -2.5;
export const CLOUD_DOME_HEIGHT_MAX   = 9.0;
// Overhead band — clouds directly above and slightly forward of the camera
export const CLOUD_OVERHEAD_HEIGHT_MIN = 7.0;
export const CLOUD_OVERHEAD_HEIGHT_MAX = 13.5;
export const CLOUD_OVERHEAD_RADIUS_MIN = 4.0;    // tight directly overhead
export const CLOUD_OVERHEAD_RADIUS_MAX = 12.0;   // out toward upper horizon
export const CLOUD_DOME_ARC_DEGREES  = 360;
export const CLOUD_ANGLE_VARIATION   = 0.7;
export const CLOUD_PITCH_VARIATION   = 0.85;
export const CLOUD_ROLL_VARIATION    = 1.1;
export const CLOUD_ORBIT_SPEED       = 0.010;
export const CLOUD_OPACITY           = 0.42;
export const CLOUD_SCALE_MIN         = 6.0;
export const CLOUD_SCALE_MAX         = 16.0;
export const CLOUD_DRIFT_AMPLITUDE   = 0.6;
export const CLOUD_COLOR_PALETTE     = [
  '#ff7fb5', // candy pink
  '#ffb0d6', // pale pink
  '#c08bff', // soft violet
  '#7fc6ff', // pale cyan
  '#ffd3ec', // sugar pink
];

// Legacy aliases kept so older imports don't break.
export const CLOUD_ORBIT_RADIUS = CLOUD_DOME_RADIUS;
export const CLOUD_HEIGHT_RANGE = [CLOUD_DOME_HEIGHT_MIN, CLOUD_DOME_HEIGHT_MAX];
export const CLOUD_SPEED        = CLOUD_ORBIT_SPEED;

// --- Shader (soft cloud puff in tinted color) ---
const VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform vec3  uColor;
  uniform float uOpacity;
  uniform float uSeed;

  // Hash + value noise (cheap, sufficient for a wispy look)
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
  }
  float fbm(vec2 p) {
    float v = 0.0; float amp = 0.55;
    for (int i = 0; i < 4; i++) { v += vnoise(p) * amp; p *= 2.05; amp *= 0.55; }
    return v;
  }

  void main() {
    vec2 uv = vUv - 0.5;
    // Elliptical soft falloff to keep cloud edges feathered
    float r = length(uv * vec2(1.1, 1.7));
    float alpha = smoothstep(0.55, 0.0, r);

    // Wispy noise on top
    float n = fbm(vUv * 3.5 + vec2(uSeed, uSeed * 1.7) + uTime * 0.02);
    alpha *= smoothstep(0.30, 0.85, n);

    // Very faint inner brightness so the cloud feels lit, not flat.
    float core = smoothstep(0.4, 0.0, r);
    vec3 col = uColor + core * 0.10;

    gl_FragColor = vec4(col, alpha * uOpacity);
  }
`;

function makeCloudMaterial(color, seed) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      uTime:    { value: 0 },
      uColor:   { value: new THREE.Color(color) },
      uOpacity: { value: CLOUD_OPACITY },
      uSeed:    { value: seed },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

// Cheap deterministic PRNG (so clouds don't shuffle on re-render)
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export default function AmbientCloudField({
  count   = CLOUD_COUNT,
  radius  = CLOUD_DOME_RADIUS,
  opacity = CLOUD_OPACITY,
  speed   = CLOUD_ORBIT_SPEED,
} = {}) {
  const groupRef = useRef();

  // Build cloud descriptors once. Two groups:
  //   1. HORIZON RING — clouds around the user at mid-to-upper-altitude.
  //   2. OVERHEAD CAP — clouds directly above the rig, wrapping the sky
  //      so the dome reads as volumetric and encircling rather than as a
  //      flat horizon belt.
  // Both groups feed the same animation loop.
  const clouds = useMemo(() => {
    const rand = mulberry32(42);
    const out = [];
    const arc = (CLOUD_DOME_ARC_DEGREES / 360) * Math.PI * 2;

    // ---- Group 1: horizon ring ----
    for (let i = 0; i < count; i++) {
      const yaw = (i / count) * arc + (rand() - 0.5) * CLOUD_ANGLE_VARIATION;
      const r = radius + (rand() - 0.4) * CLOUD_DEPTH_VARIATION;
      const heightT = Math.pow(rand(), 0.7);
      const y = CLOUD_DOME_HEIGHT_MIN + heightT * (CLOUD_DOME_HEIGHT_MAX - CLOUD_DOME_HEIGHT_MIN);
      const heightFactor = (y - CLOUD_DOME_HEIGHT_MIN) / (CLOUD_DOME_HEIGHT_MAX - CLOUD_DOME_HEIGHT_MIN);
      const pitch = (rand() - 0.5) * CLOUD_PITCH_VARIATION - heightFactor * 0.4;
      const roll = (rand() - 0.5) * CLOUD_ROLL_VARIATION;
      const scale = CLOUD_SCALE_MIN + rand() * (CLOUD_SCALE_MAX - CLOUD_SCALE_MIN);
      const color = CLOUD_COLOR_PALETTE[Math.floor(rand() * CLOUD_COLOR_PALETTE.length)];
      const seed = rand() * 100;
      const bobOffset = rand() * Math.PI * 2;
      const bobSpeed = 0.12 + rand() * 0.22;
      const material = makeCloudMaterial(color, seed);
      material.uniforms.uOpacity.value = opacity * (0.75 + rand() * 0.45);
      out.push({ yaw, r, y, pitch, roll, scale, material, bobOffset, bobSpeed });
    }

    // ---- Group 2: overhead cap ----
    // Polar distribution: φ is azimuth, θ is elevation. Each cloud sits
    // somewhere in the upper hemisphere and is rotated to face downward
    // toward the rig, so it reads as a ceiling cloud, not a wall cloud.
    for (let i = 0; i < CLOUD_OVERHEAD_COUNT; i++) {
      const yaw = (i / CLOUD_OVERHEAD_COUNT) * Math.PI * 2 + rand() * 0.7;
      const r = CLOUD_OVERHEAD_RADIUS_MIN +
        rand() * (CLOUD_OVERHEAD_RADIUS_MAX - CLOUD_OVERHEAD_RADIUS_MIN);
      const y = CLOUD_OVERHEAD_HEIGHT_MIN +
        rand() * (CLOUD_OVERHEAD_HEIGHT_MAX - CLOUD_OVERHEAD_HEIGHT_MIN);
      // Tilt the cloud card to face mostly downward at the rig — pitch
      // approaches -π/2 as the cloud's altitude increases.
      const heightFactor = (y - CLOUD_OVERHEAD_HEIGHT_MIN) / (CLOUD_OVERHEAD_HEIGHT_MAX - CLOUD_OVERHEAD_HEIGHT_MIN);
      const pitch = -Math.PI / 3 - heightFactor * Math.PI / 4 + (rand() - 0.5) * 0.4;
      const roll  = (rand() - 0.5) * 0.9;
      const scale = CLOUD_SCALE_MIN + rand() * (CLOUD_SCALE_MAX - CLOUD_SCALE_MIN);
      const color = CLOUD_COLOR_PALETTE[Math.floor(rand() * CLOUD_COLOR_PALETTE.length)];
      const seed = rand() * 100;
      const bobOffset = rand() * Math.PI * 2;
      const bobSpeed = 0.10 + rand() * 0.18;
      const material = makeCloudMaterial(color, seed);
      // Slightly stronger opacity overhead so the ceiling reads
      material.uniforms.uOpacity.value = opacity * (0.85 + rand() * 0.4);
      out.push({ yaw, r, y, pitch, roll, scale, material, bobOffset, bobSpeed, overhead: true });
    }

    return out;
  }, [count, radius, opacity]);

  // Reusable geometry — one plane shared by all clouds (cheaper).
  const planeGeo = useMemo(() => new THREE.PlaneGeometry(1, 1, 1, 1), []);

  // Refs for per-cloud meshes so we can animate Y bob individually.
  const cloudRefs = useRef([]);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (groupRef.current) groupRef.current.rotation.y = t * speed;
    // Update per-cloud shader time + Y bob
    cloudRefs.current.forEach((mesh, i) => {
      if (!mesh) return;
      const c = clouds[i];
      mesh.material.uniforms.uTime.value = t;
      mesh.position.y = c.y + Math.sin(t * c.bobSpeed + c.bobOffset) * CLOUD_DRIFT_AMPLITUDE;
    });
  });

  return (
    <group ref={groupRef} renderOrder={-9}>
      {clouds.map((c, i) => (
        <mesh
          key={i}
          ref={(el) => (cloudRefs.current[i] = el)}
          geometry={planeGeo}
          material={c.material}
          position={[Math.cos(c.yaw) * c.r, c.y, Math.sin(c.yaw) * c.r]}
          // Face roughly toward world center, with per-cloud pitch/roll
          // jitter so the dome doesn't look like a flat carousel.
          rotation={[c.pitch, -c.yaw + Math.PI / 2, c.roll]}
          scale={[c.scale, c.scale * 0.55, 1]}
        />
      ))}
    </group>
  );
}
