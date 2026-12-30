import { siteOrigin } from "./config.js";

const LIVE_INJECT = `<script>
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

export function safeSitePath(pathname) {
  if (!pathname.startsWith("/")) return null;
  if (pathname.includes("://") || pathname.startsWith("//")) return null;
  if (pathname.includes("..")) return null;
  return pathname;
}

export function rewriteUrl(raw) {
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

function rewriteSrcset(value) {
  return value
    .split(",")
    .map((part) => {
      const bits = part.trim().split(/\s+/);
      if (!bits[0]) return part.trim();
      bits[0] = rewriteUrl(bits[0]);
      return bits.join(" ");
    })
    .join(", ");
}

export function rewriteLocation(locationHeader) {
  if (!locationHeader) return locationHeader;
  if (locationHeader.startsWith("/")) return `/live${locationHeader}`;
  const absolute = locationHeader.match(/^https?:\/\/(?:www\.)?akamapaul\.com(\/.*)?$/i);
  if (absolute) return `/live${absolute[1] || "/"}`;
  return locationHeader;
}

function liveFallback(sitePath) {
  const origin = siteOrigin();
  return `<!doctype html><html><body style="margin:0;background:#0a0a0a;color:#e5e3dc;font-family:Georgia,serif;display:grid;place-items:center;min-height:100vh;padding:2rem;text-align:center"><div><p style="letter-spacing:.16em;text-transform:uppercase;font-size:.8rem">Live site</p><h1 style="font-weight:400">akamapaul.com did not load</h1><p>The passenger screen could not reach the live site just now.</p><p><a style="color:#e5e3dc" href="${origin}${sitePath}" target="_top">Open ${origin}${sitePath}</a></p></div></body></html>`;
}

function rewriteLiveHtml(response) {
  let sawBody = false;
  return new HTMLRewriter()
    .on("[href]", {
      element(element) {
        const value = element.getAttribute("href");
        if (value != null) element.setAttribute("href", rewriteUrl(value));
      },
    })
    .on("[src]", {
      element(element) {
        const value = element.getAttribute("src");
        if (value != null) element.setAttribute("src", rewriteUrl(value));
      },
    })
    .on("[action]", {
      element(element) {
        const value = element.getAttribute("action");
        if (value != null) element.setAttribute("action", rewriteUrl(value));
      },
    })
    .on("[poster]", {
      element(element) {
        const value = element.getAttribute("poster");
        if (value != null) element.setAttribute("poster", rewriteUrl(value));
      },
    })
    .on("[srcset]", {
      element(element) {
        const value = element.getAttribute("srcset");
        if (value != null) element.setAttribute("srcset", rewriteSrcset(value));
      },
    })
    .on("body", {
      element(element) {
        sawBody = true;
        element.onEndTag((end) => {
          end.before(LIVE_INJECT, { html: true });
        });
      },
    })
    .onDocument({
      end(end) {
        if (!sawBody) end.append(LIVE_INJECT, { html: true });
      },
    })
    .transform(response);
}

export async function proxyLive(request, url, sitePathOverride) {
  let sitePath = sitePathOverride;
  if (!sitePath) {
    sitePath = url.pathname === "/live" ? "/" : url.pathname.slice("/live".length) || "/";
  }
  if (!sitePath.startsWith("/")) sitePath = `/${sitePath}`;
  const safe = safeSitePath(sitePath);
  if (!safe) {
    return new Response("Bad path", { status: 400 });
  }

  const origin = siteOrigin();
  const target = `${origin}${safe}${url.search}`;
  const method = request.method === "HEAD" ? "HEAD" : request.method === "POST" ? "POST" : "GET";
  const headers = {
    "user-agent": "TalesRideKiosk/0.1 (+https://akamapaul.com; owner display)",
    accept: request.headers.get("accept") || "*/*",
  };
  const contentType = request.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;

  let upstream;
  try {
    upstream = await fetch(target, {
      method,
      redirect: "manual",
      headers,
      body: method === "POST" ? await request.arrayBuffer() : undefined,
    });
  } catch {
    return new Response(liveFallback(safe), {
      status: 502,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    const location = rewriteLocation(upstream.headers.get("location"));
    return new Response(null, {
      status: upstream.status,
      headers: { location: location || "/live/", "cache-control": "no-store" },
    });
  }

  const upstreamType = upstream.headers.get("content-type") || "application/octet-stream";
  const responseHeaders = new Headers({
    "content-type": upstreamType,
    "cache-control": "no-store",
    "x-tales-live-source": target,
  });

  if (upstreamType.includes("text/html")) {
    const rewritten = rewriteLiveHtml(upstream);
    return new Response(request.method === "HEAD" ? null : rewritten.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
