import { useRef, useState, useCallback, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import MediaStack from './MediaStack.jsx';
import CameraIntro from './CameraIntro.jsx';
import Backdrop from './Backdrop.jsx';
import AmbientCloudField from './AmbientCloudField.jsx';
import OceanFloor from './OceanFloor.jsx';
import projects from './ProjectData.js';
import { useSomaFm } from './hooks/useSomaFm.js';
import { getMasterVolume, setMasterVolume } from './audio/masterVolume.js';

// Toggle to true to render wireframe bbox helpers around each item in the
// stack while tuning. Has no runtime effect when false.
const DEBUG_LAYOUT = false;
// Audit toggle — set true to console.log every attempt to open a
// project URL with its source name. Useful when chasing rogue click
// handlers (a previous build had a hidden knob hitbox opening random
// projects). Flip back to false once the surface is clean.
const NAV_LOG = false;

/* ─── Camera control feel ────────────────────────────────────────────
 * One place to tune scroll/orbit/pan responsiveness AND the explore
 * bounds. All values are passed directly into OrbitControls props (and
 * MAX_TARGET_DRIFT is enforced manually in useFrame).
 *
 * Quick tuning recipes:
 *   slower wheel               → lower ZOOM_SPEED      (0.18 = glacial)
 *   faster wheel               → raise ZOOM_SPEED      (0.55 = lively)
 *   smoother motion            → lower DAMPING         (0.04 = floaty)
 *   snappier motion            → raise DAMPING         (0.10 = direct)
 *   roam further from TV       → raise MAX_TARGET_DRIFT (try 18)
 *   keep user near TV          → lower MAX_TARGET_DRIFT (try 6)
 *   pull camera closer in      → lower MIN_DISTANCE
 *   let camera retreat further → raise MAX_DISTANCE
 */
const CONTROL_FEEL = {
  // Wheel / dolly — ~72% slower than OrbitControls' default of 1.0.
  ZOOM_SPEED:       0.28,
  // Orbit / drag rotation.
  ROTATE_SPEED:     0.65,
  // Pan (right-click drag or two-finger trackpad).
  PAN_SPEED:        0.55,
  // Lower = more smoothing per frame on every motion (incl. zoom).
  DAMPING:          0.055,
  // Distance bounds (camera ↔ target).
  MIN_DISTANCE:     1.5,
  MAX_DISTANCE:     16.0,
  // Polar angle — now allows looking up at the dome and down at ocean.
  MIN_POLAR:        Math.PI * 0.05,
  MAX_POLAR:        Math.PI * 0.95,
  // Maximum drift of the OrbitControls target from rig.screenCenter.
  // Soft-clamped each frame to a sphere of this radius. Keeps the user
  // anchored to the TV-area without forbidding free exploration.
  MAX_TARGET_DRIFT: 10.0,
  // Maximum distance from rig.screenCenter the CAMERA itself can be.
  // Backstop for the case where target is at the drift edge and the
  // user dollies all the way out: prevents flying away.
  MAX_CAMERA_DRIFT: 22.0,
};

// Tactile button click — soft "tick + tock" approximation of a real
// plastic button press. Replaces the older square-wave zap tone.
// Two short layers play in parallel:
//   1. A low-passed noise burst (the high-frequency "click" surface).
//   2. A brief sine body (the low-frequency mechanism "thunk").
// Per-kind profile tweaks tune the timbre per button class:
//   channel — standard tick + mid body
//   enter   — slightly fuller body (used for project-open clicks)
//   power   — deeper body, slightly longer
// All gains pass through getMasterVolume() so the TV volume controls
// govern these sounds too.
let _audioCtx;
function playClick(kind = 'channel') {
  try {
    _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = _audioCtx;
    const now = ctx.currentTime;
    const mv = getMasterVolume();
    if (mv <= 0) return;

    const profile = {
      channel: { tickFreq: 2400, bodyFreq: 240, attack: 0.003, decay: 0.060, tick: 0.07, body: 0.045 },
      enter:   { tickFreq: 1800, bodyFreq: 180, attack: 0.004, decay: 0.080, tick: 0.08, body: 0.055 },
      power:   { tickFreq: 1400, bodyFreq: 140, attack: 0.005, decay: 0.100, tick: 0.09, body: 0.060 },
    }[kind] || { tickFreq: 2400, bodyFreq: 240, attack: 0.003, decay: 0.060, tick: 0.07, body: 0.045 };

    // ── Noise transient (the "tick") ──
    const noiseDur = profile.attack + profile.decay + 0.02;
    const samples = Math.floor(ctx.sampleRate * noiseDur);
    const buf = ctx.createBuffer(1, samples, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < samples; i++) {
      // Front-loaded noise so the wave already decays inside the buffer.
      const decay = Math.pow(1 - i / samples, 1.4);
      data[i] = (Math.random() * 2 - 1) * decay;
    }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = buf;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.value = profile.tickFreq;
    noiseFilter.Q.value = 0.9;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.00001, now);
    noiseGain.gain.exponentialRampToValueAtTime(Math.max(0.00001, profile.tick * mv), now + profile.attack);
    noiseGain.gain.exponentialRampToValueAtTime(0.00001, now + profile.attack + profile.decay);
    noiseSrc.connect(noiseFilter).connect(noiseGain).connect(ctx.destination);
    noiseSrc.start(now);
    noiseSrc.stop(now + noiseDur);

    // ── Sine body (the "tock") ──
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.value = profile.bodyFreq;
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.00001, now);
    bodyGain.gain.exponentialRampToValueAtTime(Math.max(0.00001, profile.body * mv), now + profile.attack + 0.001);
    bodyGain.gain.exponentialRampToValueAtTime(0.00001, now + profile.attack + profile.decay * 1.3);
    body.connect(bodyGain).connect(ctx.destination);
    body.start(now);
    body.stop(now + noiseDur);
  } catch (_) { /* noop */ }
}

// --- Lighting tunables ---
// City-pop / retro-airbrush palette. Warm key from front-right, cool blue
// fill from upper-left, magenta/pink rim from behind. All kept dim so the
// scene still reads as "floating in a void."
const LIGHTS = {
  ambient:    { color: '#2a3a66', intensity: 0.22 },
  hemi:       { sky: '#395aa0', ground: '#1a0820', intensity: 0.32 },
  warmKey:    { color: '#ff7aa8', intensity: 14, distance: 12, pos: [3.2, 0.6, 3.0] },
  coolFill:   { color: '#5aa8ff', intensity: 9,  distance: 12, pos: [-3.4, 1.2, 2.2] },
  magentaRim: { color: '#ff2a88', intensity: 8,  distance: 10, pos: [-1.4, 0.4, -3.0] },
  cyanRim:    { color: '#3df0ff', intensity: 6,  distance: 9,  pos: [2.6, -0.4, -2.4] },
  // Soft point in front of the screen so the TV self-illuminates onto its
  // surroundings. Pulled UP and to the SIDE so it no longer reflects across
  // the screen face, and intensity halved so the screen content isn't blown
  // out. Position is composed dynamically from the rig measurement.
  screenSpill:{ color: '#7fdcff', intensity: 2.6,  distance: 3.6 },
  // Subtle under-light beneath the VCR.
  underVcr:   { color: '#ffaab8', intensity: 3.0, distance: 2.6 },
};

/**
 * Scene
 * ------
 * Renders the void backdrop, the lights, the single <MediaStack/> rig,
 * and the camera intro + OrbitControls. The rig reports its measured
 * vertical extent up via onRigMeasured so the camera always frames the
 * full composition regardless of GLB proportions.
 */
export default function Scene({ introComplete, onIntroComplete, onIntroProgress, channel, setChannel }) {
  const tvFloatRef = useRef();
  const controlsRef = useRef();

  // Channel-change effects (live in scene so future things — body emissive
  // flicker, light pulse — can react to it).
  const [glitch, setGlitch] = useState(0); // 0..1, fades to zero
  const glitchTimer = useRef(0);

  // --- TV interaction state ---
  // power: hard on/off boolean (target). powerTransitionRef: smooth 0..1
  // value that eases between them; used to drive the CRT-shutdown
  // animation and the dome / light dimming.
  const [power, setPower] = useState(true);
  const powerTransitionRef = useRef(1);            // 1 = on, 0 = off
  const [powerTransition, setPowerTransition] = useState(1);

  // --- SomaFM controller (single audio element + station catalogue) ---
  // We pass `globalPowerOn: power` so the hook can gate playback by
  // the AND of (radioUserEnabled, globalPowerOn). The hook never
  // mutates user intent in response to a global-power change.
  const soma = useSomaFm({ initialVolume: 0.6, globalPowerOn: power });

  // The TV volume buttons drive a single SHARED master volume bus. Every
  // sound source in the site reads from this bus:
  //   • SomaFM stream         — via the hook's HTMLAudioElement.volume
  //   • UI click bleeps       — Scene.playClick (Web Audio gain)
  //   • Puck detent ticks     — VCRPuckDial.playPuckTick (Web Audio gain)
  //   • any future SFX        — should call getMasterVolume() at fire-time
  // The hook owns the canonical value; we mirror it into the audio bus
  // module so non-React callers (the click oscillators) can read it
  // synchronously without a re-render.
  useEffect(() => {
    setMasterVolume(soma.volume);
  }, [soma.volume]);

  // The OSD bar reads `volume` for display; same value as the bus.
  const volume = soma.volume;
  const [showVolume, setShowVolume] = useState(false);
  const volumeHideTimerRef = useRef(0);

  // TV Guide visibility
  const [guideOpen, setGuideOpen] = useState(false);

  // ---- VCR LED hover + transient action state ----
  // hoverHint:    { line1, line2 } | null  — overrides idle radio status
  // actionMessage: { line1, line2 } | null — overrides everything for ~1.5s
  const [hoverHint, setHoverHint] = useState(null);
  const [actionMessage, setActionMessage] = useState(null);
  const actionTimerRef = useRef(0);
  const showAction = useCallback((line1, line2, ttl = 1.6) => {
    setActionMessage({ line1, line2 });
    actionTimerRef.current = ttl;
  }, []);

  // The rig's vertical bounds, reported by MediaStack as soon as its GLBs
  // measure themselves. We start with a rough guess so the first frame
  // doesn't pop. `screenCenter` is the world-space center of the TV's
  // active picture (used as the camera intro target so the pullback
  // originates from the screen itself, not the hardware-stack midpoint).
  const [rig, setRig] = useState({
    bottomY: -1.10,
    topY:    1.40,
    centerY: 0.15,
    height:  2.5,
    screenCenter: [0, 0.20, 0.84],
  });

  useFrame((state, dt) => {
    // Subtle suspended-in-void float for the whole rig
    if (tvFloatRef.current) {
      const t = state.clock.elapsedTime;
      tvFloatRef.current.position.y = Math.sin(t * 0.45) * 0.04;
      tvFloatRef.current.rotation.z = Math.sin(t * 0.31) * 0.008;
      tvFloatRef.current.rotation.x = Math.sin(t * 0.27) * 0.006;
    }
    if (glitch > 0) {
      glitchTimer.current -= dt;
      if (glitchTimer.current <= 0) setGlitch(0);
    }
    // Smoothly ease the power transition toward its target (1 on, 0 off).
    // The shutdown effect feels mechanical because the curve is ease-in.
    const target = power ? 1 : 0;
    powerTransitionRef.current = THREE.MathUtils.lerp(
      powerTransitionRef.current,
      target,
      power ? 0.12 : 0.08
    );
    // Only re-render React if we crossed a perceptible threshold
    if (Math.abs(powerTransitionRef.current - powerTransition) > 0.005) {
      setPowerTransition(powerTransitionRef.current);
    }
    // Hide volume OSD after timer expires
    if (showVolume) {
      volumeHideTimerRef.current -= dt;
      if (volumeHideTimerRef.current <= 0) setShowVolume(false);
    }
    // Expire transient action message
    if (actionMessage) {
      actionTimerRef.current -= dt;
      if (actionTimerRef.current <= 0) setActionMessage(null);
    }

    // ── Soft exploration bounds ─────────────────────────────────────
    // After the intro completes, OrbitControls' target is no longer
    // pinned to the TV — the user can pan around freely. To prevent
    // them from drifting off into the void, we softly clamp BOTH the
    // target and the camera to spheres centred on rig.screenCenter.
    // The clamp runs AFTER OrbitControls has applied its damped update
    // each frame, so it's a no-op until the user actually reaches the
    // boundary.
    if (introComplete && controlsRef.current) {
      const home = state.scene.userData._homeVec || new THREE.Vector3();
      home.set(rig.screenCenter[0], rig.screenCenter[1], rig.screenCenter[2]);
      state.scene.userData._homeVec = home;

      const tgt = controlsRef.current.target;
      const offT = tgt.clone().sub(home);
      const dT = offT.length();
      if (dT > CONTROL_FEEL.MAX_TARGET_DRIFT) {
        offT.multiplyScalar(CONTROL_FEEL.MAX_TARGET_DRIFT / dT);
        tgt.copy(home).add(offT);
      }

      const cam = state.camera;
      const offC = cam.position.clone().sub(home);
      const dC = offC.length();
      if (dC > CONTROL_FEEL.MAX_CAMERA_DRIFT) {
        offC.multiplyScalar(CONTROL_FEEL.MAX_CAMERA_DRIFT / dC);
        cam.position.copy(home).add(offC);
      }
    }
  });

  const triggerGlitch = useCallback(() => {
    setGlitch(1);
    glitchTimer.current = 0.55;
  }, []);

  // Channel 0 is the "home" ABEL CHARROW screen (no project, no link).
  // Channels 1..projects.length map to projects[channel - 1]. Wrap is
  // therefore modulo NUM_CHANNELS = projects.length + 1, so channel up
  // from 7 wraps to 0, and channel down from 0 wraps to 7.
  const NUM_CHANNELS = projects.length + 1;

  const nextChannel = useCallback(() => {
    playClick('channel');
    triggerGlitch();
    setChannel((c) => (c + 1) % NUM_CHANNELS);
  }, [setChannel, triggerGlitch, NUM_CHANNELS]);

  const prevChannel = useCallback(() => {
    playClick('channel');
    triggerGlitch();
    setChannel((c) => (c - 1 + NUM_CHANNELS) % NUM_CHANNELS);
  }, [setChannel, triggerGlitch, NUM_CHANNELS]);

  // Puck dial spin: +1 = next channel, -1 = previous.
  const handleDialSpin = useCallback((dir) => {
    if (dir > 0) nextChannel(); else prevChannel();
  }, [nextChannel, prevChannel]);

  // openCurrent is now an internal helper. It is NOT wired to any
  // visible mesh in the scene any more — the legacy "enter knob" click
  // path that used to call it has been removed. We keep the function
  // available for future intentional invocations (e.g. a remote
  // shortcut) but each call goes through these guards:
  //   1. Channel must be > 0 (home screen never opens anything).
  //   2. The project must exist and have a non-null URL.
  //   3. A source string is logged so we can audit any callers.
  const openCurrent = useCallback((source = 'unknown') => {
    if (channel === 0) {
      if (NAV_LOG) console.log(`[nav] BLOCKED open (home) source=${source}`);
      return;
    }
    const project = projects[channel - 1];
    if (!project || !project.url) {
      if (NAV_LOG) console.log(`[nav] BLOCKED open (no url) source=${source} ch=${channel}`);
      return;
    }
    if (NAV_LOG) console.log(`[nav] project open source=${source} ch=${channel} url=${project.url}`);
    playClick('enter');
    triggerGlitch();
    window.open(project.url, '_blank', 'noopener,noreferrer');
  }, [channel, triggerGlitch]);

  // --- Power toggle (TV POWER button) ---
  // Master power controls TV screen + dome together. It NEVER mutates
  // the radio's user-intent state — the radio's on/off is owned by
  // the VCR red power button. Global power gates audio playback
  // through the hook's `shouldRadioPlay = radioUserEnabled && globalPowerOn`
  // derivation, which means:
  //   • TV off              → music pauses (regardless of intent)
  //   • TV back on with intent=false → music STAYS off (bug fix)
  //   • TV back on with intent=true  → music resumes automatically
  const togglePower = useCallback(() => {
    playClick('power');
    setPower((p) => {
      const next = !p;
      if (next) {
        triggerGlitch();
        setGuideOpen(false);
        setChannel(0);
        showAction('POWER ON', 'SYSTEM ACTIVE');
      } else {
        showAction('POWER OFF', 'STANDBY');
      }
      return next;
    });
  }, [setChannel, triggerGlitch, showAction]);

  // --- Volume controls (drives SomaFM master + OSD bar + LED hint) ---
  const bumpVolume = useCallback((dir) => {
    playClick('channel');
    const next = Math.max(0, Math.min(1, soma.volume + (dir > 0 ? 0.0625 : -0.0625)));
    soma.setVolume(next);
    setShowVolume(true);
    volumeHideTimerRef.current = 1.4;
    showAction(`VOLUME ${Math.round(next * 100)}%`, dir > 0 ? 'UP' : 'DOWN', 1.3);
  }, [soma, showAction]);

  // --- Menu (TV Guide) toggle ---
  const toggleGuide = useCallback(() => {
    playClick('channel');
    setGuideOpen((g) => {
      const next = !g;
      showAction(next ? 'TV GUIDE OPEN' : 'TV GUIDE CLOSED', next ? 'CHANNEL LISTINGS' : '');
      return next;
    });
    triggerGlitch();
  }, [triggerGlitch, showAction]);

  // --- Station controls ---
  const stepStation = useCallback((dir) => {
    playClick('channel');
    // Advance / retreat through the full station list, including the
    // synthetic 'off' station at index 0.
    const n = soma.stations.length;
    const nextIdx = ((soma.currentStationIndex + dir) % n + n) % n;
    soma.setStationIndex(nextIdx);
    // Sync user intent to the new station:
    //   • Landing on 'off' (index 0)  → radioUserEnabled = false (mute)
    //   • Landing on a real station   → radioUserEnabled = true  (play)
    // This implements the spec's "up/down turns radio on if it was off"
    // rule: any step away from the off position arrives on a real
    // station, which sets intent true.
    const nextStation = soma.stations[nextIdx];
    const turningOn = nextStation?.id !== 'off';
    soma.setRadioOn(turningOn);
    soma.ensurePlayback();
    const label = turningOn ? (nextStation?.name || 'STATION') : 'RADIO OFF';
    showAction('STATION CHANGED', label, 1.4);
  }, [soma, showAction]);

  // Describe a channel index for showAction / hover hints.
  //   0           → ABEL CHARROW home screen (no project)
  //   1..N        → projects[index - 1]
  const describeChannel = useCallback((idx) => {
    if (idx === 0) return { num: '00', name: 'ABEL CHARROW' };
    const p = projects[idx - 1];
    return { num: p?.channel || '??', name: p?.title || '' };
  }, []);

  // --- Centralised button handler for the 6 physical TV buttons ---
  const handleButtonPress = useCallback((name) => {
    if (!power && name !== 'power') return;        // dead controls when off
    switch (name) {
      case 'power':        togglePower(); break;
      case 'menu':         toggleGuide(); break;
      case 'channel-up': {
        // Channel buttons advance from the PREVIOUSLY-viewed channel,
        // not from 0 — opening the guide and stepping doesn't reset the
        // user's place. We close the guide as a side effect.
        if (guideOpen) setGuideOpen(false);
        nextChannel();
        const d = describeChannel((channel + 1) % NUM_CHANNELS);
        showAction(`CHANNEL ${d.num}`, d.name, 1.4);
        break;
      }
      case 'channel-down': {
        if (guideOpen) setGuideOpen(false);
        prevChannel();
        const d = describeChannel((channel - 1 + NUM_CHANNELS) % NUM_CHANNELS);
        showAction(`CHANNEL ${d.num}`, d.name, 1.4);
        break;
      }
      case 'volume-up':    bumpVolume(+1); break;
      case 'volume-down':  bumpVolume(-1); break;
      default: break;
    }
  }, [power, guideOpen, togglePower, toggleGuide, nextChannel, prevChannel,
      bumpVolume, setGuideOpen, channel, showAction, describeChannel, NUM_CHANNELS]);

  // --- Station / radio button handler (VCR front panel) ---
  // Three buttons:
  //   • radio-power  — toggles radioUserEnabled. If radio was off AND
  //                    we were sitting on the 'off' station, jump to
  //                    the default station so something actually plays
  //                    when we turn intent on.
  //   • station-up   — next station (turns radio on if was off)
  //   • station-down — previous station (lands on 'off' from default)
  const handleStationButtonPress = useCallback((name) => {
    if (name === 'radio-power') {
      playClick('power');
      const wasOn = soma.radioUserEnabled && soma.currentStation?.id !== 'off';
      if (wasOn) {
        // Turn off — just flip intent; keep current station selection
        // so toggling on later resumes on the same station.
        soma.setRadioOn(false);
        showAction('RADIO OFF', '', 1.3);
      } else {
        // Turn on — if we're on the 'off' station, jump to the default
        // so the user hears something. Otherwise leave the station as
        // the user last selected it.
        soma.ensurePlayback();
        if (soma.currentStation?.id === 'off') {
          const defaultIdx = soma.stations.findIndex((s) => s.id === 'u80s');
          if (defaultIdx >= 0) soma.setStationIndex(defaultIdx);
        }
        soma.setRadioOn(true);
        const sName = (soma.currentStation?.id === 'off')
          ? 'UNDERGROUND 80s'
          : (soma.currentStation?.name || 'SOMA FM');
        showAction('RADIO ON', sName, 1.3);
      }
      return;
    }
    if (!power) return;
    if (name === 'station-up') stepStation(+1);
    else if (name === 'station-down') stepStation(-1);
  }, [stepStation, soma, showAction, power]);

  // ---- Hover-hint resolvers ----
  // Looks up the channel that would be displayed at (current + offset),
  // accounting for the new model where channel 0 is the home screen.
  const channelAt = useCallback((offset) => {
    const i = ((channel + offset) % NUM_CHANNELS + NUM_CHANNELS) % NUM_CHANNELS;
    return describeChannel(i);
  }, [channel, NUM_CHANNELS, describeChannel]);

  const handleTVButtonHoverChange = useCallback((name, isHover) => {
    if (!isHover) { setHoverHint(null); return; }
    switch (name) {
      case 'menu':         setHoverHint({ line1: 'TV GUIDE',       line2: 'OPEN CHANNEL LIST' }); break;
      case 'channel-down': setHoverHint({ line1: 'PREV CHANNEL',   line2: channelAt(-1).name }); break;
      case 'channel-up':   setHoverHint({ line1: 'NEXT CHANNEL',   line2: channelAt(+1).name }); break;
      case 'volume-down':  setHoverHint({ line1: 'MASTER VOLUME',  line2: 'DECREASE' }); break;
      case 'volume-up':    setHoverHint({ line1: 'MASTER VOLUME',  line2: 'INCREASE' }); break;
      case 'power':        setHoverHint({ line1: 'POWER',          line2: 'TV + SKY + RADIO' }); break;
      default: break;
    }
  }, [channelAt]);

  const handleStationButtonHoverChange = useCallback((name, isHover) => {
    if (!isHover) { setHoverHint(null); return; }
    if (name === 'station-down')      setHoverHint({ line1: 'SOMAFM',       line2: 'PREV STATION' });
    else if (name === 'station-up')   setHoverHint({ line1: 'SOMAFM',       line2: 'NEXT STATION' });
    else if (name === 'radio-power')  {
      const isOn = soma.radioUserEnabled && soma.currentStation?.id !== 'off';
      setHoverHint({
        line1: 'RADIO POWER',
        line2: isOn ? 'CLICK TO TURN RADIO OFF' : 'CLICK TO TURN RADIO ON',
      });
    }
  }, [soma.radioUserEnabled, soma.currentStation]);

  const handleDialHoverChange = useCallback((isHover) => {
    if (!isHover) { setHoverHint(null); return; }
    setHoverHint({ line1: 'CHANNEL KNOB', line2: 'STEP CHANNEL' });
  }, []);

  // Screen click — ONLY fires from the dedicated project-copy hitbox
  // inside CRTTV. That hitbox is gated by `channel > 0 && !guideOpen`
  // in CRTTV, so:
  //   • home screen / Channel 0       → hitbox not rendered, no-op
  //   • boot static / pre-intro       → hitbox not rendered, no-op
  //   • guide open                    → hitbox not rendered, no-op
  //   • project channel with URL      → opens URL
  //   • project channel without URL   → no-op (placeholder)
  // The function still guards every condition independently — defence
  // in depth, because the bug we're fixing involved a click path that
  // bypassed the hitbox entirely.
  const handleScreenClick = useCallback(() => {
    if (!power) {
      if (NAV_LOG) console.log('[nav] BLOCKED open (power off) source=copy-hitbox');
      return;
    }
    if (channel === 0) {
      if (NAV_LOG) console.log('[nav] BLOCKED open (home) source=copy-hitbox');
      return;
    }
    const project = projects[channel - 1];
    if (!project?.url) {
      if (NAV_LOG) console.log(`[nav] BLOCKED open (no url) source=copy-hitbox ch=${channel}`);
      return;
    }
    if (NAV_LOG) console.log(`[nav] project open source=copy-hitbox ch=${channel} url=${project.url}`);
    playClick('enter');
    triggerGlitch();
    window.open(project.url, '_blank', 'noopener,noreferrer');
  }, [power, channel, triggerGlitch]);

  return (
    <>
      <CameraIntro
        introComplete={introComplete}
        onIntroComplete={onIntroComplete}
        onProgress={onIntroProgress}
        controlsRef={controlsRef}
        target={rig.screenCenter}
        rigHeight={rig.height}
      />

      <Backdrop power={powerTransitionRef.current} />
      <AmbientCloudField />
      {/* Ocean kept WELL below the rig (y=-32). Until the user actively
          pans down they shouldn't even notice it — we're nominally
          floating in air. The shader vignette + scene fog hide the
          plane's hard edges; only a small central patch is faintly
          visible when the camera tilts far down. */}
      <OceanFloor y={-32} power={powerTransitionRef.current} />

      {/* Lights dim with the power state — when off we keep a tiny floor
          (~12%) so the TV/VCR/tapes remain faintly visible in the void. */}
      <ambientLight color={LIGHTS.ambient.color} intensity={LIGHTS.ambient.intensity * (0.12 + 0.88 * powerTransitionRef.current)} />
      <hemisphereLight args={[LIGHTS.hemi.sky, LIGHTS.hemi.ground, LIGHTS.hemi.intensity * (0.12 + 0.88 * powerTransitionRef.current)]} />
      <pointLight position={LIGHTS.warmKey.pos}    intensity={LIGHTS.warmKey.intensity * (0.12 + 0.88 * powerTransitionRef.current)}    distance={LIGHTS.warmKey.distance}    decay={2} color={LIGHTS.warmKey.color} />
      <pointLight position={LIGHTS.coolFill.pos}   intensity={LIGHTS.coolFill.intensity * (0.12 + 0.88 * powerTransitionRef.current)}   distance={LIGHTS.coolFill.distance}   decay={2} color={LIGHTS.coolFill.color} />
      <pointLight position={LIGHTS.magentaRim.pos} intensity={LIGHTS.magentaRim.intensity * (0.12 + 0.88 * powerTransitionRef.current)} distance={LIGHTS.magentaRim.distance} decay={2} color={LIGHTS.magentaRim.color} />
      <pointLight position={LIGHTS.cyanRim.pos}    intensity={LIGHTS.cyanRim.intensity * (0.12 + 0.88 * powerTransitionRef.current)}    distance={LIGHTS.cyanRim.distance}    decay={2} color={LIGHTS.cyanRim.color} />
      {/* Screen spill — pushed UP and OFF-AXIS so it lights the surroundings
          without reflecting straight back into the screen face. Lower
          intensity than before to avoid hotspots on the bezel/screen. */}
      <pointLight
        position={[-1.6, rig.centerY + 1.3, 1.4]}
        intensity={LIGHTS.screenSpill.intensity}
        distance={LIGHTS.screenSpill.distance}
        decay={2}
        color={LIGHTS.screenSpill.color}
      />
      {/* Under-VCR warm wash (positioned below the rig) */}
      <pointLight
        position={[0, rig.bottomY - 0.25, 0.6]}
        intensity={LIGHTS.underVcr.intensity}
        distance={LIGHTS.underVcr.distance}
        decay={2}
        color={LIGHTS.underVcr.color}
      />

      {/* The whole rig: the only place TV / VCR / tapes are rendered. */}
      <group ref={tvFloatRef}>
        <MediaStack
          channel={channel}
          introComplete={introComplete}
          glitch={glitch}
          /* Legacy "knob" click callbacks intentionally left
             undefined. The first-generation knob hitboxes used to fire
             these and could open projects through the cabinet — see
             CRTTV's Knob component. Visuals + lights are preserved;
             pointer handlers are gone. */
          onChannelKnobClick={undefined}
          onEnterKnobClick={undefined}
          onButtonPress={handleButtonPress}
          onButtonHoverChange={handleTVButtonHoverChange}
          onScreenClick={handleScreenClick}
          onDialSpin={handleDialSpin}
          onDialHoverChange={handleDialHoverChange}
          onRigMeasured={setRig}
          power={power}
          powerTransition={powerTransition}
          volume={volume}
          showVolume={showVolume}
          guideOpen={guideOpen}
          // SomaFM + LED display.
          // `radioPower` is fed the derived `shouldRadioPlay` so the
          // LED + the radio-power button indicator both reflect the
          // true playback state, not just user intent. If currentStation
          // is 'off', everything downstream reads OFF.
          ledHoverHint={hoverHint}
          ledActionMessage={actionMessage}
          radioPower={soma.shouldRadioPlay}
          stationName={soma.currentStation?.name}
          onStationButtonPress={handleStationButtonPress}
          onStationButtonHoverChange={handleStationButtonHoverChange}
          debug={DEBUG_LAYOUT}
        />
      </group>

      {/* --- Camera controls ---
          Two-mode design, both implemented on the same OrbitControls
          instance:
            1) FOCUS mode (the default when the user lands near the TV):
               orbit + soft drift around rig.screenCenter, just like
               before.
            2) FREE-EXPLORE mode (when the user pans/drifts away):
               OrbitControls' target is no longer pinned to the TV. The
               user can move both target and camera laterally to look
               at the sky dome or the ocean.
          The transition between modes is implicit — we simply stopped
          re-binding `target` to rig.screenCenter every render. The
          CameraIntro sets the initial target once when the intro
          completes; after that, any pan moves the target naturally.
          We still soft-clamp the target inside a sphere around the
          TV (see CONTROL_FEEL.MAX_TARGET_DRIFT in the useFrame below)
          so the user can't drift off into the void permanently.

          Scroll/wheel feel: zoomSpeed cut to 0.28 (≈72% reduction from
          the default 1.0) and dampingFactor lowered to 0.055 so wheel
          input eases into camera motion instead of slamming. Pan and
          rotate are also slowed for a calmer overall feel. */}
      <OrbitControls
        ref={controlsRef}
        enabled={introComplete}
        enablePan={true}
        enableDamping
        dampingFactor={CONTROL_FEEL.DAMPING}
        zoomSpeed={CONTROL_FEEL.ZOOM_SPEED}
        rotateSpeed={CONTROL_FEEL.ROTATE_SPEED}
        panSpeed={CONTROL_FEEL.PAN_SPEED}
        screenSpacePanning={true}
        minDistance={CONTROL_FEEL.MIN_DISTANCE}
        maxDistance={CONTROL_FEEL.MAX_DISTANCE}
        minPolarAngle={CONTROL_FEEL.MIN_POLAR}
        maxPolarAngle={CONTROL_FEEL.MAX_POLAR}
        makeDefault
      />
    </>
  );
}
