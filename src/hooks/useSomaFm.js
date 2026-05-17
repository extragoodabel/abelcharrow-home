import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import stations, { DEFAULT_STATION_ID, RADIO_OFF_STATION_ID } from '../data/somaStations.js';
import { setMasterVolume } from '../audio/masterVolume.js';

/**
 * useSomaFm — shared SomaFM audio controller with clean state separation.
 *
 * Two independent boolean inputs determine playback:
 *
 *   radioUserEnabled  — the user's explicit intent to have music on
 *                       (toggled by the VCR red power button).
 *                       Never auto-flipped by global power changes.
 *   globalPowerOn     — TV / scene power state (passed in by Scene).
 *                       Acts as a gate, not as intent.
 *
 *   shouldRadioPlay = radioUserEnabled && globalPowerOn
 *
 * audio.play() is ONLY ever called when shouldRadioPlay is true. This
 * fixes the previous bug where cycling TV power could resurrect a radio
 * the user had explicitly silenced.
 *
 * Defaults:
 *   radioUserEnabled = false   ← page loads silently
 *   currentStation   = Underground 80s (visual only — no playback)
 *
 * Public API:
 *   stations, currentStationIndex, currentStation,
 *   radioPower (back-compat alias for radioUserEnabled),
 *   radioUserEnabled, shouldRadioPlay,
 *   volume, setVolume,
 *   setStationIndex, nextStation, prevStation,
 *   togglePower (back-compat alias for toggleRadio),
 *   toggleRadio, setRadioOn, ensurePlayback
 */

// ─── Fade durations ──────────────────────────────────────────────
// All times in milliseconds.
//   RADIO_FADE_IN_MS   : silence → master volume (radio power on, or
//                        post-station-switch fade-in).
//   RADIO_FADE_OUT_MS  : current volume → silence (radio power off, or
//                        first half of a station switch).
//   STATION_GAP_MS     : quiet beat between station fade-out and the
//                        new station's fade-in. Reads as old-radio
//                        tuning. Audio is muted during this gap.
//   VOLUME_STEP_MS     : how long master-volume slider changes take to
//                        retarget the audio element. Short — just
//                        enough to remove the "stepping" feel.
//   START_VOLUME       : floor so we don't start from exact 0, which
//                        can let the first buffer tick through audibly
//                        before the fade kicks in.
const RADIO_FADE_IN_MS  = 1800;
const RADIO_FADE_OUT_MS = 900;
const STATION_GAP_MS    = 200;
const VOLUME_STEP_MS    = 220;
const START_VOLUME      = 0.001;

const SILENT_EPS = 0.0015;

export function useSomaFm({ initialVolume = 0.6, globalPowerOn = true } = {}) {
  const defaultIndex = useMemo(() => {
    const idx = stations.findIndex((s) => s.id === DEFAULT_STATION_ID);
    return idx >= 0 ? idx : 0;
  }, []);

  // ── State ────────────────────────────────────────────────────────
  const [currentStationIndex, setCurrentStationIndex] = useState(defaultIndex);
  // User intent. Default OFF — music must never play without an
  // explicit user action.
  const [radioUserEnabled, setRadioUserEnabledState] = useState(false);
  const [volume, setVolumeState] = useState(initialVolume);

  const currentStation = stations[currentStationIndex];
  // 'off' is a synthetic station with no streamUrl; treat it as a hard
  // mute regardless of user intent.
  const currentStationIsOff = currentStation?.id === RADIO_OFF_STATION_ID;
  const shouldRadioPlay = radioUserEnabled && globalPowerOn && !currentStationIsOff;

  // ── Refs (mirror state for RAF + closure-free reads) ─────────────
  const audioRef = useRef(null);
  const userGestureRef = useRef(false);
  // Current audio.volume — what the user actually hears right now.
  const currentVolumeRef = useRef(0);
  // Active fade descriptor: a time-based linear ramp from startVol →
  // targetVol over durationMs starting at startMs. The RAF tick is
  // the only writer of audio.volume; it interpolates here.
  const fadeRef = useRef({
    startVol: 0,
    targetVol: 0,
    startMs: 0,
    durationMs: 0,
    active: false,
  });
  // Pending station-switch state:
  //   pendingSrcRef        — url to swap to once we hit silence
  //   pendingPlayRef       — call play() after src swap?
  //   pendingGapUntilRef   — performance.now() at which the gap ends
  //                          and the fade-in begins
  const pendingSrcRef = useRef(null);
  const pendingPlayRef = useRef(false);
  const pendingGapUntilRef = useRef(0);
  // State mirror refs (closure-free reads from inside the RAF tick).
  const shouldRadioPlayRef = useRef(shouldRadioPlay);
  const volumeRef = useRef(volume);
  const stationRef = useRef(currentStation);
  useEffect(() => { shouldRadioPlayRef.current = shouldRadioPlay; }, [shouldRadioPlay]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { stationRef.current = currentStation; }, [currentStation]);

  // Helper: schedule a new fade starting at the current audible volume.
  const startFade = useCallback((target, durationMs) => {
    fadeRef.current = {
      startVol: currentVolumeRef.current,
      targetVol: Math.max(0, Math.min(1, target)),
      startMs: performance.now(),
      durationMs: Math.max(1, durationMs),
      active: true,
    };
  }, []);

  // ── Audio element (silent at start) ──────────────────────────────
  useEffect(() => {
    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'none';
    audio.volume = 0;
    audioRef.current = audio;
    return () => {
      try { audio.pause(); audio.src = ''; } catch (_) {}
    };
  }, []);

  // ── RAF fade loop — single source of truth for audio.volume ──────
  // Interpolates the active fade descriptor, handles the post-fade-out
  // gap during station switches, and pauses the audio element once a
  // fade reaches silence with intent off.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const now = performance.now();
      const audio = audioRef.current;
      if (audio) {
        // 1) Are we inside the silent gap between station fade-out and
        //    fade-in? Hold at 0; when the gap ends, swap src + play +
        //    start the fade-in to the master volume.
        if (pendingGapUntilRef.current > 0) {
          if (now >= pendingGapUntilRef.current) {
            pendingGapUntilRef.current = 0;
            if (pendingSrcRef.current) {
              audio.src = pendingSrcRef.current;
              pendingSrcRef.current = null;
            }
            if (pendingPlayRef.current && userGestureRef.current && shouldRadioPlayRef.current) {
              const p = audio.play();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            }
            pendingPlayRef.current = false;
            if (shouldRadioPlayRef.current) {
              startFade(volumeRef.current, RADIO_FADE_IN_MS);
            }
          } else {
            audio.volume = 0;
            currentVolumeRef.current = 0;
          }
        }

        // 2) Apply any active fade.
        const f = fadeRef.current;
        if (f.active) {
          const t = Math.min(1, (now - f.startMs) / f.durationMs);
          // Quadratic ease-out — most of the perceived motion happens
          // up front, then settles smoothly at the target.
          const eased = 1 - Math.pow(1 - t, 2);
          const v = f.startVol + (f.targetVol - f.startVol) * eased;
          currentVolumeRef.current = v;
          audio.volume = Math.max(0, Math.min(1, v));

          if (t >= 1) {
            f.active = false;
            currentVolumeRef.current = f.targetVol;
            audio.volume = Math.max(0, Math.min(1, f.targetVol));

            // Reached silence — handle pending follow-ups.
            if (f.targetVol <= SILENT_EPS) {
              if (pendingSrcRef.current) {
                // Mid-station-switch: begin the silent gap. The src
                // swap + play + fade-in happens in step (1) above when
                // the gap timer elapses.
                pendingGapUntilRef.current = now + STATION_GAP_MS;
              } else if (!shouldRadioPlayRef.current && !audio.paused) {
                // Turning off — pause once silent.
                try { audio.pause(); } catch (_) {}
              }
            }
          }
        } else {
          // No active fade — keep audio.volume pinned to the most
          // recent value so React re-renders don't accidentally reset it.
          audio.volume = Math.max(0, Math.min(1, currentVolumeRef.current));
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [startFade]);

  // ── shouldRadioPlay change → fade in / fade out ─────────────────
  // Single source of play()/pause(). Does NOT depend on `volume` — the
  // volume slider has its own effect with a much shorter smoothing
  // window. Using volumeRef.current here is intentional.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (shouldRadioPlay) {
      if (currentStation?.streamUrl && audio.src !== currentStation.streamUrl) {
        audio.src = currentStation.streamUrl;
      }
      if (userGestureRef.current) {
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => setRadioUserEnabledState(false));
        }
      }
      // Seed the audible volume at a tiny floor so the first buffer
      // tick doesn't leak through audibly before the fade kicks in.
      if (currentVolumeRef.current <= SILENT_EPS) {
        currentVolumeRef.current = START_VOLUME;
        audio.volume = START_VOLUME;
      }
      // Cancel any leftover station-switch state — turning the radio
      // on cleanly takes priority over an in-flight switch.
      if (pendingSrcRef.current === null && pendingGapUntilRef.current === 0) {
        startFade(volumeRef.current, RADIO_FADE_IN_MS);
      }
    } else {
      // Cancel any pending switch — we're going off cleanly.
      pendingSrcRef.current = null;
      pendingPlayRef.current = false;
      pendingGapUntilRef.current = 0;
      startFade(0, RADIO_FADE_OUT_MS);
    }
    setMasterVolume(volumeRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldRadioPlay, currentStation, startFade]);

  // ── Station change while playing → crossfade through silence ─────
  // If radio is OFF we just silently update audio.src so a later
  // power-on starts on the user's selected station.
  useEffect(() => {
    if (!currentStation) return;
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.src === currentStation.streamUrl) return;
    if (!shouldRadioPlay) {
      audio.src = currentStation.streamUrl;
      return;
    }
    // Begin the crossfade: stash pending state, fade out. The RAF tick
    // sees the pendingSrcRef when volume hits 0 and starts the gap.
    pendingSrcRef.current = currentStation.streamUrl;
    pendingPlayRef.current = true;
    startFade(0, RADIO_FADE_OUT_MS);
  }, [currentStation, shouldRadioPlay, startFade]);

  // ── Volume slider → short smooth retarget ───────────────────────
  // Independent of shouldRadioPlay effect to avoid mixing the 1.8 s
  // fade-in duration with what should be a 220 ms slider smooth.
  useEffect(() => {
    const v = Math.max(0, Math.min(1, volume));
    setMasterVolume(v);
    if (shouldRadioPlayRef.current
        && pendingSrcRef.current === null
        && pendingGapUntilRef.current === 0) {
      startFade(v, VOLUME_STEP_MS);
    }
  }, [volume, startFade]);

  // ── First-gesture unlocker ──
  // Only marks the gesture flag. Does NOT auto-start audio. If the
  // user has not enabled the radio yet, the page stays silent.
  useEffect(() => {
    const onGesture = () => {
      if (userGestureRef.current) return;
      userGestureRef.current = true;
      // If radio was somehow enabled before any gesture (unlikely now
      // that default is false), this is the moment we can finally
      // unblock play. Still gated on shouldRadioPlay.
      const audio = audioRef.current;
      if (audio && shouldRadioPlayRef.current && stationRef.current?.streamUrl) {
        if (audio.src !== stationRef.current.streamUrl) {
          audio.src = stationRef.current.streamUrl;
        }
        const p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    };
    const opts = { once: true, capture: true };
    window.addEventListener('pointerdown', onGesture, opts);
    window.addEventListener('keydown',     onGesture, opts);
    window.addEventListener('touchstart',  onGesture, opts);
    return () => {
      window.removeEventListener('pointerdown', onGesture, opts);
      window.removeEventListener('keydown',     onGesture, opts);
      window.removeEventListener('touchstart',  onGesture, opts);
    };
  }, []);

  // ── Public API ───────────────────────────────────────────────────
  const setVolume = useCallback((v) => {
    setVolumeState(Math.max(0, Math.min(1, v)));
  }, []);

  const setStationIndex = useCallback((i) => {
    setCurrentStationIndex(((i % stations.length) + stations.length) % stations.length);
  }, []);

  const nextStation = useCallback(() => {
    setCurrentStationIndex((i) => (i + 1) % stations.length);
  }, []);

  const prevStation = useCallback(() => {
    setCurrentStationIndex((i) => (i - 1 + stations.length) % stations.length);
  }, []);

  // Toggle USER intent only. Touches nothing else (globalPowerOn is
  // owned by Scene). Marks the gesture so the play() in the effect
  // can succeed without waiting for another input.
  const toggleRadio = useCallback(() => {
    userGestureRef.current = true;
    setRadioUserEnabledState((v) => !v);
  }, []);

  const setRadioOn = useCallback((on) => {
    userGestureRef.current = true;
    setRadioUserEnabledState(!!on);
  }, []);

  // Kept for back-compat with older call sites. Now ONLY marks the
  // gesture flag — never directly calls play(). The shouldRadioPlay
  // effect handles playback automatically.
  const ensurePlayback = useCallback(() => {
    userGestureRef.current = true;
  }, []);

  return {
    stations,
    currentStationIndex,
    currentStation,
    // Back-compat alias — many call sites still read `radioPower`.
    radioPower: radioUserEnabled,
    radioUserEnabled,
    shouldRadioPlay,
    volume,
    setVolume,
    setStationIndex,
    nextStation,
    prevStation,
    // Back-compat alias for older callers.
    togglePower: toggleRadio,
    toggleRadio,
    setRadioOn,
    ensurePlayback,
  };
}
