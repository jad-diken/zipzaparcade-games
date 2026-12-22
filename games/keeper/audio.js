// Penalty Keeper: every sound is synthesized here with WebAudio. No audio files.
// One-shot cues: ui_start, prompt_ok, warmup_done, pause, round_intro, round_up, whistle, kick, save,
// goal, jump, land, move, squat, game_over, new_best. Plus a crowd bed whose level the game sets
// every frame (it rises through the run-up).

/**
 * @param {{muted?:boolean}} [opts]
 * @returns {{unlock:()=>void, play:(name:string, value?:any)=>void, crowd:(level:number)=>void,
 *            setMuted:(m:boolean)=>void, close:()=>void, readonly unlocked:boolean, readonly state:string}}
 */
export function createAudio(opts = {}) {
  let muted = !!opts.muted;
  let ctx = null;
  let master = null;
  let noise = null;
  let closed = false;
  let bed = null;               // { gain, low } the crowd murmur
  let bedLevel = 0;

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
        master.gain.value = muted ? 0 : 0.8;
        master.connect(limiter);
        limiter.connect(ctx.destination);
        noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const data = noise.getChannelData(0);
        let seed = 51515;
        for (let i = 0; i < data.length; i++) {
          seed = (seed * 16807) % 2147483647;
          data[i] = (seed / 2147483647) * 2 - 1;
        }
        startBed();
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (err) {
      console.warn('[keeper] audio unavailable', err);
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
    src.start(at, (at * 0.37) % 1.7);
    src.stop(at + dur + 0.02);
  }

  // The crowd: looped noise through two band filters (a low rumble and a breathy "aah"), always
  // running, with only its gain moving. Starts silent.
  function startBed() {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const low = ctx.createBiquadFilter();
    low.type = 'bandpass';
    low.frequency.value = 420;
    low.Q.value = 0.6;
    const high = ctx.createBiquadFilter();
    high.type = 'bandpass';
    high.frequency.value = 1500;
    high.Q.value = 0.8;
    const highAmp = ctx.createGain();
    highAmp.gain.value = 0.35;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(low);
    src.connect(high);
    high.connect(highAmp);
    low.connect(gain);
    highAmp.connect(gain);
    gain.connect(master);
    src.start();
    bed = { src, gain, low };
  }

  /** Crowd level 0..1, called every frame. */
  function crowd(level) {
    const want = ready() ? Math.max(0, Math.min(1, Number(level) || 0)) : 0;
    if (!ctx || !bed || closed) return;
    if (Math.abs(want - bedLevel) < 0.004) return;
    bedLevel = want;
    try {
      bed.gain.gain.setTargetAtTime(want * 0.5, ctx.currentTime, 0.12);
      bed.low.frequency.setTargetAtTime(380 + want * 320, ctx.currentTime, 0.2);   // an excited crowd is brighter
    } catch { /* closing */ }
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
    warmup_done(t) {
      tone('triangle', 659, 659, t, 0.1, 0.22);
      tone('triangle', 784, 784, t + 0.08, 0.1, 0.22);
      tone('triangle', 1047, 1047, t + 0.16, 0.3, 0.26);
    },
    pause(t) {
      tone('sine', 660, 440, t, 0.18, 0.22);
    },
    round_intro(t) {
      tone('square', 392, 392, t, 0.12, 0.1);
      tone('square', 523, 523, t + 0.12, 0.12, 0.1);
      tone('square', 659, 659, t + 0.24, 0.3, 0.12);
    },
    round_up(t) {
      const notes = [523, 659, 784, 1047];
      for (let i = 0; i < notes.length; i++) tone('triangle', notes[i], notes[i], t + i * 0.08, i === 3 ? 0.35 : 0.1, 0.2);
    },
    whistle(t) {                                  // the referee: a short trilled blast
      for (let i = 0; i < 5; i++) tone('square', 2350, 2500, t + i * 0.045, 0.05, 0.06, 0.003);
      tone('sine', 2400, 2400, t, 0.26, 0.12, 0.01);
    },
    kick(t) {                                     // boot on ball
      tone('sine', 170, 42, t, 0.22, 0.95, 0.003);
      hiss('lowpass', 1400, 160, 0.7, t, 0.12, 0.5, 0.002);
      hiss('bandpass', 900, 2800, 1.0, t + 0.02, 0.3, 0.1, 0.05);    // the ball leaving
    },
    save(t) {                                     // glove slap, then the roar
      tone('sine', 220, 90, t, 0.12, 0.6, 0.003);
      hiss('highpass', 1800, 1200, 0.5, t, 0.08, 0.4, 0.002);
      hiss('bandpass', 700, 1500, 0.5, t + 0.03, 1.7, 0.75, 0.22);
      hiss('bandpass', 1900, 2600, 0.7, t + 0.08, 1.4, 0.32, 0.3);
      tone('triangle', 523, 523, t + 0.05, 0.14, 0.16);
      tone('triangle', 659, 659, t + 0.15, 0.14, 0.16);
      tone('triangle', 784, 784, t + 0.25, 0.14, 0.16);
      tone('triangle', 1047, 1047, t + 0.35, 0.45, 0.2);
    },
    goal(t) {                                     // net, then the groan
      hiss('highpass', 3000, 900, 0.6, t, 0.3, 0.3, 0.01);
      hiss('bandpass', 520, 190, 0.8, t + 0.05, 1.5, 0.6, 0.2);
      tone('sawtooth', 196, 117, t + 0.08, 1.1, 0.07, 0.25);
      tone('sawtooth', 233, 139, t + 0.08, 1.1, 0.05, 0.25);
      tone('triangle', 330, 196, t + 0.1, 0.7, 0.14, 0.05);
    },
    jump(t) {
      hiss('bandpass', 420, 2400, 1.1, t, 0.2, 0.14, 0.04);
      tone('sine', 240, 620, t, 0.18, 0.12, 0.01);
    },
    land(t) {
      tone('sine', 110, 50, t, 0.14, 0.3, 0.004);
      hiss('lowpass', 480, 110, 0.7, t, 0.08, 0.14, 0.003);
    },
    move(t) {
      hiss('bandpass', 700, 2200, 1.2, t, 0.09, 0.1, 0.02);
    },
    squat(t) {
      tone('sine', 300, 170, t, 0.12, 0.1, 0.01);
    },
    game_over(t) {                                // three long whistles
      tone('sine', 2300, 2300, t, 0.3, 0.12, 0.01);
      tone('sine', 2300, 2300, t + 0.4, 0.3, 0.12, 0.01);
      tone('sine', 2300, 2100, t + 0.8, 0.8, 0.14, 0.01);
      tone('triangle', 262, 196, t + 0.3, 1.2, 0.16, 0.1);
    },
    new_best(t) {
      const notes = [523, 659, 784, 1047, 784, 1047, 1319];
      for (let i = 0; i < notes.length; i++) tone('triangle', notes[i], notes[i], t + i * 0.1, i === notes.length - 1 ? 0.6 : 0.14, 0.24);
      hiss('bandpass', 800, 1600, 0.5, t + 0.1, 1.8, 0.5, 0.3);
    },
  };

  function play(name, value) {
    if (!ready()) return;
    const cue = CUES[name];
    if (!cue) return;
    try { cue(ctx.currentTime + 0.005, value); } catch (err) { console.warn('[keeper] cue failed', name, err); }
  }

  function setMuted(m) {
    muted = !!m;
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.02);
  }

  function close() {
    if (closed) return;
    closed = true;
    if (bed) { try { bed.src.stop(); } catch { /* never started */ } }
    bed = null;
    if (ctx) {
      try { ctx.close().catch(() => {}); } catch { /* already closed */ }
    }
    ctx = null;
    master = null;
    noise = null;
  }

  return {
    unlock, play, crowd, setMuted, close,
    cues: Object.keys(CUES),
    get unlocked() { return !!ctx && ctx.state === 'running'; },
    get state() { return closed ? 'closed' : ctx ? ctx.state : 'none'; },
  };
}
