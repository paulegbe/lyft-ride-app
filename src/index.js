import { renderSVG } from "uqr";
import { proxyLive } from "./live-proxy.js";
import { RideSession } from "./ride-session.js";

export { RideSession };

function rideStub(env) {
  return env.RIDE_SESSION.getByName("car");
}

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function clientIp(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    ""
  );
}

function publicBase(request, env) {
  const url = new URL(request.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
    return url.origin;
  }
  if (env.PUBLIC_BASE_URL) return String(env.PUBLIC_BASE_URL).replace(/\/$/, "");
  const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") || url.host;
  return `${proto}://${host}`;
}

async function keysMatch(provided, expected) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided || "")),
    crypto.subtle.digest("SHA-256", encoder.encode(expected || "")),
  ]);
  return crypto.subtle.timingSafeEqual(left, right);
}

function hexToBytes(hex) {
  const normalized = String(hex || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function hashMatches(provided, expectedHex) {
  const expected = hexToBytes(expectedHex);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(provided || "")));
  if (!expected) return false;
  return crypto.subtle.timingSafeEqual(digest, expected);
}

async function driverAuthorized(request, url, env) {
  const header = request.headers.get("x-driver-key") || "";
  const query = url.searchParams.get("key") || "";
  if (env.DRIVER_KEY_SHA256) {
    return (await hashMatches(header, env.DRIVER_KEY_SHA256)) || (await hashMatches(query, env.DRIVER_KEY_SHA256));
  }
  if (!env.DRIVER_KEY) return true;
  return (await keysMatch(header, env.DRIVER_KEY)) || (await keysMatch(query, env.DRIVER_KEY));
}

function qrSvg(target) {
  return renderSVG(target, {
    ecc: "M",
    border: 1,
    pixelSize: 10,
    blackColor: "#111111",
    whiteColor: "#f4f1ea",
  });
}

async function handle(request, env) {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/api/health") {
    return json({ ok: true });
  }

  if (request.method === "GET" && url.pathname === "/api/state") {
    return rideStub(env).fetch(request);
  }

  if (request.method === "GET" && url.pathname === "/api/events") {
    return rideStub(env).fetch(request);
  }

  if (request.method === "GET" && url.pathname === "/api/scans") {
    if (!(await driverAuthorized(request, url, env))) {
      return json({ error: "Driver key required" }, 401);
    }
    return rideStub(env).fetch(request);
  }

  if (request.method === "POST" && url.pathname === "/api/tour-complete") {
    return rideStub(env).fetch(request);
  }

  if (request.method === "POST" && url.pathname === "/api/hi-event") {
    const headers = new Headers(request.headers);
    headers.set("x-tales-client-ip", clientIp(request));
    return rideStub(env).fetch(new Request(request, { headers }));
  }

  if ((request.method === "GET" || request.method === "HEAD") && (url.pathname === "/hi" || url.pathname === "/hi/")) {
    const sessionId = (url.searchParams.get("session") || "").replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";
    if (request.method === "GET") {
      const headers = new Headers(request.headers);
      headers.set("x-tales-client-ip", clientIp(request));
      headers.set("content-type", "application/json");
      await rideStub(env).fetch(
        new Request(new URL("/api/hi-event", request.url), {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionId, kind: "view" }),
        }),
      );
    }
    // Ask for the extensionless asset path. html_handling redirects `/hi-page.html`
    // to `/hi-page`, and that redirect drops `?session=`.
    const assetUrl = new URL("/hi-page", request.url);
    const page = await env.ASSETS.fetch(new Request(assetUrl, request));
    if (page.status >= 300 && page.status < 400) {
      return new Response("Landing page unavailable", { status: 502 });
    }
    return new Response(request.method === "HEAD" ? null : page.body, {
      status: page.status,
      headers: page.headers,
    });
  }

  if (request.method === "POST" && url.pathname === "/api/command") {
    if (!(await driverAuthorized(request, url, env))) {
      return json({ error: "Driver key required" }, 401);
    }
    return rideStub(env).fetch(request);
  }

  if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/api/qr.svg") {
    const state = await rideStub(env).getState();
    const sessionId = url.searchParams.get("session") || state.session?.id || "preview";
    const target = `${publicBase(request, env)}/hi?session=${encodeURIComponent(sessionId)}`;
    const svg = qrSvg(target);
    return new Response(request.method === "HEAD" ? null : svg, {
      headers: {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/r/")) {
    const headers = new Headers(request.headers);
    headers.set("x-tales-client-ip", clientIp(request));
    return rideStub(env).fetch(new Request(request, { headers }));
  }

  if ((request.method === "GET" || request.method === "HEAD") && (url.pathname === "/live" || url.pathname.startsWith("/live/"))) {
    return proxyLive(request, url);
  }

  if ((request.method === "GET" || request.method === "POST") && url.pathname.startsWith("/.wf_graphql")) {
    return proxyLive(request, url, url.pathname);
  }

  if (request.method === "GET" || request.method === "HEAD") {
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  }

  return new Response("Method not allowed", { status: 405 });
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      console.error(JSON.stringify({ message: "request failed", error: error instanceof Error ? error.message : String(error) }));
      return json({ error: "Server error" }, 500);
    }
  },
};
