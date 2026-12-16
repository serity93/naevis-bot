// The overlay's two sounds: a drum roll under the teaser, and a cymbal crash
// with a short fanfare at the reveal. Both are synthesized with Web Audio, so
// there's nothing to download or license. Dropping your own files at
//   media/sounds/drumroll.mp3   (cut off at the reveal, so ~3.5 s is ideal)
//   media/sounds/celebrate.mp3
// replaces either one. The overlay asks the server which exist when it loads,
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
  };
})();
