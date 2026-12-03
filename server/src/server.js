'use strict';
/**
 * Process entry point. Implements the boundary conditions of Section 3.5.7:
 *  Startup: load configuration (fatal if missing) -> DB health check (fatal if
 *  unavailable) -> forward-only migrations -> register Scheduler jobs (no
 *  back-fill) -> start listening.
 *  Shutdown (SIGTERM/SIGINT): stop accepting connections, drain in-flight
 *  requests up to 25 s, let running jobs finish, close the DB pool, exit 0;
 *  exit 1 if the 30 s hard deadline is reached.
 */
const logger = require('./core/logger');

let config;
try {
  config = require('./config/env')();
} catch (e) {
  logger.error('startup failed', { error: e.message });
  process.exit(1);
}

const db = require('./core/db');
const { migrate } = require('./db/migrate');
const { createApp } = require('./app');
const scheduler = require('./modules/scheduler/scheduler.service');

let server;
let shuttingDown = false;

async function start() {
  try {
    await db.healthCheck();
  } catch (e) {
    logger.error('database health check failed', { code: e.code, error: e.message });
    process.exit(1);
  }
  if (config.db.migrateUser) {
    const applied = await migrate({ quiet: true });
    logger.info('migrations checked', { applied });
  }
  scheduler.start();
  const app = createApp();
  server = app.listen(config.port, () => {
    logger.info('server listening', { port: config.port, env: config.env, chapaMode: config.chapa.mode, url: config.publicBaseUrl });
  });
  server.keepAliveTimeout = 5000;
}

async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('draining', { signal });
  const hard = setTimeout(() => { logger.error('shutdown deadline reached'); process.exit(1); }, 30000);
  hard.unref();
  try {
    await new Promise((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
      setTimeout(resolve, 25000).unref();
    });
    await scheduler.drain(25000);
    await db.close();
    logger.info('shutdown complete');
    process.exit(code);
  } catch (e) {
    logger.error('shutdown error', { error: e.message });
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => { logger.error('uncaughtException', { error: e }); shutdown('uncaughtException', 1); });
process.on('unhandledRejection', (e) => { logger.error('unhandledRejection', { error: e }); shutdown('unhandledRejection', 1); });

start().catch((e) => { logger.error('startup failed', { error: e.message }); process.exit(1); });
