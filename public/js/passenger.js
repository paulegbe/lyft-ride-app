import { connectState } from "./shared.js";

const screens = {
  idle: document.getElementById("idleScreen"),
  opener: document.getElementById("openerScreen"),
  tour: document.getElementById("tourScreen"),
  triviaIntro: document.getElementById("triviaIntroScreen"),
  trivia: document.getElementById("triviaScreen"),
  qr: document.getElementById("qrScreen"),
};
const fullscreenHint = document.getElementById("fullscreenHint");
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
let triviaTimer = null;
let pitchTimer = null;
let pitchIndex = 0;
let currentState = null;
let stateReceivedAt = Date.now();
let tourKey = "";
let scrollRun = null;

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
  if (scrollRun) scrollRun.stop();
  scrollRun = null;
}

function frameMetrics() {
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) return null;
  const height = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight || 0);
  const view = win.innerHeight || 0;
  return {
    win,
    max: Math.max(0, height - view),
    y: win.scrollY || doc.documentElement.scrollTop || 0,
  };
}

function startTourScroll(state) {
  stopScroll();
  const sessionId = state.session?.id;
  const stepIndex = state.stepIndex;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const topPause = Math.max(0, state.scrollTopPauseMs ?? 2000);
  const bottomPause = Math.max(0, state.scrollBottomPauseMs ?? 2200);
  const settleMs = Math.max(200, state.scrollSettleMs ?? 900);
  const pxPerSec = Math.max(24, state.scrollPxPerSec ?? 72);

  const run = {
    stopped: false,
    paused: Boolean(state.paused),
    phase: "top",
    phaseLeft: topPause,
    lastTs: 0,
    settleLeft: settleMs,
    lastMax: 0,
    reported: false,
    raf: 0,
    stop() {
      this.stopped = true;
      if (this.raf) cancelAnimationFrame(this.raf);
    },
    setPaused(paused) {
      this.paused = paused;
      this.lastTs = 0;
    },
  };
  scrollRun = run;

  const reportDone = async () => {
    if (run.reported || run.stopped) return;
    run.reported = true;
    try {
      const res = await fetch("/api/tour-complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, stepIndex }),
      });
      if (!res.ok) run.reported = false;
    } catch {
      run.reported = false;
    }
  };

  const tick = (ts) => {
    if (run.stopped) return;
    run.raf = requestAnimationFrame(tick);
    if (run.paused || currentState?.paused) {
      run.lastTs = 0;
      return;
    }
    if (!run.lastTs) {
      run.lastTs = ts;
      return;
    }
    const dt = Math.min(64, ts - run.lastTs);
    run.lastTs = ts;

    let metrics;
    try {
      metrics = frameMetrics();
    } catch {
      return;
    }
    if (!metrics) return;

    if (run.phase === "top") {
      metrics.win.scrollTo(0, 0);
      run.phaseLeft -= dt;
      if (run.phaseLeft <= 0) {
        run.phase = metrics.max < 8 || reduceMotion ? "settle" : "scroll";
        run.settleLeft = settleMs;
        run.lastMax = metrics.max;
      }
      return;
    }

    if (run.phase === "scroll") {
      const next = Math.min(metrics.max, metrics.y + pxPerSec * (dt / 1000));
      metrics.win.scrollTo(0, next);
      if (next >= metrics.max - 2) {
        run.phase = "settle";
        run.settleLeft = settleMs;
        run.lastMax = metrics.max;
      }
      return;
    }

    if (run.phase === "settle") {
      if (metrics.max > run.lastMax + 4) {
        run.lastMax = metrics.max;
        run.settleLeft = settleMs;
        if (!reduceMotion && metrics.max >= 8) run.phase = "scroll";
        return;
      }
      metrics.win.scrollTo(0, metrics.max);
      run.settleLeft -= dt;
      if (run.settleLeft <= 0) {
        run.phase = "bottom";
        run.phaseLeft = bottomPause;
      }
      return;
    }

    if (run.phase === "bottom") {
      if (metrics.max > run.lastMax + 4) {
        run.lastMax = metrics.max;
        run.phase = reduceMotion ? "settle" : "scroll";
        run.settleLeft = settleMs;
        return;
      }
      metrics.win.scrollTo(0, metrics.max);
      run.phaseLeft -= dt;
      if (run.phaseLeft <= 0) {
        run.phase = "done";
      }
      return;
    }

    if (run.phase === "done") {
      reportDone();
    }
  };

  run.raf = requestAnimationFrame(tick);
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

function triviaSecondsLeft(state) {
  if (state.paused) return Math.max(0, Math.ceil((state.remainingMs || 0) / 1000));
  const left = (state.remainingMs || 0) - (Date.now() - stateReceivedAt);
  return Math.max(0, Math.ceil(left / 1000));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderTrivia(state) {
  const trivia = state.trivia || {};
  const revealed = trivia.beat === "answer";
  const options = Array.isArray(trivia.options) ? trivia.options : [];
  document.getElementById("triviaKicker").textContent = trivia.kicker || "Quick trivia while we ride";
  document.getElementById("triviaCount").textContent = `Question ${trivia.number || 1}`;
  document.getElementById("triviaQuestion").textContent = trivia.question || "";
  const list = document.getElementById("triviaOptions");
  list.hidden = options.length === 0;
  list.innerHTML = options
    .map((option, index) => {
      const letter = String.fromCharCode(65 + index);
      const correct = revealed && trivia.answerIndex === index;
      return `<li class="${correct ? "correct" : ""}"><span>${letter}</span>${escapeHtml(option)}</li>`;
    })
    .join("");
  document.getElementById("triviaLine").textContent = revealed ? "The answer" : trivia.line || "";
  document.getElementById("triviaTimer").hidden = revealed;
  document.getElementById("triviaTimer").textContent = String(triviaSecondsLeft(state));
  const answer = document.getElementById("triviaAnswer");
  answer.hidden = !revealed;
  answer.textContent = revealed ? trivia.answer || "" : "";
  document.getElementById("triviaScreen").classList.toggle("revealed", revealed);
  document.getElementById("triviaScreen").classList.toggle("has-options", options.length > 0);
}

function renderProgress(state) {
  progress.innerHTML = (state.steps || [])
    .map((_, index) => `<i class="${index === state.stepIndex ? "on" : ""}"></i>`)
    .join("");
}

function render(state) {
  currentState = state;
  stateReceivedAt = Date.now();
  document.body.classList.toggle("is-paused", Boolean(state.paused));

  if (state.idle) {
    document.getElementById("idleKicker").textContent = state.idle.kicker || "";
    document.getElementById("idleLine").textContent = state.idle.line || "";
    document.getElementById("idleSub").textContent = state.idle.sub || "";
  }
  if (state.qr) {
    document.getElementById("qrKicker").textContent = state.qr.kicker || "";
  }
  if (state.pitch?.footer) {
    document.getElementById("pitchFooter").textContent = state.pitch.footer;
  }

  show(
    state.phase === "idle" ||
      state.phase === "opener" ||
      state.phase === "tour" ||
      state.phase === "trivia-intro" ||
      state.phase === "trivia" ||
      state.phase === "qr"
      ? state.phase === "trivia-intro"
        ? "triviaIntro"
        : state.phase
      : "idle",
  );

  if (state.phase === "trivia-intro") {
    const intro = state.triviaIntro || {};
    document.getElementById("triviaIntroKicker").textContent = intro.kicker || "Quick trivia while we ride";
    const challenge = document.getElementById("triviaIntroChallenge");
    challenge.hidden = Boolean(intro.brief) || !intro.challenge;
    challenge.textContent = intro.challenge || "";
    document.getElementById("triviaIntroScreen").classList.toggle("brief", Boolean(intro.brief));
  }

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

  if (state.phase === "trivia") {
    renderTrivia(state);
    if (!triviaTimer) {
      triviaTimer = setInterval(() => {
        if (currentState?.phase === "trivia") renderTrivia(currentState);
      }, 200);
    }
  } else if (triviaTimer) {
    clearInterval(triviaTimer);
    triviaTimer = null;
  }

  if (state.phase === "tour" && state.step) {
    document.getElementById("tourLabel").textContent = state.step.label;
    document.getElementById("tourCaption").textContent = state.step.caption;
    document.getElementById("tourPath").textContent = `akamapaul.com${state.step.path === "/" ? "" : state.step.path}`;
    renderProgress(state);
    const src = liveSrc(state.step.path);
    const nextKey = `${state.session?.id || ""}:${state.stepIndex}:${src}`;
    if (lastPath !== src) {
      lastPath = src;
      tourKey = nextKey;
      tourLoading.classList.add("on");
      stopScroll();
      frame.src = src;
    } else if (tourKey !== nextKey) {
      tourKey = nextKey;
      startTourScroll(state);
    } else if (scrollRun) {
      scrollRun.setPaused(Boolean(state.paused));
    }
  } else {
    stopScroll();
    tourKey = "";
    if (state.phase !== "tour") lastPath = "";
  }

  if (state.phase === "qr") {
    const sessionId = state.session?.id || "preview";
    if (lastSession !== sessionId || lastPhase !== "qr") {
      qrImage.src = `/api/qr.svg?session=${encodeURIComponent(sessionId)}&t=${Date.now()}`;
      lastSession = sessionId;
      pitchIndex = 0;
    }
    const lines = state.pitch?.lines || [];
    const line = document.getElementById("pitchLine");
    if (lines.length) line.textContent = lines[pitchIndex % lines.length];
    if (!pitchTimer && lines.length > 1) {
      pitchTimer = setInterval(() => {
        if (currentState?.phase !== "qr" || currentState.paused) return;
        const nextLines = currentState.pitch?.lines || [];
        if (nextLines.length < 2) return;
        pitchIndex = (pitchIndex + 1) % nextLines.length;
        line.classList.add("fading");
        setTimeout(() => {
          line.textContent = nextLines[pitchIndex];
          line.classList.remove("fading");
        }, 280);
      }, Math.max(3000, currentState?.pitch?.rotateMs || state.pitch?.rotateMs || 8000));
    }
    const scans = state.scansThisRide || 0;
    scanThanks.classList.toggle("on", scans > lastScans && scans > 0);
    lastScans = scans;
  } else {
    if (pitchTimer) {
      clearInterval(pitchTimer);
      pitchTimer = null;
    }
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
  if (currentState?.phase === "tour" && currentState.step) {
    try {
      frame.contentWindow?.scrollTo(0, 0);
    } catch {
      // The live page is same-origin through the proxy.
    }
    startTourScroll(currentState);
  }
});

function isStandalone() {
  return (
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  );
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function fullscreenSupported() {
  const root = document.documentElement;
  return Boolean(root.requestFullscreen || root.webkitRequestFullscreen);
}

function updateFullscreenHint() {
  if (!fullscreenHint) return;
  const idle = !currentState || currentState.phase === "idle";
  const showHint = idle && fullscreenSupported() && !isStandalone() && !fullscreenElement();
  fullscreenHint.hidden = !showHint;
}

async function requestRideFullscreen() {
  if (isStandalone() || fullscreenElement() || !fullscreenSupported()) return;
  const root = document.documentElement;
  try {
    if (root.requestFullscreen) await root.requestFullscreen();
    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
  } catch {
    // Fullscreen needs a tap on this tablet. The ride still runs without it.
  }
  updateFullscreenHint();
}

let wakeLock = null;
async function keepScreenAwake() {
  if (!navigator.wakeLock?.request) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

fullscreenHint?.addEventListener("click", (event) => {
  event.stopPropagation();
  requestRideFullscreen();
});

document.addEventListener("pointerdown", () => {
  if (!fullscreenElement() && !isStandalone()) requestRideFullscreen();
  if (!wakeLock) keepScreenAwake();
});

document.addEventListener("fullscreenchange", updateFullscreenHint);
document.addEventListener("webkitfullscreenchange", updateFullscreenHint);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") keepScreenAwake();
});
document.addEventListener("contextmenu", (event) => event.preventDefault());

keepScreenAwake();
updateFullscreenHint();
connectState((state) => {
  render(state);
  updateFullscreenHint();
});
