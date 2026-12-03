/** Cache the dungeon engine import so ranked admission can overlap first-encounter load. */
export function createDungeonEngineLoad<T>(importer: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  const load = () => (pending ??= importer());
  const forgetFailure = () => { pending = undefined; };
  return {
    load,
    warm() { void load().catch(forgetFailure); },
    start() {
      return load().catch(() => {
        forgetFailure();
        const retry = load();
        return retry.catch(error => {
          if (pending === retry) forgetFailure();
          throw error;
        });
      });
    },
  };
}
