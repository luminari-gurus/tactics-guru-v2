export {};

process.umask(0o077);
const [, , role, filename] = process.argv;
try {
  switch (role) {
    case 'api':
    case 'migrate':
    case 'backup':
      await (await import('./runtime')).runLeaderboard(role, filename);
      break;
    case 'replay-worker':
      await (await import('./replayWorker')).runReplayWorker();
      break;
    default:
      throw new Error('Choose api, migrate, backup or replay-worker');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
