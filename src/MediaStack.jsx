import { useCallback, useEffect, useMemo, useState } from 'react';
import CRTTV, { TV_SCREEN_OFFSET_Z } from './CRTTV.jsx';
import { VCR, TapeStack, PLAYER_TARGET, TAPE_TARGET } from './VHSStack.jsx';

/**
 * MediaStack
 * ----------
 * The single parent that owns the entire physical composition: VCR on the
 * floor, TV sitting on the VCR, VHS tapes sitting on the TV. All three
 * are bottom-anchored and forward-facing (their per-model rotation
 * corrections live in their own components).
 *
 * Each child reports its actual fitted height via onHeight; MediaStack
 * stacks them by summing those heights + STACK_GAP between contacts. This
 * means no manual y-tuning is required regardless of the GLB proportions
 * — if a model is taller than expected, the items above slide up.
 *
 * Exposed constants:
 *   - SHELF_Y                world Y for the bottom face of the VCR
 *   - STACK_GAP              tiny visual contact gap between stacked items
 *   - DEBUG_LAYOUT (prop)    when true, renders wireframe bbox helpers
 */

export const SHELF_Y  = -1.10;        // bottom of the VCR (= floor of the stack)
export const STACK_GAP = 0.015;       // tiny gap between VCR ↔ TV

// --- VHS stack placement (to the RIGHT of the TV, on the same floor as the VCR) ---
// VHS_STACK_POSITION_X must clear the TV's right edge AND the VCR's right
// edge. With TV_TARGET_SIZE ≈ 1.9 (half ≈ 0.95) and PLAYER_TARGET = 2.4
// (half = 1.2), the VCR is the wider object. After VHS_STACK_SCALE = 2.4
// the tape stack's longest side is ≈ 2.88 (half ≈ 1.44). Adding
// VHS_STACK_GAP_FROM_TV ≈ 0.15 we get
//   VCR_HALF_W + GAP + VHS_HALF_W = 1.2 + 0.15 + 1.44 = 2.79
// → 2.8 is a comfortable centre-X with no intersection.
export const VHS_STACK_GAP_FROM_TV       = 0.15;
// Tucked back behind the TV/VCR column so the tapes read as set dressing,
// not a co-star. Pulled in slightly so they don't drift too far right.
// Tapes nudged further right so they separate visually from the TV body,
// and pulled DOWN slightly because the previous BOTTOM_ALIGN_OFFSET was
// floating the stack a touch above the VCR's painted base plane.
export const VHS_STACK_POSITION_X        = 1.85;
export const VHS_STACK_POSITION_Z        = -1.10;
export const VHS_STACK_BOTTOM_ALIGN_OFFSET = 0.28;   // raised so tapes rest on VCR plane
// Convenience aliases (used in reporting)
export const VHS_STACK_BEHIND_OFFSET     = VHS_STACK_POSITION_Z;
export const VHS_STACK_RIGHT_OFFSET      = VHS_STACK_POSITION_X;

// Reasonable initial heights — overwritten by real measurements once GLBs
// load. Used so the first frame doesn't pop.
const VCR_HEIGHT_GUESS   = PLAYER_TARGET * 0.19;   // ≈ 0.46
const TV_HEIGHT_GUESS    = 1.45;
const TAPES_HEIGHT_GUESS = 3 * (TAPE_TARGET * 0.12) + 2 * 0.08; // ≈ 0.50

function DebugBox({ size, position, color = '#39ff8a' }) {
  // Wireframe bbox helper. `size` and `position` are world-axis-aligned
  // about the local origin (which is the bottom face of the item, so we
  // raise the box by size.y / 2 to draw it correctly).
  return (
    <group position={[position[0], position[1] + size[1] / 2, position[2]]}>
      <mesh>
        <boxGeometry args={[size[0], size[1], size[2]]} />
        <meshBasicMaterial color={color} wireframe transparent opacity={0.55} />
      </mesh>
    </group>
  );
}

export default function MediaStack({
  channel,
  introComplete,
  glitch,
  onChannelKnobClick,
  onEnterKnobClick,
  onButtonPress,
  onButtonHoverChange,
  onScreenClick,
  onDialSpin,
  onDialHoverChange,
  onRigMeasured,
  power = true,
  powerTransition = 1,
  volume = 0.6,
  showVolume = false,
  guideOpen = false,
  // SomaFM + LED
  ledHoverHint,
  ledActionMessage,
  radioPower,
  stationName,
  onStationButtonPress,
  onStationButtonHoverChange,
  debug = false,
}) {
  const [vcrH, setVcrH]     = useState(VCR_HEIGHT_GUESS);
  const [tvH, setTvH]       = useState(TV_HEIGHT_GUESS);
  const [tapesH, setTapesH] = useState(TAPES_HEIGHT_GUESS);

  // Tolerance-guarded setters so we don't thrash on tiny float deltas.
  const reportVcr   = useCallback((h) => setVcrH((v)   => Math.abs(h - v)   > 0.005 ? h : v), []);
  const reportTv    = useCallback((h) => setTvH((v)    => Math.abs(h - v)   > 0.005 ? h : v), []);
  const reportTapes = useCallback((h) => setTapesH((v) => Math.abs(h - v)   > 0.005 ? h : v), []);

  // Stacked positions. The VCR + TV are a vertical stack on the X=0 axis;
  // the tape pile lives independently at its own X offset, resting on the
  // same shelf as the VCR.
  const layout = useMemo(() => {
    const vcrY    = SHELF_Y;
    const tvY     = vcrY + vcrH + STACK_GAP;
    const tvTopY  = tvY  + tvH;
    const tapesY  = SHELF_Y + VHS_STACK_BOTTOM_ALIGN_OFFSET; // tapes share VCR floor
    const tapesTopY = tapesY + tapesH;
    // Rig vertical extent uses whichever stack is taller so the camera frames everything.
    const topY    = Math.max(tvTopY, tapesTopY);
    const centerY = (SHELF_Y + topY) / 2;
    return { vcrY, tvY, tvTopY, tapesY, tapesTopY, topY, centerY };
  }, [vcrH, tvH, tapesH]);

  // The TV body's center sits at (layout.tvY + tvH/2). The screen plane
  // is offset by SCREEN_POS = [0, 0.04, TV_SCREEN_OFFSET_Z] inside CRTTV.
  // Compute the world-space screen center so the camera can target it
  // directly (so the pullback originates from the screen, not from the
  // hardware-stack midpoint).
  const screenCenterY = layout.tvY + tvH / 2 + 0.04;
  const screenCenterZ = TV_SCREEN_OFFSET_Z;

  // Inform parent (Scene) about the rig's vertical extent + screen center.
  useEffect(() => {
    onRigMeasured?.({
      bottomY: SHELF_Y,
      topY:    layout.topY,
      centerY: layout.centerY,
      height:  layout.topY - SHELF_Y,
      screenCenter: [0, screenCenterY, screenCenterZ],
    });
  }, [layout, onRigMeasured, screenCenterY, screenCenterZ]);

  return (
    <group>
      <VCR
        position={[0, layout.vcrY, 0]}
        onHeight={reportVcr}
        onDialSpin={onDialSpin}
        onDialHoverChange={onDialHoverChange}
        ledHoverHint={ledHoverHint}
        ledActionMessage={ledActionMessage}
        radioPower={radioPower}
        stationName={stationName}
        volume={volume}
        power={power}
        powerTransition={powerTransition}
        onStationButtonPress={onStationButtonPress}
        onStationButtonHoverChange={onStationButtonHoverChange}
      />
      <CRTTV
        position={[0, layout.tvY, 0]}
        channel={channel}
        introComplete={introComplete}
        glitch={glitch}
        onChannelKnobClick={onChannelKnobClick}
        onEnterKnobClick={onEnterKnobClick}
        onButtonPress={onButtonPress}
        onButtonHoverChange={onButtonHoverChange}
        onScreenClick={onScreenClick}
        onHeight={reportTv}
        power={power}
        powerTransition={powerTransition}
        volume={volume}
        showVolume={showVolume}
        guideOpen={guideOpen}
      />
      <TapeStack
        position={[VHS_STACK_POSITION_X, layout.tapesY, VHS_STACK_POSITION_Z]}
        onHeight={reportTapes}
      />

      {debug && (
        <>
          <DebugBox size={[PLAYER_TARGET, vcrH, PLAYER_TARGET * 0.55]} position={[0, layout.vcrY, 0]} color="#39ff8a" />
          <DebugBox size={[1.9,           tvH,  1.0]}                position={[0, layout.tvY,  0]} color="#3df0ff" />
          <DebugBox
            size={[TAPE_TARGET * 2.4, tapesH, TAPE_TARGET * 0.55 * 2.4]}
            position={[VHS_STACK_POSITION_X, layout.tapesY, VHS_STACK_POSITION_Z]}
            color="#ff7aa8"
          />
        </>
      )}
    </group>
  );
}
