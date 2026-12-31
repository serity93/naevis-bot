// This or That on the overlay: two idol cards side by side under the title,
// each with a vote bar, a countdown above them, and the winner celebrated
// when voting closes. In elimination the champion stays on stage, crowned,
// while challengers come and go.
//
// Drawn from snapshots: every phase change arrives as a whole picture of the
// screen, so a source reloaded mid-game draws the right thing at once. Sounds
// and confetti only play on a change seen live, not when catching up.

Games.register("thisOrThat", (root) => {
  const { el, media, preload, fitText, localTime } = Games.helpers;

  const SIDE_NAMES = ["1", "2"];
  // A champion's run, recap entries and the defeated list can get long.
  const MAX_DEFEATED_SHOWN = 8;

  const wrap = el("div", "tot");
  const header = el("div", "tot-header");
  // One span a word, so each can have its own colour.
  const title = el("div", "tot-title");
  title.append(el("span", "this", "This"), " ", el("span", "or", "or"), " ", el("span", "that", "That"));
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

  const arena = el("div", "tot-arena");
  const sides = [el("div", "tot-side left"), el("div", "tot-side right")];
  const vs = el("div", "tot-vs", "VS");
  arena.append(sides[0], vs, sides[1]);

  const center = el("div", "tot-center");
  wrap.append(header, banner, arena, center);
  root.append(wrap);

  let last = null; // the previous snapshot
  let cards = [null, null]; // { key, node, parts }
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

  // --- Cards ------------------------------------------------------------

  function buildCard(card, side) {
    const node = el("div", `tot-card side-${side} entering`);
    const label = el("div", "tot-label");
    const crown = el("div", "tot-crown", "👑");
    const streak = el("div", "tot-streak");
    const number = el("div", "tot-number", SIDE_NAMES[side]);
    const frameBox = el("div", "tot-media");
    const file = media(card.mediaUrl, card.mimeType);
    if (file) frameBox.append(file);
    else node.classList.add("no-media");
    const act = el("div", "tot-act", card.act);
    const name = el("div", "tot-name", card.name);
    const bar = el("div", "tot-bar");
    const fill = el("div", "tot-fill");
    const percent = el("div", "tot-percent");
    bar.append(fill, percent);
    const count = el("div", "tot-count");
    node.append(label, crown, streak, number, frameBox, act, name, bar, count);
    setTimeout(() => node.classList.remove("entering"), 700);
    return { key: card.key, node, parts: { label, crown, streak, fill, percent, count, name, act } };
  }

  // Puts the snapshot's cards on stage. A card whose key is already showing
  // stays put (the champion); anything else leaves and its replacement
  // slides in.
  function syncCards(state) {
    arena.classList.toggle(
      "no-media",
      state.cards.every((card) => !card.mediaUrl),
    );
    state.cards.forEach((card, side) => {
      const current = cards[side];
      if (current && current.key === card.key) {
        updateCrown(current, card);
        return;
      }
      if (current) leave(current.node);
      const next = buildCard(card, side);
      sides[side].append(next.node);
      fitText(next.parts.name);
      fitText(next.parts.act);
      updateCrown(next, card);
      cards[side] = next;
    });
  }

  function updateCrown(entry, card) {
    entry.node.classList.toggle("crowned", card.crowned);
    entry.parts.streak.textContent = card.crowned
      ? `🔥 ${card.streak} win${card.streak === 1 ? "" : "s"}`
      : "";
  }

  function leave(node) {
    // Leaves without its result, so it doesn't read as the new round's.
    node.classList.remove("won", "tied", "highlight");
    node.querySelector(".tot-label").textContent = "";
    node.classList.add("leaving");
    setTimeout(() => node.remove(), 600);
  }

  function clearCards() {
    cards.forEach((c) => c && leave(c.node));
    cards = [null, null];
  }

  function resetOutcome() {
    for (const c of cards) {
      if (!c) continue;
      c.node.classList.remove("won", "lost", "tied", "highlight");
      c.parts.label.textContent = "";
    }
  }

  // --- Votes ------------------------------------------------------------

  function showVotes(votes, percents, total) {
    const hidden = !percents;
    cards.forEach((c, side) => {
      if (!c) return;
      c.node.classList.toggle("votes-hidden", hidden);
      if (hidden) {
        c.parts.fill.style.width = "0%";
        c.parts.percent.textContent = "?";
        c.parts.count.textContent = "";
      } else {
        c.parts.fill.style.width = `${percents[side]}%`;
        c.parts.percent.textContent = `${percents[side]}%`;
        c.parts.count.textContent = `${votes[side]} vote${votes[side] === 1 ? "" : "s"}`;
      }
    });
    bannerSub.textContent = `${total} vote${total === 1 ? "" : "s"}${hidden && total > 0 ? " so far, results hidden until the end" : ""}`;
  }

  // --- The banner and countdown -----------------------------------------

  function setBanner(text, sub = "") {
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
      timerFill.style.width = `${(left / total) * 100}%`;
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

  // --- Tiebreak roulette --------------------------------------------------

  // A highlight that hops between the two cards, slowing down, and lands on
  // the winner just as the phase ends.
  function roulette(state, live) {
    const end = localTime(state, state.endsAt) - 250;
    const span = end - Date.now();
    if (span <= 0 || !live) {
      highlight(state.winner);
      return;
    }
    const hops = [];
    let gap = 70;
    let at = 0;
    while (at + gap < span) {
      hops.push(at);
      at += gap;
      gap *= 1.13;
    }
    hops.push(span);
    // Ends on the winner, whichever side that is.
    const first = (hops.length - 1) % 2 === 0 ? state.winner : 1 - state.winner;
    hops.forEach((time, i) =>
      later(() => {
        highlight(i % 2 === 0 ? first : 1 - first);
        Sounds.tiebreakTick();
      }, time),
    );
  }

  function highlight(side) {
    cards.forEach((c, i) => c && c.node.classList.toggle("highlight", i === side));
  }

  // --- The result -------------------------------------------------------

  function showOutcome(state, live) {
    resetOutcome();
    if (state.winner === null) {
      for (const c of cards) {
        c.node.classList.add("tied");
        c.parts.label.textContent = "Tie!";
      }
      return;
    }
    const winner = cards[state.winner];
    const loser = cards[1 - state.winner];
    winner.node.classList.add("won");
    winner.parts.label.textContent = "Winner!";
    loser.node.classList.add("lost");
    if (live) {
      Sounds.celebrate();
      burstFrom(winner.node);
    }
  }

  function burstFrom(node, scale = 1) {
    requestAnimationFrame(() => {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height * 0.35;
      Confetti.burst(x, y, Math.round(160 * scale), 1, "#ff8cc8");
      setTimeout(() => Confetti.burst(x, y - 40, Math.round(100 * scale), 1.3, "#ffd166"), 140);
    });
  }

  // --- Whole-screen moments ---------------------------------------------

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
    if (state.subtitle) box.append(el("div", "tot-intro-mode", state.subtitle));
    box.append(
      el("div", "tot-intro-ready", "Get ready!"),
      el(
        "div",
        "tot-intro-how",
        `${state.totalRounds} round${state.totalRounds === 1 ? "" : "s"} · type 1 or 2 in chat to vote`,
      ),
    );
    showCenter(box);
  }

  function miniCard(card, className) {
    const node = el("div", className);
    const frameBox = el("div", "tot-media");
    const file = media(card.mediaUrl, card.mimeType);
    if (file) frameBox.append(file);
    else node.classList.add("no-media");
    node.append(frameBox, el("div", "tot-act", card.act), el("div", "tot-name", card.name));
    return node;
  }

  function gameOver(state, live) {
    const box = el("div", "tot-over");
    const heading = el("div", "tot-over-title", "Game over!");
    box.append(heading);
    showCenter(box);
    if (live) Sounds.celebrate();

    // The champion or the recap follows a beat after the heading.
    const delay = live ? 1600 : 0;
    if (state.champion) {
      later(() => {
        const { card, streak, defeated } = state.champion;
        const champ = el("div", "tot-champion");
        champ.append(el("div", "tot-crown", "👑"), el("div", "tot-champion-label", "Champion"));
        const big = miniCard(card, "tot-champion-card");
        champ.append(big);
        champ.append(
          el(
            "div",
            "tot-champion-streak",
            streak > 1 ? `🔥 ${streak} wins in a row` : "🔥 Won the final round",
          ),
        );
        if (defeated.length > 0) {
          const shown = defeated.slice(0, MAX_DEFEATED_SHOWN).join(", ");
          const more =
            defeated.length > MAX_DEFEATED_SHOWN ? ` +${defeated.length - MAX_DEFEATED_SHOWN} more` : "";
          champ.append(el("div", "tot-defeated", `Defeated: ${shown}${more}`));
        }
        heading.classList.add("small");
        box.append(champ);
        big.querySelectorAll(".tot-name, .tot-act").forEach(fitText);
        if (live) {
          Sounds.celebrate();
          burstFrom(big, 1.6);
        }
      }, delay);
    } else if (state.recap) {
      later(() => {
        const strip = el("div", "tot-recap");
        // Just text: a tie's tile shrinks to match the rest.
        strip.classList.toggle(
          "no-media",
          state.recap.every((r) => !r.winner?.mediaUrl),
        );
        const n = state.recap.length;
        strip.style.setProperty("--size", n <= 5 ? "210px" : n <= 10 ? "150px" : n <= 20 ? "110px" : "84px");
        state.recap.forEach((r, i) => {
          const item = r.winner ? miniCard(r.winner, "tot-recap-item") : el("div", "tot-recap-item tie");
          if (!r.winner) item.append(el("div", "tot-recap-tie", "Tie"));
          item.prepend(el("div", "tot-recap-round", `R${r.round}`));
          item.style.animationDelay = `${i * 60}ms`;
          strip.append(item);
        });
        heading.classList.add("small");
        box.append(strip);
        strip.querySelectorAll(".tot-name").forEach(fitText);
      }, delay);
    }
  }

  // --- Snapshots --------------------------------------------------------

  function render(state) {
    const prev = last;
    last = state;
    // Changes seen as they happen get sound and confetti; a catch-up doesn't.
    const live = prev !== null;
    const changed = !prev || prev.phase !== state.phase || prev.round !== state.round;

    subtitle.textContent = state.subtitle ?? "";
    subtitle.classList.toggle("hidden", !state.subtitle);
    preload(state.preload);
    if (!changed) return;
    cancelTimers();
    highlight(null);

    switch (state.phase) {
      case "intro":
        arena.classList.add("hidden");
        banner.classList.add("hidden");
        intro(state);
        break;

      case "voting":
        hideCenter();
        arena.classList.remove("hidden");
        syncCards(state);
        resetOutcome();
        setBanner(`Round ${state.round} of ${state.totalRounds} · Type 1 or 2!`);
        showVotes(state.votes, state.percents, state.totalVotes);
        countdown(state, { ticks: true });
        if (live) Sounds.roundStart();
        break;

      // Votes sent in time still arrive, since viewers see the stream late.
      // The bar stays, empty, so the cards don't jump up and back.
      case "timesup":
        hideCenter();
        arena.classList.remove("hidden");
        syncCards(state);
        resetOutcome();
        setBanner(`Round ${state.round} of ${state.totalRounds} · Last votes coming in...`);
        showVotes(state.votes, state.percents, state.totalVotes);
        timer.classList.remove("hidden", "urgent");
        timerFill.style.width = "0%";
        timerText.textContent = "Time's up!";
        break;

      case "tiebreak":
        hideCenter();
        arena.classList.remove("hidden");
        syncCards(state);
        resetOutcome();
        showVotes(state.votes, state.percents, state.totalVotes);
        setBanner(
          state.totalVotes === 0 ? "No votes! Picking a winner..." : "Tie! Picking a winner...",
          bannerSub.textContent,
        );
        timer.classList.add("hidden");
        roulette(state, live);
        break;

      case "result": {
        hideCenter();
        arena.classList.remove("hidden");
        syncCards(state);
        showVotes(state.votes, state.percents, state.totalVotes);
        const winner = state.winner === null ? null : state.cards[state.winner];
        const headline = winner
          ? `${winner.name} wins round ${state.round}!`
          : state.totalVotes === 0
            ? `No votes in round ${state.round}`
            : `Round ${state.round} is a tie!`;
        setBanner(headline, bannerSub.textContent);
        showOutcome(state, live);
        const final = state.round >= state.totalRounds;
        countdown(state, {
          ticks: false,
          label: (s) => (final ? `Results in ${s}s` : `Next round in ${s}s`),
        });
        break;
      }

      case "gameover":
        clearCards();
        arena.classList.add("hidden");
        banner.classList.add("hidden");
        gameOver(state, live);
        break;

      case "stopped":
        clearCards();
        arena.classList.add("hidden");
        banner.classList.add("hidden");
        showCenter(el("div", "tot-stopped", "Game stopped"));
        break;
    }
  }

  function votes(update) {
    if (!last || !["voting", "timesup"].includes(last.phase) || update.round !== last.round) return;
    showVotes(update.votes, update.percents, update.totalVotes);
  }

  function destroy() {
    cancelTimers();
    wrap.classList.add("closing");
    setTimeout(() => wrap.remove(), 500);
  }

  return { render, votes, destroy };
});
