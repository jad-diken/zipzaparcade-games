// Beat Boxing: every sound is synthesized here with WebAudio. No audio files.
//
// Two kinds of sound:
//   play(name)     an effect, right now (a glove landing, a tick in the warm-up, the bells of a result);
//   update(sim)    the music. Called every frame, it schedules the next quarter second of the song on
//                  the audio clock: the count-in clicks, kick, snare, hat, bass, a small lead line, the
//                  round bell, and the swish / thud of the coach's own swings.
//
// The music is written against the sim's own timeline (songT - preroll). When it starts, or after any
// jump (pause, restart, a stalled tab), update() pins that timeline to the audio clock ("epoch") and
// from then on reports how far the two have drifted apart; the game nudges the sim by that amount, so
// the picture follows the audio clock and not the frame timer. With `muted` everything is scheduled
// exactly the same into a silent output, so the clock is the same clock.

const LOOKAHEAD_S = 0.25;      // how far ahead of the sim the music is scheduled
const MAX_DRIFT_S = 0.08;      // further apart than this: pin again
const MASTER = 0.85;

// four-bar loop: A minor, A minor, F, G
const BASS = [110, 110, 87.31, 98];
const CHORDS = [
  [220, 261.63, 329.63, 440],
  [220, 261.63, 329.63, 440],
  [174.61, 220, 261.63, 349.23],
  [196, 246.94, 293.66, 392],
];
const ARP = [0, 2, 1, 2, 3, 2, 1, 2];

/**
 * @param {{muted?:boolean}} [opts]
 * @returns {{unlock:()=>void, play:(name:string)=>void, update:(sim:object)=>number, setMuted:(m:boolean)=>void,
 *            close:()=>void, readonly running:boolean, readonly state:string, readonly locked:boolean, readonly latency:number}}
 */
export function createAudio(opts = {}) {
  let muted = !!opts.muted;
  let ctx = null;
  let master = null;
  let noise = null;
  let closed = false;
  /** { bus, a0, v0, latency, to, k, cue, resumeAt } while the music is pinned to the audio clock */
  let epoch = null;

  function unlock() {
    if (closed) return;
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
        master.gain.value = muted ? 0 : MASTER;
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
      console.warn('[boxing] audio unavailable', err);
      ctx = null;
    }
  }

  const running = () => !!ctx && !closed && ctx.state === 'running';

  /** One enveloped oscillator note into `dest`. */
  function tone(dest, type, f0, f1, at, dur, gain, attack = 0.004) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), at + dur);
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(gain, at + attack);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(amp);
    amp.connect(dest);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  /** One enveloped, filtered noise burst into `dest`. */
  function hiss(dest, filterType, f0, f1, q, at, dur, gain, attack = 0.004) {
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
    amp.connect(dest);
    src.start(at, (at * 0.37) % 0.9);
    src.stop(at + dur + 0.02);
  }

  // ---------------------------------------------------------------- instruments (scheduled)
  const kick = (d, t, g = 0.9) => {
    tone(d, 'sine', 165, 48, t, 0.2, g, 0.002);
    hiss(d, 'lowpass', 1800, 300, 0.7, t, 0.03, g * 0.25, 0.001);
  };
  const snare = (d, t, g = 0.4) => {
    hiss(d, 'bandpass', 1900, 1500, 0.8, t, 0.15, g, 0.002);
    tone(d, 'triangle', 210, 130, t, 0.09, g * 0.6, 0.002);
  };
  const hat = (d, t, g = 0.1, open = false) => hiss(d, 'highpass', 7500, 7500, 0.6, t, open ? 0.14 : 0.04, g, 0.001);
  const bass = (d, t, f, dur, g = 0.2) => {
    tone(d, 'triangle', f, f, t, dur, g, 0.006);
    tone(d, 'square', f, f, t, dur * 0.8, g * 0.22, 0.006);
  };
  const lead = (d, t, f, g = 0.05) => tone(d, 'square', f, f, t, 0.11, g, 0.004);
  const click = (d, t, high) => {
    tone(d, 'square', high ? 1320 : 880, high ? 1320 : 880, t, 0.06, 0.16, 0.001);
    tone(d, 'sine', high ? 1320 : 880, high ? 1320 : 880, t, 0.1, 0.25, 0.001);
  };
  const bell = (d, t, g = 0.3) => {
    tone(d, 'sine', 1245, 1245, t, 1.1, g, 0.002);
    tone(d, 'sine', 1868, 1868, t, 0.7, g * 0.5, 0.002);
    tone(d, 'triangle', 2490, 2490, t, 0.4, g * 0.25, 0.002);
    hiss(d, 'bandpass', 3000, 3000, 2, t, 0.03, g * 0.4, 0.001);
  };
  const swish = (d, t, g = 0.22) => hiss(d, 'bandpass', 500, 2600, 1.1, t, 0.26, g, 0.1);
  const thud = (d, t, g = 0.7) => {
    tone(d, 'sine', 130, 42, t, 0.26, g, 0.003);
    hiss(d, 'lowpass', 700, 120, 0.7, t, 0.12, g * 0.5, 0.002);
  };

  // ---------------------------------------------------------------- effects (now)
  const SFX = {
    punch_perfect(t, d) {
      hiss(d, 'lowpass', 2600, 500, 0.8, t, 0.08, 0.7, 0.001);
      tone(d, 'sine', 220, 70, t, 0.14, 0.7, 0.002);
      tone(d, 'sine', 1568, 1568, t, 0.16, 0.16, 0.002);
      tone(d, 'sine', 2349, 2349, t + 0.03, 0.14, 0.08, 0.002);
    },
    punch_good(t, d) {
      hiss(d, 'lowpass', 2000, 420, 0.8, t, 0.08, 0.55, 0.001);
      tone(d, 'sine', 190, 70, t, 0.13, 0.55, 0.002);
    },
    punch_free(t, d) { hiss(d, 'bandpass', 900, 2400, 1.2, t, 0.09, 0.09, 0.02); },
    punch_miss(t, d) {
      hiss(d, 'bandpass', 900, 2400, 1.2, t, 0.09, 0.1, 0.02);
      tone(d, 'square', 150, 95, t, 0.18, 0.12, 0.004);
    },
    cue_miss(t, d) { tone(d, 'square', 140, 92, t, 0.16, 0.1, 0.004); },
    duck_ok(t, d) {
      tone(d, 'sine', 880, 1319, t, 0.12, 0.2, 0.004);
      tone(d, 'sine', 1760, 1760, t + 0.06, 0.16, 0.1, 0.004);
    },
    guard_ok(t, d) {
      hiss(d, 'bandpass', 1400, 900, 2, t, 0.06, 0.5, 0.001);
      tone(d, 'triangle', 392, 392, t, 0.14, 0.22, 0.002);
      tone(d, 'sine', 1175, 1175, t + 0.03, 0.16, 0.12, 0.004);
    },
    held_miss(t, d) {
      thud(d, t, 0.8);
      tone(d, 'square', 160, 80, t + 0.02, 0.3, 0.14, 0.004);
    },
    ui_start(t, d) {
      tone(d, 'triangle', 523, 523, t, 0.12, 0.3);
      tone(d, 'triangle', 784, 784, t + 0.09, 0.2, 0.3);
    },
    pause(t, d) {
      tone(d, 'triangle', 660, 660, t, 0.1, 0.25);
      tone(d, 'triangle', 440, 440, t + 0.08, 0.16, 0.25);
    },
    step_ok(t, d) {
      tone(d, 'sine', 880, 880, t, 0.1, 0.25);
      tone(d, 'sine', 1319, 1319, t + 0.07, 0.22, 0.25);
    },
    count(t, d) { click(d, t, false); },
    win(t, d) {
      const notes = [523, 659, 784, 1047];
      for (let i = 0; i < notes.length; i++) tone(d, 'triangle', notes[i], notes[i], t + i * 0.12, i === 3 ? 0.6 : 0.16, 0.26);
    },
    new_best(t, d) {
      const notes = [523, 659, 784, 1047, 784, 1047, 1319];
      for (let i = 0; i < notes.length; i++) tone(d, 'triangle', notes[i], notes[i], t + i * 0.1, i === notes.length - 1 ? 0.6 : 0.14, 0.24);
      tone(d, 'sine', 2093, 2093, t + 0.6, 0.6, 0.08);
    },
    lose(t, d) {
      bell(d, t, 0.25);
      tone(d, 'triangle', 392, 392, t + 0.1, 0.25, 0.22);
      tone(d, 'triangle', 330, 330, t + 0.32, 0.25, 0.22);
      tone(d, 'triangle', 262, 247, t + 0.54, 0.6, 0.24);
    },
  };

  function play(name) {
    if (!running()) return;
    const cue = SFX[name];
    if (!cue) return;
    try { cue(ctx.currentTime + 0.005, master); } catch (err) { console.warn('[boxing] sound failed', name, err); }
  }

  // ---------------------------------------------------------------- music
  function dropEpoch() {
    if (!epoch) return;
    const bus = epoch.bus;
    epoch = null;
    try {
      bus.gain.setTargetAtTime(0, ctx.currentTime, 0.008);    // notes already scheduled go quiet at once
      setTimeout(() => { try { bus.disconnect(); } catch { /* closed meanwhile */ } }, 700);
    } catch { /* closed meanwhile */ }
  }

  function newEpoch(sim, v) {
    const latency = Math.max(0, Math.min(0.3, (Number(ctx.outputLatency) || 0) + (Number(ctx.baseLatency) || 0)));
    const bus = ctx.createGain();
    bus.gain.value = 1;
    bus.connect(master);
    const to = v + latency;                                   // nothing at or before this can still be heard on time
    const song = sim.song;
    const from = Math.max(to + 1e-6, sim.resumeAt);
    let cue = 0;
    while (cue < sim.cues.length && (sim.cues[cue].t - 0.1 <= to || sim.cues[cue].t < sim.resumeAt)) cue += 1;
    epoch = { bus, a0: ctx.currentTime, v0: v, latency, to, k: Math.ceil(song.beatAt(from) * 2 - 1e-6), cue, cues: sim.cues };
  }

  function step(song, k, at) {
    const d = epoch.bus;
    const section = song.sectionOfBeat(k / 2);
    const local = k - section.beat0 * 2;
    const st = local % 8;
    const bar = Math.floor(k / 8) % 4;
    const level = section.index;
    const stepS = section.beatS / 2;
    if (st % 2 === 0) kick(d, at, st === 0 ? 0.95 : 0.8);                   // every beat, the first of the bar a little harder
    else hat(d, at, level >= 2 ? 0.11 : 0.07, level >= 3 && st === 7);
    if (level >= 3 && st % 2 === 0) hat(d, at, 0.04);
    if (st === 2 || st === 6) snare(d, at, level === 0 ? 0.2 : 0.4);
    const bassOn = level === 0 ? st === 0 || st === 4 : level === 1 ? st === 0 || st === 3 || st === 4 : st !== 2 && st !== 6;
    if (bassOn) bass(d, at, BASS[bar], stepS * (level === 0 ? 1.6 : 0.9));
    if (level >= 2 && (level >= 4 || st % 2 === 0)) lead(d, at, CHORDS[bar][ARP[st]] * (level >= 4 ? 2 : 1), level >= 4 ? 0.04 : 0.05);
  }

  /**
   * Schedule what the sim is about to reach. Call once a frame.
   * @returns {number} seconds the audio clock is ahead of the sim (0 when the music is not running)
   */
  function update(sim) {
    const on = running() && (sim.state === 'countdown' || sim.state === 'playing');
    if (!on) { dropEpoch(); return 0; }
    const now = ctx.currentTime;
    const v = sim.songT - sim.preroll;
    let drift = 0;
    if (epoch) {
      drift = (now - epoch.a0) - (v - epoch.v0);
      if (Math.abs(drift) > MAX_DRIFT_S || epoch.cues !== sim.cues) { dropEpoch(); drift = 0; }
    }
    if (!epoch) newEpoch(sim, v);

    const song = sim.song;
    const horizon = v + epoch.latency + LOOKAHEAD_S;
    if (horizon <= epoch.to) return drift;
    const when = (e) => Math.max(now, epoch.a0 + (e - epoch.v0) - epoch.latency);
    const inWindow = (e) => e > epoch.to && e <= horizon;
    try {
      for (const c of sim.countClicks) if (inWindow(c) && c < sim.resumeAt) click(epoch.bus, when(c), false);
      if (sim.resumeAt > 0 && inWindow(sim.resumeAt)) click(epoch.bus, when(sim.resumeAt), true);   // back in
      for (;;) {
        const t = song.beatTime(epoch.k / 2);
        if (t > horizon || t >= song.length - 1e-6) break;
        step(song, epoch.k, when(t));
        epoch.k += 1;
      }
      for (const s of song.sections) if (inWindow(s.t0) && s.t0 >= sim.resumeAt - 1e-6) bell(epoch.bus, when(s.t0), 0.3);
      if (inWindow(song.length)) {
        for (let i = 0; i < 3; i++) bell(epoch.bus, when(song.length) + i * 0.22, 0.3);
      }
      // the coach's own swings make a sound as they land: a swish for a duck, a thud for a guard
      while (epoch.cue < sim.cues.length) {
        const cue = sim.cues[epoch.cue];
        if (cue.t - 0.1 > horizon) break;
        if (cue.type === 'duck') swish(epoch.bus, when(cue.t - 0.1));
        else if (cue.type === 'guard') thud(epoch.bus, when(cue.t), 0.5);
        epoch.cue += 1;
      }
    } catch (err) {
      console.warn('[boxing] music failed', err);
    }
    epoch.to = horizon;
    return drift;
  }

  function setMuted(m) {
    muted = !!m;
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : MASTER, ctx.currentTime, 0.02);
  }

  function close() {
    if (closed) return;
    dropEpoch();
    closed = true;
    if (ctx) {
      try { ctx.close().catch(() => {}); } catch { /* already closed */ }
    }
    ctx = null;
    master = null;
    noise = null;
  }

  return {
    unlock, play, update, setMuted, close,
    get running() { return running(); },
    get locked() { return !!epoch; },
    get latency() { return epoch ? epoch.latency : 0; },
    get state() { return closed ? 'closed' : ctx ? ctx.state : 'none'; },
  };
}
