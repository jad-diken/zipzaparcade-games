// MediaPipe Pose: the 33-point indices that matter to this project. No imports.
// Names are anatomical (the player's own left and right), whatever the mirroring.

export const LM = Object.freeze({ NOSE:0, L_SHOULDER:11, R_SHOULDER:12, L_ELBOW:13, R_ELBOW:14, L_WRIST:15,
  R_WRIST:16, L_HIP:23, R_HIP:24, L_KNEE:25, R_KNEE:26, L_ANKLE:27, R_ANKLE:28 });

/** Number of landmarks in a frame. */
export const LM_COUNT = 33;

/** Index pairs to join when drawing a skeleton (MediaPipe's standard 35 pose connections). */
export const CONNECTIONS = Object.freeze([
  // face
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  // shoulders and torso
  [11, 12], [11, 23], [12, 24], [23, 24],
  // player's left arm and hand
  [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  // player's right arm and hand
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  // player's left leg and foot
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  // player's right leg and foot
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
].map(Object.freeze));
