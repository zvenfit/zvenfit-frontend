'use strict';

// Compares the cloud ID of the deployed production schedule function (yc serverless function get
// --format=json on stdin) with the resource_id pinned in the Monium schedule selectors. A function
// recreated under the same name gets a new ID: the aggregates keep reading the old one and noData: OK
// keeps their alerts green, so the deploy prints a GitHub Actions warning. A broken config fails.
const fs = require('node:fs');
const path = require('node:path');

const METRIC_IDS = [
  'zvenfit_fitbase_errors_5m',
  'zvenfit_schedule_runtime_errors_1m',
  'zvenfit_schedule_client_cancellations_5m',
];

const configPath = process.argv[2] || path.join(__dirname, 'monitoring.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const pinned = METRIC_IDS.map(metricId => {
  const metric = (config.logMetrics || []).find(item => item.id === metricId);
  // Every resource_id condition, any operator: resource_id="A" with resource_id!="A" matches no record.
  const conditions = [
    ...String(metric?.selector || '').matchAll(/(?<![\w.])resource_id\s*(!==|==|!=\*|!=|=~|!~|=\*|=)\s*(["'])(.*?)\2/g),
  ];
  if (conditions.length !== 1 || !['=', '=='].includes(conditions[0][1]) || /[*?|]/.test(conditions[0][3])) {
    throw new Error(
      `verify-schedule-function-id: ${metricId} must have exactly one condition resource_id="<function ID>"`,
    );
  }
  return conditions[0][3];
});
if (new Set(pinned).size !== 1) {
  throw new Error(`verify-schedule-function-id: schedule selectors pin different resource_id: ${pinned.join(', ')}`);
}

const fn = JSON.parse(fs.readFileSync(0, 'utf8'));
if (typeof fn?.id !== 'string' || fn.id === '') {
  throw new Error('verify-schedule-function-id: function JSON has no id');
}

if (fn.id !== pinned[0]) {
  process.stdout.write(
    `::warning::deploy-fitbase-schedule: ${fn.name || 'the function'} has cloud ID ${fn.id}, the Monium schedule selectors read ${pinned[0]}; update resource_id (docs/monitoring.md, «3. Fitbase errors»)\n`,
  );
}
