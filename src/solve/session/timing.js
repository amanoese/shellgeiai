export function getFinalizationTimeMs({ deadlineAtMs, timeBudgetMs }) {
  if (deadlineAtMs == null || timeBudgetMs == null) return undefined;
  return deadlineAtMs - Math.floor(timeBudgetMs * 3 / 10);
}

/** Node timers can fire before the wall clock reaches the target millisecond. */
export function scheduleAtMs(atMs, callback, { unref = false } = {}) {
  if (atMs == null) return;
  let timer;
  function checkTime() {
    const remainingMs = atMs - Date.now();
    if (remainingMs <= 0) return callback();
    timer = setTimeout(checkTime, Math.min(remainingMs, 2147483647));
    if (unref) timer.unref?.();
  }
  checkTime();
  return () => clearTimeout(timer);
}
