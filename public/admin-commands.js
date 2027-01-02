// The Commands page: a switch saves as soon as it's flipped, and flips back if
// that fails.

(() => {
  async function save(toggle, enabled) {
    const { url, ...fields } = toggle.dataset;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...fields, enabled }),
      // Finishes even if a link is clicked straight after.
      keepalive: true,
    }).catch(() => {
      throw new Error("Couldn't reach the bot.");
    });
    if (res.status === 401) throw new Error("Signed out. Reload to sign in.");
    if (res.ok) return;
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? "That didn't work.");
  }

  document.querySelectorAll("input.switch[data-url]").forEach((toggle) => {
    toggle.addEventListener("change", async () => {
      // Disabled while saving, so quick flips can't arrive out of order.
      toggle.disabled = true;
      try {
        await save(toggle, toggle.checked);
      } catch (err) {
        toggle.checked = !toggle.checked;
        alert(`Not saved: ${err.message}`);
      }
      toggle.disabled = false;
    });
  });
})();
