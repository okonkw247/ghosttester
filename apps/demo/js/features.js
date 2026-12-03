// Ghost Pantry features page script.

// DELIBERATE BUG 4: an uncaught exception on page load.
// `window.__plans` is never defined, so reading `.find` on it throws a TypeError.
// GhostTester should report it as a page error.
const plans = window.__plans;
const selected = plans.find((plan) => plan.id === "pro");
document.getElementById("plan-name").textContent = selected.name;
