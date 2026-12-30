/**
 * Saves some time after the last change. `flush` saves a pending change right away and waits for
 * a save that is already running; it never rejects.
 */
export function createSessionSaver(save: () => Promise<void>, delayMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> = Promise.resolve();

  const run = () => {
    timer = null;
    // One after the other: an older state must not overwrite a newer one
    running = running.then(save).catch(() => {});
  };

  return {
    schedule() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(run, delayMs);
    },
    flush(): Promise<void> {
      if (timer !== null) {
        clearTimeout(timer);
        run();
      }
      return running;
    },
  };
}
