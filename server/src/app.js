'use strict';
/**
 * API Server (Table 3.6): Express application exposing the versioned REST API
 * under /api/v1 (Section 2.7.5) and serving the four browser portals.
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const config = require('./config/env');
const { requestId, notFound, errorHandler } = require('./middleware/error');

const { authRouter, usersRouter } = require('./modules/auth/auth.routes');
const membersRouter = require('./modules/members/members.routes');
const contractsRouter = require('./modules/contracts/contracts.routes');
const groupsRouter = require('./modules/groups/groups.routes');
const roundsRouter = require('./modules/rounds/rounds.routes');
const contributionsRouter = require('./modules/contributions/contributions.routes');
const { webhookRouter, chapaRouter, simRouter } = require('./modules/chapa/chapa.routes');
const lotteryRouter = require('./modules/lottery/lottery.routes');
const payoutsRouter = require('./modules/payouts/payouts.routes');
const blacklistRouter = require('./modules/blacklist/blacklist.routes');
const reportsRouter = require('./modules/reports/reports.routes');
const auditRouter = require('./modules/audit/audit.routes');
const schedulerRouter = require('./modules/scheduler/scheduler.routes');
const registrationRouter = require('./modules/registration/registration.routes');
const votesRouter = require('./modules/votes/votes.routes');
const chapaService = require('./modules/chapa/chapa.service');

function createApp() {
  const app = express();
  const cfg = config();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // Nginx reverse proxy in production

  // OWASP A05 / NFR-SEC-05: CSP restricting scripts to self, HSTS, frame denial, etc.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:'],
        'connect-src': ["'self'"],
        'form-action': ["'self'", 'https://checkout.chapa.co'],
        'frame-ancestors': ["'none'"],
        'upgrade-insecure-requests': cfg.env === 'production' ? [] : null,
      },
    },
    hsts: cfg.env === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
  }));
  app.use(requestId);
  // Registration requests carry two photos and a signature (downsized in the browser).
  app.use(['/api/v1/registrations/public', '/api/v1/members'], express.json({ limit: '8mb' }));
  app.use(express.json({
    limit: '1mb',
    verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/v1/webhooks/')) req.rawBody = Buffer.from(buf); },
  }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  const api = express.Router();
  api.get('/health', (_req, res) => res.json({ status: 'ok' }));
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/members', membersRouter);
  api.use('/contracts', contractsRouter);
  api.use('/groups', groupsRouter);
  api.use('/rounds', roundsRouter);
  api.use('/contributions', contributionsRouter);
  api.use('/webhooks', webhookRouter);
  api.use('/chapa', chapaRouter);
  if (chapaService.isSim()) api.use('/chapa-sim', simRouter);
  api.use('/lottery', lotteryRouter);
  api.use('/payouts', payoutsRouter);
  api.use('/blacklist', blacklistRouter);
  api.use('/reports', reportsRouter);
  api.use('/audit', auditRouter);
  api.use('/system', schedulerRouter);
  api.use('/registrations', registrationRouter);
  api.use('/votes', votesRouter);
  app.use('/api/v1', api);

  app.get('/', (_req, res) => res.redirect('/login.html'));
  if (!chapaService.isSim()) app.use('/chapa-sandbox', (_req, res) => res.status(404).send('Not found'));
  app.use(express.static(path.join(cfg.paths.root, 'public'), { extensions: ['html'], index: false, maxAge: cfg.env === 'production' ? '1h' : 0 }));
  app.use('/locales', express.static(cfg.paths.locales, { maxAge: 0 }));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
