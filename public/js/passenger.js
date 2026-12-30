import { connectState } from "./shared.js";

const screens = {
  idle: document.getElementById("idleScreen"),
  opener: document.getElementById("openerScreen"),
  tour: document.getElementById("tourScreen"),
  qr: document.getElementById("qrScreen"),
};
const frame = document.getElementById("liveFrame");
const tourLoading = document.getElementById("tourLoading");
const progress = document.getElementById("progress");
const qrImage = document.getElementById("qrImage");
const scanThanks = document.getElementById("scanThanks");

let lastPhase = "";
let lastPath = "";
let lastSession = "";
let lastScans = 0;
let openerTimer = null;
let scrollTimer = null;
let currentState = null;

function show(phase) {
  for (const [name, node] of Object.entries(screens)) {
    node.classList.toggle("on", name === phase);
  }
}

function liveSrc(path) {
  if (!path || path === "/") return "/live/";
  return `/live${path}`;
}

function stopScroll() {
  if (scrollTimer) clearInterval(scrollTimer);
  scrollTimer = null;
}

function startScroll() {
  stopScroll();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const started = Date.now();
  scrollTimer = setInterval(() => {
    if (!currentState || currentState.paused || currentState.phase !== "tour") return;
    if (Date.now() - started < 4500) return;
    try {
      const win = frame.contentWindow;
      const doc = frame.contentDocument;
      if (!win || !doc) return;
      const max = Math.max(0, doc.documentElement.scrollHeight - win.innerHeight);
      if (max < 40) return;
      const next = Math.min(max, win.scrollY + Math.max(0.6, win.innerHeight * 0.004));
      win.scrollTo(0, next);
    } catch {
      // The live page is same-origin through the proxy. If a load is mid-flight, skip a tick.
    }
  }, 90);
}

function renderOpener(state) {
  if (state.paused && lastPhase === "opener") return;
  const lines = state.opener || [];
  if (!lines.length) return;
  const elapsed = Math.max(0, (state.serverNow || Date.now()) - state.phaseStartedAt);
  const slot = Math.max(1200, Math.floor((state.openerMs || 9000) / lines.length));
  const index = Math.min(lines.length - 1, Math.floor(elapsed / slot));
  const item = lines[index];
  document.getElementById("openerKicker").textContent = item.kicker || "";
  document.getElementById("openerLine").textContent = item.line || "";
}

function renderProgress(state) {
  progress.innerHTML = (state.steps || [])
    .map((_, index) => `<i class="${index === state.stepIndex ? "on" : ""}"></i>`)
    .join("");
}

function render(state) {
  currentState = state;
  document.body.classList.toggle("is-paused", Boolean(state.paused));

  if (state.idle) {
    document.getElementById("idleKicker").textContent = state.idle.kicker || "";
    document.getElementById("idleLine").textContent = state.idle.line || "";
    document.getElementById("idleSub").textContent = state.idle.sub || "";
  }
  if (state.qr) {
    document.getElementById("qrKicker").textContent = state.qr.kicker || "";
    document.getElementById("qrLine").textContent = state.qr.line || "";
    document.getElementById("qrSub").textContent = state.qr.sub || "";
  }

  show(state.phase === "idle" || state.phase === "opener" || state.phase === "tour" || state.phase === "qr" ? state.phase : "idle");

  if (state.phase === "opener") {
    renderOpener(state);
    if (!openerTimer) {
      openerTimer = setInterval(() => {
        if (currentState?.phase === "opener" && !currentState.paused) {
        renderOpener({ ...currentState, serverNow: Date.now() });
      }
      }, 400);
    }
  } else if (openerTimer) {
    clearInterval(openerTimer);
    openerTimer = null;
  }

  if (state.phase === "tour" && state.step) {
    document.getElementById("tourLabel").textContent = state.step.label;
    document.getElementById("tourCaption").textContent = state.step.caption;
    document.getElementById("tourPath").textContent = `akamapaul.com${state.step.path === "/" ? "" : state.step.path}`;
    renderProgress(state);
    const src = liveSrc(state.step.path);
    if (lastPath !== src) {
      lastPath = src;
      tourLoading.classList.add("on");
      frame.src = src;
    }
    if (!state.paused) startScroll();
    else stopScroll();
  } else {
    stopScroll();
    if (state.phase !== "tour") lastPath = "";
  }

  if (state.phase === "qr") {
    const sessionId = state.session?.id || "preview";
    if (lastSession !== sessionId || lastPhase !== "qr") {
      qrImage.src = `/api/qr.svg?session=${encodeURIComponent(sessionId)}&t=${Date.now()}`;
      lastSession = sessionId;
    }
    const scans = state.scansThisRide || 0;
    scanThanks.classList.toggle("on", scans > lastScans && scans > 0);
    lastScans = scans;
  } else {
    lastScans = state.scansThisRide || 0;
    scanThanks.classList.remove("on");
  }

  if (state.phase === "idle") {
    frame.src = "about:blank";
    lastSession = "";
  }

  lastPhase = state.phase;
}

frame.addEventListener("load", () => {
  tourLoading.classList.remove("on");
  if (currentState?.phase === "tour" && !currentState.paused) startScroll();
});

connectState(render);
