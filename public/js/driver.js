import { connectState, formatTime, sendCommand } from "./shared.js";

const conn = document.getElementById("conn");
const statusTitle = document.getElementById("statusTitle");
const statusDetail = document.getElementById("statusDetail");
const startBtn = document.getElementById("startBtn");
const nextBtn = document.getElementById("nextBtn");
const pauseBtn = document.getElementById("pauseBtn");
const qrBtn = document.getElementById("qrBtn");
const resetBtn = document.getElementById("resetBtn");
const scansRide = document.getElementById("scansRide");
const scansTotal = document.getElementById("scansTotal");
const scanList = document.getElementById("scanList");

function describe(state) {
  if (state.phase === "idle") {
    return { title: "Idle", detail: "Waiting for a passenger." };
  }
  if (state.phase === "opener") {
    return {
      title: state.paused ? "Opener · paused" : "Opener",
      detail: "The passenger is seeing the opening line.",
    };
  }
  if (state.phase === "tour") {
    const step = state.step;
    const n = state.stepIndex + 1;
    return {
      title: state.paused ? `${step?.label || "Tour"} · paused` : step?.label || "Tour",
      detail: `Tour ${n} of ${state.stepCount} · akamapaul.com${step?.path || "/"}`,
    };
  }
  if (state.phase === "trivia-intro") {
    const intro = state.triviaIntro || {};
    return {
      title: state.paused ? "Trivia intro · paused" : "Trivia intro",
      detail: intro.brief
        ? "The passenger is seeing a short trivia return."
        : intro.challenge || "Quick trivia while we ride",
    };
  }
  if (state.phase === "trivia") {
    const trivia = state.trivia || {};
    const n = trivia.number || 1;
    const beat = trivia.beat === "answer" ? "answer" : "question";
    const until = trivia.untilQr || 0;
    const qrHint = until <= 1 ? "QR after this question" : `QR in ${until} questions`;
    return {
      title: state.paused ? "Trivia · paused" : "Trivia",
      detail: `Question ${n} · ${beat} · ${qrHint}${trivia.question ? ` · ${trivia.question}` : ""}`,
    };
  }
  return {
    title: state.paused ? "QR · paused" : "QR",
    detail: state.qrResumeTrivia
      ? "The passenger screen is showing the scan code. Trivia continues after this."
      : "The passenger screen is showing the scan code.",
  };
}

function render(state) {
  const copy = describe(state);
  statusTitle.textContent = copy.title;
  statusDetail.textContent = copy.detail;
  scansRide.textContent = String(state.scansThisRide || 0);
  scansTotal.textContent = String(state.scansTotal || 0);

  const idle = state.phase === "idle";
  startBtn.hidden = !idle;
  startBtn.disabled = !idle;
  startBtn.textContent = "I have a passenger";
  nextBtn.disabled = idle || (state.phase === "qr" && !state.qrResumeTrivia);
  pauseBtn.disabled = idle || (state.phase === "qr" && !state.qrResumeTrivia);
  pauseBtn.innerHTML = state.paused
    ? "Resume <small>Continue the sequence</small>"
    : "Pause <small>Hold the current screen</small>";
  qrBtn.disabled = idle || state.phase === "qr";
  resetBtn.disabled = idle;

  const recent = state.recentScans || [];
  if (!recent.length) {
    scanList.innerHTML = "<li>No QR scans yet.</li>";
  } else {
    scanList.innerHTML = recent
      .map((scan) => `<li>${formatTime(scan.ts)} · ride ${scan.sessionId}</li>`)
      .join("");
  }
}

async function run(action) {
  try {
    render(await sendCommand(action));
  } catch (error) {
    statusDetail.textContent = error.message;
  }
}

startBtn.addEventListener("click", () => run("start"));
nextBtn.addEventListener("click", () => run("advance"));
pauseBtn.addEventListener("click", () => {
  const paused = pauseBtn.textContent.startsWith("Resume");
  run(paused ? "resume" : "pause");
});
qrBtn.addEventListener("click", () => run("qr"));
resetBtn.addEventListener("click", () => run("reset"));

connectState(render, (online) => {
  conn.classList.toggle("on", online);
  conn.querySelector("span").textContent = online ? "Linked" : "Reconnecting";
});
