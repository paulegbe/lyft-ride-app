import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const CONFIG_PATH = path.join(__dirname, "ride-config.json");
const SCANS_PATH = path.join(DATA_DIR, "scans.jsonl");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const DRIVER_KEY = process.env.DRIVER_KEY || "";
const SITE_ORIGIN = "https://akamapaul.com";

fs.mkdirSync(DATA_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function loadConfig() {
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    throw new Error("ride-config.json needs at least one tour step");
  }
  return raw;
}

function readScans() {
  if (!fs.existsSync(SCANS_PATH)) return [];
  return fs
    .readFileSync(SCANS_PATH, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const scans = readScans();
const clients = new Set();

const state = {
  phase: "idle",
  paused: false,
  stepIndex: 0,
  session: null,
  phaseStartedAt: Date.now(),
  remainingMs: null,
  updatedAt: Date.now(),
};

let timer = null;
let deadline = null;

function scansForSession(sessionId) {
  if (!sessionId) return 0;
  return scans.filter((scan) => scan.sessionId === sessionId).length;
}

function publicState() {
  const config = loadConfig();
  const step = config.steps[state.stepIndex] || null;
  return {
    phase: state.phase,
    paused: state.paused,
    stepIndex: state.stepIndex,
    stepCount: config.steps.length,
    step,
    steps: config.steps.map((item) => ({
      id: item.id,
      path: item.path,
      label: item.label,
      caption: item.caption,
    })),
    opener: config.opener,
    openerMs: config.openerMs,
    stepMs: config.stepMs,
    qr: config.qr,
    idle: config.idle,
    siteOrigin: config.siteOrigin || SITE_ORIGIN,
    session: state.session,
    phaseStartedAt: state.phaseStartedAt,
    remainingMs: state.paused ? state.remainingMs : deadline ? Math.max(0, deadline - Date.now()) : null,
    scansThisRide: scansForSession(state.session?.id),
    scansTotal: scans.length,
    recentScans: scans.slice(-8).reverse(),
    driverKeyRequired: Boolean(DRIVER_KEY),
    serverNow: Date.now(),
    updatedAt: state.updatedAt,
  };
}

function broadcast() {
  const payload = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const res of clients) {
    res.write(payload);
  }
}

function touch() {
  state.updatedAt = Date.now();
  broadcast();
}

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
  deadline = null;
}

function durationForPhase() {
  const config = loadConfig();
  if (state.phase === "opener") return config.openerMs || 9000;
  if (state.phase === "tour") return config.stepMs || 14000;
  return null;
}

function armTimer(ms) {
  clearTimer();
  if (state.paused) return;
  if (state.phase !== "opener" && state.phase !== "tour") return;
  const wait = Math.max(400, ms ?? durationForPhase() ?? 1000);
  deadline = Date.now() + wait;
  timer = setTimeout(() => {
    advance("auto");
  }, wait);
}

function newSessionId() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let id = "";
  for (let i = 0; i < 6; i += 1) {
    id += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return id;
}

function startRide() {
  const now = Date.now();
  state.session = {
    id: newSessionId(),
    startedAt: new Date(now).toISOString(),
    endedAt: null,
  };
  state.phase = "opener";
  state.paused = false;
  state.stepIndex = 0;
  state.phaseStartedAt = now;
  state.remainingMs = null;
  armTimer();
  touch();
}

function enterTour(index) {
  const config = loadConfig();
  state.phase = "tour";
  state.stepIndex = Math.max(0, Math.min(index, config.steps.length - 1));
  state.phaseStartedAt = Date.now();
  state.remainingMs = null;
  armTimer();
  touch();
}

function enterQr() {
  state.phase = "qr";
  state.paused = false;
  state.phaseStartedAt = Date.now();
  state.remainingMs = null;
  clearTimer();
  touch();
}

function resetRide() {
  if (state.session && !state.session.endedAt) {
    state.session = { ...state.session, endedAt: new Date().toISOString() };
  }
  state.phase = "idle";
  state.paused = false;
  state.stepIndex = 0;
  state.session = null;
  state.phaseStartedAt = Date.now();
  state.remainingMs = null;
  clearTimer();
  touch();
}

function advance(source) {
  if (state.phase === "idle") return;
  if (state.paused && source === "auto") return;
  state.paused = false;
  const config = loadConfig();
  if (state.phase === "opener") {
    enterTour(0);
    return;
  }
  if (state.phase === "tour") {
    if (state.stepIndex >= config.steps.length - 1) {
      enterQr();
      return;
    }
    enterTour(state.stepIndex + 1);
    return;
  }
}

function pauseRide() {
  if (state.phase !== "opener" && state.phase !== "tour") return;
  if (state.paused) return;
  state.paused = true;
  state.remainingMs = deadline ? Math.max(0, deadline - Date.now()) : durationForPhase();
  clearTimer();
  touch();
}

function resumeRide() {
  if (!state.paused) return;
  state.paused = false;
  const wait = state.remainingMs ?? durationForPhase();
  state.remainingMs = null;
  armTimer(wait);
  touch();
}

function applyCommand(action) {
  switch (action) {
    case "start":
      startRide();
      return;
    case "advance":
      advance("driver");
      return;
    case "pause":
      pauseRide();
      return;
    case "resume":
      resumeRide();
      return;
    case "qr":
      if (state.phase === "idle") startRide();
      enterQr();
      return;
    case "reset":
      resetRide();
      return;
    default:
      throw new Error("Unknown action");
  }
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
    ...headers,
  });
  res.end(payload);
}

function sendJson(res, status, body) {
  send(res, status, body, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
  return req.socket.remoteAddress || "";
}

function publicBase(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}`;
}

function driverAuthorized(req, url) {
  if (!DRIVER_KEY) return true;
  const header = req.headers["x-driver-key"];
  const query = url.searchParams.get("key");
  return header === DRIVER_KEY || query === DRIVER_KEY;
}

function safeSitePath(pathname) {
  if (!pathname.startsWith("/")) return null;
  if (pathname.includes("://") || pathname.startsWith("//")) return null;
  if (pathname.includes("..")) return null;
  return pathname;
}

function rewriteUrl(raw) {
  if (!raw) return raw;
  const url = String(raw).trim();
  if (
    url.startsWith("#") ||
    url.startsWith("mailto:") ||
    url.startsWith("tel:") ||
    url.startsWith("javascript:") ||
    url.startsWith("data:") ||
    url.startsWith("blob:")
  ) {
    return raw;
  }
  const absolute = url.match(/^https?:\/\/(?:www\.)?akamapaul\.com(\/[^#?]*)?(\?[^#]*)?(#.*)?$/i);
  if (absolute) {
    const pathname = absolute[1] || "/";
    return `/live${pathname === "/" ? "/" : pathname}${absolute[2] || ""}${absolute[3] || ""}`;
  }
  if (url.startsWith("//")) return raw;
  if (url.startsWith("/")) {
    if (url === "/live" || url.startsWith("/live/") || url.startsWith("/live?")) return url;
    return `/live${url}`;
  }
  return raw;
}

function rewriteHtml(html) {
  let out = html.replace(/\b(href|src|action|poster)\s*=\s*(["'])([^"']*)\2/gi, (match, attr, quote, value) => {
    return `${attr}=${quote}${rewriteUrl(value)}${quote}`;
  });
  out = out.replace(/\bsrcset\s*=\s*(["'])([^"']*)\1/gi, (match, quote, value) => {
    const next = value
      .split(",")
      .map((part) => {
        const bits = part.trim().split(/\s+/);
        if (!bits[0]) return part.trim();
        bits[0] = rewriteUrl(bits[0]);
        return bits.join(" ");
      })
      .join(", ");
    return `srcset=${quote}${next}${quote}`;
  });
  const inject = `<script>
(function () {
  document.addEventListener("click", function (event) {
    var link = event.target && event.target.closest ? event.target.closest("a") : null;
    if (!link) return;
    var href = link.getAttribute("href");
    if (!href || href.charAt(0) === "#" || href.indexOf("mailto:") === 0 || href.indexOf("tel:") === 0) return;
    try {
      var url = new URL(href, location.href);
      if (url.origin === location.origin && url.pathname.indexOf("/live") !== 0) {
        event.preventDefault();
        location.href = "/live" + url.pathname + url.search + url.hash;
      }
    } catch (err) {}
  }, true);
  try {
    parent.postMessage({ type: "live-path", path: location.pathname.replace(/^\\/live/, "") || "/", title: document.title }, location.origin);
  } catch (err) {}
})();
</script>`;
  if (out.includes("</body>")) return out.replace("</body>", `${inject}</body>`);
  return out + inject;
}

function rewriteLocation(locationHeader) {
  if (!locationHeader) return locationHeader;
  if (locationHeader.startsWith("/")) return `/live${locationHeader}`;
  const absolute = locationHeader.match(/^https?:\/\/(?:www\.)?akamapaul\.com(\/.*)?$/i);
  if (absolute) return `/live${absolute[1] || "/"}`;
  return locationHeader;
}

async function proxyLive(req, res, url, sitePathOverride) {
  let sitePath = sitePathOverride;
  if (!sitePath) {
    sitePath = url.pathname === "/live" ? "/" : url.pathname.slice("/live".length) || "/";
  }
  if (!sitePath.startsWith("/")) sitePath = `/${sitePath}`;
  const safe = safeSitePath(sitePath);
  if (!safe) {
    send(res, 400, "Bad path");
    return;
  }
  const target = `${SITE_ORIGIN}${safe}${url.search}`;
  const method = req.method === "HEAD" ? "HEAD" : req.method === "POST" ? "POST" : "GET";
  const headers = {
    "user-agent": "TalesRideKiosk/0.1 (+https://akamapaul.com; owner display)",
    accept: req.headers.accept || "*/*",
  };
  if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
  let body;
  if (method === "POST") body = await readBody(req);
  let upstream;
  try {
    upstream = await fetch(target, {
      method,
      redirect: "manual",
      headers,
      body,
    });
  } catch (error) {
    const message = `<!doctype html><html><body style="margin:0;background:#0a0a0a;color:#e5e3dc;font-family:Georgia,serif;display:grid;place-items:center;min-height:100vh;padding:2rem;text-align:center"><div><p style="letter-spacing:.16em;text-transform:uppercase;font-size:.8rem">Live site</p><h1 style="font-weight:400">akamapaul.com did not load</h1><p>The passenger screen could not reach the live site just now.</p><p><a style="color:#e5e3dc" href="${SITE_ORIGIN}${safe}" target="_top">Open ${SITE_ORIGIN}${safe}</a></p></div></body></html>`;
    send(res, 502, message, { "content-type": "text/html; charset=utf-8" });
    return;
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    const location = rewriteLocation(upstream.headers.get("location"));
    res.writeHead(upstream.status, { location: location || "/live/", "cache-control": "no-store" });
    res.end();
    return;
  }

  const contentType = upstream.headers.get("content-type") || "application/octet-stream";
  const responseHeaders = {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-tales-live-source": target,
  };

  if (contentType.includes("text/html")) {
    const html = rewriteHtml(await upstream.text());
    res.writeHead(upstream.status, responseHeaders);
    res.end(req.method === "HEAD" ? undefined : html);
    return;
  }

  const buffer = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(upstream.status, responseHeaders);
  res.end(req.method === "HEAD" ? undefined : buffer);
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";
  if (pathname === "/driver") pathname = "/driver.html";
  if (pathname === "/passenger") pathname = "/passenger.html";
  if (pathname === "/stage") pathname = "/stage.html";
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 403, "Forbidden");
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    send(res, 404, "Not found");
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": ext === ".html" ? "no-store" : "public, max-age=60",
  });
  fs.createReadStream(filePath).pipe(res);
}

function logScan(req, sessionId) {
  const now = Date.now();
  const ip = clientIp(req);
  const recent = [...scans].reverse().find((scan) => scan.sessionId === sessionId && scan.ip === ip && now - Date.parse(scan.ts) < 15000);
  if (recent) return recent;
  const entry = {
    ts: new Date(now).toISOString(),
    sessionId,
    ip,
    userAgent: req.headers["user-agent"] || "",
    currentRide: state.session?.id === sessionId,
  };
  scans.push(entry);
  fs.appendFileSync(SCANS_PATH, `${JSON.stringify(entry)}\n`);
  touch();
  return entry;
}

async function handle(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify(publicState())}\n\n`);
    clients.add(res);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/scans") {
    if (!driverAuthorized(req, url)) {
      sendJson(res, 401, { error: "Driver key required" });
      return;
    }
    sendJson(res, 200, { scans: scans.slice().reverse(), total: scans.length });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/command") {
    if (!driverAuthorized(req, url)) {
      sendJson(res, 401, { error: "Driver key required" });
      return;
    }
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      applyCommand(body.action);
      sendJson(res, 200, publicState());
    } catch (error) {
      sendJson(res, 400, { error: error.message || "Bad command" });
    }
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/api/qr.svg") {
    const sessionId = url.searchParams.get("session") || state.session?.id || "preview";
    const target = `${publicBase(req)}/r/${encodeURIComponent(sessionId)}`;
    const svg = await QRCode.toString(target, {
      type: "svg",
      margin: 1,
      width: 640,
      color: { dark: "#111111", light: "#f4f1ea" },
      errorCorrectionLevel: "M",
    });
    res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : svg);
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/r/")) {
    const sessionId = decodeURIComponent(url.pathname.slice(3)).replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
    if (req.method === "GET") logScan(req, sessionId);
    res.writeHead(302, {
      location: `${SITE_ORIGIN}/`,
      "cache-control": "no-store",
    });
    res.end();
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && (url.pathname === "/live" || url.pathname.startsWith("/live/"))) {
    await proxyLive(req, res, url);
    return;
  }

  // The live Webflow page runs on this origin, so its own CSRF call lands here.
  if ((req.method === "GET" || req.method === "POST") && url.pathname.startsWith("/.wf_graphql")) {
    await proxyLive(req, res, url, url.pathname);
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    serveStatic(req, res, url);
    return;
  }

  send(res, 405, "Method not allowed");
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: "Server error" });
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Tales ride screens on http://${HOST}:${PORT}`);
  console.log(`Driver:    http://127.0.0.1:${PORT}/driver`);
  console.log(`Passenger: http://127.0.0.1:${PORT}/passenger`);
});
