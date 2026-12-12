import app from './app.js';
import config from './configs/config.js';
import pool from './database/pool.js';
import redisClient from './database/redis.js';
import { scheduledLinkPreviewEviction, scheduledTokenCleanup } from './utilities/scheduledTasks.js';
import { shutdownController } from './utilities/shutdown.js';

const port: number = config.port;

// Start the scheduled token cleanup and link preview LRU eviction
scheduledTokenCleanup();
scheduledLinkPreviewEviction();

const server = app.listen(port, () => {
  console.log(`Server is running on ${config.base_url}${port}`);
});

// ───── GRACEFUL SHUTDOWN ──────────────────────────────

let isShuttingDown = false;

const gracefulShutdown = () => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.info(
    JSON.stringify({
      level: 'info',
      message: 'Shutdown initiated',
    }),
  );

  shutdownController.abort();

  server.close(() => {
    console.info(
      JSON.stringify({
        level: 'info',
        message: 'Shutdown completed — all connections closed',
      }),
    );

    Promise.all([pool.end(), redisClient.quit()])
      .then(() => {
        console.info('PostgreSQL pool and Redis connection closed');
        process.exit(0);
      })
      .catch((error) => {
        console.error('Error closing connections:', error);
        process.exit(1);
      });
  });

  setTimeout(() => {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Forced shutdown — grace period expired',
      }),
    );
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
