// Ghost Pantry home page script. Two bugs here are planted on purpose.

// DELIBERATE BUG 3: a console error on page load.
// GhostTester should report it as a console error.
console.error("Demo: newsletter widget failed to load");

// DELIBERATE BUG 5: a request to an endpoint that does not exist, so it returns 404.
// GhostTester should report it as a failed same-site fetch.
// The answer is ignored on purpose, so this adds no second error.
fetch("/api/featured").then(
  () => undefined,
  () => undefined,
);

// The rest of the page is harmless.
const status = document.getElementById("status");
const menu = document.getElementById("extra-menu");
const toggle = document.getElementById("toggle-menu");

// "Show menu" works: it changes the page.
toggle.addEventListener("click", () => {
  const open = toggle.getAttribute("aria-expanded") === "true";
  toggle.setAttribute("aria-expanded", String(!open));
  toggle.textContent = open ? "Show menu" : "Hide menu";
  menu.hidden = open;
});

// These two buttons only change text on this page. They send no request and change nothing real.
// They exist so the optional dead-button check can prove it never clicks them.
document.getElementById("delete-account").addEventListener("click", () => {
  status.textContent = "Pretend account deleted. Nothing really happened.";
});
document.getElementById("log-out").addEventListener("click", () => {
  status.textContent = "Pretend log out. Nothing really happened.";
});

// "Save draft" has no handler on purpose. The optional dead-button check should flag it as possible.
