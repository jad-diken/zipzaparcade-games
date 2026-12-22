// Tracker: a video source (camera by default) in, a stream of body-landmark frames out.
// Knows nothing about buttons or games. Contract: docs/CONTRACTS.md section 2 and ruling 7.4.
//
// To swap the pose model: pass `model` ('lite', 'full', or a URL to any MediaPipe pose .task file).
// To swap the camera: pass `deviceId`, or hand in any `source` (MediaStream or HTMLVideoElement).
// To swap the whole detector: only loadLandmarker() and detect() below touch MediaPipe.

import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.js';
import { createPeopleSlots, measureBody } from './people.js';

/** Vendored models, by short name. */
export const MODELS = Object.freeze({
  lite: '../vendor/mediapipe/pose_landmarker_lite.task',
  full: '../vendor/mediapipe/pose_landmarker_full.task',
});
const DEFAULT_WASM = '../vendor/mediapipe/wasm';
const STATS_WINDOW_MS = 1000;
const SOURCE_TIMEOUT_MS = 10000;

/** @typedef {{x:number, y:number, z:number, visibility:number}} Landmark */
/** @typedef {Object} LandmarkFrame
 *  @property {number} t                    when the video frame was grabbed, before inference
 *  @property {Landmark[]|null} landmarks   33 entries, or null = no person
 *  @property {Landmark[]|null} [worldLandmarks]   metres, origin at hip centre; x negated when mirrored
 *  @property {number} confidence           0..1, mean visibility of 11, 12, 23, 24; 0 when no person
 *  @property {number} videoWidth   @property {number} videoHeight   @property {boolean} mirrored
 *  @property {{landmarks:Landmark[]|null, worldLandmarks:Landmark[]|null, confidence:number}[]} [people]
 *      only with `maxPeople` above 1: always `maxPeople` entries, left to right across the picture as the
 *      shell shows it (people[0] = smallest x in these frames = the person on the left of the screen = player
 *      1); an entry with `landmarks: null` is a player who is not in view. Each person keeps their entry from
 *      frame to frame (see tracking/people.js). `landmarks` / `worldLandmarks` / `confidence` above are
 *      people[0], so with two players they are null while only player 2 is in view. */

function codedError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

function cameraError(cause) {
  const name = cause && cause.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return codedError('camera-denied', 'Camera permission was refused.', cause);
  }
  // NotFoundError, OverconstrainedError, NotReadableError, AbortError: no usable camera.
  return codedError('camera-missing', `No usable camera (${name || 'unknown error'}).`, cause);
}

function gpuAvailable() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

// Tasks Vision 1.5.0 keeps usage counters per task and POSTs them to a Google logging endpoint
// (after about 30 s of running, and again on close()). This project must not talk to the network,
// so the sender is found by shape (the bundle is minified) and switched off: with `error` set it
// neither queues nor sends, and close() clears its 60 s timer.
function disableUsageLogging(task) {
  let found = false;
  for (const key of Object.keys(task)) {
    const counters = task[key];
    if (!counters || typeof counters !== 'object' || ArrayBuffer.isView(counters)) continue;
    let names;
    try { names = Object.keys(counters); } catch { continue; }
    for (const name of names) {
      const sender = counters[name];
      if (sender && typeof sender === 'object' && typeof sender.flush === 'function'
          && typeof sender.close === 'function') {
        sender.error = new Error('usage logging disabled');
        try { sender.close(); } catch { /* nothing to send */ }
        found = true;
      }
    }
  }
  return found;
}

/** Fixed-size ring of the last second of frames; means are recomputed on push (at most `capacity` adds). */
function createRollingStats(stats) {
  const capacity = 256;
  const ts = new Float64Array(capacity);
  const inference = new Float64Array(capacity);
  const latency = new Float64Array(capacity);
  const camera = new Float64Array(capacity);
  let head = 0;
  let length = 0;
  return {
    push(t, inferenceMs, latencyMs, cameraMs) {
      if (length === capacity) { head = (head + 1) % capacity; length--; }
      const at = (head + length) % capacity;
      ts[at] = t; inference[at] = inferenceMs; latency[at] = latencyMs; camera[at] = cameraMs;
      length++;
      while (length > 1 && ts[head] < t - STATS_WINDOW_MS) { head = (head + 1) % capacity; length--; }
      let sumInference = 0, sumLatency = 0, sumCamera = 0, cameraCount = 0;
      for (let i = 0; i < length; i++) {
        const j = (head + i) % capacity;
        sumInference += inference[j];
        sumLatency += latency[j];
        if (camera[j] >= 0) { sumCamera += camera[j]; cameraCount++; }
      }
      const span = t - ts[head];
      stats.fps = length > 1 && span > 0 ? ((length - 1) * 1000) / span : 0;
      stats.inferenceMs = sumInference / length;
      stats.latencyMs = sumLatency / length;
      stats.cameraMs = cameraCount ? sumCamera / cameraCount : null;
    },
    reset() {
      head = 0; length = 0;
      stats.fps = 0; stats.inferenceMs = 0; stats.latencyMs = 0; stats.cameraMs = null;
    },
  };
}

/** @param {{mirrored?:boolean, width?:number, height?:number, targetFps?:number, deviceId?:string|null,
 *           model?:string, wasm?:string, delegate?:'GPU'|'CPU',
 *           source?:MediaStream|HTMLVideoElement, maxPeople?:number}} [options]
 *  Defaults: mirrored true, 640x480, 30 fps, delegate 'GPU' falling back to 'CPU', model 'lite'
 *  ('../vendor/mediapipe/pose_landmarker_lite.task'), wasm '../vendor/mediapipe/wasm'; both paths are
 *  resolved against this module's URL so they work from any page. `source`, when given, is used instead
 *  of opening a camera, and the tracker never stops tracks (or pauses a video) it did not open.
 *  `maxPeople` (default 1: one pose, frames exactly as before) asks the model for that many poses and adds
 *  `people` to every frame (ruling 15.3). Two poses cost more inference time: see tracking/FINDINGS.md.
 *  Beyond the contract: `info` (what actually ended up in use), `stats.cameraMs`, `destroy()`. */
export function createTracker(options = {}) {
  const mirrored = options.mirrored !== false;
  const width = options.width || 640;
  const height = options.height || 480;
  const targetFps = options.targetFps || 30;
  const deviceId = options.deviceId || null;
  const requestedDelegate = options.delegate === 'CPU' ? 'CPU' : 'GPU';
  const modelUrl = new URL(MODELS[options.model] || options.model || MODELS.lite, import.meta.url).href;
  const wasmUrl = new URL(options.wasm || DEFAULT_WASM, import.meta.url).href.replace(/\/+$/, '');
  const source = options.source || null;
  const maxPeople = Math.max(1, Math.min(4, Math.floor(options.maxPeople) || 1));
  // watchOthers: ask the model for one pose more than there are players, and report whoever is not a player
  // in frame.others. The shell uses it to hold the game when somebody walks into the play space.
  const watchOthers = !!options.watchOthers;
  const slots = maxPeople > 1 || watchOthers ? createPeopleSlots(maxPeople) : null;
  const sourceIsVideo = typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement;

  const video = sourceIsVideo ? source : document.createElement('video');
  if (!sourceIsVideo) {
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
  }

  const stats = { fps: 0, inferenceMs: 0, latencyMs: 0, cameraMs: null };
  const rolling = createRollingStats(stats);
  const info = {
    delegate: null,                     // 'GPU' | 'CPU': what is actually running
    requestedDelegate,
    fallbackReason: null,               // why GPU was not used, when it was asked for
    model: modelUrl,
    modelName: modelUrl.slice(modelUrl.lastIndexOf('/') + 1),
    wasm: wasmUrl,
    modelLoadMs: null,                  // wasm runtime + model fetch + graph build
    firstInferenceMs: null,             // the first detect call (includes GPU shader warm-up)
    loop: null,                         // 'video-frame' | 'animation-frame'
    source: source ? (sourceIsVideo ? 'video' : 'stream') : 'camera',
    cameraLabel: null,
    deviceId: null,
    videoWidth: 0,
    videoHeight: 0,
    usageLoggingDisabled: null,
    maxPeople,
    watchOthers,
  };

  const listeners = { frame: new Set(), error: new Set() };
  let running = false;
  let generation = 0;                   // bumped by stop(); a start() that sees it change gives up
  let startPromise = null;
  let landmarker = null;
  let landmarkerPromise = null;
  let modelBytes = null;
  let ownedStream = null;               // a camera stream this tracker opened (and must stop)
  let attachedStream = false;           // we set video.srcObject ourselves
  let watchedTracks = [];
  let frameHandle = 0;
  let lastMediaTime = -1;
  let lastTimestamp = 0;
  let lastProcessedT = -Infinity;
  const minFrameGapMs = 750 / targetFps;   // three quarters of the target interval, to ride out timing wobble
  let rebuilding = false;

  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown tracker event: ${type}`);
    set.add(fn);
    return () => { set.delete(fn); };
  }

  function emit(type, payload) {
    for (const fn of listeners[type]) {
      try { fn(payload); } catch (err) { console.error(`[tracker] ${type} listener threw`, err); }
    }
  }

  // ---- model ---------------------------------------------------------------------------------

  async function createLandmarker(fileset, delegate) {
    const task = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: modelBytes, delegate },
      runningMode: 'VIDEO',
      numPoses: maxPeople + (watchOthers ? 1 : 0),
    });
    info.usageLoggingDisabled = disableUsageLogging(task);
    return task;
  }

  async function loadLandmarker(order) {
    const began = performance.now();
    let fileset;
    try {
      const response = await fetch(modelUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${modelUrl}`);
      modelBytes = new Uint8Array(await response.arrayBuffer());
      fileset = await FilesetResolver.forVisionTasks(wasmUrl);
    } catch (err) {
      throw codedError('model-load-failed', `Could not fetch the pose model: ${err.message}`, err);
    }
    let lastError = null;
    for (const delegate of order) {
      try {
        const task = await createLandmarker(fileset, delegate);
        info.delegate = delegate;
        info.modelLoadMs = performance.now() - began;
        info.firstInferenceMs = null;
        return task;
      } catch (err) {
        lastError = err;
        if (delegate === 'GPU') info.fallbackReason = `GPU delegate failed to start: ${err && err.message}`;
      }
    }
    const reason = (lastError && lastError.message) || `the wasm runtime did not load from ${wasmUrl}`;
    throw codedError('model-load-failed', `Could not start the pose model: ${reason}`, lastError);
  }

  function ensureLandmarker() {
    if (landmarker) return Promise.resolve(landmarker);
    if (!landmarkerPromise) {
      let order = ['CPU'];
      if (requestedDelegate === 'GPU') {
        if (gpuAvailable()) order = ['GPU', 'CPU'];
        else info.fallbackReason = 'WebGL2 is not available';
      }
      landmarkerPromise = loadLandmarker(order).then(
        (task) => { landmarker = task; landmarkerPromise = null; return task; },
        (err) => { landmarkerPromise = null; throw err; },
      );
    }
    return landmarkerPromise;
  }

  // ---- video source --------------------------------------------------------------------------

  async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw codedError('camera-missing', 'This page cannot reach a camera (needs https or localhost).');
    }
    const constraints = {
      audio: false,
      video: {
        width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: targetFps },
        // No camera chosen: the one facing the player (a phone's front camera; a laptop has only that one).
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
      },
    };
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      throw cameraError(err);
    }
  }

  function waitForFirstFrame() {
    if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (err) => {
        clearTimeout(timer);
        video.removeEventListener('loadeddata', check);
        video.removeEventListener('resize', check);
        if (err) reject(err); else resolve();
      };
      const check = () => { if (video.readyState >= 2 && video.videoWidth > 0) done(); };
      const timer = setTimeout(() => done(codedError('camera-missing',
        'The video source produced no picture within 10 s.')), SOURCE_TIMEOUT_MS);
      video.addEventListener('loadeddata', check);
      video.addEventListener('resize', check);
    });
  }

  function onTrackEnded() {
    if (!running) return;
    stop();
    emit('error', codedError('camera-missing', 'The video source ended (camera unplugged or stream stopped).'));
  }

  /** Opens the camera (or adopts `source`) and resolves once the video element has a picture. */
  async function openSource(myGeneration) {
    let stream = null;
    if (!source) {
      stream = await openCamera();
      if (generation !== myGeneration) { for (const track of stream.getTracks()) track.stop(); return; }
      ownedStream = stream;
    } else if (!sourceIsVideo) {
      stream = source;
    }
    if (stream) {
      video.srcObject = stream;
      attachedStream = true;
      watchedTracks = stream.getVideoTracks();
      for (const track of watchedTracks) track.addEventListener('ended', onTrackEnded);
      const settings = watchedTracks[0] && watchedTracks[0].getSettings ? watchedTracks[0].getSettings() : {};
      info.cameraLabel = (watchedTracks[0] && watchedTracks[0].label) || null;
      info.deviceId = settings.deviceId || null;
    }
    if (video.paused) {
      try { await video.play(); } catch { /* an interrupted play() still delivers frames, or times out below */ }
    }
    await waitForFirstFrame();
  }

  function releaseSource() {
    for (const track of watchedTracks) track.removeEventListener('ended', onTrackEnded);
    watchedTracks = [];
    if (ownedStream) {
      for (const track of ownedStream.getTracks()) track.stop();
      ownedStream = null;
    }
    if (attachedStream) {
      video.srcObject = null;
      attachedStream = false;
    }
  }

  // ---- frame loop ----------------------------------------------------------------------------
  // One callback is pending at a time and inference is synchronous, so frames are never queued:
  // whatever the camera delivered while a frame was being processed is simply skipped.

  const useVideoFrames = typeof video.requestVideoFrameCallback === 'function';

  function schedule() {
    frameHandle = useVideoFrames
      ? video.requestVideoFrameCallback(onVideoFrame)
      : requestAnimationFrame(onAnimationFrame);
  }

  function cancelScheduled() {
    if (!frameHandle) return;
    if (useVideoFrames) video.cancelVideoFrameCallback(frameHandle);
    else cancelAnimationFrame(frameHandle);
    frameHandle = 0;
  }

  function onVideoFrame(now, metadata) {
    frameHandle = 0;
    if (!running) return;
    // presentationTime is when the browser handed this frame over for display: the grab time.
    const presented = metadata && metadata.presentationTime;
    const t = presented > 0 && presented <= now && now - presented < 250 ? presented : now;
    const captured = metadata && metadata.captureTime;
    // Re-arm before the (blocking) inference: a frame that arrives meanwhile is then picked up at the
    // next paint. Re-arming afterwards misses it and waits a whole extra frame (measured: 30 -> 18-24 fps).
    schedule();
    process(t, captured > 0 && captured <= t ? t - captured : -1);
  }

  function onAnimationFrame() {
    frameHandle = 0;
    if (!running) return;
    schedule();
    if (video.readyState >= 2 && video.currentTime !== lastMediaTime) {
      lastMediaTime = video.currentTime;
      process(performance.now(), -1);
    }
  }

  function process(t, cameraMs) {
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    if (!landmarker || rebuilding || video.readyState < 2 || !videoWidth) return;
    // targetFps is also a ceiling: a faster source (a 60 fps camera, say) has its extra frames skipped.
    if (t - lastProcessedT < minFrameGapMs) return;
    lastProcessedT = t;

    // MediaPipe needs strictly increasing timestamps.
    const timestamp = t > lastTimestamp ? t : lastTimestamp + 1;
    lastTimestamp = timestamp;

    const began = performance.now();
    let result;
    try {
      result = landmarker.detectForVideo(video, timestamp);
    } catch (err) {
      onInferenceError(err);
      return;
    }
    const inferenceMs = performance.now() - began;
    if (info.firstInferenceMs === null) info.firstInferenceMs = inferenceMs;

    const found = result.landmarks && result.landmarks.length > 0 ? result.landmarks[0] : null;
    let landmarks = null;
    let worldLandmarks = null;
    let confidence = 0;
    if (found && found.length >= 33) {
      landmarks = found;                // MediaPipe allocates these per call; mirror them in place
      worldLandmarks = (result.worldLandmarks && result.worldLandmarks[0]) || null;
      if (mirrored) {
        for (let i = 0; i < landmarks.length; i++) landmarks[i].x = 1 - landmarks[i].x;
        if (worldLandmarks) for (let i = 0; i < worldLandmarks.length; i++) worldLandmarks[i].x = -worldLandmarks[i].x;
      }
      confidence = (landmarks[11].visibility + landmarks[12].visibility
        + landmarks[23].visibility + landmarks[24].visibility) / 4;
    }

    info.videoWidth = videoWidth;
    info.videoHeight = videoHeight;
    if (!slots) {
      rolling.push(t, inferenceMs, performance.now() - t, cameraMs);
      emit('frame', { t, landmarks, worldLandmarks, confidence, videoWidth, videoHeight, mirrored });
      return;
    }

    // Several people: every pose found (the first is already mirrored above), each kept in its own slot.
    const bodies = [];
    const poses = result.landmarks || [];
    for (let p = 0; p < poses.length; p++) {
      const pose = poses[p];
      if (!pose || pose.length < 33) continue;
      const world = (result.worldLandmarks && result.worldLandmarks[p]) || null;
      if (mirrored && p > 0) {
        for (let i = 0; i < pose.length; i++) pose[i].x = 1 - pose[i].x;
        if (world) for (let i = 0; i < world.length; i++) world[i].x = -world[i].x;
      }
      bodies.push(measureBody(pose, world));
    }
    const people = slots.update(t, bodies);
    rolling.push(t, inferenceMs, performance.now() - t, cameraMs);
    emit('frame', { t, landmarks: people[0].landmarks, worldLandmarks: people[0].worldLandmarks,
                    confidence: people[0].confidence, videoWidth, videoHeight, mirrored, people,
                    ...(watchOthers ? { others: slots.others() } : {}) });
  }

  /** A GPU graph that dies mid-run is rebuilt once on the CPU; anything else stops the tracker. */
  function onInferenceError(err) {
    const failed = landmarker;
    landmarker = null;
    try { if (failed) failed.close(); } catch { /* already broken */ }
    if (info.delegate !== 'GPU') {
      stop();
      emit('error', codedError('model-load-failed', `Pose inference failed: ${err && err.message}`, err));
      return;
    }
    info.fallbackReason = `GPU inference failed: ${err && err.message}`;
    rebuilding = true;
    const myGeneration = generation;
    FilesetResolver.forVisionTasks(wasmUrl)
      .then((fileset) => createLandmarker(fileset, 'CPU'))
      .then((task) => {
        landmarker = task;
        info.delegate = 'CPU';
        rebuilding = false;
        if (running && generation === myGeneration && !frameHandle) schedule();
      })
      .catch((cause) => {
        rebuilding = false;
        stop();
        emit('error', codedError('model-load-failed', 'Pose inference failed on GPU and on CPU.', cause));
      });
  }

  // ---- lifecycle -----------------------------------------------------------------------------

  async function doStart(myGeneration) {
    const model = ensureLandmarker();
    model.catch(() => {});              // reported below; never an unhandled rejection
    try {
      await openSource(myGeneration);
      await model;
    } catch (err) {
      if (generation !== myGeneration) return;   // stop() was called while starting: nothing to report
      releaseSource();
      throw err;
    }
    if (generation !== myGeneration) return;   // stop() was called while starting
    rolling.reset();
    if (slots) slots.reset();
    lastMediaTime = -1;
    info.loop = useVideoFrames ? 'video-frame' : 'animation-frame';
    running = true;
    schedule();
  }

  function start() {
    if (running) return Promise.resolve();
    if (startPromise) return startPromise;
    const myGeneration = generation;
    const attempt = doStart(myGeneration).finally(() => {
      if (startPromise === attempt) startPromise = null;
    });
    startPromise = attempt;
    return attempt;
  }

  function stop() {
    generation++;
    startPromise = null;
    running = false;
    cancelScheduled();
    releaseSource();
    rolling.reset();
  }

  /** stop() keeps the loaded model for a fast restart; destroy() also frees it. */
  function destroy() {
    stop();
    const task = landmarker;
    landmarker = null;
    modelBytes = null;
    info.delegate = null;
    if (task) { try { task.close(); } catch { /* already closed */ } }
  }

  return {
    start, stop, on, destroy,
    video, stats, info,
    get running() { return running; },
  };
}
