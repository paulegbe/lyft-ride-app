import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(root, "..");
const port = 8791;
const base = `http://127.0.0.1:${port}`;
const persist = fs.mkdtempSync(path.join(os.tmpdir(), "lyft-ride-smoke-"));

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // still starting
    }
    await wait(250);
  }
  throw new Error("Server did not start");
}

async function command(action) {
  const res = await fetch(`${base}/api/command`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `command ${action} failed`);
  return data;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const wranglerBin = path.join(repo, "node_modules", ".bin", "wrangler");
const child = spawn(wranglerBin, ["dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", persist], {
  cwd: repo,
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  output += chunk.toString();
});

try {
  await waitForServer();

  const home = await fetch(`${base}/`);
  assert(home.ok, "home page");
  const driver = await fetch(`${base}/driver`);
  assert((await driver.text()).includes("I have a passenger"), "driver button");
  const passenger = await fetch(`${base}/passenger`);
  const passengerHtml = await passenger.text();
  assert(passengerHtml.includes("liveFrame"), "passenger frame");
  assert(passengerHtml.includes("triviaScreen"), "passenger trivia screen");
  assert(passengerHtml.includes("triviaIntroScreen"), "passenger trivia intro screen");
  assert(passengerHtml.includes("Scan me"), "passenger QR screen says Scan me");
  const hi = await fetch(`${base}/hi?session=smokehi`, { redirect: "manual" });
  const hiHtml = await hi.text();
  assert(hi.status === 200, "GET /hi returns the landing page without a redirect");
  assert(!hi.headers.get("location"), "GET /hi does not redirect away from the query string");
  const hiSlash = await fetch(`${base}/hi/?session=smokehi`, { redirect: "manual" });
  assert(hiSlash.status === 200, "GET /hi/ returns the landing page without a redirect");
  assert(hiHtml.includes("Book a shoot") && hiHtml.includes("Hire me"), "hi landing page");
  assert(hiHtml.includes('src="/js/hi.js"'), "hi page keeps the script that reads the session query");
  assert(hiHtml.includes("Portfolio") && hiHtml.includes("Résumé") && hiHtml.includes("/resume.pdf"), "hi page shows portfolio, GitHub, and résumé");
  assert(!hiHtml.toLowerCase().includes("credit repair"), "hi page has no credit repair");
  assert(passengerHtml.includes("apple-mobile-web-app-capable"), "passenger is marked as a home-screen app");
  const manifest = await fetch(`${base}/manifest.webmanifest`);
  const manifestJson = await manifest.json();
  assert(manifest.ok && manifestJson.display === "fullscreen", "passenger manifest asks for fullscreen");
  assert(manifestJson.start_url === "/passenger", "passenger manifest starts on the tablet page");
  const icon = await fetch(`${base}/icons/icon-192.png`);
  assert(icon.ok, "passenger icon is served");
  const stage = await fetch(`${base}/stage`);
  assert((await stage.text()).includes("/driver"), "stage page");

  const origin = await fetch("https://akamapaul.com/about", { method: "HEAD" });
  assert(origin.headers.get("x-frame-options") === "SAMEORIGIN", "origin still blocks foreign frames");
  assert((origin.headers.get("content-security-policy") || "").includes("frame-ancestors"), "origin csp");

  const live = await fetch(`${base}/live/about`);
  const liveHtml = await live.text();
  assert(live.ok, "live proxy status");
  assert(!live.headers.get("x-frame-options"), "proxy drops frame blocking");
  assert(liveHtml.includes("Meet Paul"), "proxy returns live about copy");
  assert(liveHtml.includes('href="/live/works/1"'), "proxy rewrites site links");
  assert(liveHtml.includes("Lagos"), "proxy keeps real about text");

  const events = await fetch(`${base}/api/events`);
  assert(events.ok, "event stream opens");
  assert((events.headers.get("content-type") || "").includes("text/event-stream"), "event stream type");
  await events.body?.cancel();

  let state = await command("reset");
  state = await command("start");
  assert(state.phase === "opener", "start opens the sequence");
  assert(state.session?.id, "ride session created");

  state = await command("pause");
  assert(state.paused === true, "pause holds the ride");
  state = await command("resume");
  assert(state.paused === false, "resume continues");

  state = await command("advance");
  assert(state.phase === "tour", "advance enters the live tour");
  assert(state.step?.path === "/", "tour starts at home");
  assert(state.scrollPxPerSec > 0, "tour exposes the scroll pace");
  assert(state.stepMaxMs >= 120000, "tour keeps a maximum stop time long enough for a full page scroll");

  const stale = await fetch(`${base}/api/tour-complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "nope", stepIndex: 0 }),
  });
  const staleState = await stale.json();
  assert(stale.ok && staleState.stepIndex === 0, "stale tour completion does not skip a stop");

  const finished = await fetch(`${base}/api/tour-complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: state.session.id, stepIndex: 0 }),
  });
  state = await finished.json();
  assert(finished.ok && state.stepIndex === 1, "tour completion advances to the next stop");

  const tourSteps = state.steps || [];
  for (let i = state.stepIndex + 1; i < tourSteps.length; i += 1) {
    state = await command("advance");
    assert(state.phase === "tour", `tour step ${i + 1} stays on the live site`);
    assert(state.stepIndex === i, `tour advances to step ${i + 1}`);
  }
  state = await command("advance");
  assert(state.phase === "qr", "last tour step opens the QR screen");
  assert(state.qrResumeTrivia === true, "the first QR continues into trivia");
  state = await command("advance");
  assert(state.phase === "trivia-intro", "QR advances into the trivia intro");
  assert(state.triviaIntro?.kicker === "Quick trivia while we ride", "trivia intro keeps the ride line");
  assert(state.triviaIntro?.challenge, "trivia intro shows the challenge line");
  assert(state.triviaIntro?.brief === false, "the first trivia intro is the full version");
  state = await command("pause");
  assert(state.paused === true && state.phase === "trivia-intro", "pause holds the trivia intro");
  state = await command("resume");
  state = await command("advance");
  assert(state.phase === "trivia", "trivia intro advances into the first question");
  assert(state.trivia?.number === 1, "trivia starts at question 1");
  assert(state.trivia?.beat === "question", "trivia starts on the question");
  assert(state.trivia?.question, "trivia shows a question");
  assert(state.trivia?.answer == null, "trivia hides the answer until the reveal");
  assert(state.trivia?.answerIndex == null, "trivia hides the correct option until the reveal");
  assert(Array.isArray(state.trivia?.options) && state.trivia.options.length === 4, "trivia shows four answer options");
  assert(state.trivia?.untilQr === 5, "driver can see when the next QR is coming");
  const triviaNs = [state.trivia.n];

  state = await command("pause");
  assert(state.paused === true && state.phase === "trivia", "pause holds trivia");
  state = await command("resume");
  assert(state.paused === false && state.phase === "trivia", "resume continues trivia");

  for (let i = 2; i <= 5; i += 1) {
    state = await command("advance");
    assert(state.phase === "trivia" && state.trivia.number === i, `trivia continues to question ${i}`);
    triviaNs.push(state.trivia.n);
  }
  assert(new Set(triviaNs).size === triviaNs.length, "trivia does not repeat a question before the pool reshuffles");
  assert(triviaNs.every((n) => n !== 30 && n !== 63 && n !== 70), "excluded trivia questions stay out");

  state = await command("advance");
  assert(state.phase === "qr" && state.qrResumeTrivia === true, "every fifth trivia question returns to the QR screen");
  state = await command("advance");
  assert(state.phase === "trivia-intro" && state.triviaIntro?.brief === true, "a repeat QR returns through a brief trivia intro");
  state = await command("advance");
  assert(state.phase === "trivia" && state.trivia.number === 6, "trivia keeps looping after the repeat QR");

  state = await command("reset");
  state = await command("start");
  assert(state.phase === "opener", "second ride starts on the opener");
  const autoSession = state.session.id;
  await wait((state.openerMs || 9000) + 1500);
  state = await (await fetch(`${base}/api/state`)).json();
  assert(state.phase === "tour", "opener auto-advances to the live tour");
  assert(state.session?.id === autoSession, "auto-advance keeps the same ride");

  state = await command("qr");
  assert(state.phase === "qr", "skip reaches the QR screen");

  const scan = await fetch(`${base}/r/${autoSession}`, { redirect: "manual" });
  assert(scan.status === 302, "scan redirects");
  assert(scan.headers.get("location") === `/hi?session=${autoSession}`, "scan opens the hi page");
  const hiVisit = await fetch(`${base}/hi?session=${autoSession}`);
  assert(hiVisit.ok, "hi page opens for a scanned ride");
  const tap = await fetch(`${base}/api/hi-event`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: autoSession, kind: "book" }),
  });
  assert(tap.ok, "hi button tap is logged");

  state = await (await fetch(`${base}/api/state`)).json();
  assert(state.scansThisRide >= 1, "scan counted for this ride");

  const scans = await (await fetch(`${base}/api/scans`)).json();
  assert(scans.total >= 1, "scan log stores the ride");
  assert(scans.scans[0]?.sessionId === autoSession, "scan log keeps the session");
  assert(scans.hi?.view >= 1, "hi page views are counted");
  assert(scans.hi?.book >= 1, "hi button taps are counted");

  const qr = await fetch(`${base}/api/qr.svg?session=${autoSession}`);
  assert((await qr.text()).includes("<svg"), "qr svg");

  state = await command("reset");
  assert(state.phase === "idle", "reset returns to idle");

  state = await command("start");
  state = await command("advance");
  const lastStep = (state.steps || []).length - 1;
  for (let i = 0; i < lastStep; i += 1) state = await command("advance");
  state = await command("advance");
  assert(state.phase === "qr", "a later ride reaches the QR after the tour");
  state = await command("advance");
  assert(state.phase === "trivia-intro", "a later ride shows the trivia intro");
  state = await command("advance");
  assert(state.phase === "trivia", "a later ride can enter trivia");
  await wait((state.trivia?.questionMs || 8000) + 1200);
  state = await (await fetch(`${base}/api/state`)).json();
  assert(state.phase === "trivia" && state.trivia?.beat === "answer", "trivia reveals the answer after the countdown");
  assert(state.trivia?.answer, "revealed trivia includes the answer");
  assert(Number.isInteger(state.trivia?.answerIndex), "revealed trivia marks the correct option");
  assert(state.trivia.options[state.trivia.answerIndex] === state.trivia.answer, "highlighted option matches the answer text");
  state = await command("reset");
  assert(state.phase === "idle", "reset leaves trivia and returns to idle");

  await checkHashedDriverKey();

  console.log("smoke ok");
} catch (error) {
  console.error(output);
  console.error(error);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  fs.rmSync(persist, { recursive: true, force: true });
}

async function checkHashedDriverKey() {
  const hashPort = 8793;
  const hashBase = `http://127.0.0.1:${hashPort}`;
  const driverKey = "smoke-hash-driver-key";
  const driverKeySha256 = crypto.createHash("sha256").update(driverKey, "utf8").digest("hex");
  const hashPersist = fs.mkdtempSync(path.join(os.tmpdir(), "lyft-ride-hash-"));
  const envFile = path.join(hashPersist, "hash.dev.vars");
  fs.writeFileSync(envFile, `DRIVER_KEY_SHA256=${driverKeySha256}\n`);

  const hashChild = spawn(
    wranglerBin,
    ["dev", "--local", "--ip", "127.0.0.1", "--port", String(hashPort), "--persist-to", hashPersist, "--env-file", envFile],
    {
      cwd: repo,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let hashOutput = "";
  hashChild.stdout.on("data", (chunk) => {
    hashOutput += chunk.toString();
  });
  hashChild.stderr.on("data", (chunk) => {
    hashOutput += chunk.toString();
  });

  try {
    for (let i = 0; i < 80; i += 1) {
      try {
        const res = await fetch(`${hashBase}/api/health`);
        if (res.ok) break;
      } catch {
        // still starting
      }
      if (i === 79) throw new Error("Hashed-key server did not start");
      await wait(250);
    }

    const denied = await fetch(`${hashBase}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "start" }),
    });
    assert(denied.status === 401, "hash secret rejects a missing driver key");

    const wrong = await fetch(`${hashBase}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-driver-key": "wrong-key" },
      body: JSON.stringify({ action: "start" }),
    });
    assert(wrong.status === 401, "hash secret rejects a wrong driver key");

    const scansDenied = await fetch(`${hashBase}/api/scans`);
    assert(scansDenied.status === 401, "hash secret protects scan stats");

    const started = await fetch(`${hashBase}/api/command`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-driver-key": driverKey },
      body: JSON.stringify({ action: "start" }),
    });
    const startedState = await started.json();
    assert(started.ok, "hash secret accepts the matching driver key");
    assert(startedState.phase === "opener", "hashed key can start a ride");
    assert(startedState.driverKeyRequired === true, "hashed key marks driver control as required");

    const scansAllowed = await fetch(`${hashBase}/api/scans`, {
      headers: { "x-driver-key": driverKey },
    });
    assert(scansAllowed.ok, "hash secret allows scan stats with the matching key");

    const queryStart = await fetch(`${hashBase}/api/command?key=${encodeURIComponent(driverKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reset" }),
    });
    assert(queryStart.ok, "hash secret accepts the driver key from the query string");
  } catch (error) {
    console.error(hashOutput);
    throw error;
  } finally {
    hashChild.kill("SIGTERM");
    fs.rmSync(hashPersist, { recursive: true, force: true });
  }
}
