// OBS browser source for bias pulls. Listens to the bot's event stream and
// shows one card at a time, queueing pulls that arrive while one is showing.
//
// URL options, besides the required token:
//   duration=8   seconds each card stays up

(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get("token") ?? "";
  const durationMs = Math.max(2, Number(params.get("duration")) || 8) * 1000;
  // How long to wait for a gif or clip to load before showing the card anyway.
  const MEDIA_TIMEOUT_MS = 4000;
  const FADE_MS = 550;

  const stage = document.getElementById("stage");
  const queue = [];
  let playing = false;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function mediaElement(event) {
    if (!event.mediaUrl) return null;
    if (event.mimeType && event.mimeType.startsWith("video/")) {
      const video = document.createElement("video");
      video.src = event.mediaUrl;
      video.autoplay = true;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      return video;
    }
    const img = document.createElement("img");
    img.src = event.mediaUrl;
    img.alt = "";
    return img;
  }

  function loaded(media) {
    if (!media) return Promise.resolve();
    const ready = new Promise((resolve) => {
      const done = () => resolve();
      if (media instanceof HTMLVideoElement) {
        media.addEventListener("canplay", done, { once: true });
      } else {
        media.addEventListener("load", done, { once: true });
      }
      // A missing file still shows the card, just without the picture.
      media.addEventListener(
        "error",
        () => {
          media.remove();
          resolve();
        },
        { once: true },
      );
    });
    return Promise.race([ready, wait(MEDIA_TIMEOUT_MS)]);
  }

  function buildCard(event, media) {
    const card = document.createElement("div");
    card.className = media ? "card" : "card text-only";

    const label = document.createElement("div");
    label.className = "label";
    label.textContent = "Bias pull";
    card.append(label);

    if (media) {
      media.className = "media";
      card.append(media);
    }

    // textContent throughout: names come from the database and viewers'
    // display names, never as markup.
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = event.text;
    card.append(name);

    const by = document.createElement("div");
    by.className = "by";
    by.textContent = event.pulledBy ? `pulled by ${event.pulledBy}` : "test pull";
    card.append(by);

    return card;
  }

  async function show(event) {
    const media = mediaElement(event);
    const card = buildCard(event, media);
    stage.append(card);
    await loaded(media);
    // Two frames so the starting styles apply before the transition.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    card.classList.add("visible");
    await wait(durationMs);
    card.classList.add("leaving");
    await wait(FADE_MS);
    card.remove();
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
