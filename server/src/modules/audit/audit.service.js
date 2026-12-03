'use strict';
/**
 * Audit module: append-only audit log capturing actor, action, target entity,
 * target ID and server-side timestamp for every state-changing operation
 * (FR-9.3, NFR-AUDIT-01). Callers pass the transaction connection so the
 * audit row commits atomically with the change it describes.
 */
const repo = require('./audit.repository');

function actorFromReq(req) {
  if (!req) return { actorType: 'SYSTEM' };
  return { actorUserId: req.user ? req.user.id : null, actorType: req.user ? 'USER' : 'SYSTEM', ip: req.ip };
}

const SCHEDULER = Object.freeze({ actorType: 'SCHEDULER' });
const CHAPA = Object.freeze({ actorType: 'CHAPA' });
const SYSTEM = Object.freeze({ actorType: 'SYSTEM' });

/**
 * record(actor, action, entity, targetId, details?, outcome?, conn?)
 */
async function record(actor, action, entity, targetId, details, outcome, conn) {
  await repo.insert({ ...(actor || SYSTEM), action, entity, targetId, details, outcome }, conn);
}

async function search(filters, page = 1, pageSize = 50) {
  const size = Math.min(Math.max(pageSize, 1), 500);
  const { rows, total } = await repo.list(filters, size, (Math.max(page, 1) - 1) * size);
  return { rows, total, page, pageSize: size };
}

async function facets() {
  return { actions: await repo.distinctActions(), entities: await repo.distinctEntities() };
}

module.exports = { record, search, facets, actorFromReq, SCHEDULER, CHAPA, SYSTEM };
