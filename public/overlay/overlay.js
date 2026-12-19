// OBS browser source for bias pulls and games. Listens to the bot's event
// stream: games are drawn by games/games.js, and pulls are played here in two
// stages, one pull at a time:
//
//   1. "<user> is pulling a bias..." shakes harder and harder over a drum roll,
//      its border and glow cycling through every rarity's colour faster and
//      brighter, like a loot box charging up. Just before the end it stops
//      dead and flashes the colour of the rarity that was pulled.
//   2. At the end of the roll it's swapped for the idol card, in that rarity's
//      colour, popping in with a cymbal crash, a fanfare and a burst of
//      confetti.
//
// The server sends the stage lengths with each pull, because it uses them to
// hold the chat announcement until the reveal.

(() => {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const stage = document.getElementById("stage");
  const queue = [];
  let playing = false;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // How long the teaser shows the pulled rarity's colour before the reveal.
  // Taken out of the end of the drum roll, never added to it: the server times
  // the chat announcement by the roll's length.
  const SETTLE_MS = 700;

  // For a pull from a bot older than rarities, should one still be queued.
  const FALLBACK_RARITY = { key: "COMMON", label: "COMMON", stars: 1, color: "#e9e6f0" };

  // textContent throughout: names come from the database and viewers'
  // display names, never as markup.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function slot(...children) {
    const wrapper = el("div", "slot");
    wrapper.append(...children);
    stage.append(wrapper);
    return wrapper;
  }

  function mediaElement(event) {
    if (!event.mediaUrl) return null;
    if (event.mimeType && event.mimeType.startsWith("video/")) {
      const video = el("video", "media");
      video.src = event.mediaUrl;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "auto";
      return video;
    }
    const img = el("img", "media");
    img.src = event.mediaUrl;
    img.alt = "";
    return img;
  }

  // Shakes the teaser's slot until the returned function is called. The
  // amplitude grows over the drum roll, from a nervous jitter to a rattle.
  function shake(target, durationMs) {
    const start = performance.now();
    let frame = 0;
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const amplitude = 1.5 + 9 * progress ** 1.7; // px
      const x = (Math.random() * 2 - 1) * amplitude;
      const y = (Math.random() * 2 - 1) * amplitude * 0.6;
      const angle = (Math.random() * 2 - 1) * amplitude * 0.22; // deg
      target.style.transform = `translate(${x}px, ${y}px) rotate(${angle}deg)`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }

  // Spins the rainbow border and glow (overlay.css draws them from --angle and
  // --charge) until the returned function is called. Both speed up and
  // brighten over durationMs, in step with the shake.
  function shimmer(target, durationMs) {
    const start = performance.now();
    let last = start;
    let angle = Math.random() * 360;
    let frame = 0;
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / durationMs);
      const degreesPerSecond = 160 + 1100 * progress ** 2;
      angle = (angle + (degreesPerSecond * (now - last)) / 1000) % 360;
      last = now;
      target.style.setProperty("--angle", `${angle}deg`);
      target.style.setProperty("--charge", progress.toFixed(3));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }

  function rarityClass(rarity) {
    return `rarity-${rarity.key.toLowerCase()}`;
  }

  function teaserCard(name) {
    const card = el("div", "card teaser");
    const dots = el("span", "dots");
    dots.append(el("span", "", "."), el("span", "", "."), el("span", "", "."));
    card.append(el("span", "user", name), " is pulling a bias", dots);
    return card;
  }

  function revealCard(name, event, media, rarity) {
    const card = el("div", `card reveal ${rarityClass(rarity)}${media ? "" : " text-only"}`);
    card.style.setProperty("--tier", rarity.color);
    card.style.setProperty("--power", rarity.stars);
    const headline = el("div", "headline");
    headline.append(el("span", "user", name), " has pulled");
    card.append(headline);
    if (media) card.append(media);
    card.append(el("div", "stars", `${"★".repeat(rarity.stars)} ${rarity.label}`));
    card.append(el("div", "idol", event.text));
    if (event.note) card.append(el("div", "note", event.note));
    return card;
  }

  // Shrinks a one-line element's font until it fits the widest its card can
  // be, so a long act and name ("Red Velvet - IRENE & SEULGI Seulgi") stays on
  // one line. Short names keep the full size from the stylesheet. Needs the
  // card in the page, since it measures the rendered text.
  function fitOneLine(text, card) {
    const box = getComputedStyle(card);
    const frame = [box.paddingLeft, box.paddingRight, box.borderLeftWidth, box.borderRightWidth]
      .map((v) => parseFloat(v) || 0)
      .reduce((sum, v) => sum + v, 0);
    // Never wider than the card's max-width, nor than the page (a small OBS
    // source).
    let room = Math.min(parseFloat(box.maxWidth) || Infinity, window.innerWidth - frame - 16);
    if (box.boxSizing === "border-box") room -= frame;
    // The outline is drawn half outside the glyphs, beyond the measured width.
    room -= parseFloat(getComputedStyle(text).webkitTextStrokeWidth) || 0;
    const width = text.scrollWidth;
    if (width <= room) return;
    const size = parseFloat(getComputedStyle(text).fontSize);
    text.style.fontSize = `${Math.floor(size * (room / width) * 10) / 10}px`;
  }

  async function show(event) {
    // Every pull names who made it; this is only a fallback.
    const name = event.pulledBy || "Someone";

    // Start loading the gif now, so it's ready by the time it's revealed.
    const media = mediaElement(event);
    if (media instanceof HTMLVideoElement) media.load();
    if (media) {
      // A file that fails to load drops out of the card rather than leaving
      // a broken image in it.
      media.addEventListener("error", () => media.remove(), { once: true });
    }

    const rarity = event.rarity ?? FALLBACK_RARITY;
    const settleMs = Math.min(SETTLE_MS, event.drumrollMs * 0.3);
    const chargeMs = event.drumrollMs - settleMs;

    // Stage 1a: the teaser and drum roll, shimmering through every rarity.
    // The glow is its own layer under the card, so it lights up around the
    // card without washing out the text.
    const teaser = teaserCard(name);
    const teaserSlot = slot(el("div", "glow"), teaser);
    teaserSlot.classList.add("rolling");
    Sounds.drumroll(event.drumrollMs / 1000);
    const stopShaking = shake(teaserSlot, chargeMs);
    const stopShimmer = shimmer(teaserSlot, chargeMs);
    await wait(chargeMs);

    // Stage 1b: it stops dead and flashes the pulled rarity's colour.
    stopShaking();
    stopShimmer();
    teaserSlot.style.transform = "";
    teaserSlot.style.setProperty("--tier", rarity.color);
    teaserSlot.style.setProperty("--power", rarity.stars);
    teaserSlot.classList.replace("rolling", "settle");
    teaserSlot.classList.add(rarityClass(rarity));
    teaserSlot.append(el("div", "flash"));
    Sounds.flash(rarity.stars);
    await wait(settleMs);

    // Stage 2: the reveal. The teaser shrinks away as the idol card pops in
    // over it.
    teaserSlot.classList.add("vanish");
    setTimeout(() => teaserSlot.remove(), 220);

    const reveal = revealCard(name, event, media, rarity);
    slot(reveal);
    fitOneLine(reveal.querySelector(".idol"), reveal);
    if (media instanceof HTMLVideoElement) media.play().catch(() => {});
    Sounds.celebrate();
    // Once the card has layout, burst from its middle, with a second, wider
    // puff a beat later. Rarer pulls throw more, partly in their own colour,
    // and a legendary gets a third.
    requestAnimationFrame(() => {
      const box = reveal.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const more = 1 + (rarity.stars - 1) * 0.2;
      const tint = rarity.stars > 1 ? rarity.color : null;
      Confetti.burst(x, y, Math.round(200 * more), 1, tint);
      setTimeout(() => Confetti.burst(x, y - box.height * 0.2, Math.round(120 * more), 1.35, tint), 140);
      if (rarity.stars >= 5) setTimeout(() => Confetti.burst(x, y, 220, 1.6, tint), 420);
    });

    await wait(event.revealMs);
    reveal.classList.add("leaving");
    await wait(event.exitMs);
    reveal.parentElement.remove();
  }

  async function drain() {
    if (playing) return;
    playing = true;
    while (queue.length > 0) {
      try {
        await show(queue.shift());
      } catch (err) {
        console.error("Failed to show a pull", err);
      }
    }
    playing = false;
  }

  const events = new EventSource(`/overlay/events?token=${encodeURIComponent(token)}`);
  events.addEventListener("pull", (message) => {
    queue.push(JSON.parse(message.data));
    void drain();
  });
  events.addEventListener("game", (message) => {
    try {
      Games.render(JSON.parse(message.data).state);
    } catch (err) {
      console.error("Failed to draw a game", err);
    }
  });
  events.addEventListener("game-votes", (message) => {
    try {
      Games.votes(JSON.parse(message.data));
    } catch (err) {
      console.error("Failed to show votes", err);
    }
  });
})();
