import type { PushApi } from "./repo";

/**
 * Notifications on this device when an agent needs you. The browser gives this
 * device an address at its maker's push service; Stephen keeps it and sends there
 * (services/push). public/sw.js shows what arrives.
 */
export type PushState = "on" | "off" | "blocked" | "install" | "unsupported";

/** Remembers that you asked for them here, so a lost sign-up is put back but never made unasked. */
const ASKED_KEY = "pivot.push";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
/** Safari on iPhone and iPad only has notifications for sites on the Home Screen. */
const needsInstall = () =>
  /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const registration = () => navigator.serviceWorker.getRegistration("/sw.js");

export async function pushState(): Promise<PushState> {
  if (!supported()) return needsInstall() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const sub = await (await registration())?.pushManager.getSubscription();
  return sub && localStorage.getItem(ASKED_KEY) ? "on" : "off";
}

/** Base64url to bytes, as `subscribe` wants the server's key. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => {
  const x = a && new Uint8Array(a);
  return !!x && x.length === b.length && x.every((v, i) => v === b[i]);
};

/** Ask the browser and sign this device up. Call it from a click: browsers insist. */
export async function turnOn(api: PushApi): Promise<PushState> {
  // Before anything slow, while the click still counts.
  if ((await Notification.requestPermission()) !== "granted") return pushState();
  const { key } = await api.key();
  if (!key) throw new Error("This Stephen server isn't set up for notifications.");
  await navigator.serviceWorker.register("/sw.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  const bytes = keyBytes(key);
  let sub = await pushManager.getSubscription();
  // Signed up with another server's key: it could never reach this device.
  if (sub && !sameKey(sub.options.applicationServerKey, bytes)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  const { endpoint, keys } = sub.toJSON();
  await api.add({ endpoint: endpoint!, keys: { p256dh: keys!.p256dh, auth: keys!.auth } });
  localStorage.setItem(ASKED_KEY, String(Date.now()));
  return "on";
}

export async function turnOff(api: PushApi): Promise<PushState> {
  localStorage.removeItem(ASKED_KEY);
  const sub = supported() ? await (await registration())?.pushManager.getSubscription() : null;
  if (sub) {
    // Here first: even if the server can't be told, nothing arrives any more.
    await sub.unsubscribe();
    await api.remove(sub.endpoint);
  }
  return pushState();
}

/** Signed out: this device must not show the next person this account's steps. The server drops the address when it stops working. */
export async function forget(): Promise<void> {
  localStorage.removeItem(ASKED_KEY);
  if (supported()) await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
}

const WEEK_MS = 7 * 86_400_000;

/** Browsers replace addresses and the server forgets old ones: sign up again about once a week. */
export async function keepOn(api: PushApi): Promise<void> {
  const asked = Number(localStorage.getItem(ASKED_KEY));
  if (!asked || !supported() || Notification.permission !== "granted") return;
  if (Date.now() - asked < WEEK_MS && (await (await registration())?.pushManager.getSubscription())) return;
  await turnOn(api);
}
