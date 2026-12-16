// OBS browser source for bias pulls. Listens to the bot's event stream and
// plays each pull in two stages, one pull at a time:
//
//   1. "<user> is pulling a bias..." shakes harder and harder over a drum roll.
//   2. At the end of the roll it's swapped for the idol card, popping in with
//      a cymbal crash, a fanfare and a burst of confetti.
//
// The server sends the stage lengths with each pull, because it uses them to
// hold the chat announcement until the reveal.

(() => {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const stage = document.getElementById("stage");
  const queue = [];
  let playing = false;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // textContent throughout: names come from the database and viewers'
  // display names, never as markup.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function slot(card) {
    const wrapper = el("div", "slot");
    wrapper.append(card);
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

  function teaserCard(name) {
    const card = el("div", "card teaser");
    const dots = el("span", "dots");
    dots.append(el("span", "", "."), el("span", "", "."), el("span", "", "."));
    card.append(el("span", "user", name), " is pulling a bias", dots);
    return card;
  }

  function revealCard(name, event, media) {
    const card = el("div", media ? "card reveal" : "card reveal text-only");
    const headline = el("div", "headline");
    headline.append(el("span", "user", name), " has pulled");
    card.append(headline);
    if (media) card.append(media);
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

    // Stage 1: the teaser and drum roll.
    const teaser = teaserCard(name);
    const teaserSlot = slot(teaser);
    Sounds.drumroll(event.drumrollMs / 1000);
    const stopShaking = shake(teaserSlot, event.drumrollMs);
    await wait(event.drumrollMs);

    // Stage 2: the reveal. The teaser shrinks away as the idol card pops in
    // over it.
    stopShaking();
    teaser.classList.add("vanish");
    setTimeout(() => teaserSlot.remove(), 220);

    const reveal = revealCard(name, event, media);
    slot(reveal);
    fitOneLine(reveal.querySelector(".idol"), reveal);
    if (media instanceof HTMLVideoElement) media.play().catch(() => {});
    Sounds.celebrate();
    // Once the card has layout, burst from its middle, with a second, wider
    // puff a beat later.
    requestAnimationFrame(() => {
      const box = reveal.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      Confetti.burst(x, y, 200, 1);
      setTimeout(() => Confetti.burst(x, y - box.height * 0.2, 120, 1.35), 140);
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
})();
