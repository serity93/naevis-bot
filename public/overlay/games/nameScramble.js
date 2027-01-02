// Name Scramble on the overlay: a card of jumbled letter tiles and a
// countdown. The first right answer in chat, or the clock, puts the letters in
// order and reveals a picture in the same card. The game ends on a leaderboard.
//
// Drawn from snapshots like This or That (see there), whose title, banner and
// whole-screen styles it shares. The bot never sends the answer before the
// result.

Games.register("nameScramble", (root) => {
  const { el, media, preload, fitText, localTime, burstFrom, leaderboard } = Games.helpers;

  // Tiles are as big as the longest line allows, up to max. A line that would
  // need them smaller than min wraps instead. An answer's are smaller, since
  // it's no puzzle and there's a picture over it.
  const PUZZLE = { max: 112, min: 62 };
  const ANSWER = { max: 76, min: 46 };
  const TILE_GAP = 8;
  const LINE_WIDTH = 1500;
  const WHAT = { group: "group", idol: "idol", both: "group and idol" };

  const wrap = el("div", "tot ns");
  const header = el("div", "tot-header");
  const title = el("div", "tot-title");
  title.append(el("span", "this", "Name"), " ", el("span", "that", "Scramble"));
  const subtitle = el("div", "tot-subtitle");
  header.append(title, subtitle);

  const banner = el("div", "tot-banner");
  const bannerText = el("div", "tot-banner-text");
  const bannerSub = el("div", "tot-banner-sub");
  const timer = el("div", "tot-timer");
  const timerFill = el("div", "tot-timer-fill");
  const timerText = el("div", "tot-timer-text");
  timer.append(timerFill, timerText);
  banner.append(bannerText, bannerSub, timer);

  const arena = el("div", "ns-arena");
  const card = el("div", "ns-card");
  const verdict = el("div", "gti-verdict");
  arena.append(card, verdict);

  const center = el("div", "tot-center");
  wrap.append(header, banner, arena, center);
  root.append(wrap);

  let last = null; // the previous snapshot
  let frame = 0; // the countdown's animation frame
  let timeouts = [];

  function later(fn, ms) {
    timeouts.push(setTimeout(fn, ms));
  }

  function cancelTimers() {
    cancelAnimationFrame(frame);
    frame = 0;
    timeouts.forEach(clearTimeout);
    timeouts = [];
  }

  // --- The card -----------------------------------------------------------

  // A line for each part of the name, a tile for each letter or symbol.
  function letters(lines, { max, min }) {
    const longest = Math.max(...lines.map((line) => [...line].length));
    const fits = Math.floor(LINE_WIDTH / longest) - TILE_GAP;
    const box = el("div", "ns-lines");
    box.style.setProperty("--tile", `${Math.max(min, Math.min(max, fits))}px`);
    box.style.setProperty("--gap", `${TILE_GAP}px`);
    let count = 0;
    for (const line of lines) {
      const row = el("div", "ns-line");
      for (const word of line.split(/\s+/)) {
        const group = el("div", "ns-word");
        for (const c of word) {
          const tile = el("span", "ns-tile", c);
          tile.style.animationDelay = `${Math.min(count++ * 30, 600)}ms`;
          group.append(tile);
        }
        row.append(group);
      }
      box.append(row);
    }
    return box;
  }

  function showScrambled(state) {
    arena.classList.remove("hidden");
    card.className = "ns-card";
    card.replaceChildren(letters(state.scrambled, PUZZLE));
    verdict.replaceChildren();
  }

  function showAnswer(state, live) {
    const won = state.winner !== null;
    arena.classList.remove("hidden");
    card.className = `ns-card solved ${won ? "won" : "nobody"}`;
    const picture = state.picture && media(state.picture.url, state.picture.mimeType);
    if (picture) picture.classList.add("ns-picture");
    card.replaceChildren(...(picture ? [picture] : []), letters(state.answer, ANSWER));
    verdict.className = `gti-verdict ${won ? "won" : "nobody"}`;
    verdict.textContent = won ? `Unscrambled by ${state.winner.name}!` : "Nobody got it...";
    fitText(verdict);
    if (!live) return;
    if (won) {
      Sounds.celebrate();
      burstFrom(card);
    } else {
      Sounds.sad();
    }
  }

  function clearCard() {
    arena.classList.add("hidden");
    card.replaceChildren();
    verdict.replaceChildren();
  }

  // --- The banner and countdown -------------------------------------------

  function setBanner(text, sub) {
    banner.classList.remove("hidden");
    bannerText.textContent = text;
    bannerSub.textContent = sub;
  }

  // Drains the bar to the phase's end. With ticks, the last three seconds
  // tick.
  function countdown(state, { ticks, label }) {
    timer.classList.remove("hidden");
    const end = localTime(state, state.endsAt);
    const total = Math.max(1, state.phaseMs);
    let lastSecond = null;
    const tick = () => {
      const left = Math.max(0, end - Date.now());
      timerFill.style.width = `${Math.min(100, (left / total) * 100)}%`;
      const seconds = Math.ceil(left / 1000);
      timerText.textContent = label ? label(seconds) : `${seconds}s`;
      timer.classList.toggle("urgent", ticks && seconds <= 3);
      if (ticks && seconds !== lastSecond && seconds <= 3 && seconds > 0 && lastSecond !== null)
        Sounds.tick();
      lastSecond = seconds;
      if (left > 0) frame = requestAnimationFrame(tick);
    };
    tick();
  }

  // --- Whole-screen moments -----------------------------------------------

  function showCenter(...children) {
    center.replaceChildren(...children);
    center.classList.add("shown");
  }

  function hideCenter() {
    center.classList.remove("shown");
    center.replaceChildren();
  }

  function intro(state) {
    const box = el("div", "tot-intro");
    box.append(
      el("div", "tot-intro-ready", "Get ready!"),
      el(
        "div",
        "tot-intro-how",
        `${state.totalRounds} round${state.totalRounds === 1 ? "" : "s"} · unscramble the ${
          WHAT[state.names]
        } and type it in chat · first right answer wins`,
      ),
    );
    showCenter(box);
  }

  // --- Snapshots ------------------------------------------------------------

  function render(state) {
    const prev = last;
    last = state;
    // Changes seen as they happen get sound and confetti; a catch-up doesn't.
    const live = prev !== null;
    subtitle.textContent = state.subtitle ?? "";
    subtitle.classList.toggle("hidden", !state.subtitle);
    preload(state.preload);
    if (prev && prev.phase === state.phase && prev.round === state.round) return;
    cancelTimers();

    const round = `Round ${state.round} of ${state.totalRounds}`;
    switch (state.phase) {
      case "intro":
        clearCard();
        banner.classList.add("hidden");
        intro(state);
        break;

      case "guessing":
        hideCenter();
        showScrambled(state);
        setBanner(`${round} · Unscramble the ${WHAT[state.names]}!`, "First right answer in chat wins");
        countdown(state, { ticks: true });
        if (live) Sounds.roundStart();
        break;

      case "timesup":
        hideCenter();
        // The letters are already up, unless the overlay has just loaded.
        if (!prev || prev.round !== state.round) showScrambled(state);
        setBanner(`${round} · Time's up!`, "Last guesses coming in...");
        timer.classList.add("hidden");
        break;

      case "result": {
        hideCenter();
        const { winner } = state;
        setBanner(
          round,
          winner
            ? `+${winner.points} point${winner.points === 1 ? "" : "s"} for ${winner.name}`
            : "No points this round",
        );
        showAnswer(state, live);
        const next = state.round >= state.totalRounds ? "Results" : "Next round";
        countdown(state, { ticks: false, label: (s) => `${next} in ${s}s` });
        break;
      }

      case "gameover":
        clearCard();
        banner.classList.add("hidden");
        leaderboard(state.leaderboard, {
          live,
          later,
          show: showCenter,
          winsText: (n) => `${n} round${n === 1 ? "" : "s"} won`,
        });
        break;

      case "stopped":
        clearCard();
        banner.classList.add("hidden");
        showCenter(el("div", "tot-stopped", "Game stopped"));
        break;
    }
  }

  function destroy() {
    cancelTimers();
    wrap.classList.add("closing");
    setTimeout(() => wrap.remove(), 500);
  }

  return { render, votes: () => {}, destroy };
});
