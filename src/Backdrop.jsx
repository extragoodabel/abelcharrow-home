import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Backdrop
 * --------
 * A large inward-facing sphere (cyclorama dome) that wraps the camera.
 * Painted by a fragment shader that drifts between several night-life
 * colors (deep navy, magenta, dusty pink, blue, muted cyan) using slow
 * sine-modulated noise, and lightly displaced at the vertex stage so the
 * surface "breathes" like fabric.
 *
 * Sits well behind everything. Renders FIRST (renderOrder = -100) and
 * does not write to the depth buffer so the rig / clouds always draw
 * over it cleanly.
 */

const VERT = /* glsl */`
  uniform float uTime;
  uniform float uDisplaceAmp;
  uniform float uDisplaceFreq;
  varying vec3 vNormal;
  varying vec3 vWorldDir;
  varying float vDisplace;

  // 3D hash → smooth noise (cheap)
  float hash(vec3 p) { return fract(sin(dot(p, vec3(17.1, 113.5, 271.9))) * 43758.5453); }
  float vnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash(i);
    float n100 = hash(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
  }

  void main() {
    vec3 n = normalize(normalMatrix * normal);
    vNormal = n;
    vWorldDir = normalize(position);

    // Slow "fabric breathing" displacement
    float t = uTime * 0.06;
    float n1 = vnoise(position * (uDisplaceFreq * 0.85) + vec3(0.0, 0.0, t));
    float n2 = vnoise(position * (uDisplaceFreq * 1.7)  + vec3(t, t * 0.8, 0.0));
    float disp = (n1 - 0.5) * 0.7 + (n2 - 0.5) * 0.3;
    vDisplace = disp;

    vec3 pos = position + normal * disp * uDisplaceAmp;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAG = /* glsl */`
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vWorldDir;
  varying float vDisplace;
  uniform float uTime;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;
  uniform vec3 uColorD;
  uniform vec3 uColorE;
  uniform vec3 uColorF;
  uniform vec3 uColorG;
  uniform float uPower;

  // Same noise as VS so the colour bands feel coupled to the displacement
  float hash(vec3 p) { return fract(sin(dot(p, vec3(17.1, 113.5, 271.9))) * 43758.5453); }
  float vnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec3(1, 0, 0));
    float c = hash(i + vec3(0, 1, 0));
    float d = hash(i + vec3(1, 1, 0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    // Altitude: -1 (down) → +1 (up). Bottom darker, upper bands brighter.
    float alt = clamp(vWorldDir.y, -1.0, 1.0);
    float topMix = smoothstep(-0.4, 0.7, alt);

    // Time-varying colour mix indices
    float t = uTime * 0.06;
    float mixA = 0.5 + 0.5 * sin(t);
    float mixB = 0.5 + 0.5 * sin(t * 1.3 + 2.0);
    float mixC = 0.5 + 0.5 * sin(t * 0.7 + 4.0);

    // Sample three richer combos: ground, middle band, high band. Lavender
    // and coral pop in via the time-varying mix factors.
    vec3 lo = mix(uColorA, uColorB, mixA);
    vec3 mi = mix(uColorC, mix(uColorF, uColorD, mixA), mixB);
    vec3 hi = mix(uColorE, uColorF, mixC);
    // Occasional warm coral wash — uses a 3rd time factor and stays subtle
    float warmth = pow(0.5 + 0.5 * sin(uTime * 0.03 + 1.2), 4.0) * 0.25;
    hi = mix(hi, uColorG, warmth);

    vec3 col = mix(lo, mi, topMix);
    col = mix(col, hi, smoothstep(0.3, 0.95, alt));

    // Subtle horizontal banding from displacement (like soft city-light haze)
    float band = sin(alt * 9.0 + uTime * 0.05) * 0.5 + 0.5;
    col += (band - 0.4) * 0.08;

    // Faint per-pixel noise to break gradient flatness
    float gn = vnoise(vWorldDir * 16.0 + uTime * 0.02) - 0.5;
    col += gn * 0.02;

    // Slight darkening below the horizon
    col *= mix(0.35, 1.0, smoothstep(-0.7, 0.05, alt));

    // Power state — when uPower trends to 0 the dome fades toward black
    col *= mix(0.02, 1.0, uPower);

    gl_FragColor = vec4(col, 1.0);
  }
`;

export default function Backdrop({ power = 1 }) {
  const meshRef = useRef();
  const matRef = useRef();

  const uniforms = useMemo(() => ({
    uTime:         { value: 0 },
    uPower:        { value: 1 },    // 1 = on, 0 = off (controlled by parent)
    uDisplaceAmp:  { value: 0.35 },
    uDisplaceFreq: { value: 0.18 },
    // Expanded palette — pink, magenta, purple, deep blue, cyan,
    // soft lavender, occasional warm coral accent.
    uColorA:       { value: new THREE.Color('#0d0420') }, // very deep navy
    uColorB:       { value: new THREE.Color('#2a1340') }, // violet shadow
    uColorC:       { value: new THREE.Color('#9b3b78') }, // dusty magenta
    uColorD:       { value: new THREE.Color('#ff5b8a') }, // candy pink
    uColorE:       { value: new THREE.Color('#5fb3ff') }, // pale cyan
    uColorF:       { value: new THREE.Color('#a99cff') }, // soft lavender
    uColorG:       { value: new THREE.Color('#ff8e76') }, // warm coral
  }), []);

  useFrame((state) => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value = state.clock.elapsedTime;
    // Smoothly approach the target power level so the on/off transition
    // feels like the dome itself is fading.
    const cur = matRef.current.uniforms.uPower.value;
    matRef.current.uniforms.uPower.value = THREE.MathUtils.lerp(cur, power, 0.08);
  });

  return (
    <mesh ref={meshRef} renderOrder={-100}>
      {/* Big sphere — we render the INSIDE, so the camera sits within the dome. */}
      <sphereGeometry args={[55, 96, 64]} />
      <shaderMaterial
        ref={matRef}
        uniforms={uniforms}
        vertexShader={VERT}
        fragmentShader={FRAG}
        side={THREE.BackSide}
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  );
}
