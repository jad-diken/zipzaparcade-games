// People slots: which detected body is which player, frame after frame. No imports, no DOM (Node can test it).
//
// The pose model returns the bodies it finds in no particular order, and the order can change from one frame
// to the next. A game needs "player 1" to stay the same child. So each body is kept in a slot:
//
//   - Slots are ordered left to right by the bodies' x AS EMITTED by the tracker. With the default
//     `mirrored: true` that x is already flipped (x = 1 - raw x) and the shell shows the preview flipped the
//     same way (scaleX(-1)), so slot 0 is the person on the LEFT OF THE PICTURE ON THE SCREEN, which is also
//     the person standing on the left as the players themselves see the room, like in a mirror. (In the raw,
//     unflipped camera image that person is on the right.) With `mirrored: false` it is still the person on
//     the left of the picture as shown.
//   - A body keeps its slot by nearness: each frame every body goes to the slot whose last known position is
//     nearest. One noisy frame cannot swap two people, because nobody is re-sorted by x frame by frame.
//   - If two people really change places, they are out of order; once that has lasted SWAP_AFTER_MS with a
//     clear gap between them, the two slots are swapped (and each motion sees its player jump and
//     recalibrates). That is the only way a tracked body changes slot.
//   - A slot remembers where its body was for FORGET_AFTER_MS after losing it, so a short dropout gives the
//     slot back to the same person. A newcomer takes a free slot on the correct side of whoever is already
//     there; somebody alone in the picture takes the slot of the part of the picture they stand in (left half
//     = slot 0 for two players), so player 2 can step in first and still be player 2.
//   - Two "bodies" standing in the same place are one person found twice: the less confident one is dropped.

export const SWAP_AFTER_MS = 400;
export const FORGET_AFTER_MS = 1000;
const SWAP_GAP = 0.3;            // "clearly out of order": centres this many shoulder widths apart
const SAME_BODY = 0.5;           // two centres nearer than this many shoulder widths are one person
const MIN_WIDTH = 0.02;

const EMPTY = Object.freeze({ landmarks: null, worldLandmarks: null, confidence: 0 });

/** Centre x, shoulder width and confidence of one pose (33 landmarks, already mirrored if the tracker mirrors). */
export function measureBody(landmarks, worldLandmarks = null) {
  const a = landmarks[11], b = landmarks[12], c = landmarks[23], d = landmarks[24];
  return {
    landmarks, worldLandmarks,
    confidence: (a.visibility + b.visibility + c.visibility + d.visibility) / 4,
    x: (a.x + b.x + c.x + d.x) / 4,
    width: Math.max(MIN_WIDTH, Math.abs(a.x - b.x)),
  };
}

/** @param {number} maxPeople  how many slots (2 for two players) */
export function createPeopleSlots(maxPeople) {
  const count = Math.max(1, Math.floor(maxPeople) || 1);
  // x: last known centre, or null when the slot has forgotten its body. seenT: when it was last seen.
  const slots = Array.from({ length: count }, () => ({ x: null, width: MIN_WIDTH, seenT: -Infinity, body: null }));
  const wrongSince = new Map();  // "i,j" -> since when slots i < j have been out of left-to-right order
  let unplaced = [];             // last frame's bodies that got no slot: people who are not players

  function reset() {
    for (const slot of slots) { slot.x = null; slot.seenT = -Infinity; slot.body = null; }
    wrongSince.clear();
    unplaced = [];
  }

  /**
   * @param {number} t
   * @param {ReturnType<typeof measureBody>[]} bodies   this frame's poses, any order
   * @returns {{landmarks:object[]|null, worldLandmarks:object[]|null, confidence:number}[]}  one entry per slot
   */
  function update(t, bodies) {
    // One person found twice: keep the more confident pose.
    const found = [];
    for (const body of [...bodies].sort((p, q) => q.confidence - p.confidence)) {
      if (!found.some((kept) => Math.abs(kept.x - body.x) < SAME_BODY * Math.max(kept.width, body.width))) found.push(body);
    }
    for (const slot of slots) {
      slot.body = null;
      if (slot.x !== null && t - slot.seenT > FORGET_AFTER_MS) slot.x = null;
    }

    // Nearest first: every (remembered slot, body) pair by distance, each slot and body used once. So the
    // body that moved least keeps its slot, and a pose that leapt for one frame cannot push it out.
    const pairs = [];
    for (let i = 0; i < count; i++) {
      if (slots[i].x === null) continue;
      for (const body of found) pairs.push({ i, body, distance: Math.abs(body.x - slots[i].x) });
    }
    pairs.sort((p, q) => p.distance - q.distance);
    const taken = new Set();
    for (const { i, body } of pairs) {
      if (slots[i].body || taken.has(body)) continue;
      slots[i].body = body;
      taken.add(body);
    }

    // Newcomers, left to right, into free slots.
    const placed = new Set(slots.map((slot) => slot.body).filter(Boolean));
    // (One slot only: the biggest body first, so the player is the one nearest the camera, not a passer-by.)
    const newcomers = found.filter((body) => !placed.has(body))
      .sort(count === 1 ? (p, q) => q.width - p.width : (p, q) => p.x - q.x);
    for (const body of newcomers) {
      const free = [];
      for (let i = 0; i < count; i++) if (slots[i].x === null && !slots[i].body) free.push(i);
      if (!free.length) break;                                  // more bodies than slots: the extra one is ignored
      const others = slots.map((slot, i) => ({ i, x: slot.body ? slot.body.x : slot.x })).filter((o) => o.x !== null);
      let choice;
      if (!others.length) {
        const waiting = newcomers.length - newcomers.indexOf(body);          // bodies still to place, this one included
        const byHalf = Math.min(count - 1, Math.max(0, Math.floor(body.x * count)));
        // Alone: the slot of the part of the picture they stand in. Several at once: simply left to right.
        choice = newcomers.length > 1 ? free[Math.max(0, free.length - waiting)] : byHalf;
        if (!free.includes(choice)) choice = free[0];
      } else {
        // On the correct side of everybody already there, if such a slot is free.
        const leftOf = others.filter((o) => o.x > body.x).map((o) => o.i);
        const rightOf = others.filter((o) => o.x <= body.x).map((o) => o.i);
        const fits = free.filter((i) => leftOf.every((o) => i < o) && rightOf.every((o) => i > o));
        choice = fits.length ? fits[0] : free[0];
      }
      slots[choice].body = body;
    }

    for (const slot of slots) {
      if (slot.body) { slot.x = slot.body.x; slot.width = slot.body.width; slot.seenT = t; }
    }
    unplaced = found.filter((body) => !slots.some((slot) => slot.body === body));

    // Two people who changed places and stayed that way swap slots.
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const key = `${i},${j}`;
        const a = slots[i], b = slots[j];
        if (!a.body || !b.body) continue;                        // one of them unseen: no news either way
        if (a.x <= b.x + SWAP_GAP * (a.width + b.width) / 2) { wrongSince.delete(key); continue; }
        if (!wrongSince.has(key)) { wrongSince.set(key, t); continue; }
        if (t - wrongSince.get(key) < SWAP_AFTER_MS) continue;
        slots[i] = b; slots[j] = a;
        wrongSince.clear();
      }
    }

    return slots.map((slot) => (slot.body
      ? { landmarks: slot.body.landmarks, worldLandmarks: slot.body.worldLandmarks, confidence: slot.body.confidence }
      : EMPTY));
  }

  /** Bodies in the last frame that are nobody's player (only seen when the model is asked for more poses than slots). */
  function others() {
    return unplaced.map((body) => ({ landmarks: body.landmarks, confidence: body.confidence }));
  }

  return { update, reset, others };
}
