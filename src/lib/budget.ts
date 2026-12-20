import { AsyncLocalStorage } from "node:async_hooks";
import { HubError } from "./errors";

export const CALL_BUDGET_MS = 25_000;

const sweeps = new AsyncLocalStorage<{ task: Promise<unknown> | null }>();

export function runWithRequest<T>(fn: () => Promise<T>): Promise<T> {
  return sweeps.run({ task: null }, fn);
}

export function sharedSweep<T>(run: () => Promise<T>): Promise<T> {
  const state = sweeps.getStore();
  if (!state) return run();
  if (!state.task) state.task = run();
  return state.task as Promise<T>;
}

export function withDeadline<T>(work: Promise<T>, ms = CALL_BUDGET_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new HubError("timeout", "The hub did not finish within 30 seconds."));
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
