/** Share the cold import; bound the encounter wait, not background warmup. */
export function createDungeonEngineLoad<T>(importer: () => Promise<T>, timeoutMs = 20_000) {
  let pending: Promise<T> | undefined;
  const load = () => {
    if (pending) return pending;
    const attempt = Promise.resolve().then(importer);
    pending = attempt;
    void attempt.catch(() => { if (pending === attempt) pending = undefined; });
    return attempt;
  };
  return {
    load,
    warm() { void load(); },
    start() {
      let timer: ReturnType<typeof setTimeout>;
      const attempts = load().catch(() => load());
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Dungeon engine load timed out')), timeoutMs);
      });
      // A timed-out import cannot be cancelled. Keep sharing it until it settles;
      // reload is the recovery path for a persistently stalled browser import.
      // Each encounter generation gets a fresh deadline, even when the import
      // was started by a previous encounter that has since been replaced.
      return Promise.race([attempts, deadline]).finally(() => clearTimeout(timer));
    },
  };
}
