import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * OceanFloor
 * ----------
 * A gently undulating water-like surface far beneath the floating rig.
 * When the user orbits downward they see this dark, stylised ocean
 * complementing the dome above. Wave displacement happens at the vertex
 * stage; a fragment shader mixes a deep teal/violet water with subtle
 * specular highlights from the dome's colour cycle.
 */

const VERT = /* glsl */`
  uniform float uTime;
  varying vec2 vUv;
  varying float vDisplace;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0; float amp = 0.55;
    for (int i = 0; i < 4; i++) { v += vnoise(p) * amp; p *= 2.05; amp *= 0.55; }
    return v;
  }

  void main() {
    vUv = uv;
    // Two layers of noise drifting in different directions for waves
    float n = fbm(position.xz * 0.08 + vec2(uTime * 0.03, uTime * 0.018));
    float n2 = fbm(position.xz * 0.18 + vec2(-uTime * 0.025, uTime * 0.04));
    float displace = (n - 0.5) * 0.9 + (n2 - 0.5) * 0.4;
    vDisplace = displace;

    vec3 pos = position;
    pos.y += displace * 0.6;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  varying float vDisplace;
  uniform float uTime;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uSpec;
  uniform float uPower;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

  void main() {
    // Distance from centre (vignette) — extremely tight so only a small
    // central patch is visible at all. Outside that, the plane fades to
    // black and falls into scene fog. The ocean should feel like a
    // distant glimpse, not a floor we're standing on.
    vec2 c = vUv - 0.5;
    float r = length(c * vec2(1.0, 1.6));
    float vignette = smoothstep(0.38, 0.02, r);

    // Base colour mixes deep teal with a hint of violet from displacement
    vec3 base = mix(uDeep, uShallow, smoothstep(-0.3, 0.4, vDisplace));

    // Specular highlights — animated bright streaks
    float band = sin(vUv.y * 28.0 + uTime * 0.5 + vDisplace * 2.0);
    float streak = pow(0.5 + 0.5 * band, 12.0) * 0.55;
    base += uSpec * streak * 0.6;

    // Fine sparkle (cheap hash)
    float spark = step(0.985, hash(floor(vUv * vec2(420.0, 260.0)) + uTime * 0.05));
    base += vec3(0.9, 0.95, 1.0) * spark * 0.25;

    // Vignette + power
    base *= vignette * mix(0.08, 1.0, uPower);

    gl_FragColor = vec4(base, 1.0);
  }
`;

export default function OceanFloor({ y = -8.5, power = 1 }) {
  const matRef = useRef();

  const uniforms = useMemo(() => ({
    uTime:     { value: 0 },
    uPower:    { value: 1 },
    uDeep:     { value: new THREE.Color('#06121f') },   // very deep teal
    uShallow:  { value: new THREE.Color('#1b3052') },   // ink blue
    uSpec:     { value: new THREE.Color('#7fc6ff') },   // pale cyan highlight
  }), []);

  useFrame((state) => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value = state.clock.elapsedTime;
    const cur = matRef.current.uniforms.uPower.value;
    matRef.current.uniforms.uPower.value = THREE.MathUtils.lerp(cur, power, 0.08);
  });

  return (
    // Large, finely-tessellated plane laid flat far below the rig. The
    // plane is intentionally enormous so its hard square edges always
    // fall outside the camera's view cone — combined with the tight
    // fragment vignette + scene fog, the surface reads as "deep water
    // fading into haze" rather than a finite slab.
    <mesh position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={-50}>
      <planeGeometry args={[240, 240, 240, 240]} />
      <shaderMaterial
        ref={matRef}
        uniforms={uniforms}
        vertexShader={VERT}
        fragmentShader={FRAG}
        side={THREE.DoubleSide}
        depthWrite={false}
        toneMapped={false}
        fog={false}
      />
    </mesh>
  );
}
