// The Games page's live panel: asks the bot once a second how the running
// game is going. When a game starts or ends the page reloads, so the start
// form and the Stop button swap places.

(() => {
  const panel = document.getElementById("live");
  const running = panel !== null;
  const $ = (id) => document.getElementById(id);
  // Once a form is on its way, its own response decides where the page goes.
  let submitting = false;
  document.addEventListener("submit", () => (submitting = true));

  const PHASES = {
    waiting: "Waiting for a bias pull on the overlay to finish",
    intro: "Intro",
    voting: "Voting",
    guessing: "Guessing",
    timesup: "Time's up, late answers still count",
    tiebreak: "Tiebreak",
    result: "Showing the result",
    gameover: "Game over screen",
    stopped: "Stopping",
  };

  function show(data) {
    if (submitting) return;
    const game = data.game;
    if (Boolean(game) !== running) {
      // Drops any flash message too, which by now is out of date.
      location.href = "/admin/games";
      return;
    }
    if (!game) return;
    $("live-overlays").textContent = String(data.overlays);
    $("live-by").textContent = game.startedByLogin;
    if (game.starting) return;

    $("live-title").textContent = game.subtitle
      ? `${game.title} · ${game.subtitle.toLowerCase()}`
      : game.title;
    $("live-phase").textContent = `${PHASES[game.phase] ?? game.phase}.`;
    $("live-round").textContent = game.round > 0 ? `Round ${game.round} of ${game.totalRounds}.` : "";
    $("live-note").textContent = game.note ?? "";
    const left = game.endsAt ? Math.max(0, Math.ceil((game.endsAt - data.now) / 1000)) : null;
    $("live-time").textContent = left !== null ? `${left}s left` : "";

    const sides = $("live-sides");
    sides.replaceChildren(
      ...(game.sides ?? []).map((side, i) => {
        const li = document.createElement("li");
        li.textContent = `${i + 1}: ${side.label}, ${side.votes} vote${side.votes === 1 ? "" : "s"}`;
        return li;
      }),
    );
    $("live-total").textContent = game.sides ? `${game.totalVotes} voted this round.` : "";
  }

  // How many idols Guess the Idol could draw from with the options as they are
  // on the form.
  const form = $("guess-form");
  function countIdols() {
    const media = form.elements.media.value;
    const acts = new Set([...form.querySelectorAll('[name="actIds"]:checked')].map((box) => box.value));
    const pool = JSON.parse($("guess-pool").dataset.pool);
    const idols = new Set(
      pool
        .filter((p) => (media === "any" || p[media]) && (acts.size === 0 || acts.has(p.act)))
        .map((p) => p.idol),
    ).size;
    const rounds = Number(form.elements.rounds.value);
    $("guess-pool").textContent =
      idols === 0
        ? "No idol has a file that fits these options."
        : `${idols} idol${idols === 1 ? "" : "s"} can come up with these options${
            rounds > idols ? `, so with ${rounds} rounds some will repeat` : ""
          }.`;
  }
  form.addEventListener("input", countIdols);
  countIdols();

  // The same for how many names Name Scramble could draw from. A name there is
  // [turn, has a picture, works in normal mode, works in hard, ...acts].
  const scrambleForm = $("scramble-form");
  const scramblePool = JSON.parse($("scramble-pool").dataset.pool);
  function countNames() {
    const { names, mode, pictures, rounds } = scrambleForm.elements;
    const ticked = [...scrambleForm.querySelectorAll('[name="actIds"]:checked')].map((box) => box.value);
    const acts = new Set(ticked.map((id) => scramblePool.acts.indexOf(id)));
    const count = new Set(
      scramblePool.names[names.value]
        .filter(
          ([, pictured, normal, hard, ...actsOf]) =>
            (pictured || pictures.value === "optional") &&
            (mode.value === "hard" ? hard : normal) &&
            (acts.size === 0 || actsOf.some((act) => acts.has(act))),
        )
        .map(([turn]) => turn),
    ).size;
    const noun = names.value === "group" ? "group" : "idol";
    $("scramble-pool").textContent =
      count === 0
        ? `No ${noun} fits these options.`
        : `${count} ${noun}${count === 1 ? "" : "s"} can come up with these options${
            Number(rounds.value) > count ? `, so with ${rounds.value} rounds some will repeat` : ""
          }.`;
  }
  scrambleForm.addEventListener("input", countNames);
  countNames();

  async function poll() {
    try {
      const res = await fetch("/admin/games/status.json", { cache: "no-store" });
      if (res.ok) show(await res.json());
    } catch {
      // The bot restarting, say. Try again next second.
    }
    setTimeout(poll, 1000);
  }

  // Polls with no game running too, to notice one started from another tab.
  poll();
})();
