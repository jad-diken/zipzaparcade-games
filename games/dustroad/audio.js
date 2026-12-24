// Dust Road: every sound is synthesized here with WebAudio. No audio files.
// Cues: ui_start, pause, move, jump, land, whiff, ko, block, hurt, dodge, miss, bandit_ready, boss_intro, tele,
// swing, slam, boss_dazed, boss_hit, boss_up, boss_down, win, lose.

/**
 * @param {{muted?:boolean}} [opts]
 * @returns {{unlock:()=>void, play:(name:string, value?:any)=>void, close:()=>void, readonly state:string}}
 */
export function createAudio(opts = {}) {
  const muted = !!opts.muted;
  let ctx = null, master = null, noise = null, closed = false;

  function unlock() {
    if (closed) return;
    try {
      if (!ctx) {
        const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Ctor) return;
        ctx = new Ctor({ latencyHint: 'interactive' });
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.7;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10; limiter.ratio.value = 12;
        master.connect(limiter); limiter.connect(ctx.destination);
        noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const data = noise.getChannelData(0);
        let seed = 9001;
        for (let i = 0; i < data.length; i++) { seed = (seed * 16807) % 2147483647; data[i] = seed / 1073741824 - 1; }
      }
      if (ctx.state === 'suspended') ctx.resume();
    } catch { ctx = null; }
  }

  /** One tone: from f0 sliding to f1 over `dur`, starting `at` seconds from now. */
  function tone(type, f0, f1, dur, vol = 0.3, at = 0) {
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain); gain.connect(master);
    osc.start(t); osc.stop(t + dur + 0.02);
  }
  /** A burst of noise through a filter: thuds, whooshes, crashes. */
  function burst(freq, dur, vol = 0.4, at = 0, kind = 'lowpass') {
    const t = ctx.currentTime + at;
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    src.buffer = noise;
    filter.type = kind; filter.frequency.value = freq;
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter); filter.connect(gain); gain.connect(master);
    src.start(t); src.stop(t + dur + 0.02);
  }

  const CUES = {
    ui_start: () => { tone('square', 440, 440, 0.08, 0.2); tone('square', 660, 660, 0.14, 0.2, 0.09); },
    pause: () => tone('square', 330, 220, 0.18, 0.2),
    move: () => burst(2400, 0.06, 0.12, 0, 'highpass'),
    jump: () => tone('square', 260, 620, 0.16, 0.18),
    land: () => burst(300, 0.08, 0.25),
    whiff: () => burst(1800, 0.09, 0.14, 0, 'bandpass'),
    ko: () => { burst(900, 0.12, 0.6); tone('square', 220, 70, 0.16, 0.35); tone('square', 880, 1320, 0.1, 0.15, 0.08); },
    block: () => { tone('triangle', 900, 700, 0.07, 0.25); burst(3000, 0.05, 0.15, 0, 'highpass'); },
    hurt: () => { tone('sawtooth', 300, 80, 0.3, 0.35); burst(500, 0.2, 0.4); },
    dodge: () => { tone('triangle', 660, 990, 0.1, 0.2); },
    miss: () => burst(1200, 0.12, 0.12, 0, 'bandpass'),
    bandit_ready: () => tone('square', 180, 240, 0.09, 0.15),
    boss_intro: () => { for (let i = 0; i < 4; i++) { burst(140, 0.25, 0.6, i * 0.6); tone('sine', 70, 40, 0.3, 0.5, i * 0.6); } },
    tele: () => { tone('sawtooth', 160, 320, 0.5, 0.2); },
    swing: () => burst(700, 0.25, 0.5, 0, 'bandpass'),
    slam: () => { burst(160, 0.5, 0.9); tone('sine', 90, 30, 0.5, 0.6); },
    boss_dazed: () => { tone('triangle', 880, 440, 0.3, 0.2); tone('triangle', 660, 330, 0.3, 0.2, 0.15); },
    boss_hit: () => { burst(700, 0.1, 0.6); tone('square', 180, 60, 0.14, 0.35); },
    boss_up: () => tone('sawtooth', 120, 220, 0.25, 0.25),
    boss_down: () => { burst(120, 0.9, 0.9); tone('sine', 120, 28, 0.9, 0.6); },
    win: () => { [523, 659, 784, 1047].forEach((f, i) => tone('square', f, f, 0.2, 0.22, i * 0.16)); },
    lose: () => { [392, 330, 262, 196].forEach((f, i) => tone('triangle', f, f * 0.97, 0.3, 0.25, i * 0.22)); },
  };

  return {
    unlock,
    play(name) {
      if (closed || !ctx || ctx.state !== 'running') return;
      const cue = CUES[name];
      if (cue) { try { cue(); } catch { /* a sound that fails is only a missing sound */ } }
    },
    close() { closed = true; if (ctx) { try { ctx.close(); } catch { /* already closed */ } ctx = null; } },
    get unlocked() { return !!ctx && ctx.state === 'running'; },
    get state() { return ctx ? ctx.state : 'none'; },
  };
}
