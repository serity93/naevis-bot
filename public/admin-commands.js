// The Commands page: a switch saves as soon as it's flipped, and flips back if
// that fails. In the editor, clicking a token adds it to the response, and
// Preview shows the response filled in.

(() => {
  async function post(url, data) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      // Finishes even if a link is clicked straight after.
      keepalive: true,
    }).catch(() => {
      throw new Error("Couldn't reach the bot.");
    });
    if (res.status === 401) throw new Error("Signed out. Reload to sign in.");
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(body?.error ?? "That didn't work.");
    return body;
  }

  document.querySelectorAll("input.switch[data-url]").forEach((toggle) => {
    toggle.addEventListener("change", async () => {
      // Disabled while saving, so quick flips can't arrive out of order.
      toggle.disabled = true;
      try {
        const { url, ...fields } = toggle.dataset;
        await post(url, { ...fields, enabled: toggle.checked });
      } catch (err) {
        toggle.checked = !toggle.checked;
        alert(`Not saved: ${err.message}`);
      }
      toggle.disabled = false;
    });
  });

  const form = document.querySelector(".command-form");
  if (!form) return;
  const response = form.elements.response;

  document.querySelectorAll("button.token").forEach((button) => {
    button.addEventListener("click", () => {
      response.setRangeText(button.dataset.insert, response.selectionStart, response.selectionEnd, "end");
      response.focus();
    });
  });

  const preview = document.getElementById("preview");
  const typed = document.getElementById("preview-typed");
  const result = document.getElementById("preview-result");
  preview.addEventListener("click", async () => {
    preview.disabled = true;
    // The AI can take a while when it hasn't been used lately.
    result.textContent = "…";
    result.classList.remove("bad");
    result.hidden = false;
    let text;
    let bad = false;
    try {
      const { id } = preview.closest(".preview").dataset;
      const filled = await post("/admin/commands/preview", {
        response: response.value,
        typed: typed.value,
        id,
      });
      text = filled.text || "(Nothing to say, so the bot wouldn't reply.)";
    } catch (err) {
      text = err.message;
      bad = true;
    }
    result.textContent = text;
    result.classList.toggle("bad", bad);
    preview.disabled = false;
  });
  // Enter previews here rather than saving the command.
  typed.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    preview.click();
  });
})();
