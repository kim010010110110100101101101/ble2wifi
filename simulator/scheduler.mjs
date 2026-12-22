// Timer abstraction shared by the generic device runtime and tests.
// A scheduler can be created with a manual clock: { setTimeout, clearTimeout }.
export function createManualClock(start = 0) {
  let time = start;
  let sequence = 0;
  let queue = [];
  return {
    now: () => time,
    setTimeout(handler, delay = 0) {
      const id = ++sequence;
      queue.push({ id, at: time + Math.max(0, Number(delay) || 0), order: id, handler });
      return id;
    },
    clearTimeout(id) { queue = queue.filter((entry) => entry.id !== id); },
    advance(ms = 0) {
      const target = time + Math.max(0, Number(ms) || 0);
      for (;;) {
        const ready = queue.filter((entry) => entry.at <= target)
          .sort((a, b) => a.at - b.at || a.order - b.order)[0];
        if (!ready) break;
        queue = queue.filter((entry) => entry.id !== ready.id);
        time = ready.at;
        ready.handler();
      }
      time = target;
    },
    pending: () => queue.length,
  };
}

export function createScheduler({ clock, setTimeout: setTimer, clearTimeout: clearTimer, now: nowFn } = {}) {
  if (clock) {
    setTimer ??= clock.setTimeout?.bind(clock);
    clearTimer ??= clock.clearTimeout?.bind(clock);
    nowFn ??= clock.now?.bind(clock);
  }
  setTimer ??= globalThis.setTimeout;
  clearTimer ??= globalThis.clearTimeout;
  nowFn ??= Date.now;
  const timers = new Map();
  let sequence = 0;
  let closed = false;
  function after(delayMs, handler) {
    if (closed || typeof handler !== 'function') return null;
    const id = ++sequence;
    const handle = setTimer(() => {
      if (!timers.delete(id) || closed) return;
      try { handler(); } catch (error) { /* callers own behavior-level error handling */ }
    }, Math.max(0, Number(delayMs) || 0));
    timers.set(id, handle);
    return id;
  }
  function cancel(id) {
    if (id === null || id === undefined) return false;
    const handle = timers.get(id);
    if (handle === undefined) return false;
    timers.delete(id);
    clearTimer(handle);
    return true;
  }
  function close() {
    closed = true;
    for (const handle of timers.values()) clearTimer(handle);
    timers.clear();
  }
  return { after, cancel, close, now: () => nowFn(), pending: () => timers.size, isClosed: () => closed };
}
