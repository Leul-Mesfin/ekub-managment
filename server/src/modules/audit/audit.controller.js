'use strict';
const service = require('./audit.service');
const { toCsv } = require('../reports/export');

async function list(req, res) {
  const q = req.valid;
  const filters = { userId: q.userId, actorType: q.actorType, action: q.action, entity: q.entity, targetId: q.targetId, outcome: q.outcome, from: q.from, to: q.to };
  if (q.format === 'csv') {
    const { rows } = await service.search(filters, 1, 500);
    res.set('Content-Type', 'text/csv');
    res.set('Content-Disposition', 'attachment; filename="audit-log.csv"');
    return res.send(toCsv(rows.map((r) => ({
      log_id: r.log_id, occurred_at_utc: new Date(r.occurred_at).toISOString(), actor: r.username || r.actor_type,
      action: r.action, entity: r.target_entity, target_id: r.target_id, outcome: r.outcome,
      details: typeof r.details_json === 'string' ? r.details_json : JSON.stringify(r.details_json),
    }))));
  }
  res.json(await service.search(filters, q.page, q.pageSize));
}

async function facets(_req, res) {
  res.json(await service.facets());
}

module.exports = { list, facets };
