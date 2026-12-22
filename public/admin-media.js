// The Media page: filters apply as soon as they change, a rarity is saved the
// moment it's picked, and a display name by the Save button on its own card.
// Delete asks first.

(() => {
  const filters = document.getElementById("media-filters");
  filters.addEventListener("change", () => filters.submit());
  const rarityFilter = filters.elements.rarity.value;

  async function post(card, action, data) {
    const res = await fetch(`/admin/media/${encodeURIComponent(card.dataset.id)}${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      // Finishes even if a filter or page link is clicked straight after.
      keepalive: true,
    }).catch(() => {
      throw new Error("Couldn't reach the bot.");
    });
    if (res.status === 401) throw new Error("Signed out. Reload to sign in.");
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(body?.error ?? "That didn't work.");
    return body;
  }

  const save = (card, changes) => post(card, "", changes);

  function setUpCard(card) {
    const pick = card.querySelector(".rarity-pick");
    const form = card.querySelector(".name-form");
    const input = form.elements.displayName;
    const button = form.querySelector("button");
    const status = card.querySelector(".save-status");
    let savedName = input.value;
    let clearStatus = 0;

    function say(text, bad = false) {
      clearTimeout(clearStatus);
      status.textContent = text;
      status.classList.toggle("bad", bad);
      if (!bad) clearStatus = setTimeout(() => (status.textContent = ""), 2000);
    }

    function paint(rarity) {
      for (const option of pick.options) card.classList.remove(`rarity-${option.value.toLowerCase()}`);
      card.classList.add(`rarity-${rarity.toLowerCase()}`);
    }

    // Moves the card from one tier to another in the totals above the grid.
    function recount(from, to) {
      for (const [rarity, change] of [
        [from, -1],
        [to, 1],
      ]) {
        const count = document.querySelector(`[data-count="${rarity}"]`);
        count.textContent = String(Number(count.textContent) + change);
      }
    }

    // One save at a time per card, so quick changes are stored in the order
    // they were made. data-rarity is what's stored.
    let queue = Promise.resolve();
    pick.addEventListener("change", () => {
      const rarity = pick.value;
      paint(rarity);
      queue = queue.then(async () => {
        try {
          const saved = await save(card, { rarity });
          recount(card.dataset.rarity, saved.rarity);
          card.dataset.rarity = saved.rarity;
          say("Saved");
        } catch (err) {
          say(err.message, true);
          // Unless something else has been picked since, which is up next.
          if (pick.value === rarity) {
            pick.value = card.dataset.rarity;
            paint(card.dataset.rarity);
          }
        }
      });
    });

    const refreshButton = () => (button.disabled = input.value.trim() === savedName);
    input.addEventListener("input", refreshButton);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const typed = input.value;
      button.disabled = true;
      try {
        const saved = await save(card, { displayName: typed });
        savedName = saved.displayName ?? "";
        if (input.value === typed) input.value = savedName;
        card.querySelector(".shown-name").textContent = saved.displayName ?? card.dataset.who;
        say(saved.displayName === null ? "Name cleared" : "Saved");
      } catch (err) {
        say(err.message, true);
      }
      refreshButton();
    });

    const remove = card.querySelector(".delete");
    remove.addEventListener("click", async () => {
      const name = card.querySelector(".shown-name").textContent;
      const question = `Delete ${name} (${card.dataset.file})?\n\nThe file is removed from the media folder for good. This can't be undone.`;
      if (!confirm(question)) return;
      remove.disabled = true;
      try {
        await post(card, "/delete", {});
      } catch (err) {
        say(err.message, true);
        remove.disabled = false;
        return;
      }
      // Reloading brings every count and page up to date, and keeps the scroll
      // position. An earlier message in the address would show again, though.
      const url = new URL(location.href);
      url.searchParams.delete("msg");
      url.searchParams.delete("err");
      history.replaceState(null, "", url);
      location.reload();
    });
  }

  document.querySelectorAll(".media-card").forEach(setUpCard);

  // With a rarity filter on, re-rated cards leave the list, and later files
  // move up into their places. The next page would then skip that many, so
  // Next shows this page again instead, filled up with the ones that moved.
  document.addEventListener("click", (event) => {
    const next = event.target.closest(".pager a[data-next]");
    if (!next || !rarityFilter) return;
    const cards = [...document.querySelectorAll(".media-card")];
    if (cards.every((card) => card.dataset.rarity === rarityFilter)) return;
    event.preventDefault();
    location.reload();
  });
})();
