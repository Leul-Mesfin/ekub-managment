'use strict';
/**
 * Runs the end-to-end suite (parts 1-3) against a running server and prints a summary.
 * DESTRUCTIVE - see README.md. Requires E2E_ALLOW_DESTRUCTIVE=1 and a freshly set-up database.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { q1, http } = require('./lib');

(async () => {
  if (process.env.E2E_ALLOW_DESTRUCTIVE !== '1') {
    console.error('Refusing to run: this suite rewrites data and moves due dates. Use a scratch database and set E2E_ALLOW_DESTRUCTIVE=1.');
    process.exit(2);
  }
  const members = await q1('SELECT COUNT(*) n FROM members');
  if (Number(members.n) > 0) {
    console.error(`Refusing to run: database ${process.env.DB_NAME} already has ${members.n} members. Run "npm run setup" on an empty scratch database first.`);
    process.exit(2);
  }
  const health = await http('GET', '/health').catch(() => ({ status: 0 }));
  if (health.status !== 200) { console.error('The server is not reachable. Start it with "npm start" first.'); process.exit(2); }

  for (const f of ['ekub-e2e-state.json', 'ekub-e2e-results1.json', 'ekub-e2e-results2.json', 'ekub-e2e-results3.json']) {
    fs.rmSync(path.join(os.tmpdir(), f), { force: true });
  }
  for (const part of ['part1.js', 'part2.js', 'part3.js']) {
    console.log(`\n=== ${part} ===`);
    const r = spawnSync(process.execPath, [path.join(__dirname, part)], { stdio: 'inherit', env: process.env });
    if (r.status !== 0) { console.error(`${part} aborted (exit ${r.status}).`); break; }
  }
  const all = [1, 2, 3].flatMap((i) => {
    const f = path.join(os.tmpdir(), `ekub-e2e-results${i}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
  });
  const count = (k) => all.filter((x) => x.result === k).length;
  console.log(`\nSummary: ${count('PASS')} passed, ${count('FAIL')} failed, ${count('INFO')} informational`);
  for (const x of all.filter((y) => y.result === 'FAIL')) console.log(`  FAIL [${x.id}] ${x.title}: ${x.note}`);
  process.exit(count('FAIL') ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
