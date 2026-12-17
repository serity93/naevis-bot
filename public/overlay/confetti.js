// Confetti for the reveal: a burst of paper pieces from a point, falling
// under gravity and fluttering as they go. Drawn on one full-page canvas, and
// the animation loop only runs while pieces are in the air.

window.Confetti = (() => {
  const COLORS = ["#ff8cc8", "#ffd166", "#6ee7f9", "#a78bfa", "#7cf29a", "#ffffff", "#ff5d73"];
  const GRAVITY = 1400; // px/s²
  const DRAG = 1.6; // per second, how fast sideways speed bleeds off
  const LIFETIME = 3.2; // seconds before a piece is gone

  const canvas = document.getElementById("confetti");
  const ctx = canvas.getContext("2d");
  let pieces = [];
  let running = false;
  let last = 0;

  function resize() {
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(window.innerWidth * ratio);
    canvas.height = Math.round(window.innerHeight * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  window.addEventListener("resize", resize);
  resize();

  const rand = (min, max) => min + Math.random() * (max - min);

  // count pieces from (x, y), thrown outwards in every direction but leaning
  // upwards, so they rise first and rain down around the card.
  // tint, when given, is mixed in as half the pieces: the pulled tier's colour.
  function burst(x, y, count = 180, power = 1, tint = null) {
    for (let i = 0; i < count; i++) {
      const angle = rand(0, Math.PI * 2);
      const speed = rand(350, 1100) * power;
      pieces.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.8 - rand(300, 700) * power,
        size: rand(7, 14),
        ratio: rand(0.4, 0.7), // height as a share of width
        color: tint && Math.random() < 0.5 ? tint : COLORS[Math.floor(Math.random() * COLORS.length)],
        round: Math.random() < 0.2,
        rotation: rand(0, Math.PI * 2),
        spin: rand(-12, 12),
        flutter: rand(6, 14), // how fast it flips edge-on and back
        phase: rand(0, Math.PI * 2),
        age: 0,
        life: rand(LIFETIME * 0.7, LIFETIME),
      });
    }
    if (!running) {
      running = true;
      last = performance.now();
      requestAnimationFrame(frame);
    }
  }

  function frame(now) {
    // Capped, so a frame delayed by a busy OBS doesn't teleport everything.
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    pieces = pieces.filter((p) => p.age < p.life && p.y < window.innerHeight + 40);
    for (const p of pieces) {
      p.age += dt;
      p.vx -= p.vx * DRAG * dt;
      // Falling paper reaches a gentle terminal speed instead of plummeting.
      p.vy = Math.min(p.vy + GRAVITY * dt, 420);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rotation += p.spin * dt;

      const fade = Math.min(1, (p.life - p.age) / 0.6);
      const flip = Math.cos(p.age * p.flutter + p.phase); // -1..1, edge-on at 0
      ctx.save();
      ctx.globalAlpha = Math.max(0, fade);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.scale(1, flip);
      ctx.fillStyle = p.color;
      if (p.round) {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-p.size / 2, (-p.size * p.ratio) / 2, p.size, p.size * p.ratio);
      }
      ctx.restore();
    }

    if (pieces.length > 0) {
      requestAnimationFrame(frame);
    } else {
      running = false;
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    }
  }

  return { burst };
})();
