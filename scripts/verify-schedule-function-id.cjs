'use strict';

// Compares the cloud ID of the deployed production schedule function (yc serverless function get
// --format=json on stdin) with the resource_id pinned in the Monium schedule selectors. A function
// recreated under the same name gets a new ID: the aggregates keep reading the old one and noData: OK
// keeps their alerts green, so the deploy prints a GitHub Actions warning. A broken config fails.
const fs = require('node:fs');
const path = require('node:path');
const { parseSelector, exactLabelValue } = require('./lib/monium-selector.cjs');

const METRIC_IDS = [
  'zvenfit_fitbase_errors_5m',
  'zvenfit_schedule_runtime_errors_1m',
  'zvenfit_schedule_error_fields_1m',
  'zvenfit_schedule_client_cancellations_5m',
];

const configPath = process.argv[2] || path.join(__dirname, 'monitoring.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const CLOUD_ID = /^[a-z][a-z0-9]{19}$/;

const pinned = METRIC_IDS.map(metricId => {
  const metric = (config.logMetrics || []).find(item => item.id === metricId);
  // Every resource_id condition with any Monium operator: conditions are ANDed, so resource_id="A" next to
  // resource_id!="A" or resource_id>0 (a cloud ID is not a number) matches no record.
  let conditions;
  try {
    conditions = parseSelector(metric?.selector ?? '');
  } catch (error) {
    throw new Error(`verify-schedule-function-id: ${metricId}: ${error.message}`);
  }
  const { value, error } = exactLabelValue(conditions, 'resource_id');
  if (error) {
    throw new Error(
      `verify-schedule-function-id: ${metricId} must have exactly one condition resource_id="<function ID>" (${error})`,
    );
  }
  // A Yandex Cloud ID: 20 lowercase letters and digits, starting with a letter. resource_id="", =="*" or =="-"
  // pass the operator check but match no record of the function (owner's review of 47b47f3).
  if (!CLOUD_ID.test(value)) {
    throw new Error(`verify-schedule-function-id: ${metricId} pins resource_id="${value}", not a function ID`);
  }
  return value;
});
if (new Set(pinned).size !== 1) {
  throw new Error(`verify-schedule-function-id: schedule selectors pin different resource_id: ${pinned.join(', ')}`);
}

const fn = JSON.parse(fs.readFileSync(0, 'utf8'));
if (typeof fn?.id !== 'string' || !CLOUD_ID.test(fn.id)) {
  throw new Error('verify-schedule-function-id: function JSON has no cloud id');
}

if (fn.id !== pinned[0]) {
  process.stdout.write(
    `::warning::deploy-fitbase-schedule: ${fn.name || 'the function'} has cloud ID ${fn.id}, the Monium schedule selectors read ${pinned[0]}; update resource_id (docs/monitoring.md, «3. Fitbase errors»)\n`,
  );
}
