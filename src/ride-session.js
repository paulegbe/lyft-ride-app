import { DurableObject } from "cloudflare:workers";
import { loadConfig, loadTrivia, siteOrigin } from "./config.js";

const encoder = new TextEncoder();

function defaultState() {
  const now = Date.now();
  return {
    phase: "idle",
    paused: false,
    stepIndex: 0,
    session: null,
    phaseStartedAt: now,
    remainingMs: null,
    deadline: null,
    triviaAsked: 0,
    triviaBeat: null,
    triviaDeck: [],
    triviaCurrent: null,
    qrResumeTrivia: false,
    triviaIntroBrief: false,
    updatedAt: now,
  };
}

function triviaSettings(config = loadConfig()) {
  const trivia = config.trivia || {};
  return {
    enabled: trivia.enabled !== false,
    qrEvery: Math.max(1, Number(trivia.qrEvery) || 5),
    questionMs: Math.max(1000, Number(trivia.questionMs) || 8000),
    answerMs: Math.max(1000, Number(trivia.answerMs) || 4000),
    qrMs: Math.max(1000, Number(trivia.qrMs) || 15000),
    introMs: Math.max(1000, Number(trivia.introMs) || 5000),
    introRepeatMs: Math.max(800, Number(trivia.introRepeatMs) || 2200),
    kicker: trivia.kicker || "Quick trivia while we ride",
    challenge: trivia.challenge || "Can you get 3 out of 5?",
    line: trivia.line || "",
  };
}

function shuffle(items) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const bytes = new Uint32Array(1);
    crypto.getRandomValues(bytes);
    const j = bytes[0] % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function newSessionId() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let id = "";
  for (const byte of bytes) {
    id += alphabet[byte % alphabet.length];
  }
  return id;
}

export class RideSession extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.clients = new Set();
    this.heartbeats = new Map();
    this.state = defaultState();
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS scans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          session_id TEXT NOT NULL,
          ip TEXT NOT NULL,
          user_agent TEXT NOT NULL,
          current_ride INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS hi_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          session_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          ip TEXT NOT NULL,
          user_agent TEXT NOT NULL,
          current_ride INTEGER NOT NULL
        )
      `);
      const stored = await this.ctx.storage.get("ride");
      if (stored) this.state = stored;
    });
  }

  scans() {
    return this.ctx.storage.sql
      .exec("SELECT ts, session_id AS sessionId, ip, user_agent AS userAgent, current_ride AS currentRide FROM scans ORDER BY id ASC")
      .toArray()
      .map((scan) => ({
        ts: scan.ts,
        sessionId: scan.sessionId,
        ip: scan.ip,
        userAgent: scan.userAgent,
        currentRide: Boolean(scan.currentRide),
      }));
  }

  scansForSession(sessionId) {
    if (!sessionId) return 0;
    const row = this.ctx.storage.sql
      .exec("SELECT COUNT(*) AS count FROM scans WHERE session_id = ?", sessionId)
      .one();
    return Number(row?.count || 0);
  }

  scanTotal() {
    const row = this.ctx.storage.sql.exec("SELECT COUNT(*) AS count FROM scans").one();
    return Number(row?.count || 0);
  }

  recentScans() {
    return this.ctx.storage.sql
      .exec(
        "SELECT ts, session_id AS sessionId, ip, user_agent AS userAgent, current_ride AS currentRide FROM scans ORDER BY id DESC LIMIT 8",
      )
      .toArray()
      .map((scan) => ({
        ts: scan.ts,
        sessionId: scan.sessionId,
        ip: scan.ip,
        userAgent: scan.userAgent,
        currentRide: Boolean(scan.currentRide),
      }));
  }

  publicState() {
    const config = loadConfig();
    const step = config.steps[this.state.stepIndex] || null;
    const scans = this.recentScans();
    return {
      phase: this.state.phase,
      paused: this.state.paused,
      stepIndex: this.state.stepIndex,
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
      stepMaxMs: config.stepMaxMs,
      scrollTopPauseMs: config.scrollTopPauseMs,
      scrollBottomPauseMs: config.scrollBottomPauseMs,
      scrollPxPerSec: config.scrollPxPerSec,
      scrollSettleMs: config.scrollSettleMs,
      trivia: this.publicTrivia(),
      triviaIntro: this.publicTriviaIntro(),
      qrResumeTrivia: Boolean(this.state.qrResumeTrivia),
      qr: config.qr,
      pitch: config.pitch,
      links: config.links,
      hi: config.hi,
      idle: config.idle,
      siteOrigin: siteOrigin(config),
      session: this.state.session,
      phaseStartedAt: this.state.phaseStartedAt,
      remainingMs: this.state.paused
        ? this.state.remainingMs
        : this.state.deadline
          ? Math.max(0, this.state.deadline - Date.now())
          : null,
      scansThisRide: this.scansForSession(this.state.session?.id),
      scansTotal: this.scanTotal(),
      recentScans: scans,
      driverKeyRequired: Boolean(this.env.DRIVER_KEY_SHA256 || this.env.DRIVER_KEY),
      serverNow: Date.now(),
      updatedAt: this.state.updatedAt,
    };
  }

  broadcast() {
    const payload = encoder.encode(`data: ${JSON.stringify(this.publicState())}\n\n`);
    for (const controller of this.clients) {
      try {
        controller.enqueue(payload);
      } catch {
        this.dropClient(controller);
      }
    }
  }

  async persist() {
    this.state.updatedAt = Date.now();
    await this.ctx.storage.put("ride", this.state);
  }

  async touch() {
    await this.persist();
    this.broadcast();
  }

  durationForPhase() {
    const config = loadConfig();
    if (this.state.phase === "opener") return config.openerMs || 9000;
    if (this.state.phase === "tour") return config.stepMaxMs || 90000;
    if (this.state.phase === "trivia") {
      const trivia = triviaSettings(config);
      return this.state.triviaBeat === "answer" ? trivia.answerMs : trivia.questionMs;
    }
    if (this.state.phase === "qr" && this.state.qrResumeTrivia) return triviaSettings(config).qrMs;
    if (this.state.phase === "trivia-intro") {
      const trivia = triviaSettings(config);
      return this.state.triviaIntroBrief ? trivia.introRepeatMs : trivia.introMs;
    }
    return null;
  }

  publicTriviaIntro() {
    if (this.state.phase !== "trivia-intro") return null;
    const settings = triviaSettings();
    return {
      kicker: settings.kicker,
      challenge: this.state.triviaIntroBrief ? "" : settings.challenge,
      brief: Boolean(this.state.triviaIntroBrief),
    };
  }

  publicTrivia() {
    if (this.state.phase !== "trivia") return null;
    const settings = triviaSettings();
    const current = this.state.triviaCurrent || null;
    const revealed = this.state.triviaBeat === "answer";
    const asked = this.state.triviaAsked || 0;
    const untilQr = settings.qrEvery - (asked % settings.qrEvery);
    return {
      enabled: settings.enabled,
      kicker: settings.kicker,
      line: settings.line,
      number: asked + 1,
      asked,
      qrEvery: settings.qrEvery,
      untilQr,
      beat: this.state.triviaBeat || "question",
      questionMs: settings.questionMs,
      answerMs: settings.answerMs,
      n: current?.n || null,
      question: current?.question || "",
      options: Array.isArray(current?.options) ? current.options : [],
      answerIndex: revealed && Number.isInteger(current?.answerIndex) ? current.answerIndex : null,
      answer: revealed ? current?.answer || "" : null,
    };
  }

  triviaRecord(item) {
    const record = {
      n: item.n,
      question: item.question,
      answer: item.answer,
    };
    if (Array.isArray(item.options) && item.options.length) {
      record.options = item.options.slice();
      if (Number.isInteger(item.answerIndex)) record.answerIndex = item.answerIndex;
    }
    return record;
  }

  drawTriviaQuestion() {
    let deck = Array.isArray(this.state.triviaDeck) ? this.state.triviaDeck.slice() : [];
    if (!deck.length) {
      deck = shuffle(loadTrivia().questions).map((item) => this.triviaRecord(item));
    }
    const current = deck.shift() || null;
    this.state.triviaDeck = deck;
    this.state.triviaCurrent = current;
    return current;
  }

  async clearTimer() {
    this.state.deadline = null;
    await this.ctx.storage.deleteAlarm();
  }

  async armTimer(ms) {
    await this.clearTimer();
    if (this.state.paused) return;
    if (this.state.phase !== "opener" && this.state.phase !== "tour" && this.state.phase !== "trivia" && this.state.phase !== "trivia-intro" && this.state.phase !== "qr") return;
    if (this.state.phase === "qr" && !this.state.qrResumeTrivia) return;
    const wait = Math.max(400, ms ?? this.durationForPhase() ?? 1000);
    this.state.deadline = Date.now() + wait;
    await this.ctx.storage.setAlarm(this.state.deadline);
  }

  async startRide() {
    const now = Date.now();
    this.state.session = {
      id: newSessionId(),
      startedAt: new Date(now).toISOString(),
      endedAt: null,
    };
    this.state.phase = "opener";
    this.state.paused = false;
    this.state.stepIndex = 0;
    this.state.triviaAsked = 0;
    this.state.triviaBeat = null;
    this.state.triviaDeck = [];
    this.state.triviaCurrent = null;
    this.state.qrResumeTrivia = false;
    this.state.triviaIntroBrief = false;
    this.state.phaseStartedAt = now;
    this.state.remainingMs = null;
    await this.armTimer();
    await this.touch();
  }

  async enterTour(index) {
    const config = loadConfig();
    this.state.phase = "tour";
    this.state.stepIndex = Math.max(0, Math.min(index, config.steps.length - 1));
    this.state.phaseStartedAt = Date.now();
    this.state.remainingMs = null;
    await this.armTimer();
    await this.touch();
  }

  async enterTriviaIntro({ brief = false } = {}) {
    const settings = triviaSettings();
    if (!settings.enabled) {
      await this.enterQr({ resumeTrivia: false });
      return;
    }
    this.state.phase = "trivia-intro";
    this.state.paused = false;
    this.state.qrResumeTrivia = false;
    this.state.triviaIntroBrief = Boolean(brief);
    this.state.triviaBeat = null;
    this.state.phaseStartedAt = Date.now();
    this.state.remainingMs = null;
    await this.armTimer(brief ? settings.introRepeatMs : settings.introMs);
    await this.touch();
  }

  async enterTrivia() {
    const settings = triviaSettings();
    if (!settings.enabled) {
      await this.enterQr({ resumeTrivia: false });
      return;
    }
    const current = this.drawTriviaQuestion();
    if (!current) {
      await this.enterQr({ resumeTrivia: false });
      return;
    }
    this.state.phase = "trivia";
    this.state.paused = false;
    this.state.qrResumeTrivia = false;
    this.state.triviaBeat = "question";
    this.state.phaseStartedAt = Date.now();
    this.state.remainingMs = null;
    await this.armTimer(settings.questionMs);
    await this.touch();
  }

  async revealTriviaAnswer() {
    const settings = triviaSettings();
    this.state.triviaBeat = "answer";
    this.state.paused = false;
    this.state.phaseStartedAt = Date.now();
    this.state.remainingMs = null;
    await this.armTimer(settings.answerMs);
    await this.touch();
  }

  async finishTriviaQuestion() {
    const settings = triviaSettings();
    this.state.triviaAsked = (this.state.triviaAsked || 0) + 1;
    this.state.triviaBeat = null;
    if (this.state.triviaAsked % settings.qrEvery === 0) {
      await this.enterQr({ resumeTrivia: true });
      return;
    }
    await this.enterTrivia();
  }

  async enterQr({ resumeTrivia = false } = {}) {
    const settings = triviaSettings();
    this.state.phase = "qr";
    this.state.paused = false;
    this.state.triviaBeat = null;
    this.state.qrResumeTrivia = Boolean(resumeTrivia && settings.enabled);
    this.state.phaseStartedAt = Date.now();
    this.state.remainingMs = null;
    if (this.state.qrResumeTrivia) await this.armTimer(settings.qrMs);
    else await this.clearTimer();
    await this.touch();
  }

  async resetRide() {
    if (this.state.session && !this.state.session.endedAt) {
      this.state.session = { ...this.state.session, endedAt: new Date().toISOString() };
    }
    this.state.phase = "idle";
    this.state.paused = false;
    this.state.stepIndex = 0;
    this.state.triviaAsked = 0;
    this.state.triviaBeat = null;
    this.state.triviaDeck = [];
    this.state.triviaCurrent = null;
    this.state.qrResumeTrivia = false;
    this.state.triviaIntroBrief = false;
    this.state.session = null;
    this.state.phaseStartedAt = Date.now();
    this.state.remainingMs = null;
    await this.clearTimer();
    await this.touch();
  }

  async advance(source) {
    if (this.state.phase === "idle") return;
    if (this.state.paused && source === "auto") return;
    this.state.paused = false;
    const config = loadConfig();
    if (this.state.phase === "opener") {
      await this.enterTour(0);
      return;
    }
    if (this.state.phase === "tour") {
      if (this.state.stepIndex >= config.steps.length - 1) {
        await this.enterQr({ resumeTrivia: triviaSettings(config).enabled });
        return;
      }
      await this.enterTour(this.state.stepIndex + 1);
      return;
    }
    if (this.state.phase === "qr") {
      if (this.state.qrResumeTrivia) await this.enterTriviaIntro({ brief: (this.state.triviaAsked || 0) > 0 });
      return;
    }
    if (this.state.phase === "trivia-intro") {
      await this.enterTrivia();
      return;
    }
    if (this.state.phase === "trivia") {
      if (source === "auto" && this.state.triviaBeat === "question") {
        await this.revealTriviaAnswer();
        return;
      }
      await this.finishTriviaQuestion();
    }
  }

  async pauseRide() {
    if (this.state.phase !== "opener" && this.state.phase !== "tour" && this.state.phase !== "trivia" && this.state.phase !== "trivia-intro" && !(this.state.phase === "qr" && this.state.qrResumeTrivia)) return;
    if (this.state.paused) return;
    this.state.paused = true;
    this.state.remainingMs = this.state.deadline
      ? Math.max(0, this.state.deadline - Date.now())
      : this.durationForPhase();
    await this.clearTimer();
    await this.touch();
  }

  async resumeRide() {
    if (!this.state.paused) return;
    this.state.paused = false;
    const wait = this.state.remainingMs ?? this.durationForPhase();
    this.state.remainingMs = null;
    await this.armTimer(wait);
    await this.touch();
  }

  async tourComplete({ sessionId, stepIndex }) {
    if (this.state.phase !== "tour" || this.state.paused) return this.publicState();
    if (!sessionId || this.state.session?.id !== sessionId) return this.publicState();
    if (Number(stepIndex) !== this.state.stepIndex) return this.publicState();
    await this.advance("tour");
    return this.publicState();
  }

  async applyCommand(action) {
    switch (action) {
      case "start":
        await this.startRide();
        return this.publicState();
      case "advance":
        await this.advance("driver");
        return this.publicState();
      case "pause":
        await this.pauseRide();
        return this.publicState();
      case "resume":
        await this.resumeRide();
        return this.publicState();
      case "qr":
        if (this.state.phase === "idle") await this.startRide();
        await this.enterQr({ resumeTrivia: triviaSettings().enabled && Boolean(this.state.session) });
        return this.publicState();
      case "reset":
        await this.resetRide();
        return this.publicState();
      default:
        throw new Error("Unknown action");
    }
  }

  async logScan({ sessionId, ip, userAgent }) {
    const now = Date.now();
    const recent = this.ctx.storage.sql
      .exec(
        "SELECT ts, session_id AS sessionId, ip, user_agent AS userAgent, current_ride AS currentRide FROM scans WHERE session_id = ? AND ip = ? ORDER BY id DESC LIMIT 1",
        sessionId,
        ip,
      )
      .toArray()[0];
    if (recent && now - Date.parse(recent.ts) < 15000) {
      return {
        ts: recent.ts,
        sessionId: recent.sessionId,
        ip: recent.ip,
        userAgent: recent.userAgent,
        currentRide: Boolean(recent.currentRide),
      };
    }
    const entry = {
      ts: new Date(now).toISOString(),
      sessionId,
      ip,
      userAgent: userAgent || "",
      currentRide: this.state.session?.id === sessionId,
    };
    this.ctx.storage.sql.exec(
      "INSERT INTO scans (ts, session_id, ip, user_agent, current_ride) VALUES (?, ?, ?, ?, ?)",
      entry.ts,
      entry.sessionId,
      entry.ip,
      entry.userAgent,
      entry.currentRide ? 1 : 0,
    );
    await this.touch();
    return entry;
  }

  async logHiEvent({ sessionId, kind, ip, userAgent }) {
    const allowed = new Set(["view", "book", "hire", "github", "resume", "website"]);
    if (!allowed.has(kind)) throw new Error("Unknown tap");
    const cleanSession = String(sessionId || "unknown").replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
    if (kind === "view") {
      await this.logScan({ sessionId: cleanSession, ip, userAgent });
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO hi_events (ts, session_id, kind, ip, user_agent, current_ride) VALUES (?, ?, ?, ?, ?, ?)",
      new Date().toISOString(),
      cleanSession,
      kind,
      ip || "",
      userAgent || "",
      this.state.session?.id === cleanSession ? 1 : 0,
    );
    await this.touch();
    return this.hiCounts();
  }

  hiCounts() {
    const rows = this.ctx.storage.sql
      .exec("SELECT kind, COUNT(*) AS count FROM hi_events GROUP BY kind")
      .toArray();
    const counts = { view: 0, book: 0, hire: 0, github: 0, resume: 0, website: 0 };
    for (const row of rows) counts[row.kind] = Number(row.count || 0);
    return counts;
  }

  listScans() {
    const scans = this.scans();
    return { scans: scans.slice().reverse(), total: scans.length, hi: this.hiCounts() };
  }

  getState() {
    return this.publicState();
  }

  dropClient(controller) {
    this.clients.delete(controller);
    const heartbeat = this.heartbeats.get(controller);
    if (heartbeat) clearInterval(heartbeat);
    this.heartbeats.delete(controller);
  }

  openEvents() {
    let controllerRef = null;
    const stream = new ReadableStream({
      start: (controller) => {
        controllerRef = controller;
        this.clients.add(controller);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(this.publicState())}\n\n`));
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch {
            this.dropClient(controller);
          }
        }, 15000);
        this.heartbeats.set(controller, heartbeat);
      },
      cancel: () => {
        if (controllerRef) this.dropClient(controllerRef);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  }

  async alarm() {
    if (this.state.paused) return;
    if (this.state.phase !== "opener" && this.state.phase !== "tour" && this.state.phase !== "trivia" && this.state.phase !== "trivia-intro" && this.state.phase !== "qr") return;
    if (this.state.deadline && Date.now() + 75 < this.state.deadline) {
      await this.ctx.storage.setAlarm(this.state.deadline);
      return;
    }
    await this.advance("auto");
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/state") {
      return Response.json(this.publicState(), { headers: { "cache-control": "no-store" } });
    }
    if (request.method === "GET" && url.pathname === "/api/events") {
      return this.openEvents();
    }
    if (request.method === "GET" && url.pathname === "/api/scans") {
      return Response.json(this.listScans(), { headers: { "cache-control": "no-store" } });
    }
    if (request.method === "POST" && url.pathname === "/api/hi-event") {
      try {
        const body = await request.json().catch(() => ({}));
        const counts = await this.logHiEvent({
          sessionId: body.sessionId,
          kind: body.kind,
          ip: request.headers.get("x-tales-client-ip") || "",
          userAgent: request.headers.get("user-agent") || "",
        });
        return Response.json({ ok: true, hi: counts }, { headers: { "cache-control": "no-store" } });
      } catch (error) {
        return Response.json({ error: error.message || "Bad event" }, { status: 400 });
      }
    }
    if (request.method === "POST" && url.pathname === "/api/tour-complete") {
      try {
        const body = await request.json().catch(() => ({}));
        const state = await this.tourComplete(body);
        return Response.json(state, { headers: { "cache-control": "no-store" } });
      } catch (error) {
        return Response.json({ error: error.message || "Bad tour progress" }, { status: 400 });
      }
    }
    if (request.method === "POST" && url.pathname === "/api/command") {
      try {
        const body = await request.json().catch(() => ({}));
        const state = await this.applyCommand(body.action);
        return Response.json(state, { headers: { "cache-control": "no-store" } });
      } catch (error) {
        return Response.json({ error: error.message || "Bad command" }, { status: 400 });
      }
    }
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/r/")) {
      const sessionId = decodeURIComponent(url.pathname.slice(3)).replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
      if (request.method === "GET") {
        await this.logScan({
          sessionId,
          ip: request.headers.get("x-tales-client-ip") || "",
          userAgent: request.headers.get("user-agent") || "",
        });
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: `/hi?session=${encodeURIComponent(sessionId)}`,
          "cache-control": "no-store",
        },
      });
    }
    return new Response("Not found", { status: 404 });
  }
}
