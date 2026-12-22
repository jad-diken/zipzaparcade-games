// Hurdle Duel: every sound is synthesized here with WebAudio. No audio files.
// Two bodies, one speaker: each player's footsteps, jumps and bells have their own pitch, and sit a
// little to their own side (player 1 left, player 2 right), so each can hear which sounds are theirs.
// Cues: ui_start, prompt_ok, warm_jump, race_intro, marks, set, go, count_beep, step, jump, land, cleared,
// clatter, false_start, finish, win, finish_draw, series_over, pause. Plus a crowd whose level the game sets.

const STEP_HZ = [1320, 784];          // player 1 ticks high, player 2 low
const VOICE_HZ = [1, 0.667];          // pitch factor for each player's other cues
const PAN = [-0.55, 0.55];

/**
 * @param {{muted?:boolean}} [opts]
 * @returns {{unlock:()=>void, play:(name:string, data?:object)=>void, crowd:(level:number)=>void,
 *            setMuted:(m:boolean)=>void, close:()=>void, readonly unlocked:boolean, readonly state:string}}
 */
export function createAudio(opts = {}) {
  let muted = !!opts.muted;
  let ctx = null;
  let master = null;
  let noise = null;
  let closed = false;
  let buses = null;             // per player, panned
  let crowdGain = null;
  let cheerGain = null;
  let crowdLevel = 0;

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
        let seed = 22222;
        for (let i = 0; i < data.length; i++) {
          seed = (seed * 16807) % 2147483647;
          data[i] = (seed / 2147483647) * 2 - 1;
        }
        buses = PAN.map((pan) => {
          if (typeof ctx.createStereoPanner !== 'function') return master;
          const node = ctx.createStereoPanner();
          node.pan.value = pan;
          node.connect(master);
          return node;
        });
        startCrowd();
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (err) {
      console.warn('[hurdles] audio unavailable', err);
      ctx = null;
    }
  }

  // The crowd: one loop of noise through two bands, a low murmur and a brighter cheer on top.
  function startCrowd() {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const low = ctx.createBiquadFilter();
    low.type = 'bandpass'; low.frequency.value = 620; low.Q.value = 0.45;
    const high = ctx.createBiquadFilter();
    high.type = 'bandpass'; high.frequency.value = 1900; high.Q.value = 0.7;
    crowdGain = ctx.createGain();
    cheerGain = ctx.createGain();
    crowdGain.gain.value = 0;
    cheerGain.gain.value = 0;
    // a slow swell so it breathes like people, not like a fan
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    const swell = ctx.createGain();
    lfo.frequency.value = 0.37;
    depth.gain.value = 0.25;
    swell.gain.value = 0.75;
    lfo.connect(depth);
    depth.connect(swell.gain);
    src.connect(low); low.connect(crowdGain);
    src.connect(high); high.connect(cheerGain);
    crowdGain.connect(swell); cheerGain.connect(swell);
    swell.connect(master);
    src.start();
    lfo.start();
  }

  const ready = () => ctx && !closed && !muted && ctx.state === 'running';
  const busOf = (player) => (buses && buses[player] ? buses[player] : master);

  function tone(type, f0, f1, at, dur, gain, attack = 0.005, dest = master) {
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

  function hiss(filterType, f0, f1, q, at, dur, gain, attack = 0.005, dest = master) {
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
    src.start(at, (at * 0.37) % 1.7);
    src.stop(at + dur + 0.02);
  }

  const who = (d) => (d && d.player === 1 ? 1 : 0);

  const CUES = {
    ui_start(t) {
      tone('triangle', 523, 523, t, 0.12, 0.3);
      tone('triangle', 784, 784, t + 0.09, 0.2, 0.3);
    },
    prompt_ok(t, d) {
      const k = VOICE_HZ[who(d)];
      tone('sine', 880 * k, 880 * k, t, 0.1, 0.25, 0.005, busOf(who(d)));
      tone('sine', 1319 * k, 1319 * k, t + 0.07, 0.22, 0.25, 0.005, busOf(who(d)));
    },
    warm_jump(t) {
      tone('triangle', 659, 659, t, 0.1, 0.22);
      tone('triangle', 988, 988, t + 0.08, 0.22, 0.22);
    },
    race_intro(t) {
      tone('triangle', 392, 392, t, 0.14, 0.2);
      tone('triangle', 523, 523, t + 0.12, 0.14, 0.2);
      tone('triangle', 659, 659, t + 0.24, 0.3, 0.22);
    },
    marks(t) {
      tone('square', 330, 330, t, 0.22, 0.1);
      tone('sine', 330, 330, t, 0.3, 0.25);
    },
    set(t) {
      tone('square', 440, 440, t, 0.22, 0.1);
      tone('sine', 440, 440, t, 0.3, 0.25);
    },
    go(t) {                                       // the gun
      hiss('lowpass', 5200, 300, 0.6, t, 0.3, 0.9, 0.001);
      tone('sine', 180, 50, t, 0.18, 0.7, 0.001);
      tone('square', 988, 988, t + 0.02, 0.3, 0.08);
    },
    count_beep(t) {
      tone('square', 440, 440, t, 0.14, 0.14);
      tone('sine', 440, 440, t, 0.18, 0.25);
    },
    step(t, d) {                                  // a footfall: a dry tick in the player's own pitch
      const i = who(d);
      tone('triangle', STEP_HZ[i], STEP_HZ[i] * 0.7, t, 0.045, 0.2, 0.002, busOf(i));
      hiss('highpass', 2600, 2600, 0.5, t, 0.03, 0.05, 0.002, busOf(i));
    },
    jump(t, d) {
      const i = who(d);
      hiss('bandpass', 420, 2600, 1.1, t, 0.24, 0.16, 0.04, busOf(i));
      tone('sine', 260 * VOICE_HZ[i], 700 * VOICE_HZ[i], t, 0.2, 0.16, 0.01, busOf(i));
    },
    land(t, d) {
      const i = who(d);
      tone('sine', 115, 48, t, 0.14, 0.34, 0.004, busOf(i));
      hiss('lowpass', 480, 110, 0.7, t, 0.08, 0.16, 0.003, busOf(i));
    },
    cleared(t, d) {
      const i = who(d);
      tone('sine', 1175 * VOICE_HZ[i], 1568 * VOICE_HZ[i], t, 0.14, 0.12, 0.004, busOf(i));
    },
    clatter(t, d) {                               // a hurdle going over: wood and tube on the track
      const dest = busOf(who(d));
      tone('sine', 140, 42, t, 0.22, 0.7, 0.003, dest);
      const knocks = [0, 0.07, 0.16, 0.24, 0.36];
      for (let n = 0; n < knocks.length; n++) {
        const at = t + knocks[n];
        const g = 0.5 * Math.pow(0.72, n);
        hiss('bandpass', 2300 - n * 240, 1500 - n * 150, 5, at, 0.07, g, 0.002, dest);
        tone('square', 620 - n * 60, 380 - n * 30, at, 0.05, g * 0.3, 0.002, dest);
      }
    },
    false_start(t, d) {
      const dest = busOf(who(d));
      tone('sawtooth', 196, 196, t, 0.2, 0.22, 0.005, dest);
      tone('sawtooth', 147, 147, t + 0.22, 0.34, 0.22, 0.005, dest);
    },
    finish(t, d) {                                // the bell at the line
      const i = who(d);
      const f = 1568 * VOICE_HZ[i];
      tone('sine', f, f, t, 0.7, 0.3, 0.002, busOf(i));
      tone('sine', f * 2.01, f * 2.01, t, 0.4, 0.1, 0.002, busOf(i));
    },
    win(t) {
      const notes = [523, 659, 784, 1047];
      for (let i = 0; i < notes.length; i++) tone('triangle', notes[i], notes[i], t + 0.25 + i * 0.11, i === notes.length - 1 ? 0.5 : 0.14, 0.24);
      hiss('bandpass', 1500, 2400, 0.5, t, 1.6, 0.22, 0.25);
    },
    finish_draw(t) {
      tone('triangle', 659, 659, t + 0.25, 0.18, 0.22);
      tone('triangle', 659, 659, t + 0.47, 0.4, 0.22);
    },
    series_over(t) {
      const notes = [523, 659, 784, 1047, 784, 1047, 1319];
      for (let i = 0; i < notes.length; i++) tone('triangle', notes[i], notes[i], t + i * 0.1, i === notes.length - 1 ? 0.7 : 0.14, 0.24);
      tone('sine', 2093, 2093, t + 0.6, 0.6, 0.08);
      hiss('bandpass', 1500, 2600, 0.5, t, 2.2, 0.25, 0.3);
    },
    pause(t) {
      tone('sine', 660, 660, t, 0.1, 0.2);
      tone('sine', 440, 440, t + 0.08, 0.2, 0.2);
    },
  };

  function play(name, data) {
    if (!ready()) return;
    const cue = CUES[name];
    if (!cue) return;
    try { cue(ctx.currentTime + 0.005, data); } catch (err) { console.warn('[hurdles] cue failed', name, err); }
  }

  /** Call every frame with 0..1: how loud the stand is. */
  function crowd(level) {
    const v = Math.max(0, Math.min(1, Number(level) || 0));
    crowdLevel = v;
    if (!ready() || !crowdGain) return;
    const at = ctx.currentTime;
    crowdGain.gain.setTargetAtTime(0.03 * Math.min(1, v * 6) + 0.2 * v, at, 0.35);
    cheerGain.gain.setTargetAtTime(0.16 * v * v, at, 0.25);
  }

  function setMuted(m) {
    muted = !!m;
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.02);
  }

  function close() {
    if (closed) return;
    closed = true;
    if (ctx) {
      try { ctx.close().catch(() => {}); } catch { /* already closed */ }
    }
    ctx = null;
    master = null;
    noise = null;
    buses = null;
    crowdGain = null;
    cheerGain = null;
  }

  return {
    unlock, play, crowd, setMuted, close,
    get unlocked() { return !!ctx && ctx.state === 'running'; },
    get state() { return closed ? 'closed' : ctx ? ctx.state : 'none'; },
    get crowdLevel() { return crowdLevel; },
  };
}
