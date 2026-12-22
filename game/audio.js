// Sidestep Ruins: every sound is synthesized here with WebAudio. No audio files.
// Cues: ui_start, prompt_ok, count_beep, count_go, lane_swish, gem_ping, near_miss_whoosh, hit_thud,
// heart_lost, speed_up, game_over, new_best, jump, land, bump_cleared, plus a drum loop whose tempo follows
// the speed.

//
// A theme may map cue names to sound files (`sounds` in its manifest): those cues then play the file
// instead, through the same mute and unlock rules, and `music` loops quietly during a run in place of
// the drum loop. Files play through plain audio elements, so they need nothing but same-origin media.

const FILE_VOLUME = 0.7;
const MUSIC_VOLUME = 0.2;
const VOICES = 3;             // copies of one file that may overlap

/**
 * @param {{muted?:boolean, sounds?:Record<string,string>, music?:string|null}} [opts]   sounds: cue -> URL
 * @returns {{unlock:()=>void, play:(name:string, value?:number)=>void, drums:(speed:number, on:boolean)=>void,
 *            music:(on:boolean)=>void, setMuted:(m:boolean)=>void, close:()=>void, readonly unlocked:boolean}}
 */
export function createAudio(opts = {}) {
  let muted = !!opts.muted;
  const canPlayFiles = typeof Audio !== 'undefined';
  const fileUrls = canPlayFiles && opts.sounds ? { ...opts.sounds } : {};
  const voices = {};            // cue -> { list: HTMLAudioElement[], next }
  let musicEl = null;
  let musicOn = false;
  let gesture = false;          // unlock() has been called: a real input event has happened
  const objectUrls = [];
  let musicRetryAt = 0;

  // Files are fetched whole and played from memory. A plain URL also works, but a server without range
  // requests (the dev server) gives the browser a stream it cannot seek, so replays and loops may fail.
  function fetchFile(url, use) {
    const direct = () => { if (!closed) use(url); };
    if (typeof fetch !== 'function' || typeof URL === 'undefined' || !URL.createObjectURL) { direct(); return; }
    fetch(url).then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status))))).then((blob) => {
      if (closed) return;
      const local = URL.createObjectURL(blob);
      objectUrls.push(local);
      use(local);
    }).catch(direct);
  }
  let ctx = null;
  let master = null;
  let noise = null;
  let closed = false;
  let nextBeat = 0;
  let beatIndex = 0;
  let drumsOn = false;

  function fileVoices(name) {
    let v = voices[name];
    if (!v) {
      v = voices[name] = { list: [], next: 0 };
      for (let i = 0; i < VOICES; i++) {
        const el = new Audio();
        el.preload = 'auto';
        v.list.push(el);
      }
      fetchFile(fileUrls[name], (src) => { for (const el of v.list) el.src = src; });
    }
    return v;
  }

  function playFile(name, value) {
    const v = fileVoices(name);
    const el = v.list[v.next];
    v.next = (v.next + 1) % v.list.length;
    if (!el.src) return;                                    // still being fetched
    try {
      el.volume = FILE_VOLUME;
      // a streak of coins climbs a semitone a coin, as the synthesized ping does
      const rate = name === 'gem_ping' && value > 1 ? Math.pow(2, Math.min(12, value - 1) / 12) : 1;
      if ('preservesPitch' in el) el.preservesPitch = false;
      el.playbackRate = rate;
      el.currentTime = 0;
      const started = el.play();
      if (started && started.catch) started.catch(() => {});
    } catch { /* not loaded yet, or the browser said no: skip this one */ }
  }

  /** Call every frame: the tune loops while `on`, and waits where it was otherwise. */
  function loadMusic() {
    if (musicEl || !opts.music || !canPlayFiles) return;
    musicEl = new Audio();
    musicEl.loop = true;
    musicEl.preload = 'auto';
    const el = musicEl;
    fetchFile(opts.music, (src) => { el.src = src; });
  }

  function music(on) {
    const want = !!on && !!opts.music && canPlayFiles && gesture && !muted && !closed && !!musicEl && !!musicEl.src;
    if (want === musicOn) return;
    if (want && performance.now() < musicRetryAt) return;
    musicOn = want;
    try {
      if (want) {
        musicEl.volume = MUSIC_VOLUME;
        const started = musicEl.play();
        // refused (no input event yet, or not decodable): try again in a while, not every frame
        if (started && started.catch) started.catch(() => { musicOn = false; musicRetryAt = performance.now() + 2000; });
      } else if (musicEl) {
        musicEl.pause();
      }
    } catch { musicOn = false; }
  }

  function unlock() {
    if (closed) return;
    if (!gesture) {
      gesture = true;
      for (const name of Object.keys(fileUrls)) fileVoices(name);        // start fetching the files
      loadMusic();
    }
    try {
      if (!ctx) {
        const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Ctor) return;
        ctx = new Ctor({ latencyHint: 'interactive' });
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.8;
        master.connect(limiter);
        limiter.connect(ctx.destination);
        noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const data = noise.getChannelData(0);
        let seed = 22222;
        for (let i = 0; i < data.length; i++) {
          seed = (seed * 16807) % 2147483647;
          data[i] = (seed / 2147483647) * 2 - 1;
        }
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (err) {
      console.warn('[game] audio unavailable', err);
      ctx = null;
    }
  }

  const ready = () => ctx && !closed && !muted && ctx.state === 'running';

  /** One enveloped oscillator note. */
  function tone(type, f0, f1, at, dur, gain, attack = 0.005) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), at + dur);
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(gain, at + attack);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(amp);
    amp.connect(master);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  /** One enveloped, filtered noise burst. */
  function hiss(filterType, f0, f1, q, at, dur, gain, attack = 0.005) {
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    src.buffer = noise;
    src.loop = true;
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) filter.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(gain, at + attack);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(filter);
    filter.connect(amp);
    amp.connect(master);
    src.start(at, (at * 0.37) % 0.9);
    src.stop(at + dur + 0.02);
  }

  const CUES = {
    ui_start(t) {
      tone('triangle', 523, 523, t, 0.12, 0.3);
      tone('triangle', 784, 784, t + 0.09, 0.2, 0.3);
    },
    prompt_ok(t) {
      tone('sine', 880, 880, t, 0.1, 0.25);
      tone('sine', 1319, 1319, t + 0.07, 0.22, 0.25);
    },
    count_beep(t) {
      tone('square', 440, 440, t, 0.14, 0.14);
      tone('sine', 440, 440, t, 0.18, 0.25);
    },
    count_go(t) {
      tone('square', 880, 880, t, 0.4, 0.12);
      tone('sine', 880, 880, t, 0.5, 0.25);
      tone('sine', 1319, 1319, t, 0.5, 0.15);
    },
    lane_swish(t) {
      hiss('bandpass', 700, 2600, 1.2, t, 0.11, 0.16, 0.02);
    },
    gem_ping(t, streak = 1) {
      const f = 988 * Math.pow(2, Math.min(12, Math.max(0, streak - 1)) / 12);   // rises a semitone per gem
      tone('sine', f, f, t, 0.22, 0.22, 0.003);
      tone('sine', f * 2, f * 2, t + 0.03, 0.2, 0.1, 0.003);
    },
    near_miss_whoosh(t) {
      hiss('bandpass', 1800, 260, 0.9, t, 0.32, 0.2, 0.06);
    },
    jump(t) {                                   // short rising whoosh
      hiss('bandpass', 420, 2600, 1.1, t, 0.24, 0.2, 0.04);
      tone('sine', 240, 640, t, 0.2, 0.16, 0.01);
    },
    land(t) {                                   // soft thud
      tone('sine', 115, 48, t, 0.16, 0.42, 0.004);
      hiss('lowpass', 480, 110, 0.7, t, 0.09, 0.2, 0.003);
    },
    bump_cleared(t) {
      tone('sine', 1175, 1568, t, 0.16, 0.14, 0.004);
    },
    hit_thud(t) {
      tone('sine', 150, 38, t, 0.32, 0.9, 0.004);
      hiss('lowpass', 900, 120, 0.7, t, 0.22, 0.6, 0.003);
    },
    heart_lost(t) {
      tone('triangle', 494, 494, t + 0.12, 0.16, 0.22);
      tone('triangle', 370, 370, t + 0.26, 0.16, 0.22);
      tone('triangle', 262, 247, t + 0.4, 0.3, 0.22);
    },
    speed_up(t) {
      tone('triangle', 523, 523, t, 0.09, 0.16);
      tone('triangle', 659, 659, t + 0.07, 0.09, 0.16);
      tone('triangle', 784, 784, t + 0.14, 0.09, 0.16);
      tone('triangle', 1047, 1047, t + 0.21, 0.2, 0.18);
      hiss('highpass', 2000, 6000, 0.5, t, 0.4, 0.05, 0.2);
    },
    game_over(t) {
      tone('triangle', 392, 392, t, 0.25, 0.25);
      tone('triangle', 330, 330, t + 0.22, 0.25, 0.25);
      tone('triangle', 262, 262, t + 0.44, 0.25, 0.25);
      tone('triangle', 196, 185, t + 0.66, 0.7, 0.28);
    },
    new_best(t) {
      const notes = [523, 659, 784, 1047, 784, 1047, 1319];
      for (let i = 0; i < notes.length; i++) tone('triangle', notes[i], notes[i], t + i * 0.1, i === notes.length - 1 ? 0.6 : 0.14, 0.24);
      tone('sine', 2093, 2093, t + 0.6, 0.6, 0.08);
    },
  };

  function play(name, value) {
    if (fileUrls[name]) {
      if (gesture && !muted && !closed) playFile(name, value);
      return;
    }
    if (!ready()) return;
    const cue = CUES[name];
    if (!cue) return;
    try { cue(ctx.currentTime + 0.005, value); } catch (err) { console.warn('[game] cue failed', name, err); }
  }

  // Drum loop: a low tom on the beat, a soft shaker between. Scheduled a little ahead from the
  // render loop, so it needs no timer of its own and stops when the game stops being drawn.
  const PATTERN = [1, 0, 2, 0, 1, 1, 2, 0];
  function drums(speed, on) {
    if (opts.music && canPlayFiles) { drumsOn = false; return; }           // the theme brings its own tune
    if (!ready()) { drumsOn = false; return; }
    if (!on) { drumsOn = false; return; }
    const now = ctx.currentTime;
    if (!drumsOn || nextBeat < now - 0.2) { drumsOn = true; nextBeat = now + 0.05; beatIndex = 0; }
    const bpm = 96 + Math.max(0, Math.min(7, speed - 9)) * 8;     // 96 at the start, 152 at top speed
    const stepS = 60 / bpm / 2;
    let guard = 0;
    while (nextBeat < now + 0.12 && guard++ < 8) {
      const kind = PATTERN[beatIndex % PATTERN.length];
      if (kind === 1) tone('sine', 110, 55, nextBeat, 0.16, 0.32, 0.003);
      else if (kind === 2) tone('sine', 165, 90, nextBeat, 0.12, 0.2, 0.003);
      hiss('highpass', 6000, 6000, 0.5, nextBeat, 0.04, beatIndex % 2 ? 0.035 : 0.02, 0.002);
      nextBeat += stepS;
      beatIndex += 1;
    }
  }

  function setMuted(m) {
    muted = !!m;
    if (muted) music(false);
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.02);
  }

  function close() {
    if (closed) return;
    closed = true;
    drumsOn = false;
    musicOn = false;
    try {
      if (musicEl) { musicEl.pause(); musicEl.removeAttribute('src'); musicEl.load(); }
      for (const name of Object.keys(voices)) {
        for (const el of voices[name].list) { el.pause(); el.removeAttribute('src'); el.load(); }
      }
      for (const local of objectUrls) URL.revokeObjectURL(local);
    } catch { /* already gone */ }
    objectUrls.length = 0;
    musicEl = null;
    if (ctx) {
      try { ctx.close().catch(() => {}); } catch { /* already closed */ }
    }
    ctx = null;
    master = null;
    noise = null;
  }

  return {
    unlock, play, drums, music, setMuted, close,
    get unlocked() { return !!ctx && ctx.state === 'running'; },
    get state() { return closed ? 'closed' : ctx ? ctx.state : 'none'; },
  };
}
