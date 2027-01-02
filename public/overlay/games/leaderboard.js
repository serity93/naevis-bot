// The leaderboard that ends the games with points: "Game over!", then third,
// second and the champion in turn, then everyone else who scored. Its styles
// are in leaderboard.css.

(() => {
  const { el, fitText } = Games.helpers;

  // When each place is revealed, after "Game over!".
  const PODIUM_AT = { 3: 1400, 2: 2700, 1: 4300 };
  const MEDALS = { 1: "👑", 2: "🥈", 3: "🥉" };

  function burstFrom(node, scale = 1) {
    requestAnimationFrame(() => {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height * 0.35;
      Confetti.burst(x, y, Math.round(180 * scale), 1, "#ff8cc8");
      setTimeout(() => Confetti.burst(x, y - 40, Math.round(110 * scale), 1.3, "#ffd166"), 140);
    });
  }

  function podiumStep(entry, winsText) {
    const step = el("div", `gti-step place-${entry.place}`);
    const name = el("div", "gti-step-name", entry.name);
    const card = el("div", "gti-step-card");
    if (entry.place === 1) card.append(el("div", "gti-step-champion", "Champion"));
    card.append(
      name,
      el("div", "gti-step-points", `${entry.points} point${entry.points === 1 ? "" : "s"}`),
      el("div", "gti-step-wins", winsText(entry.wins)),
    );
    step.append(
      el("div", "gti-step-medal", MEDALS[entry.place]),
      card,
      el("div", "gti-step-block", String(entry.place)),
    );
    return { step, name };
  }

  // live: whether this is happening now, with sound and timing, rather than a
  // catch-up. later and show are the game's own setTimeout, which it cancels,
  // and the way it fills the whole screen. winsText words a number of wins.
  function leaderboard({ top, more }, { live, later, show, winsText }) {
    const box = el("div", "tot-over");
    const heading = el("div", "tot-over-title", "Game over!");
    box.append(heading);
    show(box);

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
      const { step, name } = podiumStep(entry, winsText);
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

  Object.assign(Games.helpers, { burstFrom, leaderboard });
})();
