/**
 * Server entry point.
 *
 * Bootstraps the application by initializing external services (database, Redis),
 * building the Fastify app, and starting the HTTP listener. Registers process-level
 * signal handlers for graceful shutdown.
 *
 * @module server
 */
import { buildApp } from './app.js';
import { initializeDatabase, closeDatabasePool } from './config/database.js';
import { connectRedis, closeRedis } from './config/redis.js';
import { config } from './config/index.js';

/**
 * Main bootstrap function.
 *
 * Execution order:
 * 1. Initialize database (create tables, extensions)
 * 2. Connect to Redis (non-blocking, app works without it)
 * 3. Build and configure the Fastify application
 * 4. Start listening on the configured host and port
 */
async function main(): Promise<void> {
  // Initialize external services
  await initializeDatabase();
  await connectRedis();

  // Build and start the Fastify app
  const app = await buildApp();

  await app.listen({
    port: config.server.port,
    host: config.server.host,
  });

  app.log.info(
    `🚀 Server listening on http://${config.server.host}:${config.server.port}`,
  );
  app.log.info(`📦 Environment: ${config.server.nodeEnv}`);

  // ─── Graceful Shutdown ──────────────────────────────────────────────────────

  /**
   * Handles graceful shutdown by closing all connections in reverse order.
   * Invoked on SIGTERM (container orchestration) and SIGINT (Ctrl+C).
   */
  const gracefulShutdown = async (signal: string): Promise<void> => {
    app.log.info(`⏳ Received ${signal}, starting graceful shutdown...`);

    try {
      // 1. Stop accepting new connections
      await app.close();
      app.log.info('✅ Fastify server closed');

      // 2. Close database pool
      await closeDatabasePool();
      app.log.info('✅ Database pool closed');

      // 3. Close Redis connection
      await closeRedis();
      app.log.info('✅ Redis connection closed');

      app.log.info('👋 Graceful shutdown complete');
      process.exit(0);
    } catch (error) {
      app.log.error(error, '❌ Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

// ─── Process-Level Error Handling ────────────────────────────────────────────────

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
  process.exit(1);
});

// ─── Start ──────────────────────────────────────────────────────────────────────

main().catch((error) => {
  console.error('❌ Failed to start server:', error);
  process.exit(1);
});
