export {};

process.umask(0o077);
const [, , role, filename, id] = process.argv;
try {
  switch (role) {
    case 'api':
    case 'migrate':
    case 'backup':
      await (await import('./runtime')).runLeaderboard(role, filename);
      break;
    case 'moderate':
      (await import('./runtime')).moderateLeaderboard(filename, id);
      break;
    case 'replay-worker':
      await (await import('./replayWorker')).runReplayWorker();
      break;
    case 'replay-queue-worker':
      await (await import('./replayWorker')).runReplayQueueWorker();
      break;
    default:
      throw new Error('Choose api, migrate, backup, moderate, replay-worker or replay-queue-worker');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
