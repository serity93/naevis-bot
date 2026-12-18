// The game layer of the overlay. The bot sends a whole snapshot of the game
// screen on every change ("game" events) and a running tally while votes come
// in ("game-votes"). Each game registers a renderer for its kind; this routes
// snapshots to the right one and builds a fresh renderer for each new game.
//
// Bias pulls are drawn by overlay.js on their own layer. The bot holds them
// back while a game is on, so the two never overlap.

window.Games = (() => {
  const root = document.getElementById("game");
  const factories = {};
  let active = null; // { kind, gameId, renderer }

  // textContent throughout: names come from the database, never as markup.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Files loaded ahead of the round that shows them, by URL. A card takes its
  // element from here when it can, so the file is already decoded.
  const preloaded = new Map();

  function createMedia(url, mimeType) {
    if (mimeType && mimeType.startsWith("video/")) {
      const video = el("video", "media");
      video.src = url;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "auto";
      video.load();
      return video;
    }
    const img = el("img", "media");
    img.src = url;
    img.alt = "";
    return img;
  }

  function preload(urls, mimeTypes = {}) {
    for (const url of urls) {
      if (preloaded.has(url)) continue;
      const guess = /\.(webm|mp4)$/i.test(url) ? "video/mp4" : "image/*";
      preloaded.set(url, createMedia(url, mimeTypes[url] ?? guess));
    }
    // Keep the cache small: a long game would otherwise hold every file.
    while (preloaded.size > 12) preloaded.delete(preloaded.keys().next().value);
  }

  // An <img> or <video> for a card, or null for a card with no file. A file
  // that fails to load drops out rather than showing as broken.
  function media(url, mimeType) {
    if (!url) return null;
    let node = preloaded.get(url);
    preloaded.delete(url);
    if (!node) node = createMedia(url, mimeType);
    node.addEventListener("error", () => node.remove(), { once: true });
    if (node instanceof HTMLVideoElement) node.play().catch(() => {});
    return node;
  }

  // Shrinks a one-line element's font until it fits its box. Needs the
  // element in the page, since it measures the rendered text.
  function fitText(node) {
    node.style.fontSize = "";
    const room = node.clientWidth;
    const width = node.scrollWidth;
    if (room === 0 || width <= room) return;
    const size = parseFloat(getComputedStyle(node).fontSize);
    node.style.fontSize = `${Math.floor(size * (room / width) * 10) / 10}px`;
  }

  // The server's deadline in this machine's clock.
  function localTime(state, serverTime) {
    return serverTime + (Date.now() - state.serverNow);
  }

  function register(kind, factory) {
    factories[kind] = factory;
  }

  function clear() {
    if (!active) return;
    active.renderer.destroy();
    active = null;
  }

  function render(state) {
    if (!state) return clear();
    if (!active || active.kind !== state.kind || active.gameId !== state.gameId) {
      clear();
      const factory = factories[state.kind];
      if (!factory) return console.warn("No renderer for game", state.kind);
      active = { kind: state.kind, gameId: state.gameId, renderer: factory(root) };
    }
    active.renderer.render(state);
  }

  function votes(update) {
    if (active && active.gameId === update.gameId) active.renderer.votes(update);
  }

  return { register, render, votes, helpers: { el, media, preload, fitText, localTime } };
})();
