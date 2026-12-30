import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(root, "..");
const port = 8791;
const base = `http://127.0.0.1:${port}`;
const scansPath = path.join(repo, "data", "scans.jsonl");

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // still starting
    }
    await wait(150);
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

const child = spawn(process.execPath, ["server.js"], {
  cwd: repo,
  env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  output += chunk.toString();
});

const before = fs.existsSync(scansPath) ? fs.readFileSync(scansPath, "utf8") : "";

try {
  await waitForServer();

  const home = await fetch(`${base}/`);
  assert(home.ok, "home page");
  const driver = await fetch(`${base}/driver`);
  assert((await driver.text()).includes("I have a passenger"), "driver button");
  const passenger = await fetch(`${base}/passenger`);
  assert((await passenger.text()).includes("liveFrame"), "passenger frame");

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

  let state = await command("start");
  assert(state.phase === "opener", "start opens the sequence");
  assert(state.session?.id, "ride session created");
  const sessionId = state.session.id;

  state = await command("pause");
  assert(state.paused === true, "pause holds the ride");
  state = await command("resume");
  assert(state.paused === false, "resume continues");

  state = await command("advance");
  assert(state.phase === "tour", "advance enters the live tour");
  assert(state.step?.path === "/", "tour starts at home");

  state = await command("qr");
  assert(state.phase === "qr", "skip reaches the QR screen");

  const scan = await fetch(`${base}/r/${sessionId}`, { redirect: "manual" });
  assert(scan.status === 302, "scan redirects");
  assert(scan.headers.get("location") === "https://akamapaul.com/", "scan opens the real site");

  state = await (await fetch(`${base}/api/state`)).json();
  assert(state.scansThisRide >= 1, "scan counted for this ride");

  const qr = await fetch(`${base}/api/qr.svg?session=${sessionId}`);
  assert((await qr.text()).includes("<svg"), "qr svg");

  state = await command("reset");
  assert(state.phase === "idle", "reset returns to idle");

  console.log("smoke ok");
} catch (error) {
  console.error(output);
  console.error(error);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  if (before) fs.writeFileSync(scansPath, before);
  else if (fs.existsSync(scansPath)) fs.unlinkSync(scansPath);
}
