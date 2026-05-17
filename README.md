# abelcharrow.com — TV prototype

A standalone 3D interactive portfolio prototype: a floating CRT television
in a dark void. The TV is the entire interface — you change "channels" to
flip through projects and "enter" to open one.

This is a **separate** project from any existing abelcharrow.com codebase
and is intended to be run/deployed independently for now.

## Run locally

```bash
cd /Users/abelcharrow/Desktop/Website
npm install
npm run dev
```

Then open the printed URL (typically http://localhost:5173).

To build a production bundle:

```bash
npm run build
npm run preview
```

> **Note on dependencies.** The Vite project was scaffolded in this folder
> but `npm install` was not run inside this sandbox (no registry access).
> Run `npm install` once on your machine and you're set.

## What's in the box

```
Website/
├── index.html
├── package.json
├── vite.config.js
├── public/
│   └── models/
│       ├── crt_tv.glb         ← used for the TV (primary)
│       ├── tv_retro_v3.glb    ← alternate, not currently wired
│       ├── vhs.glb            ← used for VHS tapes on top of the player
│       └── vhs_player.glb     ← used as the player on the right of the TV
└── src/
    ├── main.jsx               React entry point
    ├── App.jsx                Canvas + postprocessing + HTML overlay
    ├── Scene.jsx              3D root, controls, lights, channel logic
    ├── CameraIntro.jsx        Pulls camera out of the screen on first load
    ├── CRTTV.jsx              TV body (GLB + placeholder fallback) + knobs
    ├── TVScreen.jsx           CanvasTexture screen: SMPTE bars, static, scanlines
    ├── VHSStack.jsx           VHS player + tape stack (GLB + placeholders)
    ├── ProjectData.js         The list of projects shown as channels
    └── styles.css             Global styles + broadcast-style overlay
```

## How it behaves

1. **Intro.** Camera starts inside the screen looking into the signal —
   the viewport is filled with analog static, scanlines, and tracking lines
   for ~3.8 s. The camera then pulls back, settling in front of the TV.
2. **Idle.** Once the intro completes, OrbitControls are enabled (drag to
   orbit; scroll to zoom within a clamped range so you don't get lost in
   the void). The TV gently floats.
3. **SMPTE / channel state.** The screen now shows a SMPTE color-bars
   pattern with right-justified `ABEL` stacked over `CHARROW` typography
   and project information overlaid for the current channel.
4. **Red knob (channel).** Pulses to invite interaction. Click to cycle
   to the next project — plays a click, fires a brief static burst, runs a
   horizontal tracking glitch, then settles on the next preview.
5. **Green knob (enter).** Click to open the currently selected project's
   URL in a new tab.

## What's placeholder vs. ready

| Area | Status |
| --- | --- |
| Vite + React + R3F project shell | ready |
| Camera intro + controls gating | ready |
| CRT body geometry | **placeholder** rounded-box; GLB at `public/models/crt_tv.glb` loads automatically if present (it is in this build) |
| VHS player + tapes | **placeholder** boxes; GLBs in `public/models/` load automatically |
| TV screen (SMPTE, static, scanlines, curvature, glitch) | ready (canvas-based, no shader required) |
| Channel knob / enter knob interaction | ready |
| Bloom + vignette postprocessing | ready |
| Click sound | placeholder Web Audio blip (replace later with a sampled VHS click) |
| Project preview content | text-only previews; ready to swap for thumbnails/video |

## Swapping GLBs / fine-tuning

The GLB files in `public/models/` are auto-fitted on load — the bounding
box is computed and the model is scaled so its longest side is ~1.9 units,
then re-centered on the origin. This keeps everything roughly the size of
the placeholder geometry so the screen plane and knobs line up.

Tuning constants live at the top of each file:

- `src/CRTTV.jsx`: `SCREEN_POS`, `SCREEN_SIZE`, `SCREEN_CURVE`,
  `CHANNEL_KNOB_POS`, `ENTER_KNOB_POS`, `KNOB_RADIUS`. Adjust if the GLB's
  bezel/screen geometry sits differently than the placeholder.
- `src/Scene.jsx`: `<VHSStack position=[1.55, -0.42, 0.05] />` — slide
  this if the player should sit higher/lower or further from the TV.
- `src/CameraIntro.jsx`: `START`, `END`, `DURATION` for the intro pullback.
- `src/ProjectData.js`: add or reorder projects here — the rest of the app
  reads from this single source.

## Known limitations / next steps

- The GLB models load with a generic auto-fit; the screen plane (a curved
  plane drawn by us) sits on top of the model's screen geometry rather than
  being baked into the model. If the model's screen is positioned very
  differently, edit `SCREEN_POS` in `CRTTV.jsx`.
- Knob positions assume the screen faces +Z and the bezel ends ~z=0.45.
  Re-tune if you swap to `tv_retro_v3.glb`.
- Mobile works (touch-rotate) but is intentionally minimal. No haptic
  cues, no orientation handling.
- The "click" sound is a synthesised square-wave blip — replace with a
  real sampled click (drop into `public/sounds/` and add an `<Audio>` from
  `@react-three/drei` or a plain `Audio` element).
- No analytics, no backend, no domain wiring. Deploy as a static site
  (Vercel/Netlify) when you're ready.

## Don'ts

- Don't connect a domain yet.
- Don't point abelcharrow.com at this yet — it's a prototype.
- Don't add backend code; the project is intentionally pure static.
