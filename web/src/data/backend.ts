import { createIdbRepository } from "./idb";
import { createApiCaller, createHttpRepository, type HttpOptions } from "./http";
import { createImportApi, type ImportApi } from "./importApi";
import type { Repository } from "./repo";

/**
 * Which Repository the app uses. Set once at startup, before the workspace
 * loads: "idb" (offline prototype, IndexedDB) or "api" (Relay API + Aurora).
 */
export type Backend = { kind: "idb" } | ({ kind: "api"; canReset: boolean } & Omit<HttpOptions, "onWaking">);

let backend: Backend = { kind: "idb" };
let wakingListener: (waking: boolean) => void = () => {};

export function useBackend(b: Backend) {
  backend = b;
}

/** Be told while the database resumes from auto-pause (API backend only). */
export function onWaking(fn: (waking: boolean) => void) {
  wakingListener = fn;
}

/** Show "Reset demo data"? Always offline; on the API only where the stage allows it. */
export const canReset = () => backend.kind === "idb" || backend.canReset;

export function createRepository(): Repository {
  return backend.kind === "api"
    ? createHttpRepository({ ...backend, onWaking: (w) => wakingListener(w) })
    : createIdbRepository();
}

/** Jira import client, or null offline (import runs on the server). */
export function importApi(): ImportApi | null {
  return backend.kind === "api" ? createImportApi(createApiCaller({ ...backend, onWaking: (w) => wakingListener(w) })) : null;
}
