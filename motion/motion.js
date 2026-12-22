// Motion: body-landmark frames in, button presses on the universal controller out.
// Knows nothing about cameras or games. Contract: docs/CONTRACTS.md section 3.
//
//   step to your left  -> LEFT held        back to the middle -> released
//   step to your right -> RIGHT held       both hands above the head -> START
//   jump               -> UP (the press edge is the jump; it comes up again on the way down)
//   squat              -> DOWN held        each knee lift while running in place -> a short pulse of A
//   punch              -> X (the player's left hand) or B (right), a pulse per punch
//   guard              -> Y held while both fists are up in front of the face
//   hands together     -> HOME held while both hands are together in front of the chest or belly
//
// It depends only on `tracker.on('frame', fn)`, so anything that emits LandmarkFrames can drive it
// (the real tracker, motion/dev/fake-tracker.js, a recording). All timing comes from `frame.t`; there
// is no wall-clock call in this file, so the same frames always give the same buttons.
//
// The rule is a list of small DETECTORS. Each one looks at the observation for a frame and says which of
// its buttons it wants down; the core does the rest (lost and found, calibration, press and release in a
// safe order). A new movement is one more detector, not a rewrite: see the end of the detector section.
// createMotion({ detectors: ['sideStep', 'jump', 'squat', 'handsUp'] }) runs just those; with no list it
// runs DEFAULT_DETECTORS (side step, hands up, jump). `person` picks which tracked body to read when the
// tracker follows two (frame.people), so two players are two motions on one tracker, each with its own
// controller and its own calibration.

import { BUTTONS } from '../controller/controller.js';
import { LM } from '../tracking/landmarks.js';

export const DEFAULTS = Object.freeze({
  source: 'camera',      // read once, when createMotion is called
  stepThreshold: 0.60,   // press when |offset| exceeds this, in calibrated shoulder widths
  hysteresis: 0.25,      // release when |offset| < stepThreshold - hysteresis (0.35)
  smoothingMs: 40,       // EMA time constant on centre x: alpha = 1 - exp(-dt / smoothingMs); 0 = off
                         // (CONTRACTS said 60; 40 measured 9 ms quicker to press, 28 ms quicker to release)
  confirmMs: 25,         // threshold must stay exceeded this long before the press. Frames are 33 ms apart,
                         // so 25 means "two frames in a row"; the contract's 40 meant three and cost 33 ms more
  minHoldMs: 120,        // a pressed button stays down at least this long
  shoulderBlend: 0.3,    // cx = (1-b) * hipCentreX + b * shoulderCentreX, so a lean also counts
  minConfidence: 0.5,    // frames below this count as no person
  lostAfterMs: 500,      // no usable frame for this long -> 'lost' and releaseAll(source)
  calibrationMs: 800,    // player must stand still this long...
  stillTolerance: 0.08,  // ...with cx travelling no more than this, in shoulder widths
  recenterTauMs: 4000,   // neutral follows cx with this time constant while |offset| < recenterZone; 0 = off
                         // (the resting height neutralY follows the hips by the same constant: see step 6b)
  recenterZone: 0.25,
  axisRange: 1.5,        // axis x = clamp(offset / axisRange, -1, 1)
  startGesture: true, startHoldMs: 500,   // both arms up for this long = START (see handsUpDetector)
  teleportSpeed: 30,     // (added) a centre moving faster than this many shoulder widths per second is not
                         // the same body: such frames count as no person; 0 = off
  // Jump = UP (CONTRACTS section 7, ruling 13). rise = how far the hips are above their resting height, in
  // calibrated shoulder widths (one width is about 35 cm on an adult, 25 cm on a child).
  jumpGesture: true,
  jumpThreshold: 0.30,   // press when rise exceeds this. Tiptoes reach about 0.2, a small hop 0.4
  jumpHysteresis: 0.10,  // release when rise < jumpThreshold - jumpHysteresis (0.20)
  jumpMinSpeed: 1.0,     // ...while the body is moving up faster than this (widths per second): a jump
                         // crosses at 2 to 6, walking toward the camera stays under 0.6
  jumpConfirmMs: 40,     // ...for at least this long (three frames at 30 fps). The push-off before a jump
                         // already lasts longer, so this costs a real jump nothing; a pose glitch fails it
  jumpMinHoldMs: 100,    // UP stays down at least this long
  jumpRefractoryMs: 250, // after UP comes up, no new press for this long (the landing bounce)

  // Squat = DOWN, held (ruling 15). The same `rise`, negative: hips below their resting height.
  squatGesture: true,
  squatThreshold: 0.45,  // press when the hips are this far below rest. A squat is 0.6 to 1.5, the dip before
                         // a jump 0.2 to 0.4
  squatHysteresis: 0.15, // release when the hips are back above -(squatThreshold - squatHysteresis) (-0.30)
  squatShoulderShare: 0.7, // ...and the shoulders have dropped at least this share of what the hips dropped (in a
                         // squat they drop as much or more; walking toward a camera above the head, much less)
  squatConfirmMs: 100,   // ...for this long (four frames), and not while the body is already coming up again
  squatMinHoldMs: 150,   // DOWN stays down at least this long
  squatMaxHoldMs: 5000,  // DOWN lets go by itself after this long and the new height becomes rest (somebody
                         // who walked away from a low camera is not squatting); 0 = never

  // Run = A, one short pulse per knee lift (ruling 15). Signal: how much higher one knee is than the other.
  runGesture: true,
  runThreshold: 0.30,    // a knee this many shoulder widths above the other is a step (a lift is 0.5 to 1.2)
  runHysteresis: 0.12,   // the same knee can step again once the difference is back under 0.18
  runSmoothingMs: 30,    // EMA on the knee difference
  runPulseMs: 80,        // how long A stays down per step (three frames at 30 fps)
  runAnkleShare: 0.5,    // heels kicked up behind count too: ankle difference times this, if it is the larger
  runMaxSideSpeed: 3,    // no step while the body moves sideways faster than this (widths per second): a side
                         // step lifts a foot too; 0 = off
  runJumpExtra: 0.15,    // while running, UP needs the hips this much higher than jumpThreshold (the bob)
  // The second way to see a step (ruling 18): every footfall of a jog bounces the whole upper body. A phone
  // under a TV often cannot see the legs at all, and a light jog lifts the knees far less than runThreshold.
  runBob: true,
  runBobThreshold: 0.08, // the upper body coming up this many shoulder widths from its last low point is a step
                         // (recorded: standing people stay under 0.06, a light jog bounces 0.10 to 0.18)
  runBobMaxMs: 350,      // ...when it took no longer than this (slow swaying and straightening up are not steps)
  runBobMinMs: 60,       // ...and no less than this: a bounce climbs over several frames, a tracking glitch jumps in one
  runBobPairMs: 800,     // ...and another bounce or knee lift came no longer ago than this: one bounce alone (a
                         // jump, a punch, a fidget) is not running. The first footfall of a run is given up for it
  runMergeMs: 250,       // a knee lift and the bounce of the same footfall are one step, not two
  runJumpQuietMs: 300,   // the give at the knees on landing from a jump is not a footfall

  // Punch = X (the player's left hand) and B (right), a pulse per punch (ruling 15). A punch is one fast
  // stroke of the wrist, measured from its own shoulder, that does not fold the arm, does not go down, and
  // ends between chest and head height. See punchDetector.
  punchGesture: true,
  punchSpeed: 4,         // the stroke's fastest frame must reach this (shoulder widths per second)
  punchTravel: 0.45,     // ...and the wrist must end at least this far from where the stroke began
  punchDepthTravel: 0.70,// ...or this far when the stroke is all depth (in between by its share of depth): depth
                         // is the axis one camera guesses, and its jitter is the main source of false punches
  punchStartSpeed: 2.5,  // a stroke is the stretch of frames faster than this, all in one direction
  punchMaxMs: 350,       // a stroke longer than this is an arm being raised, not a punch
  punchLow: 0.30,        // the wrist may end at most this far below its shoulder (chest height)...
  punchHigh: 0.60,       // ...and at most this far above the nose (higher is hands-up territory)
  punchRefractoryMs: 200,// per hand: no second press this soon (the way back, a bounce)
  punchPulseMs: 80,      // how long X or B stays down per punch
  punchDepth: true,      // use the tracker's 3D worldLandmarks when the frame has them (a jab straight at
                         // the camera barely moves in the picture); false = the flat picture only

  // Hands together = HOME, the console's own button (ruling 17): both wrists close to each other in front
  // of the chest or belly. Not above the shoulder line (that is a guard) and not hanging at the hips.
  homeGesture: true,
  togetherGap: 0.40,     // the wrists are at most this far apart (shoulder widths)...
  togetherRelease: 0.60, // ...and HOME comes up when they are further apart than this
  togetherHigh: 0.10,    // a wrist may be this far above the shoulder line
  togetherLow: 1.00,     // ...and this far below it (hands clasped at the hips hang at about 1.5)
  togetherConfirmMs: 250,
  togetherMinHoldMs: 100,

  // Guard = Y, held while both wrists are up in front of the face or upper chest (ruling 15).
  guardGesture: true,
  guardConfirmMs: 150,   // both fists in place this long before Y goes down
  guardLow: 0.45,        // a wrist may be this far below its shoulder (upper chest)...
  guardHigh: 0.30,       // ...and this far above the nose (a high guard; higher is hands-up)
  guardWide: 0.40,       // ...and this far outside the shoulder line (shoulder widths)
  guardGraceMs: 400,     // one fist may leave (a punch) for this long without Y coming up
  guardMinHoldMs: 150,
});

/** The detectors that run when createMotion is given no `detectors` list: what Diken Delivery was built on. */
export const DEFAULT_DETECTORS = Object.freeze(['sideStep', 'handsUp', 'jump']);

const MIN_SCALE = 0.02;          // shoulders closer than this (fraction of frame width) cannot calibrate
const NOMINAL_FRAME_MS = 33;     // floor for the teleport check, so two close frames are not over-strict
const WRIST_VISIBILITY = 0.5;    // also used for elbows
const ELBOW_ABOVE = 0.3;         // "elbow clearly above its shoulder": by this share of the torso (shoulder to hip)
const START_GAP_MS = 150;        // raised hands may flicker out of sight this long without restarting the hold
const SPEED_WINDOW_MS = 100;     // riseSpeed is measured across about this much time
const RIGID_SHARE = 0.5;         // in a jump the shoulders must have risen at least this share of jumpThreshold
const JUMP_MAX_HOLD_MS = 1000;   // nobody stays in the air this long: UP comes up, the new height becomes rest
const REST_RANGE = 0.15;         // vertically "still": the hips stay within this many shoulder widths...
const SETTLE_MS = 1000;          // ...for this long. Then neutralY follows even from outside the near-rest zone
const SQUAT_MAX_RISE_SPEED = 0.8;// a body coming up faster than this is past the bottom of a dip, not squatting
const SQUAT_WIDTH_MIN = 0.80;    // a squat leaves the shoulders as wide as they were. Narrower than this share of
const SQUAT_WIDTH_MAX = 1.25;    // their resting width, or wider than this: the body walked away or came closer,
                                 // which moves hips and shoulders in the picture just as a squat does. (The upper
                                 // limit is loose because a squat leans the shoulders toward the camera.)
const RUN_RECENT_MS = 600;       // "running" = a step no longer ago than this
const RUN_BOB_GAP_MS = 400;      // the bounce history starts again after a hole in the frames this long
const RUN_SIDE_QUIET_MS = 200;   // after a sideways dash the trailing foot may still lift: no step this long
const HISTORY_GAP_MS = 150;      // arm and knee histories start again after a hole in the frames this long
const GUARD_ELBOW_BELOW = 0.35;  // guard: the wrist is at least this far above its elbow (forearm pointing up)
const GUARD_ELBOW_HIGH = 0.15;   // guard: the elbow is no more than this far above its shoulder
const GUARD_SLACK = 0.15;        // once Y is down the guard zone is this much bigger all round (hysteresis)
const MIN_WORLD_WIDTH = 0.15;    // metres: a 3D shoulder width under this is not believed
const FOLD_SHARE = 0.3;          // a stroke that brings the wrist nearer its shoulder by this share of its length
                                 // is the arm folding (the way back, or going into guard), not a punch
const DOWN_SHARE = 0.5;          // a stroke whose downward part is over this share of its length is not a punch
const UP_SHARE = 0.7;            // "mostly upward": the upward part is at least this share of the stroke...
const CO_RISE = 0.5;             // ...and at least this long. Both arms doing that together is a raise
const CO_RISE_MS = 150;
const KEEP_SHARE = 0.6;          // a frame after a stroke turned back, and a frame before it began, the wrist must
                                 // be this share of the stroke's length away from where it began / ended

/** A button that goes down for a moment per event. `fire` while it is still down lets go for one frame
 *  first, so every event is its own buttondown edge. */
function createPulse() {
  let downAt = -1;               // -1 = up
  let queued = false;
  return {
    get down() { return downAt >= 0; },
    reset() { downAt = -1; queued = false; },
    update(t, fire, pulseMs) {
      if (downAt >= 0) {
        if (fire) { downAt = -1; queued = true; }
        else if (t - downAt >= pulseMs) downAt = -1;
      } else if (fire || queued) { downAt = t; queued = false; }
      return downAt >= 0;
    },
  };
}

/**
 * A latch turns a noisy yes/no into a clean button. It goes down once `on` has been true for
 * `confirmMs` without a break, and comes up when `off` is true and it has been down `minHoldMs`.
 * `on` and `off` are separate conditions, which is where hysteresis comes from.
 */
export function createLatch() {
  let down = false;
  let since = -1;                // when `on` first became true in the current run; -1 = not running
  let downAt = 0;
  return {
    get down() { return down; },
    reset() { down = false; since = -1; },
    update(t, on, off, confirmMs, minHoldMs) {
      if (down) {
        if (off && t - downAt >= minHoldMs) down = false;
      } else if (!on) {
        since = -1;
      } else {
        if (since < 0) since = t;
        if (t - since >= confirmMs) { down = true; downAt = t; since = -1; }
      }
      return down;
    },
  };
}

// ---- detectors ---------------------------------------------------------------------------------------
// A detector factory returns { name, buttons, needsCalibration, reset(), update(obs, settings, want) }.
// update() reads the observation and writes true or false into want[button] for each of its buttons.
// Observation: { t, lm (the 33 landmarks), offset (sideways, calibrated shoulder widths), calibrated,
//   rise, shoulderRise (hips and shoulders above their resting height, shoulder widths), riseSpeed (widths
//   per second, up is positive), airborne (the jump detector sets it: a jump is under way, so neutralY must
//   not re-centre this frame), inJump (airborne as it was one frame ago), handsUp (set by the hands detector:
//   both arms count as raised in this frame), scale (the calibrated shoulder width, frame units), shape (frame
//   height over width: (dy * shape / scale) is a height in shoulder widths), world (3D landmarks or null),
//   sideSpeed (sideways, widths per second), widthRatio (shoulder width now over its resting width: under 1
//   = farther away or turned), and what the detectors tell each other, false unless that
//   detector runs: running (a step in the last 0.6 s), jumping (UP is down), wasJumping (a frame ago),
//   crouched (DOWN is down: neutralY must not re-centre), guardPose (both fists up in front of the face) }.

/** Step sideways: LEFT while the body centre is left of the neutral line, RIGHT while it is right of it. */
export function sideStepDetector() {
  const left = createLatch();
  const right = createLatch();
  return {
    name: 'sideStep',
    buttons: [BUTTONS.LEFT, BUTTONS.RIGHT],
    needsCalibration: true,
    reset() { left.reset(); right.reset(); },
    update(obs, s, want) {
      const press = s.stepThreshold;
      const release = Math.max(0, s.stepThreshold - s.hysteresis);
      const leftWasDown = left.down;
      left.update(obs.t, obs.offset < -press, obs.offset > -release, s.confirmMs, s.minHoldMs);
      right.update(obs.t, obs.offset > press, obs.offset < release, s.confirmMs, s.minHoldMs);
      // Never both. The newer press wins, even over the other side's minimum hold.
      if (left.down && right.down) { if (leftWasDown) left.reset(); else right.reset(); }
      want[BUTTONS.LEFT] = left.down;
      want[BUTTONS.RIGHT] = right.down;
    },
  };
}

/**
 * Both arms up for startHoldMs = START, once per raise. An arm counts as up in either of two ways, because
 * at 2 to 3 m from a laptop camera raised wrists often leave the top of the picture or lose visibility:
 *   a. its wrist is above the nose and visible; or
 *   b. its elbow is clearly above its shoulder and visible (the wrist may be out of sight).
 * An arm is "down" when its wrist is below its shoulder and that is believable: the wrist is visible, or the
 * elbow is below the shoulder too. Either arm down ends the raise, and re-arms the next one.
 */
export function handsUpDetector() {
  const latch = createLatch();
  let armed = false;             // the hands must be seen down before a raise counts (again)
  let lastUpT = -Infinity;       // the last frame that showed both arms up
  const isDown = (wrist, elbow, shoulder) => wrist.y > shoulder.y
    && (wrist.visibility >= WRIST_VISIBILITY || elbow.y > shoulder.y);
  const isUp = (wrist, elbow, shoulder, noseY, clear) =>
    (wrist.visibility >= WRIST_VISIBILITY && wrist.y < noseY)
    || (elbow.visibility >= WRIST_VISIBILITY && elbow.y < shoulder.y - clear);
  return {
    name: 'handsUp',
    buttons: [BUTTONS.START],
    needsCalibration: false,
    reset() { latch.reset(); armed = false; lastUpT = -Infinity; },
    update(obs, s, want) {
      const lm = obs.lm;
      const leftWrist = lm[LM.L_WRIST], rightWrist = lm[LM.R_WRIST];
      const leftElbow = lm[LM.L_ELBOW], rightElbow = lm[LM.R_ELBOW];
      const leftShoulder = lm[LM.L_SHOULDER], rightShoulder = lm[LM.R_SHOULDER];
      const noseY = lm[LM.NOSE].y;
      const dropped = isDown(leftWrist, leftElbow, leftShoulder) || isDown(rightWrist, rightElbow, rightShoulder);
      if (dropped) armed = true;
      const torso = (lm[LM.L_HIP].y + lm[LM.R_HIP].y - leftShoulder.y - rightShoulder.y) / 2;
      const clear = ELBOW_ABOVE * (torso > 0 ? torso : 0);
      // Fists at the forehead with the elbows down are a high guard, not a raise (only when guard runs).
      const up = !dropped && !obs.guardPose && isUp(leftWrist, leftElbow, leftShoulder, noseY, clear)
        && isUp(rightWrist, rightElbow, rightShoulder, noseY, clear);
      obs.handsUp = up;
      // Arms thrown up in a jump are not a request to pause: nothing counts from push-off to just after landing.
      if (dropped || obs.inJump) lastUpT = -Infinity; else if (up) lastUpT = obs.t;
      // A frame or two where the arms flicker out of sight must not restart the half second.
      const raised = s.startGesture && armed && !dropped && obs.t - lastUpT <= START_GAP_MS;
      const wasDown = latch.down;
      latch.update(obs.t, raised, dropped || !s.startGesture, s.startHoldMs, 0);
      if (latch.down && !wasDown) armed = false;
      want[BUTTONS.START] = latch.down;
    },
  };
}

/**
 * Jump = UP. Press when the hips are more than jumpThreshold above their resting height, have been moving
 * up faster than jumpMinSpeed for jumpConfirmMs, and the shoulders have risen too (the whole body lifted:
 * a raised knee, a bow or arms going up do not lift hips and shoulders together). The press edge is the
 * jump. Release when rise falls below jumpThreshold - jumpHysteresis, then stay quiet for jumpRefractoryMs.
 */
export function jumpDetector() {
  const latch = createLatch();
  let downAt = 0;
  let quietUntil = -Infinity;    // end of the refractory time after the last release
  let risingSince = -1;          // since when the body has been moving up faster than jumpMinSpeed; -1 = it is not
  return {
    name: 'jump',
    buttons: [BUTTONS.UP],
    needsCalibration: true,
    reset() { latch.reset(); quietUntil = -Infinity; risingSince = -1; },
    update(obs, s, want) {
      const t = obs.t;
      if (obs.riseSpeed <= s.jumpMinSpeed) risingSince = -1; else if (risingSince < 0) risingSince = t;
      // Pressed when the body is above the line and has been moving up fast for jumpConfirmMs. In a real
      // jump that time has already passed during the push-off, so the press comes on the crossing itself;
      // a pose glitch has no push-off and is over before the time is up.
      // Running in place bobs the hips, so while steps are arriving the line is a little higher.
      const line = s.jumpThreshold + (obs.running ? s.runJumpExtra : 0);
      const on = s.jumpGesture && t >= quietUntil && obs.rise > line
        && obs.shoulderRise > RIGID_SHARE * s.jumpThreshold
        && risingSince >= 0 && t - risingSince >= s.jumpConfirmMs;
      const wasDown = latch.down;
      const stuck = wasDown && t - downAt >= JUMP_MAX_HOLD_MS;     // stepped onto something, or walked closer
      const off = stuck || !s.jumpGesture || obs.rise < s.jumpThreshold - s.jumpHysteresis;
      latch.update(t, on, off, 0, stuck ? 0 : s.jumpMinHoldMs);
      if (latch.down && !wasDown) downAt = t;
      if (!latch.down && wasDown) quietUntil = t + s.jumpRefractoryMs;
      want[BUTTONS.UP] = latch.down;
      obs.jumping = latch.down;
      if (latch.down || risingSince >= 0 || t < quietUntil) obs.airborne = true;
    },
  };
}

/**
 * Squat = DOWN, held. Press when the hips are more than squatThreshold below their resting height, the
 * shoulders have dropped nearly as much (a bow lowers only the shoulders, a leg lift neither, and walking
 * toward a camera above the head lowers the hips in the picture far more than the shoulders), the shoulders
 * are still about as wide as at rest (walking away from a low camera lowers hips and shoulders alike, but
 * the body shrinks), no jump is under way (its landing gives at the knees) and
 * the body is not already coming up again (the dip before a jump turns round at once; a squat stays).
 * Release on standing. While DOWN is held the resting height does not
 * re-centre, so standing up after a long squat is not read as a jump.
 */
export function squatDetector() {
  const latch = createLatch();
  let downAt = 0;
  let spent = false;             // DOWN let go by itself: nothing more until the body has been seen standing
  return {
    name: 'squat',
    buttons: [BUTTONS.DOWN],
    needsCalibration: true,
    reset() { latch.reset(); spent = false; },
    update(obs, s, want) {
      const t = obs.t;
      const release = Math.max(0, s.squatThreshold - s.squatHysteresis);
      const standing = obs.rise > -release;
      if (standing) spent = false;
      const on = s.squatGesture && !spent && !obs.airborne && obs.riseSpeed < SQUAT_MAX_RISE_SPEED
        && obs.rise < -s.squatThreshold && obs.shoulderRise < s.squatShoulderShare * obs.rise
        && obs.widthRatio >= SQUAT_WIDTH_MIN && obs.widthRatio <= SQUAT_WIDTH_MAX;
      const wasDown = latch.down;
      const stuck = wasDown && s.squatMaxHoldMs > 0 && t - downAt >= s.squatMaxHoldMs;
      latch.update(t, on, standing || stuck || !s.squatGesture, s.squatConfirmMs, stuck ? 0 : s.squatMinHoldMs);
      if (latch.down && !wasDown) downAt = t;
      if (stuck) spent = true;
      want[BUTTONS.DOWN] = latch.down;
      obs.crouched = latch.down;
    },
  };
}

/**
 * Run = A, one short pulse per knee lift, so a game reads the cadence from the buttondown times. The signal
 * is how much higher the left knee is than the right, in shoulder widths (or the ankles, scaled, when heels
 * are kicked up behind and the knees barely move). A step is the signal going past runThreshold on one
 * side; that side can step again once the signal has come back under the release line, and the other side
 * can step at once, so marching, running and hopping on one leg all count. Both knees moving together (a
 * squat, a jump) leave the signal at zero. No step during a jump or a sideways dash.
 */
export function runDetector() {
  const pulse = createPulse();
  let signal = 0;                // smoothed: positive = the left knee is the higher one
  let side = 0;                  // which knee is up now: 1 left, -1 right, 0 neither
  let lastT = -Infinity;
  let lastStepT = -Infinity, stepGap = 0;
  let quietUntil = -Infinity;
  // the bounce: the upper body's height, cut into swings. `armed` = it has come down and may bounce again
  let armed = false, low = 0, lowT = 0, high = 0, hasBody = false;
  let lastBounceT = -Infinity;   // the last bounce or knee lift, counted or not
  let lastKind = 0;              // how the last step was seen: 1 a knee lift, 2 a bounce
  let inJump = false, ranIntoJump = false, jumpQuietUntil = -Infinity;
  const seen = (point) => point.visibility >= WRIST_VISIBILITY;
  return {
    name: 'run',
    buttons: [BUTTONS.A],
    needsCalibration: true,
    reset() {
      pulse.reset(); signal = 0; side = 0; lastT = -Infinity; lastStepT = -Infinity; stepGap = 0; quietUntil = -Infinity;
      armed = false; hasBody = false; lastBounceT = -Infinity; lastKind = 0;
      inJump = false; ranIntoJump = false; jumpQuietUntil = -Infinity;
    },
    update(obs, s, want) {
      const t = obs.t, lm = obs.lm;
      const perWidth = obs.shape / obs.scale;
      const leftKnee = lm[LM.L_KNEE], rightKnee = lm[LM.R_KNEE];
      const leftAnkle = lm[LM.L_ANKLE], rightAnkle = lm[LM.R_ANKLE];
      let raw = 0;
      const kneesSeen = seen(leftKnee) && seen(rightKnee);
      if (kneesSeen) {
        raw = (rightKnee.y - leftKnee.y) * perWidth;
        if (s.runAnkleShare > 0 && seen(leftAnkle) && seen(rightAnkle)) {
          const feet = (rightAnkle.y - leftAnkle.y) * perWidth * s.runAnkleShare;
          if (Math.abs(feet) > Math.abs(raw)) raw = feet;
        }
      }
      const dt = t - lastT;
      lastT = t;
      if (dt > HISTORY_GAP_MS || !kneesSeen) { signal = kneesSeen ? raw : 0; side = 0; }
      else signal += (raw - signal) * (s.runSmoothingMs > 0 ? 1 - Math.exp(-dt / s.runSmoothingMs) : 1);

      // The bounce. Hips and shoulders together, so a bow or a shrug alone is half as big. A swing counts once,
      // on the way up, and the body has to come most of the way down again before the next one.
      const body = (obs.rise + obs.shoulderRise) / 2;
      let bounce = false;
      // (The bounce survives a longer hole in the frames than the knees do: heights before and after a hole
      // still compare, and a body the model keeps dropping for a few frames must still be able to run.)
      if (dt > RUN_BOB_GAP_MS || !hasBody) { hasBody = true; armed = true; low = body; lowT = t; high = body; }
      else if (armed) {
        if (body < low) { low = body; lowT = t; }
        else if (body - low >= s.runBobThreshold) {
          bounce = s.runBob && t - lowT <= s.runBobMaxMs && t - lowT >= s.runBobMinMs;
          armed = false; high = body;
        }
      } else if (body > high) high = body;
      else if (high - body >= 0.6 * s.runBobThreshold) { armed = true; low = body; lowT = t; }

      if (s.runMaxSideSpeed > 0 && Math.abs(obs.sideSpeed) > s.runMaxSideSpeed) quietUntil = t + RUN_SIDE_QUIET_MS;
      const now = signal > s.runThreshold ? 1 : signal < -s.runThreshold ? -1
        : Math.abs(signal) < Math.max(0, s.runThreshold - s.runHysteresis) ? 0 : side;
      let step = false;
      if (now !== side) {
        step = now !== 0 && s.runGesture && t >= quietUntil && !obs.wasJumping;
        side = now;                  // a lift that was refused is still a lift: it must come down before the next
      }
      // A jump's push-off and landing are not footfalls. Somebody who ran into the jump is still running when
      // they land, so their next bounce counts at once; somebody who jumped from standing has to start again.
      if (obs.wasJumping) {
        if (!inJump) { inJump = true; ranIntoJump = t - lastStepT < 1500; }
        lastBounceT = ranIntoJump ? t : -Infinity;
        jumpQuietUntil = t + s.runJumpQuietMs;
      } else inJump = false;
      let kind = step ? 1 : 0;
      if (bounce && t >= jumpQuietUntil) {
        const paired = t - lastBounceT <= s.runBobPairMs;
        lastBounceT = t;
        if (paired && !step && s.runGesture && t >= quietUntil && !obs.wasJumping) { step = true; kind = 2; }
      }
      if (kind === 1) lastBounceT = t;
      if (step && kind !== lastKind && t - lastStepT < s.runMergeMs) step = false;   // the same footfall, seen both ways
      if (step) { stepGap = t - lastStepT; lastStepT = t; lastKind = kind; }
      want[BUTTONS.A] = pulse.update(t, step, s.runPulseMs);
      obs.running = t - lastStepT < RUN_RECENT_MS;
      obs.kneeDiff = signal;
      obs.cadence = obs.running && stepGap > 0 && stepGap < 2 * RUN_RECENT_MS ? 1000 / stepGap : 0;
    },
  };
}

/** One arm for the punch detector: follows the wrist (measured from its own shoulder, in shoulder widths)
 *  and cuts its movement into strokes: stretches of fast frames that keep going the same way. */
function createArm() {
  let has = false, px = 0, py = 0, pz = 0, pt = 0;     // the previous frame's point
  let hasOlder = false, ox = 0, oy = 0, oz = 0;        // ...and the one before it
  let stroke = null;             // { t0, x0, y0, z0, peak, samples, bx, by, bz (the point before it began) }
  const arm = {
    quietUntil: -Infinity,       // refractory time of this hand
    upAt: -Infinity,             // the last frame at which this arm was in (or just ended) a mostly upward stroke
    speed: 0,
    reset() { has = false; hasOlder = false; stroke = null; arm.quietUntil = -Infinity; arm.upAt = -Infinity; arm.speed = 0; },
    /** Feed one frame. Returns the stroke that ended in this frame as { travel, peak, ms, samples,
     *  dy (down is positive), depth (the share of it that is toward or away from the camera),
     *  fold (how much nearer the shoulder), kept (see below) } or null. */
    track(t, visible, x, y, z, s) {
      let ended = null;
      if (!visible || (has && t - pt > HISTORY_GAP_MS)) { has = false; hasOlder = false; stroke = null; arm.speed = 0; }
      if (!visible) return null;
      if (has && t > pt) {
        const dt = (t - pt) / 1000;
        const vx = (x - px) / dt, vy = (y - py) / dt, vz = (z - pz) / dt;
        const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
        arm.speed = speed;
        if (stroke) {
          // Still fast, and still heading the way the stroke has gone so far?
          const along = vx * (px - stroke.x0) + vy * (py - stroke.y0) + vz * (pz - stroke.z0);
          if (speed >= s.punchStartSpeed && along > 0) {
            if (speed > stroke.peak) stroke.peak = speed;
            stroke.samples++;
          } else {
            // It ends where the wrist is now if it only slowed down, at the turning point if it turned back.
            const ex = along > 0 ? x : px, ey = along > 0 ? y : py, ez = along > 0 ? z : pz, et = along > 0 ? t : pt;
            const dx = ex - stroke.x0, dy = ey - stroke.y0, dz = ez - stroke.z0;
            const travel = Math.sqrt(dx * dx + dy * dy + dz * dz);
            // How much of that distance the wrist still has one frame on. A fist coming back has barely set
            // off; a point that was thrown out by a bad depth reading for one frame is home again.
            // The same test at the other end: the frame before the stroke must not already have been where it
            // ended, or the "stroke" is only that bad reading coming home.
            const out = !(travel > 0) ? 1 : Math.min(
              along > 0 ? Infinity : Math.hypot(x - stroke.x0, y - stroke.y0, z - stroke.z0),
              Math.hypot(ex - stroke.bx, ey - stroke.by, ez - stroke.bz)) / travel;
            const kept = out > 1 ? 1 : out;
            ended = { travel, peak: stroke.peak, ms: et - stroke.t0, samples: stroke.samples, dy, kept,
                      depth: travel > 0 ? Math.abs(dz) / travel : 0,
                      fold: Math.sqrt(stroke.x0 * stroke.x0 + stroke.y0 * stroke.y0 + stroke.z0 * stroke.z0)
                        - Math.sqrt(ex * ex + ey * ey + ez * ez) };
            stroke = null;
          }
        }
        if (!stroke && speed >= s.punchStartSpeed) {
          stroke = { t0: pt, x0: px, y0: py, z0: pz, peak: speed, samples: 1,
                     bx: hasOlder ? ox : px, by: hasOlder ? oy : py, bz: hasOlder ? oz : pz };
        }
        const rise = ended ? -ended.dy : stroke ? stroke.y0 - y : 0;
        const length = ended ? ended.travel : stroke ? Math.hypot(x - stroke.x0, y - stroke.y0, z - stroke.z0) : 0;
        if (rise >= CO_RISE && rise >= UP_SHARE * length) arm.upAt = t;
      }
      hasOlder = has; ox = px; oy = py; oz = pz;
      has = true; px = x; py = y; pz = z; pt = t;
      return ended;
    },
  };
  return arm;
}

/**
 * Punch = X (the player's left hand) and B (right), one pulse per punch. The wrist is followed from its own
 * shoulder, so stepping and jumping cancel out. With the tracker's 3D worldLandmarks in the frame (and
 * punchDepth on) the stroke is measured in 3D, which is the only way a jab straight at the camera shows:
 * in the flat picture that wrist hardly moves. Without them the flat picture is used.
 * A stroke is a punch when all of this holds as it ends (at full reach, where a punch lands):
 *   - fast and short: its fastest frame reached punchSpeed, at least two fast frames, no longer than punchMaxMs;
 *   - far enough: the wrist ended punchTravel from where it started (punchDepthTravel when the stroke is
 *     all toward the camera, because depth is the noisy axis), is still most of that away a frame
 *     later, and was not already there a frame before the stroke (one wild depth reading and its way home
 *     are not a punch);
 *   - the arm opened or swung, it did not fold: the wrist did not come nearer its shoulder by more than 0.3 of
 *     the stroke (that is the way back, or fists going up into guard). This is the "elbow opening" test,
 *     taken from the shoulder-to-wrist distance because an elbow angle is meaningless in a foreshortened arm;
 *   - not mostly downward (hands dropping);
 *   - the wrist ends between chest height (punchLow under its shoulder) and just over the head (punchHigh
 *     above the nose): straight, hook and uppercut all end there, arms thrown up do not;
 *   - not both arms sweeping up together (a raise, or the arm swing of a jump), not during a jump, not while
 *     the run detector says the legs are running (arm swing), and not within punchRefractoryMs of this
 *     hand's last punch (so the way back, however it looks, is never a second punch).
 */
export function punchDetector() {
  const sides = [
    { arm: createArm(), pulse: createPulse(), button: BUTTONS.X, shoulder: LM.L_SHOULDER, wrist: LM.L_WRIST },
    { arm: createArm(), pulse: createPulse(), button: BUTTONS.B, shoulder: LM.R_SHOULDER, wrist: LM.R_WRIST },
  ];
  const ended = [null, null];
  let worldWidth = 0;            // smoothed 3D shoulder width, metres
  let usedWorld = false;
  return {
    name: 'punch',
    buttons: [BUTTONS.X, BUTTONS.B],
    needsCalibration: true,
    reset() { for (const side of sides) { side.arm.reset(); side.pulse.reset(); } worldWidth = 0; },
    update(obs, s, want) {
      const t = obs.t, lm = obs.lm;
      const perWidth = obs.shape / obs.scale;
      const world = s.punchDepth && obs.world && obs.world.length >= 17 ? obs.world : null;
      if (!!world !== usedWorld) { usedWorld = !!world; for (const side of sides) side.arm.reset(); }
      let unit = 0;
      if (world) {
        const a = world[LM.L_SHOULDER], b = world[LM.R_SHOULDER];
        const width = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        worldWidth = worldWidth > 0 ? worldWidth + 0.1 * (width - worldWidth) : width;
        unit = Math.max(worldWidth, MIN_WORLD_WIDTH);
      }
      for (let i = 0; i < 2; i++) {
        const { arm, shoulder, wrist } = sides[i];
        const visible = lm[wrist].visibility >= WRIST_VISIBILITY;
        if (world) {
          const w = world[wrist], sh = world[shoulder];
          ended[i] = arm.track(t, visible, (w.x - sh.x) / unit, (w.y - sh.y) / unit, (w.z - sh.z) / unit, s);
        } else {
          ended[i] = arm.track(t, visible, (lm[wrist].x - lm[shoulder].x) / obs.scale, (lm[wrist].y - lm[shoulder].y) * perWidth, 0, s);
        }
      }
      const noseY = lm[LM.NOSE].y;
      for (let i = 0; i < 2; i++) {
        const { arm, pulse, button, shoulder, wrist } = sides[i];
        const stroke = ended[i];
        let punch = false;
        if (stroke && s.punchGesture && t >= arm.quietUntil && !obs.jumping && !obs.running) {
          const below = (lm[wrist].y - lm[shoulder].y) * perWidth;        // the wrist under its shoulder (picture)
          const overNose = (noseY - lm[wrist].y) * perWidth;
          const upward = -stroke.dy >= UP_SHARE * stroke.travel;
          punch = stroke.peak >= s.punchSpeed && stroke.samples >= 2 && stroke.ms <= s.punchMaxMs
            && stroke.travel >= s.punchTravel + Math.max(0, s.punchDepthTravel - s.punchTravel) * stroke.depth
            && stroke.kept >= KEEP_SHARE
            && stroke.fold <= FOLD_SHARE * stroke.travel
            && stroke.dy <= DOWN_SHARE * stroke.travel
            && below <= s.punchLow && overNose <= s.punchHigh
            && !(upward && t - sides[1 - i].arm.upAt <= CO_RISE_MS);
        }
        if (punch) arm.quietUntil = t + s.punchRefractoryMs;
        want[button] = pulse.update(t, punch, s.punchPulseMs);
      }
      obs.armSpeedL = sides[0].arm.speed;
      obs.armSpeedR = sides[1].arm.speed;
    },
  };
}

/**
 * Guard = Y, held while both fists are up in front of the face or upper chest. A fist is in place when its
 * wrist is visible, between guardLow under its shoulder and guardHigh above the nose, no further than
 * guardWide outside the shoulder line, and the forearm points up: wrist above its elbow, elbow not above
 * its shoulder. That last part is what tells it from both hands up (START): there the elbows are high.
 * Y goes down after guardConfirmMs. A punch from the guard does NOT release it: one fist may be away for
 * guardGraceMs (a punch and its way back) while the other stays; both fists away, or one away for longer,
 * and Y comes up. So a game sees Y held with X or B edges on top, and decides itself whether a punching
 * player still blocks.
 */
export function guardDetector() {
  const latch = createLatch();
  const awaySince = [-1, -1];    // when each fist left the zone; -1 = it is in place
  const POINTS = [[LM.L_WRIST, LM.L_ELBOW, LM.L_SHOULDER], [LM.R_WRIST, LM.R_ELBOW, LM.R_SHOULDER]];
  function inPlace(lm, [w, e, sh], perWidth, scale, middleX, noseY, s, slack) {
    const wrist = lm[w], elbow = lm[e], shoulder = lm[sh];
    if (wrist.visibility < WRIST_VISIBILITY) return false;
    if ((wrist.y - shoulder.y) * perWidth > s.guardLow + slack) return false;
    if ((noseY - wrist.y) * perWidth > s.guardHigh + slack) return false;
    if (Math.abs(wrist.x - middleX) / scale > 0.5 + s.guardWide + slack) return false;
    if (elbow.visibility >= WRIST_VISIBILITY) {
      if ((elbow.y - wrist.y) * perWidth < GUARD_ELBOW_BELOW - slack) return false;
      if ((shoulder.y - elbow.y) * perWidth > GUARD_ELBOW_HIGH + slack) return false;
    }
    return true;
  }
  return {
    name: 'guard',
    buttons: [BUTTONS.Y],
    needsCalibration: true,
    reset() { latch.reset(); awaySince[0] = -1; awaySince[1] = -1; },
    update(obs, s, want) {
      const t = obs.t, lm = obs.lm;
      const perWidth = obs.shape / obs.scale;
      const middleX = (lm[LM.L_SHOULDER].x + lm[LM.R_SHOULDER].x) / 2;
      const noseY = lm[LM.NOSE].y;
      const tight = inPlace(lm, POINTS[0], perWidth, obs.scale, middleX, noseY, s, 0)
        && inPlace(lm, POINTS[1], perWidth, obs.scale, middleX, noseY, s, 0);
      // Held: each fist against the slightly bigger zone, and one of them may be away for a moment.
      let away = 0, late = false;
      for (let i = 0; i < 2; i++) {
        if (inPlace(lm, POINTS[i], perWidth, obs.scale, middleX, noseY, s, GUARD_SLACK)) { awaySince[i] = -1; continue; }
        if (awaySince[i] < 0) awaySince[i] = t;
        away++;
        if (t - awaySince[i] > s.guardGraceMs) late = true;
      }
      const on = s.guardGesture && tight && !obs.wasJumping;   // a jump in progress, not a boxer's bounce
      latch.update(t, on, away === 2 || late || !s.guardGesture, s.guardConfirmMs, s.guardMinHoldMs);
      want[BUTTONS.Y] = latch.down;
      obs.guardPose = tight || (latch.down && away === 0);
    },
  };
}

/**
 * Hands together -> HOME, held while both wrists are close to each other in front of the chest or belly:
 * palms pressed together, or one hand holding the other. Both wrists must be visible, no more than
 * togetherGap apart, between togetherHigh above the shoulder line and togetherLow below it, and in front of
 * the body (not off to one side). Fists at the chin are a guard and are too high; hands clasped with the
 * arms hanging are too low. What HOME does is the shell's business: it acts on it only on a title, pause or
 * game-over screen, so a clap in the middle of a run costs nothing.
 */
export function handsTogetherDetector() {
  const latch = createLatch();
  return {
    name: 'handsTogether',
    buttons: [BUTTONS.HOME],
    needsCalibration: true,
    reset() { latch.reset(); },
    update(obs, s, want) {
      const lm = obs.lm;
      const lw = lm[LM.L_WRIST], rw = lm[LM.R_WRIST], ls = lm[LM.L_SHOULDER], rs = lm[LM.R_SHOULDER];
      const perWidth = obs.shape / obs.scale;
      const seen = lw.visibility >= WRIST_VISIBILITY && rw.visibility >= WRIST_VISIBILITY;
      const gap = Math.hypot((lw.x - rw.x) / obs.scale, (lw.y - rw.y) * perWidth);
      const shoulderY = (ls.y + rs.y) / 2;
      const below = ((lw.y + rw.y) / 2 - shoulderY) * perWidth;                 // widths under the shoulder line
      const aside = Math.abs((lw.x + rw.x) / 2 - (ls.x + rs.x) / 2) / obs.scale;
      const inFront = seen && below >= -s.togetherHigh && below <= s.togetherLow && aside <= 0.5;
      const on = s.homeGesture && inFront && gap <= s.togetherGap;
      latch.update(obs.t, on, !inFront || gap > s.togetherRelease || !s.homeGesture, s.togetherConfirmMs, s.togetherMinHoldMs);
      want[BUTTONS.HOME] = latch.down;
      obs.handsTogether = inFront && gap <= s.togetherRelease;
    },
  };
}

// To add a movement, write one more factory like these and add it here under a name. The order of this
// table is the order detectors run in, whatever order a `detectors` list names them in, because some read
// what an earlier one found in the same frame: hands-up reads guardPose, jump reads running, squat and
// punch read what jump found.
export const DETECTORS = Object.freeze({
  sideStep: sideStepDetector,
  guard: guardDetector,
  handsUp: handsUpDetector,
  handsTogether: handsTogetherDetector,
  run: runDetector,
  jump: jumpDetector,
  squat: squatDetector,
  punch: punchDetector,
});

/** A `detectors` option (names, or factories as before ruling 15) as a list of factories. */
function resolveDetectors(chosen) {
  if (!Array.isArray(chosen)) throw new Error('createMotion: detectors must be a list of names');
  const names = Object.keys(DETECTORS);
  if (chosen.every((entry) => typeof entry === 'string')) {
    for (const name of chosen) {
      if (!Object.hasOwn(DETECTORS, name)) throw new Error(`Unknown detector: ${name} (known: ${names.join(', ')})`);
    }
    return names.filter((name) => chosen.includes(name)).map((name) => DETECTORS[name]);
  }
  return chosen.map((entry) => {
    if (typeof entry === 'function') return entry;
    if (!Object.hasOwn(DETECTORS, entry)) throw new Error(`Unknown detector: ${entry}`);
    return DETECTORS[entry];
  });
}

// ---- the layer ---------------------------------------------------------------------------------------

/** @typedef {Object} Motion
 *  @property {()=>void} start     subscribe to tracker frames (does not start the tracker)
 *  @property {()=>void} stop      unsubscribe and releaseAll(source); rejects a calibration in progress
 *  @property {()=>Promise<{neutralX:number, neutralY:number, scale:number, t:number}>} calibrate
 *  @property {(type:'calibrating'|'ready'|'lost'|'found'|'debug', fn:Function)=>(()=>void)} on
 *  @property {typeof DEFAULTS} settings     live-mutable copy (except `source`)
 *  @property {'idle'|'searching'|'calibrating'|'ready'|'lost'} status
 *  @property {(t:number)=>void} tick        (added, optional) tell motion the time when no frames arrive, so a
 *                                           stalled camera still ends in 'lost'; the shell owns the clock */
/** @param {{tracker:{on:Function}, controller:Object, settings?:Partial<typeof DEFAULTS>,
 *           detectors?:string[], person?:number}} deps
 *  `detectors`: names from DETECTORS to run (default DEFAULT_DETECTORS). `person`: which tracked body this
 *  motion reads, default 0. A frame with `people` (createTracker({ maxPeople: 2 })) is read at
 *  frame.people[person]; a frame without it is person 0. A motion whose person is missing while somebody
 *  else is in the picture goes to 'lost' (and emits `lost`) even if it never saw its own person.
 *  @returns {Motion} */
export function createMotion({ tracker, controller, settings: overrides, detectors: chosen = DEFAULT_DETECTORS,
                               person = 0 }) {
  const settings = { ...DEFAULTS, ...overrides };
  const source = settings.source;
  const detectors = resolveDetectors(chosen).map((make) => make());
  const buttons = detectors.flatMap((detector) => detector.buttons);
  const listeners = { calibrating: new Set(), ready: new Set(), lost: new Set(), found: new Set(), debug: new Set() };

  let unsubscribe = null;        // set while started
  let seen = false;              // a usable frame has arrived since start()
  let present = false;           // a person is being tracked right now
  let pending = null;            // calibration in progress: { promise, resolve, reject }
  let recalibrateOnFound = true;
  let teleported = false;           // the latest frames were refused by the teleport check
  let neutralX = NaN;            // the calibration: where the middle is...
  let scale = NaN;               // ...and one shoulder width, in frame units (a fraction of the frame WIDTH)
  let neutralY = NaN;            // ...and the resting height of the hip centre (a fraction of the frame HEIGHT)
  let neutralShoulderY = NaN;    // the same for the shoulder centre (internal: the "whole body rose" check)
  let cx = NaN;                  // smoothed centre x
  let cy = NaN, sy = NaN;        // smoothed hip-centre y and shoulder-centre y
  let sw = NaN, restWidth = NaN; // smoothed shoulder width, and what it is at rest (follows like neutralY)
  let rise = 0, shoulderRise = 0, riseSpeed = 0;
  let stillSince = -1;           // start of the present stretch of standing at one height, and its range of cy
  let stillMin = 0, stillMax = 0;
  const pastT = [], pastY = [];  // the last few (t, cy), for riseSpeed
  let rawX = NaN;                // centre x of the last usable frame, unsmoothed
  let rawY = NaN;                // hip-centre y of the last usable frame, unsmoothed
  let offset = 0;
  let lastT = 0;                 // t of the last frame of any kind
  let lastUsableT = 0;
  let lastPoseT = 0;             // t of the last frame that showed a confident pose, accepted or refused
  let epoch = 0;                 // bumped when the buttons are dropped, so a re-entrant call ends the frame
  let windowStart = -1;          // calibration window: start time, then range and sums of cx and width
  let windowMin = 0, windowMax = 0, windowSumX = 0, windowSumWidth = 0, windowCount = 0;
  let windowSumY = 0, windowSumShoulderY = 0;
  let pastCx = NaN;              // smoothed centre x one frame ago, for sideSpeed
  let othersSince = -1;          // since when somebody else has been in the picture without this motion's person
  const view = { lm: null, world: null, confidence: 0, others: false };

  const held = {};
  const want = {};
  for (const button of buttons) { held[button] = false; want[button] = false; }
  const obs = { t: 0, lm: null, offset: 0, calibrated: false, rise: 0, shoulderRise: 0, riseSpeed: 0,
                airborne: false, inJump: false, handsUp: false,
                scale: 0, shape: 1, world: null, sideSpeed: 0, widthRatio: 1,
                running: false, jumping: false, wasJumping: false, crouched: false, guardPose: false,
                kneeDiff: 0, cadence: 0, armSpeedL: 0, armSpeedR: 0 };

  /** This motion's person in a frame: frame.people[person] when the tracker follows several, else the frame. */
  function look(frame) {
    view.lm = null; view.world = null; view.confidence = 0; view.others = false;
    if (Array.isArray(frame.people)) {
      for (let i = 0; i < frame.people.length; i++) {
        const body = frame.people[i];
        if (!body || !body.landmarks) continue;
        if (i === person) { view.lm = body.landmarks; view.world = body.worldLandmarks || null; view.confidence = body.confidence; }
        else if (body.confidence >= settings.minConfidence) view.others = true;
      }
    } else if (person === 0) {
      view.lm = frame.landmarks; view.world = frame.worldLandmarks || null; view.confidence = frame.confidence;
    } else if (frame.landmarks && frame.confidence >= settings.minConfidence) {
      view.others = true;
    }
  }

  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown motion event: ${type}`);
    set.add(fn);
    return () => { set.delete(fn); };
  }

  function emit(type, payload) {
    for (const fn of [...listeners[type]]) {
      try { fn(payload); } catch (err) { console.error(`[motion] ${type} listener failed`, err); }
    }
  }

  function status() {
    if (!unsubscribe) return 'idle';
    if (!seen) return 'searching';
    if (!present) return 'lost';
    return pending || !(scale > 0) ? 'calibrating' : 'ready';
  }

  function dropButtons() {
    epoch++;
    for (const detector of detectors) detector.reset();
    for (const button of buttons) { held[button] = false; want[button] = false; }
    obs.lm = null; obs.airborne = false; obs.handsUp = false;
    obs.running = false; obs.jumping = false; obs.wasJumping = false; obs.crouched = false; obs.guardPose = false; obs.handsTogether = false;
    obs.kneeDiff = 0; obs.cadence = 0; obs.armSpeedL = 0; obs.armSpeedR = 0;
    controller.releaseAll(source);
  }

  /** Releases first, then presses, so LEFT is always up before RIGHT goes down. */
  function applyButtons() {
    const mine = epoch;
    for (const button of buttons) {
      if (held[button] && !want[button]) {
        held[button] = false;
        controller.release(button, source);
        if (epoch !== mine) return;      // a listener called calibrate() or stop()
      }
    }
    for (const button of buttons) {
      if (!held[button] && want[button]) {
        held[button] = true;
        controller.press(button, source);
        if (epoch !== mine) return;
      }
    }
  }

  function calibrate() {
    if (!pending) {
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      promise.catch(() => {});           // stop() rejects it; a caller that ignores the result is fine
      pending = { promise, resolve, reject };
    }
    const { promise } = pending;
    windowStart = -1;
    dropButtons();
    emit('calibrating', { t: lastT });
    return promise;
  }

  function lose(t) {
    present = false;
    if (teleported) recalibrateOnFound = true;    // whoever is there now is standing somewhere else
    teleported = false;
    dropButtons();
    emit('lost', { t });
  }

  /** One usable frame of standing. Returns true when the player has been still for long enough. */
  function calibrationStep(t, width, s) {
    if (width < MIN_SCALE) { windowStart = -1; return false; }
    if (windowStart >= 0) {
      if (cx < windowMin) windowMin = cx;
      if (cx > windowMax) windowMax = cx;
      windowSumX += cx; windowSumWidth += width; windowSumY += cy; windowSumShoulderY += sy; windowCount++;
      if (windowMax - windowMin <= s.stillTolerance * (windowSumWidth / windowCount)) {
        return t - windowStart >= s.calibrationMs;
      }
    }
    windowStart = t;                     // first frame, or the player moved: start again from here
    windowMin = cx; windowMax = cx; windowSumX = cx; windowSumWidth = width; windowCount = 1;
    windowSumY = cy; windowSumShoulderY = sy;
    return false;
  }

  /** Frame height over frame width: turns a distance in y (a fraction of the height) into x units. */
  function shapeOf(frame) {
    return frame.videoWidth > 0 && frame.videoHeight > 0 ? frame.videoHeight / frame.videoWidth : 1;
  }

  function emitDebug(frame) {
    if (listeners.debug.size === 0) return;
    emit('debug', {
      t: frame.t, offset, neutralX, scale,
      left: held[BUTTONS.LEFT] === true, right: held[BUTTONS.RIGHT] === true,
      confidence: view.confidence,
      // beyond the contract, for the tuning HUD and the latency measurements:
      start: held[BUTTONS.START] === true, status: status(), cx,
      rawOffset: scale > 0 ? (rawX - neutralX) / scale : 0,
      // the jump (ruling 13): hips above rest in shoulder widths, upward speed in widths per second, UP held
      rise, riseSpeed, up: held[BUTTONS.UP] === true, neutralY,
      handsUp: obs.handsUp,        // both arms count as raised in this frame (START follows after startHoldMs)
      // ruling 15: the other five buttons as this source holds them, and what their detectors measured
      person, down: held[BUTTONS.DOWN] === true, a: held[BUTTONS.A] === true, x: held[BUTTONS.X] === true,
      b: held[BUTTONS.B] === true, y: held[BUTTONS.Y] === true,
      shoulderRise,                // squat: the shoulders against their own rest, widths
      widthRatio: obs.widthRatio,  // squat: shoulder width over its resting width (a squat keeps it near 1)
      kneeDiff: obs.kneeDiff,      // run: the left knee above the right, widths (smoothed); negative = right knee up
      cadence: obs.cadence,        // run: steps per second from the last two steps, 0 when not running
      running: obs.running, crouched: obs.crouched, guardPose: obs.guardPose,
      armSpeedL: obs.armSpeedL, armSpeedR: obs.armSpeedR,   // punch: each wrist against its shoulder, widths per second
      home: held[BUTTONS.HOME] === true, handsTogether: obs.handsTogether === true,   // ruling 17
    });
  }

  function onFrame(frame) {
    const s = settings;
    const t = frame.t;
    look(frame);
    const lm = view.lm;
    lastT = t;

    // Silence, or a hole in the frames, for lostAfterMs: the player is gone.
    if (present && t - lastUsableT >= s.lostAfterMs) lose(t);
    if (!unsubscribe) return;            // a 'lost' listener called stop()

    let usable = !!lm && view.confidence >= s.minConfidence;
    // Two players, and only the other one has stepped in: this motion is 'lost', not 'searching', so the
    // shell can say which player is missing.
    if (usable || !view.others) othersSince = -1;
    else if (!seen) {
      if (othersSince < 0) othersSince = t;
      if (t - othersSince >= s.lostAfterMs) { seen = true; othersSince = -1; emit('lost', { t }); if (!unsubscribe) return; }
    }
    let x = 0;
    let width = 0;
    if (usable) {
      // 1. Blended centre: mostly hips, a little shoulders, so a lean counts too.
      x = (1 - s.shoulderBlend) * (lm[LM.L_HIP].x + lm[LM.R_HIP].x) / 2
        + s.shoulderBlend * (lm[LM.L_SHOULDER].x + lm[LM.R_SHOULDER].x) / 2;
      width = Math.abs(lm[LM.L_SHOULDER].x - lm[LM.R_SHOULDER].x);
      // The same body cannot be far away one frame later. Time only counts while no pose was seen: a pose
      // that jumps and stays is refused until it comes back or lostAfterMs runs out (then: recalibrate).
      // The same goes for up and down: a real jump leaves the floor at 5 to 8 widths per second, never 30.
      if (present && s.teleportSpeed > 0) {
        const reach = s.teleportSpeed * (scale > 0 ? scale : width) * Math.max(t - lastPoseT, NOMINAL_FRAME_MS) / 1000;
        const y = (lm[LM.L_HIP].y + lm[LM.R_HIP].y) / 2;
        if (Math.abs(x - rawX) > reach || Math.abs(y - rawY) * shapeOf(frame) > reach) { usable = false; teleported = true; }
      }
      lastPoseT = t;
    }
    if (!usable) { obs.handsUp = false; emitDebug(frame); return; }

    let dt = t - lastUsableT;
    lastUsableT = t;
    rawX = x;
    teleported = false;
    const hipY = (lm[LM.L_HIP].y + lm[LM.R_HIP].y) / 2;
    rawY = hipY;
    const shoulderY = (lm[LM.L_SHOULDER].y + lm[LM.R_SHOULDER].y) / 2;
    if (present) {
      const alpha = s.smoothingMs > 0 ? 1 - Math.exp(-dt / s.smoothingMs) : 1;
      cx += alpha * (x - cx);
      cy += alpha * (hipY - cy);
      sy += alpha * (shoulderY - sy);
      sw += alpha * (width - sw);
    } else {
      present = true;
      seen = true;
      cx = x; cy = hipY; sy = shoulderY; sw = width; pastCx = NaN;
      pastT.length = 0; pastY.length = 0;
      stillSince = -1;
      dt = 0;
      windowStart = -1;
      emit('found', { t });
      if (!unsubscribe) return;
      if ((recalibrateOnFound || !(scale > 0)) && !pending) calibrate();
      recalibrateOnFound = false;
    }

    if (pending && calibrationStep(t, width, s)) {
      const done = pending;
      pending = null;
      neutralX = windowSumX / windowCount;
      scale = windowSumWidth / windowCount;
      neutralY = windowSumY / windowCount;
      neutralShoulderY = windowSumShoulderY / windowCount;
      restWidth = scale;
      emit('ready', { t, neutralX, neutralY, scale });
      done.resolve({ neutralX, neutralY, scale, t });
      if (!unsubscribe) return;
    }

    // 2. Offset in calibrated shoulder widths. The scale is fixed: live shoulder width shrinks in a turn.
    const calibrated = !pending && scale > 0;
    if (calibrated) offset = (cx - neutralX) / scale;
    obs.sideSpeed = calibrated && dt > 0 && pastCx === pastCx ? (cx - pastCx) / scale * 1000 / dt : 0;
    pastCx = cx;

    // 2b. Height above rest, in the same shoulder widths. y is a fraction of the frame height and the scale
    // a fraction of its width, so the picture's shape comes in: without it a 16:9 camera would read a
    // jump 1.8 times too high. Speed is taken across about 100 ms of smoothed heights, never one frame.
    while (pastT.length && t - pastT[0] > 250) { pastT.shift(); pastY.shift(); }
    pastT.push(t); pastY.push(cy);
    if (calibrated) {
      const perWidth = shapeOf(frame) / scale;
      rise = (neutralY - cy) * perWidth;
      shoulderRise = (neutralShoulderY - sy) * perWidth;
      let from = pastT.length - 1;
      while (from > 0 && t - pastT[from - 1] <= SPEED_WINDOW_MS + 10) from--;
      if (from === pastT.length - 1 && from > 0) from--;        // slow frames: use the one before, whatever its age
      riseSpeed = t > pastT[from] ? (pastY[from] - cy) * perWidth * 1000 / (t - pastT[from]) : 0;
      if (cy < stillMin) stillMin = cy;
      if (cy > stillMax) stillMax = cy;
      if (stillSince < 0 || (stillMax - stillMin) * perWidth > REST_RANGE) { stillSince = t; stillMin = cy; stillMax = cy; }
    } else {
      rise = 0; shoulderRise = 0; riseSpeed = 0; stillSince = -1;
    }

    // 3 and 5. Every detector says which of its buttons it wants down.
    obs.t = t; obs.lm = lm; obs.offset = offset; obs.calibrated = calibrated;
    obs.rise = rise; obs.shoulderRise = shoulderRise; obs.riseSpeed = riseSpeed;
    obs.inJump = obs.airborne; obs.airborne = false; obs.handsUp = false;
    obs.scale = scale; obs.shape = shapeOf(frame); obs.world = view.world;
    obs.widthRatio = calibrated && restWidth > 0 ? sw / restWidth : 1;
    obs.wasJumping = obs.jumping;
    obs.running = false; obs.jumping = false; obs.crouched = false; obs.guardPose = false; obs.handsTogether = false;
    for (const detector of detectors) {
      if (calibrated || !detector.needsCalibration) detector.update(obs, s, want);
      else for (const button of detector.buttons) want[button] = false;
    }
    const mine = epoch;
    applyButtons();

    if (calibrated && epoch === mine) {
      // 4. The same movement as an analog stick.
      const axis = offset / s.axisRange;
      controller.setAxis('x', axis > 1 ? 1 : axis < -1 ? -1 : axis, source);
      // 6. Slow re-centring: near the middle, the middle follows the player.
      if (s.recenterTauMs > 0 && Math.abs(offset) < s.recenterZone && epoch === mine) {
        neutralX += (cx - neutralX) * (1 - Math.exp(-dt / s.recenterTauMs));
      }
      // 6b. The resting height follows too (walking nearer or farther moves the hips in the picture), but
      // never during a jump. Near rest it follows slowly. Once the body has stood at one height for a
      // second it follows four times quicker, from any height: that is somebody standing at a new
      // distance, not a dip or a flight.
      // ...and never while a squat is held (DOWN): that height is not a new place to stand.
      if (s.recenterTauMs > 0 && !obs.airborne && !obs.crouched && epoch === mine) {
        const tau = stillSince >= 0 && t - stillSince >= SETTLE_MS ? s.recenterTauMs / 4
          : Math.abs(rise) < Math.min(s.recenterZone, s.jumpThreshold / 2) ? s.recenterTauMs : 0;
        if (tau > 0) {
          const follow = 1 - Math.exp(-dt / tau);
          neutralY += (cy - neutralY) * follow;
          neutralShoulderY += (sy - neutralShoulderY) * follow;
          restWidth += (sw - restWidth) * follow;
        }
      }
    }
    emitDebug(frame);
  }

  function start() {
    if (unsubscribe) return;
    seen = false;
    present = false;
    recalibrateOnFound = true;
    unsubscribe = tracker.on('frame', onFrame);
  }

  function stop() {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    seen = false;
    present = false;
    dropButtons();
    if (pending) {
      const cancelled = pending;
      pending = null;
      const err = new Error('Motion was stopped before calibration finished.');
      err.code = 'stopped';
      cancelled.reject(err);
    }
  }

  function tick(t) {
    if (unsubscribe && present && t - lastUsableT >= settings.lostAfterMs) { lastT = t; lose(t); }
  }

  return {
    start, stop, calibrate, on, tick, settings,
    get status() { return status(); },
  };
}
