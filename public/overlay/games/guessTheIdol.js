// Guess the Idol on the overlay: one picture, zoomed right in, that zooms out
// in steps while a countdown runs. The first right guess in chat reveals it
// all with who got it, and the game ends on a leaderboard. When everyone can
// score, the round runs its full time instead, and a box beside the picture
// lists who's got it as they do.
//
// Drawn from snapshots like This or That (see there), whose title, banner and
// whole-screen styles it shares. The bot never sends the answer before the
// result.

Games.register("guessTheIdol", (root) => {
  const { el, media, preload, fitText, localTime } = Games.helpers;

  // The most room a picture gets. It fills this as far as its shape allows.
  const PICTURE = { width: 1240, height: 540 };
  // With the box of who's got it beside it.
  const PICTURE_BESIDE_BOX = { width: 1000, height: 540 };
  // When each place is revealed on the leaderboard, after "Game over!".
  const PODIUM_AT = { 3: 1400, 2: 2700, 1: 4300 };

  const wrap = el("div", "tot gti");
  const header = el("div", "tot-header");
  const title = el("div", "tot-title");
  title.append(el("span", "this", "Guess"), " ", el("span", "or", "the"), " ", el("span", "that", "Idol"));
  const subtitle = el("div", "tot-subtitle");
  header.append(title, subtitle);

  const banner = el("div", "tot-banner");
  const bannerText = el("div", "tot-banner-text");
  const bannerSub = el("div", "tot-banner-sub");
  const timer = el("div", "tot-timer");
  const timerFill = el("div", "tot-timer-fill");
  const timerText = el("div", "tot-timer-text");
  const marks = el("div", "gti-marks");
  timer.append(timerFill, marks, timerText);
  banner.append(bannerText, bannerSub, timer);

  const arena = el("div", "gti-arena");
  const frameBox = el("div", "gti-frame");
  const answer = el("div", "gti-answer");
  const guessed = el("div", "gti-guessed hidden");
  const guessedCount = el("span", "gti-guessed-count");
  const guessedTitle = el("div", "gti-guessed-title", "Got it! ");
  guessedTitle.append(guessedCount);
  const guessedList = el("div", "gti-guessed-list");
  guessed.append(guessedTitle, guessedList);
  arena.append(frameBox, answer, guessed);

  const center = el("div", "tot-center");
  wrap.append(header, banner, arena, center);
  root.append(wrap);

  let last = null; // the previous snapshot
  let shown = null; // { round, node } of the picture on screen
  let listed = new Set(); // names in the box
  let lastDing = 0;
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

  // --- The picture --------------------------------------------------------

  // Puts the round's picture in the frame, enlarged around its focus. The
  // same element stays for the whole round, so a gif plays on through the
  // zooms and only its transform moves.
  function showPicture(state, live) {
    const { url, mimeType, scale, focus } = state.picture;
    if (!shown || shown.round !== state.round) {
      const node = media(url, mimeType);
      node.classList.add("gti-picture");
      shown = { round: state.round, node };
      // Hidden until its size is known, or the frame would flash the wrong
      // shape.
      frameBox.classList.add("loading");
      frameBox.replaceChildren(node);
      zoomTo(node, scale, focus);
      whenSized(node, (width, height) => {
        if (shown?.node !== node) return;
        const room = state.everyone ? PICTURE_BESIDE_BOX : PICTURE;
        const fit = Math.min(room.width / width, room.height / height);
        frameBox.style.width = `${Math.round(width * fit)}px`;
        frameBox.style.height = `${Math.round(height * fit)}px`;
        frameBox.classList.remove("loading");
        // From here on, changes of zoom are animated.
        requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add("smooth")));
      });
      return;
    }
    if (!live) shown.node.classList.remove("smooth");
    zoomTo(shown.node, scale, focus);
  }

  // Moves the focus to the middle of the frame, as near as it can go without
  // showing past the picture's edge.
  function zoomTo(node, scale, focus) {
    const start = (at) => Math.min(Math.max(at - 0.5 / scale, 0), 1 - 1 / scale);
    node.style.transform = `scale(${scale}) translate(${-100 * start(focus.x)}%, ${-100 * start(focus.y)}%)`;
  }

  function whenSized(node, done) {
    const isVideo = node instanceof HTMLVideoElement;
    const check = () => {
      const width = isVideo ? node.videoWidth : node.naturalWidth;
      const height = isVideo ? node.videoHeight : node.naturalHeight;
      if (width > 0 && height > 0) return (done(width, height), true);
      return false;
    };
    if (!check()) node.addEventListener(isVideo ? "loadedmetadata" : "load", check, { once: true });
  }

  function clearPicture() {
    shown = null;
    frameBox.replaceChildren();
    answer.replaceChildren();
    arena.classList.add("hidden");
  }

  // --- Who's got it ---------------------------------------------------------

  // The box of names, when everyone can score: the first to get it stays at
  // the top, and the newest go in under them.
  function showGuessed(state, live) {
    guessed.classList.toggle("hidden", !state.guessed);
    if (!state.guessed) return;
    const { count, players } = state.guessed;
    guessedCount.textContent = String(count);
    const before = listed;
    listed = new Set(players.map((p) => p.name));
    const isNew = (p) => live && !before.has(p.name);

    const rows = players.map((p, i) => {
      const row = el("div", `gti-guessed-row${i === 0 ? " first" : ""}${isNew(p) ? " new" : ""}`);
      const name = el("span", "gti-guessed-name", p.name);
      row.append(name, el("span", "gti-guessed-points", `+${p.points}`));
      return row;
    });
    if (count > players.length) rows.push(el("div", "gti-guessed-more", `+${count - players.length} more`));
    if (count === 0)
      rows.push(el("div", "gti-guessed-more", state.phase === "result" ? "Nobody" : "Nobody yet"));
    guessedList.replaceChildren(...rows);
    guessedList.querySelectorAll(".gti-guessed-name").forEach(fitText);

    // One ding for a burst of names, not one each.
    if (players.some(isNew) && Date.now() - lastDing > 250) {
      lastDing = Date.now();
      Sounds.gotIt();
    }
  }

  // --- The banner and countdown -------------------------------------------

  function setBanner(text, sub) {
    banner.classList.remove("hidden");
    bannerText.textContent = text;
    bannerSub.textContent = sub;
  }

  function points(n) {
    return `${n} point${n === 1 ? "" : "s"}`;
  }

  function guessNow(state) {
    return `Guess now for ${points(state.points)}`;
  }

  function resultLine({ winner, everyone, guessed: box }) {
    if (!winner) return "No points this round";
    if (!everyone) return `+${points(winner.points)} for ${winner.name}`;
    return `${box.count} ${box.count === 1 ? "person" : "people"} got it`;
  }

  // Drains the bar to the phase's end. With ticks, the last three seconds
  // tick.
  function countdown(state, { ticks, label }) {
    timer.classList.remove("hidden");
    marks.classList.toggle("hidden", state.phase !== "guessing");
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

  // Where on the bar each zoom happens.
  function setMarks(count) {
    marks.replaceChildren(
      ...Array.from({ length: count - 1 }, (_, i) => {
        const mark = el("div", "gti-mark");
        mark.style.left = `${((i + 1) / count) * 100}%`;
        return mark;
      }),
    );
  }

  // --- The result ---------------------------------------------------------

  function showAnswer(state, live) {
    const { act, name } = state.answer;
    const won = state.winner !== null;
    const actLine = el("div", "tot-act", act);
    const nameLine = el("div", "tot-name", name);
    const verdict = el(
      "div",
      `gti-verdict ${won ? "won" : "nobody"}`,
      !won
        ? "Nobody got it..."
        : state.everyone
          ? `${state.winner.name} got it first!`
          : `Guessed by ${state.winner.name}!`,
    );
    answer.replaceChildren(actLine, nameLine, verdict);
    [actLine, nameLine, verdict].forEach(fitText);
    frameBox.classList.toggle("won", won);
    frameBox.classList.toggle("nobody", !won);
    if (!live) return;
    if (won) {
      Sounds.celebrate();
      burstFrom(frameBox);
    } else {
      Sounds.sad();
    }
  }

  function clearAnswer() {
    answer.replaceChildren();
    frameBox.classList.remove("won", "nobody");
  }

  function burstFrom(node, scale = 1) {
    requestAnimationFrame(() => {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height * 0.35;
      Confetti.burst(x, y, Math.round(180 * scale), 1, "#ff8cc8");
      setTimeout(() => Confetti.burst(x, y - 40, Math.round(110 * scale), 1.3, "#ffd166"), 140);
    });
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
        `${state.totalRounds} round${state.totalRounds === 1 ? "" : "s"} · type the ${
          state.requireAct ? "group and idol" : "idol's name"
        } in chat · ${
          state.everyone ? "everyone who gets it scores, look for your name!" : "first right answer wins"
        }`,
      ),
    );
    showCenter(box);
  }

  const MEDALS = { 1: "👑", 2: "🥈", 3: "🥉" };

  function podiumStep(entry, everyone) {
    const step = el("div", `gti-step place-${entry.place}`);
    const name = el("div", "gti-step-name", entry.name);
    const card = el("div", "gti-step-card");
    if (entry.place === 1) card.append(el("div", "gti-step-champion", "Champion"));
    card.append(
      name,
      el("div", "gti-step-points", points(entry.points)),
      el(
        "div",
        "gti-step-wins",
        everyone
          ? `${entry.wins} right answer${entry.wins === 1 ? "" : "s"}`
          : `${entry.wins} round${entry.wins === 1 ? "" : "s"} won`,
      ),
    );
    step.append(
      el("div", "gti-step-medal", MEDALS[entry.place]),
      card,
      el("div", "gti-step-block", String(entry.place)),
    );
    return { step, name };
  }

  // "Game over!", then third, second and the champion in turn, then everyone
  // else who scored.
  function gameOver(state, live) {
    const { top, more } = state.leaderboard;
    const box = el("div", "tot-over");
    const heading = el("div", "tot-over-title", "Game over!");
    box.append(heading);
    showCenter(box);

    if (top.length === 0) {
      const nobody = el("div", "gti-verdict nobody", "Nobody scored this time...");
      box.append(nobody);
      if (live) Sounds.sad();
      return;
    }
    if (live) Sounds.roundStart();

    const podium = el("div", "gti-podium");
    const steps = new Map();
    // Second on the left, the champion in the middle, third on the right.
    for (const place of [2, 1, 3]) {
      const entry = top[place - 1];
      if (!entry) continue;
      const { step, name } = podiumStep(entry, state.everyone);
      steps.set(place, step);
      podium.append(step);
      later(() => fitText(name), 0);
    }

    const rest = el("div", "gti-rest");
    for (const entry of top.slice(3)) {
      const row = el("div", "gti-rest-row");
      row.append(
        el("span", "gti-rest-place", String(entry.place)),
        el("span", "gti-rest-name", entry.name),
        el("span", "gti-rest-points", String(entry.points)),
      );
      rest.append(row);
    }
    if (more > 0) rest.append(el("div", "gti-rest-row more", `+${more} more`));

    heading.classList.add("small");
    box.append(podium);
    if (rest.childElementCount > 0) box.append(rest);

    // With fewer than three places the champion doesn't wait for the others.
    const skipped = PODIUM_AT[Math.min(3, top.length)] - PODIUM_AT[3];
    for (const [place, step] of steps) {
      later(
        () => {
          step.classList.add("shown");
          if (!live) return;
          if (place === 1) {
            Sounds.celebrate();
            burstFrom(step, 1.7);
          } else {
            Sounds.roundStart();
          }
        },
        live ? PODIUM_AT[place] - skipped : 0,
      );
    }
    later(() => rest.classList.add("shown"), live ? PODIUM_AT[1] - skipped + 900 : 0);
  }

  // --- Snapshots ------------------------------------------------------------

  function render(state) {
    const prev = last;
    last = state;
    // Changes seen as they happen get sound and confetti; a catch-up doesn't.
    const live = prev !== null;
    const changed =
      !prev || prev.phase !== state.phase || prev.round !== state.round || prev.zoom !== state.zoom;

    subtitle.textContent = state.subtitle ?? "";
    subtitle.classList.toggle("hidden", !state.subtitle);
    preload(state.preload);
    if (!changed) {
      // Someone else has got it.
      showGuessed(state, live);
      if (state.phase === "guessing") bannerSub.textContent = guessNow(state);
      return;
    }
    cancelTimers();
    if (prev?.round !== state.round) listed = new Set();

    switch (state.phase) {
      case "intro":
        clearPicture();
        banner.classList.add("hidden");
        intro(state);
        break;

      case "guessing": {
        hideCenter();
        arena.classList.remove("hidden");
        clearAnswer();
        showPicture(state, live);
        setMarks(state.zooms);
        setBanner(
          `Round ${state.round} of ${state.totalRounds} · ${state.requireAct ? "Name the group and idol!" : "Who is this?"}`,
          guessNow(state),
        );
        showGuessed(state, live);
        countdown(state, { ticks: true });
        if (live) {
          if (state.zoom === 0) Sounds.roundStart();
          else Sounds.zoom();
        }
        break;
      }

      case "timesup":
        hideCenter();
        arena.classList.remove("hidden");
        clearAnswer();
        showPicture(state, live);
        setBanner(`Round ${state.round} of ${state.totalRounds} · Time's up!`, "Last guesses coming in...");
        showGuessed(state, live);
        timer.classList.add("hidden");
        break;

      case "result": {
        hideCenter();
        arena.classList.remove("hidden");
        showPicture(state, live);
        const final = state.round >= state.totalRounds;
        setBanner(`Round ${state.round} of ${state.totalRounds}`, resultLine(state));
        showGuessed(state, live);
        showAnswer(state, live);
        countdown(state, {
          ticks: false,
          label: (s) => (final ? `Results in ${s}s` : `Next round in ${s}s`),
        });
        break;
      }

      case "gameover":
        clearPicture();
        banner.classList.add("hidden");
        gameOver(state, live);
        break;

      case "stopped":
        clearPicture();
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
