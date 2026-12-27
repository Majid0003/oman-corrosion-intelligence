// Installation, the service worker, and the real state of the connection.

const CHECK_MS = 30 * 1000;
const CHECK_TIMEOUT_MS = 6000;

/**
 * Reports `true` or `false` whenever the connection changes. `navigator.onLine` only knows about the local network,
 * and port Wi-Fi often has no internet behind it, so the site itself is asked. The service worker ignores HEAD.
 */
export function watchConnection(onChange) {
  let online = null, latest = 0;
  const report = (next) => {
    if (next === online) return;
    online = next;
    onChange(online);
  };
  const check = async () => {
    const turn = latest += 1;
    let reached = false;
    if (navigator.onLine) {
      try {
        reached = (await fetch("./manifest.json", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) })).ok;
      } catch { /* unreachable */ }
    }
    if (turn === latest) report(reached);
  };
  window.addEventListener("online", check);
  window.addEventListener("offline", check);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  setInterval(() => { if (!document.hidden) check(); }, CHECK_MS);
  check();
}

/**
 * Registers the service worker. `onState` receives "ready" once every file is on the device, or "failed".
 * `onUpdate` receives a function that switches to the new version and reloads the page.
 */
export async function startServiceWorker({ onState, onUpdate, onData }) {
  if (!("serviceWorker" in navigator)) { onState("failed"); return; }
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "data-updated") onData(event.data.path);
  });
  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    const offerUpdate = () => {
      if (!registration.waiting || !registration.active) return;
      onUpdate(() => {
        // Another window has already switched to the new version.
        if (!registration.waiting) { location.reload(); return; }
        navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
        registration.waiting.postMessage({ type: "activate" });
      });
    };
    const follow = (worker) => worker?.addEventListener("statechange", () => {
      if (worker.state === "installed") offerUpdate();
      if (worker.state === "redundant" && !registration.active) onState("failed");
    });
    follow(registration.installing);
    registration.addEventListener("updatefound", () => follow(registration.installing));
    offerUpdate();
    navigator.serviceWorker.ready.then(() => onState("ready"));
  } catch (error) {
    console.error("Offline mode could not be prepared.", error);
    onState("failed");
  }
}

/** Calls `onChange` with an install function while the browser offers installation, and with null otherwise. */
export function watchInstall(onChange) {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    onChange(async () => {
      onChange(null); // The browser allows each prompt to be used once.
      await event.prompt();
    });
  });
  window.addEventListener("appinstalled", () => onChange(null));
}
