const sessionId = new URLSearchParams(location.search).get("session") || "";

function logTap(kind) {
  const body = JSON.stringify({ sessionId, kind });
  if (navigator.sendBeacon) {
    navigator.sendBeacon("/api/hi-event", new Blob([body], { type: "application/json" }));
    return;
  }
  fetch("/api/hi-event", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
}

async function loadLinks() {
  try {
    const state = await (await fetch("/api/state")).json();
    if (state.hi?.name) document.getElementById("hiName").textContent = state.hi.name;
    if (state.hi?.intro) document.getElementById("hiIntro").textContent = state.hi.intro;
    const links = state.links || {};
    if (links.book) document.getElementById("bookBtn").href = links.book;
    if (links.hire) document.getElementById("hireBtn").href = links.hire;
    if (links.github) document.getElementById("githubLink").href = links.github;
    if (links.website) document.getElementById("websiteLink").href = links.website;
    const resume = document.getElementById("resumeLink");
    if (links.resume) {
      resume.href = links.resume;
      resume.hidden = false;
    } else {
      resume.hidden = true;
    }
  } catch {
    // The default links in the page still work if state is unavailable.
  }
}

document.querySelectorAll("[data-kind]").forEach((node) => {
  node.addEventListener("click", () => logTap(node.dataset.kind));
});

loadLinks();
