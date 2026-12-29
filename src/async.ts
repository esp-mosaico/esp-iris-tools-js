import { IrisError, throwIfAborted } from "./errors";
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    throwIfAborted(signal);
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => {
      release = resolve;
    });
    try {
      await withSignal(previous, signal);
    } catch (error) {
      // A cancelled waiter must not let its successors overtake the current owner.
      void previous.then(release, release);
      throw error;
    }
    try {
      throwIfAborted(signal);
      return await fn();
    } finally {
      release();
    }
  }
}
export function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
export function abortable<T>(promise: Promise<T>, timeout: number, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 0x7fffffff)
    throw new IrisError("INVALID_ARGUMENT", "timeoutMs must be a positive finite duration");
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new IrisError("TIMEOUT", "Operation timed out"))), timeout);
    const onAbort = () => finish(() => reject(signal?.reason ?? new DOMException("Aborted", "AbortError")));
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    );
  });
}
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
export class Emitter<Events extends object> {
  private listeners = new Map<keyof Events, Set<(value: never) => void>>();
  on<K extends keyof Events>(name: K, fn: (value: Events[K]) => void): () => void {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    set.add(fn as (value: never) => void);
    return () => {
      set.delete(fn as (value: never) => void);
    };
  }
  emit<K extends keyof Events>(name: K, value: Events[K]): void {
    for (const fn of this.listeners.get(name) ?? []) {
      // Application callbacks cannot break the wire reader or strand pending requests.
      try {
        fn(value as never);
      } catch (error) {
        console.error("ESP-Iris event listener failed", error);
      }
    }
  }
}
