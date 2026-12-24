import { createIdbRepository } from "./idb";
import { createApiCaller, createHttpRepository, type ApiCall, type HttpOptions } from "./http";
import { createImportApi, createTrackerApi, type ImportApi, type TrackerApi } from "./importApi";
import type { Repository } from "./repo";

/**
 * Which Repository the app uses. Set once at startup, before the workspace
 * loads: "idb" (offline prototype, IndexedDB) or "api" (Stephen API + Aurora).
 */
export type Backend = { kind: "idb" } | ({ kind: "api" } & Omit<HttpOptions, "onWaking">);

let backend: Backend = { kind: "idb" };
let wakingListener: (waking: boolean) => void = () => {};
/** Calls waiting on a resume. Several can wait at once; the app is waking until the last one gets through. */
let waiting = 0;
const onCallWaking = (w: boolean) => {
  const was = waiting > 0;
  waiting = Math.max(0, waiting + (w ? 1 : -1));
  if (was !== waiting > 0) wakingListener(waiting > 0);
};

export function useBackend(b: Backend) {
  backend = b;
}

/** Be told while the database resumes from auto-pause (API backend only). */
export function onWaking(fn: (waking: boolean) => void) {
  wakingListener = fn;
}

/** Show "Reset demo data"? Only offline: on the API it would wipe real data. */
export const canReset = () => backend.kind === "idb";

export function createRepository(): Repository {
  return backend.kind === "api"
    ? createHttpRepository({ ...backend, onWaking: onCallWaking })
    : createIdbRepository();
}

/** The same data without the "waking" notice, for fetches nobody asked for. */
export function quietRepository(): Repository {
  return backend.kind === "api" ? createHttpRepository(backend) : createIdbRepository();
}

/** Calls for live updates, or null offline. */
export const liveCaller = (): ApiCall | null => (backend.kind === "api" ? createApiCaller(backend) : null);

/** Plain calls to the API, for pages outside the workspace. */
export function apiCaller(onWaking?: (waking: boolean) => void): ApiCall {
  if (backend.kind !== "api") throw new Error("This needs the online version of Stephen.");
  return createApiCaller({ ...backend, onWaking });
}

/** Jira import client, or null offline (import runs on the server). */
export function importApi(): ImportApi | null {
  return backend.kind === "api" ? createImportApi(createApiCaller({ ...backend, onWaking: onCallWaking })) : null;
}

/** GitHub and Linear import client, or null offline. */
export function trackerApi(): TrackerApi | null {
  return backend.kind === "api" ? createTrackerApi(createApiCaller({ ...backend, onWaking: onCallWaking })) : null;
}
