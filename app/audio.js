// audio.js — every sound is synthesised with Web Audio. No audio files, so nothing to download or store.
// Browsers only allow sound after a click, so nothing here touches the audio context until first use.

const NOTE = { C4: 261.63, G4: 392, A4: 440, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5, G6: 1568 };

export function createAudio() {
  let ctx = null, master = null, ambBus = null, sfxBus = null, hall = null;   // hall = reverb send for the cinematic cues
  let noise = null;            // one shared noise buffer, made on first use
  let amb = null;              // { id, nodes: [...], gain }
  let volume = 0.5, sfxOn = true;

  function ensure() {
    try {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        ctx = new AC();
        master = ctx.createGain(); master.gain.value = volume; master.connect(ctx.destination);
        ambBus = ctx.createGain(); ambBus.gain.value = 0.55; ambBus.connect(master);
        sfxBus = ctx.createGain(); sfxBus.gain.value = 0.5; sfxBus.connect(master);
        // A synthesised hall: decaying noise as the impulse response. Gives the big cues their space.
        const conv = ctx.createConvolver(), len = Math.floor(ctx.sampleRate * 2.6), ir = ctx.createBuffer(2, len, ctx.sampleRate);
        for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
        conv.buffer = ir;
        hall = ctx.createGain(); hall.gain.value = 0.5; hall.connect(conv); conv.connect(master);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return true;
    } catch (e) { return false; }
  }

  // 3 seconds of white noise, cross-faded at the ends so the loop has no click.
  function noiseBuffer() {
    if (noise) return noise;
    const len = Math.floor(ctx.sampleRate * 3), fade = Math.floor(ctx.sampleRate * 0.08);
    noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    for (let i = 0; i < fade; i++) { const t = i / fade; d[len - fade + i] = d[len - fade + i] * (1 - t) + d[i] * t; }
    return noise;
  }
  function noiseSource() { const s = ctx.createBufferSource(); s.buffer = noiseBuffer(); s.loop = true; return s; }
  function filter(type, freq, q = 0.7) { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; }
  function lfo(rate, depth, param) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = rate; g.gain.value = depth; o.connect(g); g.connect(param); o.start();
    return [o, g];
  }

  // Each recipe returns the nodes it made (so they can be stopped) and connects into `out`.
  const RECIPES = {
    brown(out) { // deep, steady rumble
      const s = noiseSource(), lp1 = filter('lowpass', 420), lp2 = filter('lowpass', 420), g = ctx.createGain();
      g.gain.value = 2.2; s.connect(lp1); lp1.connect(lp2); lp2.connect(g); g.connect(out); s.start();
      return [s, lp1, lp2, g];
    },
    rain(out) { // bright hiss with a slow swell
      const s = noiseSource(), hp = filter('highpass', 900), lp = filter('lowpass', 7500), g = ctx.createGain();
      g.gain.value = 0.5; s.connect(hp); hp.connect(lp); lp.connect(g); g.connect(out); s.start();
      const s2 = noiseSource(), bp = filter('bandpass', 300, 0.6), g2 = ctx.createGain();
      g2.gain.value = 0.9; s2.playbackRate.value = 0.6; s2.connect(bp); bp.connect(g2); g2.connect(out); s2.start();
      return [s, hp, lp, g, s2, bp, g2, ...lfo(0.13, 0.12, g.gain)];
    },
    engine(out) { // low drone from detuned oscillators
      const lp = filter('lowpass', 240), g = ctx.createGain(); g.gain.value = 0.5; lp.connect(g); g.connect(out);
      const nodes = [lp, g];
      for (const [type, f, level] of [['sawtooth', 55, 0.5], ['sawtooth', 55.6, 0.45], ['sine', 110.3, 0.35], ['sine', 27.5, 0.6]]) {
        const o = ctx.createOscillator(), og = ctx.createGain();
        o.type = type; o.frequency.value = f; og.gain.value = level; o.connect(og); og.connect(lp); o.start(); nodes.push(o, og);
      }
      return [...nodes, ...lfo(0.09, 60, lp.frequency)];
    },
    wind(out) { // airy band that slowly sweeps
      const s = noiseSource(), bp = filter('bandpass', 600, 1.4), g = ctx.createGain();
      g.gain.value = 1.6; s.connect(bp); bp.connect(g); g.connect(out); s.start();
      return [s, bp, g, ...lfo(0.07, 320, bp.frequency), ...lfo(0.11, 0.5, g.gain)];
    },
  };

  // White noise: flat hiss with the harshest top end taken off. Pink noise: equal energy per octave, softer and deeper.
  let pinkBuf = null;
  function pinkBuffer() {                                    // Paul Kellet's filter over white noise, made once
    if (pinkBuf) return pinkBuf;
    const len = Math.floor(ctx.sampleRate * 4), fade = Math.floor(ctx.sampleRate * 0.08);
    pinkBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
    for (let i = 0; i < fade; i++) { const t = i / fade; d[len - fade + i] = d[len - fade + i] * (1 - t) + d[i] * t; }
    return pinkBuf;
  }
  RECIPES.white = (out) => {
    const s = noiseSource(), lp = filter('lowpass', 11000, 0.5), g = ctx.createGain();
    g.gain.value = 0.22; s.connect(lp); lp.connect(g); g.connect(out); s.start();
    return [s, lp, g];
  };
  RECIPES.pink = (out) => {
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = pinkBuffer(); s.loop = true; g.gain.value = 0.85; s.connect(g); g.connect(out); s.start();
    return [s, g];
  };

  // Soft drift: sine voices only (nothing buzzy), a slow bright chord cycle, and a few quiet bell notes. Made to be forgotten.
  const CHORDS = [[130.81, 196, 329.63, 493.88], [110, 164.81, 261.63, 392], [87.31, 174.61, 261.63, 440], [98, 196, 293.66, 392]];
  const BELLS = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];
  RECIPES.score = (out) => {
    const g = ctx.createGain(); g.gain.value = 0.5; g.connect(out);
    const send = ctx.createGain(); send.gain.value = 0.8; g.connect(send); send.connect(hall);
    const voices = [0, 1, 2, 3].map((i) => {
      const o = ctx.createOscillator(), vg = ctx.createGain();
      o.type = 'sine'; vg.gain.value = [0.3, 0.22, 0.16, 0.1][i];
      o.connect(vg); vg.connect(g); o.start();
      return [o, vg];
    });
    let step = 0;
    const chord = () => { const c = CHORDS[step++ % CHORDS.length], t = ctx.currentTime; voices.forEach(([o], i) => o.frequency.setTargetAtTime(c[i], t, 2.4)); };
    const bell = () => {
      if (Math.random() < 0.45) return;
      const t = ctx.currentTime + 0.05, o = ctx.createOscillator(), bg = ctx.createGain();
      o.type = 'sine'; o.frequency.value = BELLS[Math.floor(Math.random() * BELLS.length)];
      bg.gain.setValueAtTime(0.0001, t); bg.gain.exponentialRampToValueAtTime(0.07, t + 0.04); bg.gain.exponentialRampToValueAtTime(0.0001, t + 4);
      o.connect(bg); bg.connect(g); o.start(t); o.stop(t + 4.2);
    };
    chord();
    const timers = [setInterval(chord, 16000), setInterval(bell, 3700)];
    return [g, send, ...voices.flat(), ...lfo(0.04, 0.06, g.gain), { stop() { timers.forEach(clearInterval); }, disconnect() {} }];
  };

  // Bach, Prelude in C major from The Well-Tempered Clavier, Book 1 (BWV 846), played slowly on a soft plucked voice.
  // Each bar is five notes (as MIDI numbers) spread in the pattern 1 2 3 4 5 3 4 5, twice. Synthesised here, not a recording.
  const PRELUDE = [[60, 64, 67, 72, 76], [60, 62, 69, 74, 77], [59, 62, 67, 74, 77], [60, 64, 67, 72, 76], [60, 64, 69, 76, 81], [60, 62, 66, 69, 74], [59, 62, 67, 74, 79], [59, 60, 64, 67, 72],
    [57, 60, 64, 67, 72], [50, 57, 62, 66, 72], [55, 59, 62, 67, 71], [55, 58, 64, 67, 73], [53, 57, 62, 69, 74], [53, 56, 62, 65, 71], [52, 55, 60, 67, 72], [52, 53, 57, 60, 65],
    [50, 53, 57, 60, 65], [43, 50, 55, 59, 65], [48, 52, 55, 60, 64], [48, 55, 58, 60, 64], [41, 53, 57, 60, 64], [42, 48, 57, 60, 63], [44, 53, 59, 60, 62], [43, 53, 55, 59, 62],
    [43, 52, 55, 60, 64], [43, 50, 55, 60, 65], [43, 50, 55, 59, 65], [43, 51, 57, 60, 66], [43, 52, 55, 60, 67], [43, 50, 55, 60, 65], [43, 50, 55, 59, 65], [36, 48, 55, 58, 64]];
  const CODA = [[36, 48, 53, 57, 60, 65, 60, 57, 60, 57, 53, 57, 53, 50, 53, 50], [36, 47, 67, 71, 74, 77, 74, 71, 74, 71, 67, 71, 62, 65, 64, 62]];
  RECIPES.bach = (out) => {
    const lp = filter('lowpass', 2200, 0.4), g = ctx.createGain(); g.gain.value = 0.55; lp.connect(g); g.connect(out);
    const send = ctx.createGain(); send.gain.value = 0.55; g.connect(send); send.connect(hall);
    const step = 60 / 63 / 4;                                 // one sixteenth at 63 beats a minute: unhurried
    const pluck = (midi, t, len, level) => {
      const f = 440 * Math.pow(2, (midi - 69) / 12), a = ctx.createOscillator(), b = ctx.createOscillator(), ng = ctx.createGain(), bg = ctx.createGain();
      a.type = 'triangle'; a.frequency.value = f; b.type = 'sine'; b.frequency.value = f * 2; bg.gain.value = 0.18;
      ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(level, t + 0.012); ng.gain.exponentialRampToValueAtTime(0.0001, t + len);
      a.connect(ng); b.connect(bg); bg.connect(ng); ng.connect(lp); a.start(t); b.start(t); a.stop(t + len + 0.05); b.stop(t + len + 0.05);
    };
    let bar = 0, at = ctx.currentTime + 0.4;
    const fill = () => {                                      // keep about two seconds of notes scheduled ahead
      while (at < ctx.currentTime + 2) {
        if (bar < PRELUDE.length) {
          const n = PRELUDE[bar];
          for (let half = 0; half < 2; half++) [0, 1, 2, 3, 4, 2, 3, 4].forEach((k, i) => pluck(n[k], at + (half * 8 + i) * step, k < 2 ? step * 9 : step * 5, k < 2 ? 0.2 : 0.15));
          at += 16 * step;
        } else if (bar < PRELUDE.length + CODA.length) {
          CODA[bar - PRELUDE.length].forEach((m, i) => pluck(m, at + i * step, i < 2 ? step * 16 : step * 5, i < 2 ? 0.2 : 0.15));
          at += 16 * step;
        } else {
          [36, 48, 64, 67, 72].forEach((m, i) => pluck(m, at + i * 0.05, 6, 0.17));    // the last chord, then a breath before it starts again
          at += 11; bar = -1;
        }
        bar += 1;
      }
    };
    fill();
    const timer = setInterval(fill, 500);
    return [lp, g, send, { stop() { clearInterval(timer); }, disconnect() {} }];
  };

  function stopAmb() {
    if (!amb) return;
    const old = amb; amb = null;
    const t = ctx.currentTime;
    old.gain.gain.cancelScheduledValues(t);
    old.gain.gain.setValueAtTime(old.gain.gain.value, t);
    old.gain.gain.linearRampToValueAtTime(0, t + 0.5);
    setTimeout(() => { for (const n of old.nodes) { try { n.stop && n.stop(); } catch (e) {} try { n.disconnect(); } catch (e) {} } try { old.gain.disconnect(); } catch (e) {} }, 650);
  }

  function ambience(id) {
    if (id === 'off' || !RECIPES[id]) { if (ctx) stopAmb(); return; }
    if (!ensure()) return;
    if (amb && amb.id === id) return;
    stopAmb();
    const gain = ctx.createGain(); gain.gain.value = 0; gain.connect(ambBus);
    const nodes = RECIPES[id](gain);
    gain.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.8);
    amb = { id, nodes, gain };
  }

  // One enveloped note. `at` is seconds from now.
  function note(freq, at, dur, type = 'triangle', level = 0.5, wet = false) {
    const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(sfxBus); if (wet) g.connect(hall); o.start(t); o.stop(t + dur + 0.05);
    return o;
  }
  // Filtered noise swept between two frequencies: whooshes, risers, engine bursts.
  function sweep(from, to, at, dur, level = 0.5, type = 'bandpass', q = 1.2) {
    const t = ctx.currentTime + at, s = noiseSource(), f = filter(type, from, q), g = ctx.createGain();
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(level, t + dur * 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(sfxBus); g.connect(hall); s.start(t); s.stop(t + dur + 0.1);
  }
  // A pitch that glides: sub drops and rising tones.
  function glide(from, to, at, dur, level = 0.6, type = 'sine') {
    const o = note(from, at, dur, type, level, true);
    o.frequency.setValueAtTime(from, ctx.currentTime + at); o.frequency.exponentialRampToValueAtTime(to, ctx.currentTime + at + dur * 0.9);
  }
  const SFX = {
    tick() { note(NOTE.A5, 0, 0.06, 'sine', 0.25); },
    start() { note(NOTE.C5, 0, 0.18); note(NOTE.G5, 0.12, 0.35); },
    done() { for (const [n, at] of [[NOTE.E5, 0], [NOTE.G5, 0.18], [NOTE.C6, 0.36]]) { note(n, at, 0.9, 'sine', 0.5); note(n * 2, at, 0.5, 'sine', 0.12); } },
    park() { note(NOTE.G4, 0, 0.2, 'sine', 0.35); note(NOTE.C4, 0.14, 0.4, 'sine', 0.35); },
    error() { note(140, 0, 0.22, 'sine', 0.5); },
    capture() { note(NOTE.D5, 0, 0.09, 'sine', 0.3); note(NOTE.A5, 0.07, 0.16, 'sine', 0.3); },
    level() { [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6, NOTE.E6, NOTE.G6].forEach((n, i) => note(n, i * 0.07, 0.4, 'sine', 0.35)); },
    stage() {
      [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6].forEach((n, i) => note(n, i * 0.11, 0.3, 'triangle', 0.5));
      for (const n of [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6, NOTE.E6]) note(n, 0.5, 1.4, 'triangle', 0.28);
    },
    // --- small interface sounds, kept few and quiet ---
    tap() { note(NOTE.E5, 0, 0.05, 'sine', 0.12); },
    select() { note(NOTE.E5, 0, 0.3, 'sine', 0.2, true); note(NOTE.A5, 0.07, 0.5, 'sine', 0.18, true); },
    promote() { [NOTE.C5, NOTE.E5, NOTE.G5].forEach((n, i) => note(n, i * 0.08, 0.3, 'triangle', 0.28)); },
    drop() { note(NOTE.E5, 0, 0.18, 'sine', 0.22); note(NOTE.C5, 0.12, 0.35, 'sine', 0.22); },
    streak() { [NOTE.G4, NOTE.C5, NOTE.E5, NOTE.G5].forEach((n, i) => note(n, i * 0.09, 0.7, 'sine', 0.3, true)); note(NOTE.C6, 0.4, 1.2, 'sine', 0.16, true); },
    // --- cinematic cues ---
    whoosh() { sweep(300, 5200, 0, 1.3, 0.5); glide(70, 38, 0.9, 1.6, 0.6); },
    reveal() { glide(92, 46, 0, 2.2, 0.7); for (const n of [NOTE.C4, NOTE.G4, NOTE.C5, NOTE.E5]) note(n, 0.05, 2.6, 'triangle', 0.2, true); },
    count() { note(NOTE.A4, 0, 0.16, 'square', 0.16, true); },
    ignite() { note(NOTE.A5, 0, 0.5, 'square', 0.18, true); sweep(180, 2600, 0, 1.6, 0.7, 'lowpass', 0.8); glide(48, 110, 0, 1.5, 0.7, 'sawtooth'); glide(140, 40, 0, 0.9, 0.8); },
    riser() { sweep(400, 6400, 0, 2.2, 0.35); glide(110, 440, 0, 2.2, 0.16, 'sawtooth'); },
    impact() { glide(120, 34, 0, 1.8, 0.95); sweep(5000, 300, 0, 1.2, 0.4, 'lowpass', 0.7); },
    beam() { glide(330, 990, 0, 0.5, 0.22, 'triangle'); sweep(1200, 4800, 0, 0.6, 0.2); },
    warp() { sweep(200, 9000, 0, 2.6, 0.6); glide(55, 660, 0, 2.6, 0.3, 'sawtooth'); },
    boom() { glide(160, 28, 0, 2.6, 1); sweep(8000, 200, 0, 2, 0.5, 'lowpass', 0.7); for (const n of [NOTE.C4, NOTE.G4, NOTE.C5, NOTE.E5, NOTE.G5]) note(n, 0.3, 3, 'triangle', 0.2, true); },
    tour() {
      [NOTE.G4, NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6, NOTE.E6, NOTE.G6].forEach((n, i) => note(n, i * 0.1, 0.35, 'sawtooth', 0.22));
      for (const n of [NOTE.C5, NOTE.G5, NOTE.C6, NOTE.E6, NOTE.G6]) { note(n, 0.8, 2.2, 'triangle', 0.26); note(n * 1.003, 0.8, 2.2, 'sine', 0.14); }
    },
  };
  function sfx(name) {
    if (!sfxOn || !SFX[name] || !ensure()) return;
    try { SFX[name](); } catch (e) {}
  }

  return {
    sfx, ambience,
    setVolume(v) { volume = Math.min(1, Math.max(0, Number(v) || 0)); if (master) master.gain.value = volume; },
    setSfx(on) { sfxOn = !!on; },
    current() { return amb ? amb.id : 'off'; },
    unlock: ensure, // call from a click so later sounds (a timer finishing) are allowed to play
  };
}
