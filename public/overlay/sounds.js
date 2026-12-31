// The overlay's sounds: a drum roll under the teaser, a bell as the teaser
// flashes the pulled rarity, and a cymbal crash with a short fanfare at the
// reveal. All are synthesized with Web Audio, so there's nothing to download
// or license. Dropping your own files at
//   media/sounds/drumroll.mp3   (cut off at the reveal, so ~3.5 s is ideal)
//   media/sounds/flash.mp3      (the same for every rarity)
//   media/sounds/celebrate.mp3
//   media/sounds/sad.mp3        (nobody guessed the idol)
// replaces any of them. The overlay asks the server which exist when it loads,
// so reload the OBS source after adding or changing them.
//
// OBS browser sources may play audio without a click. A normal browser tab
// won't until the page has been clicked once, which only matters for testing.

window.Sounds = (() => {
  let files = {}; // name -> URL, for replacement files that exist

  const token = new URLSearchParams(location.search).get("token") ?? "";
  fetch(`/overlay/sounds?token=${encodeURIComponent(token)}`)
    .then((res) => (res.ok ? res.json() : {}))
    .then((found) => {
      files = found;
    })
    .catch(() => {});

  let ctx = null;
  let master = null;
  let noiseBuffer = null;

  // Created lazily and resumed on every use: a browser that blocked autoplay
  // at load may allow it later.
  function audio() {
    if (!ctx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return null;
      ctx = new AudioContext();
      // A compressor on the way out keeps stacked hits from clipping.
      const compressor = ctx.createDynamicsCompressor();
      master = ctx.createGain();
      master.gain.value = 0.8;
      master.connect(compressor).connect(ctx.destination);
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function noise(c) {
    if (!noiseBuffer) {
      noiseBuffer = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return noiseBuffer;
  }

  function envelope(c, t, peak, decay) {
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    return gain;
  }

  // One snare hit: a burst of filtered noise for the wires, and a short
  // falling tone for the drum's body.
  function snare(c, t, level) {
    const wires = c.createBufferSource();
    wires.buffer = noise(c);
    const band = c.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 2200;
    band.Q.value = 0.7;
    wires
      .connect(band)
      .connect(envelope(c, t, level, 0.11))
      .connect(master);
    wires.start(t, Math.random() * 1.5, 0.12);

    const body = c.createOscillator();
    body.type = "triangle";
    body.frequency.setValueAtTime(200, t);
    body.frequency.exponentialRampToValueAtTime(130, t + 0.07);
    body.connect(envelope(c, t, level * 0.5, 0.08)).connect(master);
    body.start(t);
    body.stop(t + 0.1);
  }

  // A roll that speeds up and swells over its length, so it builds the way
  // the shaking does.
  function synthDrumroll(c, seconds) {
    const start = c.currentTime + 0.02;
    let t = start;
    while (t < start + seconds) {
      const progress = (t - start) / seconds;
      const gap = 0.075 - 0.042 * progress; // 13 hits a second rising to 30
      const level = 0.22 + 0.5 * progress ** 1.5;
      // Alternating hands land a little unevenly, like a real roll.
      snare(c, t, level * (0.85 + Math.random() * 0.3));
      t += gap * (0.9 + Math.random() * 0.2);
    }
  }

  function crash(c, t) {
    const cymbal = c.createBufferSource();
    cymbal.buffer = noise(c);
    const high = c.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = 5000;
    cymbal
      .connect(high)
      .connect(envelope(c, t, 0.55, 1.8))
      .connect(master);
    cymbal.start(t, 0, 1.9);

    const kick = c.createOscillator();
    kick.type = "sine";
    kick.frequency.setValueAtTime(140, t);
    kick.frequency.exponentialRampToValueAtTime(45, t + 0.3);
    kick.connect(envelope(c, t, 0.9, 0.45)).connect(master);
    kick.start(t);
    kick.stop(t + 0.5);
  }

  function tone(c, freq, t, length, level, type = "triangle") {
    const osc = c.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    osc.connect(envelope(c, t, level, length)).connect(master);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  // Crash, a quick rising arpeggio, then a held major chord with a few
  // sparkles on top.
  function synthCelebrate(c) {
    const t = c.currentTime + 0.01;
    crash(c, t);
    const arpeggio = [523.25, 659.25, 783.99, 1046.5]; // C E G C
    arpeggio.forEach((freq, i) => tone(c, freq, t + i * 0.08, 0.3, 0.22));
    const chordAt = t + arpeggio.length * 0.08;
    for (const freq of [523.25, 659.25, 783.99, 1046.5]) tone(c, freq, chordAt, 1.4, 0.13);
    for (const freq of [261.63, 392.0]) tone(c, freq, chordAt, 1.4, 0.06, "sawtooth");
    for (let i = 0; i < 10; i++) {
      tone(c, 1800 + Math.random() * 2200, chordAt + 0.1 + Math.random() * 1.1, 0.25, 0.05, "sine");
    }
  }

  // The teaser's flash, just before the reveal: a bright bell, pitched up a
  // step for each star, with sparkles from epic up. Legendary rings twice, in
  // time with its second pulse.
  function synthFlash(c, stars) {
    const t = c.currentTime + 0.01;
    const freq = 587.33 * 2 ** (((stars - 1) * 3) / 12); // D5, up a minor third a star
    const ring = (at, level) => {
      tone(c, freq, at, 0.9, level, "sine");
      tone(c, freq * 2.01, at, 0.5, level * 0.35, "sine");
      tone(c, freq * 3.02, at, 0.25, level * 0.12, "triangle");
    };
    ring(t, 0.22 + stars * 0.03);
    if (stars >= 5) ring(t + 0.22, 0.32);
    if (stars >= 4) {
      for (let i = 0; i < 6 + stars * 2; i++) {
        tone(c, 2200 + Math.random() * 2600, t + 0.05 + Math.random() * 0.5, 0.2, 0.045, "sine");
      }
    }
  }

  // A round opening: a quick rising two-note chime.
  function synthRoundStart(c) {
    const t = c.currentTime + 0.01;
    tone(c, 659.25, t, 0.25, 0.18, "sine"); // E5
    tone(c, 987.77, t + 0.11, 0.45, 0.2, "sine"); // B5
    tone(c, 1975.5, t + 0.11, 0.2, 0.04, "sine");
  }

  // The last seconds of a round: a short woodblock knock.
  function synthTick(c) {
    const t = c.currentTime + 0.01;
    tone(c, 1200, t, 0.06, 0.25, "square");
    tone(c, 800, t, 0.08, 0.15, "sine");
  }

  // Each hop of the tiebreak roulette: a light blip.
  function synthBlip(c) {
    const t = c.currentTime + 0.005;
    tone(c, 1568, t, 0.07, 0.12, "triangle");
  }

  // The picture zooming out: a short rising whoosh.
  function synthZoom(c) {
    const t = c.currentTime + 0.01;
    const air = c.createBufferSource();
    air.buffer = noise(c);
    const band = c.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.2;
    band.frequency.setValueAtTime(350, t);
    band.frequency.exponentialRampToValueAtTime(2600, t + 0.45);
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.35, t + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    air.connect(band).connect(gain).connect(master);
    air.start(t, 0, 0.6);
  }

  // Another name in the box of who's got it: a small bright ding.
  function synthGotIt(c) {
    const t = c.currentTime + 0.01;
    tone(c, 1318.5, t, 0.3, 0.12, "sine"); // E6
    tone(c, 1760, t + 0.06, 0.35, 0.1, "sine"); // A6
  }

  // Nobody got it: a muted trombone sighing down four notes, the last one
  // long and wobbling.
  function synthSad(c) {
    const t = c.currentTime + 0.02;
    const notes = [293.66, 277.18, 261.63, 246.94]; // D C# C B
    notes.forEach((freq, i) => {
      const last = i === notes.length - 1;
      const at = t + i * 0.36;
      const length = last ? 1.3 : 0.32;
      const osc = c.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(freq, at);
      osc.frequency.linearRampToValueAtTime(freq * (last ? 0.9 : 0.985), at + length);
      if (last) {
        const wobble = c.createOscillator();
        const depth = c.createGain();
        wobble.frequency.value = 5.5;
        depth.gain.value = 7;
        wobble.connect(depth).connect(osc.frequency);
        wobble.start(at);
        wobble.stop(at + length);
      }
      const mute = c.createBiquadFilter();
      mute.type = "lowpass";
      mute.frequency.setValueAtTime(500, at);
      mute.frequency.linearRampToValueAtTime(1300, at + 0.09);
      mute.frequency.linearRampToValueAtTime(450, at + length);
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(0.32, at + 0.04);
      gain.gain.setValueAtTime(0.32, at + length * 0.6);
      gain.gain.linearRampToValueAtTime(0.0001, at + length);
      osc.connect(mute).connect(gain).connect(master);
      osc.start(at);
      osc.stop(at + length + 0.02);
    });
  }

  function playFile(url, maxSeconds) {
    const el = new Audio(url);
    el.play().catch(() => {});
    if (maxSeconds) setTimeout(() => el.pause(), maxSeconds * 1000);
  }

  return {
    drumroll(seconds) {
      if (files.drumroll) return playFile(files.drumroll, seconds);
      const c = audio();
      if (c) synthDrumroll(c, seconds);
    },
    celebrate() {
      if (files.celebrate) return playFile(files.celebrate);
      const c = audio();
      if (c) synthCelebrate(c);
    },
    roundStart() {
      const c = audio();
      if (c) synthRoundStart(c);
    },
    tick() {
      const c = audio();
      if (c) synthTick(c);
    },
    tiebreakTick() {
      const c = audio();
      if (c) synthBlip(c);
    },
    zoom() {
      const c = audio();
      if (c) synthZoom(c);
    },
    gotIt() {
      const c = audio();
      if (c) synthGotIt(c);
    },
    sad() {
      if (files.sad) return playFile(files.sad);
      const c = audio();
      if (c) synthSad(c);
    },
    // stars: the pulled tier, 1 (common) to 5 (legendary).
    flash(stars) {
      if (files.flash) return playFile(files.flash);
      const c = audio();
      if (c) synthFlash(c, stars);
    },
  };
})();
