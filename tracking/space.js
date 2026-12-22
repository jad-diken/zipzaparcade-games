// Play-space watch: is somebody who is not a player standing where the players move? No imports, no DOM.
//
// A child punching, jumping and stepping sideways needs clear space. The tracker (watchOthers) reports every
// body that is not a player; this decides which of them are IN the play space and which are only in the
// picture, such as the family on the sofa behind the player. The shell holds the game while it says yes.
//
// Somebody is in the play space when they are about as near to the camera as a player:
//   - their upper body is at least NEAR_SIZE times a player's (a person of any age standing level with the
//     player or in front of them), or
//   - their feet are in the picture and stand at least as low in it as a player's feet, give or take
//     FLOOR_SLACK (a small child level with the player: a short body, but on the same strip of floor).
// A person further back is smaller AND their feet are higher in the picture, so neither rule fires.
//
// The pose model sometimes finds one person twice, most often with the arms raised: a second body of the
// same size in the same place. That is the player, not a visitor (sameBody).
//
// It takes CONFIRM_MS of that before the answer turns yes (a pose that flickers in for a frame is nothing),
// and CLEAR_MS without it before it turns back to no (the game should not restart under somebody's feet).

export const SPACE_DEFAULTS = Object.freeze({
  nearSize: 0.7,        // other's upper-body length / player's
  floorSlack: 0.06,     // picture heights
  minConfidence: 0.5,
  sameWithin: 1.0,      // the same person seen twice: centres this close (player's shoulder widths)...
  sameSize: 0.3,        // ...upper bodies within this share of each other, shoulders at about the same height
  confirmMs: 300,
  clearMs: 1200,
});

const SHOULDER_L = 11, SHOULDER_R = 12, HIP_L = 23, HIP_R = 24, ANKLE_L = 27, ANKLE_R = 28;

/** Upper-body length (shoulders to hips, in picture heights) and where the feet are, or null when unseen. */
export function measureStance(landmarks, minVisibility = 0.5) {
  if (!landmarks || landmarks.length < 33) return null;
  const a = landmarks[SHOULDER_L], b = landmarks[SHOULDER_R], c = landmarks[HIP_L], d = landmarks[HIP_R];
  const confidence = (a.visibility + b.visibility + c.visibility + d.visibility) / 4;
  // Length, not just height: it stays the same when the person leans or bends.
  const upper = Math.hypot((a.x + b.x) / 2 - (c.x + d.x) / 2, (a.y + b.y) / 2 - (c.y + d.y) / 2);
  let feet = null;
  for (const ankle of [landmarks[ANKLE_L], landmarks[ANKLE_R]]) {
    if (ankle.visibility >= minVisibility && ankle.y <= 1) feet = Math.max(feet ?? -Infinity, ankle.y);
  }
  return { upper, feet, confidence, x: (a.x + b.x + c.x + d.x) / 4, width: Math.abs(a.x - b.x), shoulderY: (a.y + b.y) / 2 };
}

/** Is `other` just the model's second copy of `player`? Same place, same size, same height in the picture. */
export function sameBody(other, player, settings = SPACE_DEFAULTS) {
  const reach = settings.sameWithin * Math.max(player.width, other.width, 0.02);
  return Math.abs(other.x - player.x) < reach
    && Math.abs(other.upper - player.upper) <= settings.sameSize * player.upper
    && Math.abs(other.shoulderY - player.shoulderY) <= 0.5 * player.upper;
}

/** Is `other` in the play space of any of `players`? All three are measureStance() results. */
export function inPlaySpace(other, players, settings = SPACE_DEFAULTS) {
  if (!other || other.confidence < settings.minConfidence) return false;
  for (const player of players) {
    if (!player || player.confidence < settings.minConfidence || !(player.upper > 0)) continue;
    if (sameBody(other, player, settings)) return false;
    if (other.upper >= settings.nearSize * player.upper) return true;
    if (other.feet !== null && player.feet !== null && other.feet >= player.feet - settings.floorSlack) return true;
  }
  return false;
}

/** @param {Partial<typeof SPACE_DEFAULTS>} [options] */
export function createSpaceWatch(options = {}) {
  const settings = { ...SPACE_DEFAULTS, ...options };
  let crowded = false;
  let since = null;        // when the opposite of `crowded` was first seen without a break
  let lastT = -Infinity;

  /**
   * @param {{t:number, people?:{landmarks:object[]|null}[], landmarks?:object[]|null, others?:{landmarks:object[]}[]}} frame
   * @returns {boolean} true while somebody who is not a player is in the play space
   */
  function update(frame) {
    const t = frame.t;
    if (t - lastT > 1000) since = null;                       // a gap in the frames proves nothing either way
    lastT = t;
    const bodies = Array.isArray(frame.people) ? frame.people.map((p) => p && p.landmarks) : [frame.landmarks];
    const players = bodies.map((lm) => measureStance(lm, settings.minConfidence)).filter(Boolean);
    const now = players.length > 0
      && (frame.others || []).some((o) => inPlaySpace(measureStance(o.landmarks, settings.minConfidence), players, settings));
    if (now === crowded) { since = null; return crowded; }
    if (since === null) since = t;
    if (t - since >= (now ? settings.confirmMs : settings.clearMs)) { crowded = now; since = null; }
    return crowded;
  }

  function reset() { crowded = false; since = null; lastT = -Infinity; }

  return { update, reset, get crowded() { return crowded; }, settings };
}

// Two players standing shoulder to shoulder (ruling 19). The pose model then finds only one of them in each
// frame, now this one, now that one, so each player is seen about half the time with holes of up to half a
// second, and no movement can be read. What it looks like from here: exactly one body per frame, and the
// slot it sits in keeps changing. One person walking out as another walks in changes it once, not many times.
export const APART_DEFAULTS = Object.freeze({
  switches: 4,           // this many changes of "the only body seen"...
  windowMs: 2000,        // ...within this long: the two are too close to tell apart
  clearMs: 1500,         // and this long without a change: they are apart again (or one has left)
});

/** @param {Partial<typeof APART_DEFAULTS>} [options] */
export function createApartWatch(options = {}) {
  const settings = { ...APART_DEFAULTS, ...options };
  let last = null;         // the slot that held the only body, the last time there was exactly one
  let changes = [];        // when it changed
  let close = false;

  /** @param {{t:number, people?:{landmarks:object[]|null}[]}} frame  @returns {boolean} true while too close */
  function update(frame) {
    const people = frame.people || [];
    if (people.length < 2) return false;
    const seen = [];
    people.forEach((p, i) => { if (p && p.landmarks) seen.push(i); });
    if (seen.length === 1) {
      if (last !== null && seen[0] !== last) changes.push(frame.t);
      last = seen[0];
    }
    changes = changes.filter((t) => frame.t - t <= settings.windowMs);
    if (changes.length >= settings.switches) close = true;
    else if (close && (!changes.length || frame.t - changes[changes.length - 1] >= settings.clearMs)) close = false;
    return close;
  }

  function reset() { last = null; changes = []; close = false; }

  return { update, reset, get close() { return close; }, settings };
}
