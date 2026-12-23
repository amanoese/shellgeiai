/** Stop waiting even when an asynchronous operation does not honor its signal. */
export function awaitWithSignal(operation, signal) {
  signal?.throwIfAborted();
  if (!signal) return Promise.resolve().then(operation);
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    let result;
    try { result = operation(); } catch (error) { result = Promise.reject(error); }
    Promise.resolve(result).then(value => {
      if (signal.aborted) aborted();
      else resolve(value);
    }, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}
