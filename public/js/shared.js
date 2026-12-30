export function connectState(onState, onConnection) {
  let source;
  const apply = (state) => onState(state);

  const open = () => {
    source = new EventSource("/api/events");
    source.onopen = () => onConnection?.(true);
    source.onerror = () => onConnection?.(false);
    source.onmessage = (event) => {
      try {
        apply(JSON.parse(event.data));
      } catch {
        // Ignore a malformed event and wait for the next one.
      }
    };
  };

  fetch("/api/state")
    .then((res) => res.json())
    .then(apply)
    .catch(() => onConnection?.(false));

  open();
  setInterval(() => {
    fetch("/api/state")
      .then((res) => res.json())
      .then(apply)
      .catch(() => onConnection?.(false));
  }, 2500);

  return () => source?.close();
}

export function driverKey() {
  const params = new URLSearchParams(location.search);
  const fromQuery = params.get("key");
  if (fromQuery) sessionStorage.setItem("driverKey", fromQuery);
  return sessionStorage.getItem("driverKey") || "";
}

export async function sendCommand(action) {
  const key = driverKey();
  const res = await fetch("/api/command", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { "x-driver-key": key } : {}),
    },
    body: JSON.stringify({ action }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Command failed");
  return data;
}

export function formatTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}
