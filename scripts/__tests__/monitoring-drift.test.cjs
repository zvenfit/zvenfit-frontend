'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const config = require('../monitoring.config.json');
const { diffMonitoringState, normalizeMonitoringState } = require('../check-monitoring-drift.cjs');

function liveSnapshot() {
  const snapshot = JSON.parse(JSON.stringify(config));
  for (const alert of snapshot.alerts) {
    alert.notificationChannelIds ??= [...snapshot.notificationPolicy.channelIds];
    alert.notificationStatuses ??= [...snapshot.notificationPolicy.statuses];
    if (!Object.prototype.hasOwnProperty.call(alert, 'repeatMinutes')) {
      alert.repeatMinutes = snapshot.notificationPolicy.repeatMinutes;
    }
  }

  return snapshot;
}

const ROOT = path.resolve(__dirname, '../..');

test('normalizes the desired monitoring resources into a stable read-only contract', () => {
  const normalized = normalizeMonitoringState(config);

  assert.equal(normalized.logMetrics.length, 17);
  assert.equal(normalized.alerts.length, 18);
  assert.equal(normalized.notificationChannels.length, 2);
  assert.equal(normalized.dashboard.runtimeErrors.title, 'Cloud Functions: ошибки');
  assert.deepEqual(diffMonitoringState(config, liveSnapshot()), []);
});

test('reports a live alert whose notification channels are omitted', () => {
  const snapshot = liveSnapshot();
  const alert = snapshot.alerts.find(item => item.id === 'zvenfit_schedule_runtime_errors');
  delete alert.notificationChannelIds;

  assert.match(
    diffMonitoringState(config, snapshot).join('\n'),
    /alerts\.zvenfit_schedule_runtime_errors\.notificationChannelIds/,
  );
});

test('a console-shaped runtime alert differs only by the unverified notification grouping', () => {
  // The console stores the runtime alert query with spaces and another label order; Git keeps that text verbatim,
  // and the console response has no field for groupNotifications (docs/monitoring-operations.md, 16.12.2026).
  const operationsDocs = fs.readFileSync(path.join(ROOT, 'docs/monitoring-operations.md'), 'utf8');
  const consoleQuery = /Его запрос в консоли [\d.]+:\n\n```text\n(\{[^\n]*\})\n```/.exec(operationsDocs)?.[1];
  assert.ok(consoleQuery, 'docs/monitoring-operations.md does not record the console query');
  const snapshot = liveSnapshot();
  const alert = snapshot.alerts.find(item => item.id === 'zvenfit_function_runtime_errors');
  alert.metricSelector = consoleQuery;
  delete alert.groupNotifications;

  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'alerts.zvenfit_function_runtime_errors.groupNotifications: expected true, received null',
  ]);
});

test('the runtime alert compares relaxed policy application; other alerts default to strict', () => {
  // #124, 18.12.2026: the shared functions_errors multialert switches to relaxed policy application, because under the
  // strict one a series without points (e.g. a previous function version) turns the whole evaluation OK.
  const snapshot = liveSnapshot();
  const alert = snapshot.alerts.find(item => item.id === 'zvenfit_function_runtime_errors');
  delete alert.relaxedPolicy;

  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'alerts.zvenfit_function_runtime_errors.relaxedPolicy: expected true, received false',
  ]);

  alert.relaxedPolicy = true;
  const other = snapshot.alerts.find(item => item.id === 'zvenfit_function_throttles');
  other.relaxedPolicy = false;
  assert.deepEqual(diffMonitoringState(config, snapshot), []);

  other.relaxedPolicy = true;
  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'alerts.zvenfit_function_throttles.relaxedPolicy: expected false, received true',
  ]);

  // A snapshot may keep the console's own field name.
  delete alert.relaxedPolicy;
  delete other.relaxedPolicy;
  alert.relaxedPolicyMode = true;
  other.relaxedPolicyMode = false;
  assert.deepEqual(diffMonitoringState(config, snapshot), []);

  alert.relaxedPolicyMode = false;
  other.relaxedPolicyMode = true;
  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'alerts.zvenfit_function_runtime_errors.relaxedPolicy: expected true, received false',
    'alerts.zvenfit_function_throttles.relaxedPolicy: expected false, received true',
  ]);
});

test('a snapshot with conflicting relaxedPolicy and relaxedPolicyMode is rejected', () => {
  // #161 review: an old relaxedPolicy=true left in the snapshot must not hide a fresh relaxedPolicyMode=false.
  const snapshot = liveSnapshot();
  const alert = snapshot.alerts.find(item => item.id === 'zvenfit_function_runtime_errors');
  alert.relaxedPolicy = true;
  alert.relaxedPolicyMode = false;
  assert.throws(
    () => diffMonitoringState(config, snapshot),
    /alerts\.zvenfit_function_runtime_errors has relaxedPolicy=true and relaxedPolicyMode=false/,
  );

  // The reverse conflict is rejected too; it is not read as the expected value.
  alert.relaxedPolicy = false;
  alert.relaxedPolicyMode = true;
  assert.throws(() => diffMonitoringState(config, snapshot), /relaxedPolicyMode=true/);

  // Both fields with the same value are not a conflict.
  alert.relaxedPolicy = true;
  alert.relaxedPolicyMode = true;
  assert.deepEqual(diffMonitoringState(config, snapshot), []);
  alert.relaxedPolicy = false;
  alert.relaxedPolicyMode = false;
  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'alerts.zvenfit_function_runtime_errors.relaxedPolicy: expected true, received false',
  ]);
});

test('the schedule runtime alert compares both aggregate IDs of its two series', () => {
  // #124, B2: the alert reads zvenfit_schedule_runtime_errors_1m and zvenfit_schedule_error_fields_1m without a sum.
  const snapshot = liveSnapshot();
  const alert = snapshot.alerts.find(item => item.id === 'zvenfit_schedule_runtime_errors');
  assert.deepEqual(diffMonitoringState(config, snapshot), []);

  // The order of the IDs does not matter.
  alert.metricIds = [...alert.metricIds].reverse();
  assert.deepEqual(diffMonitoringState(config, snapshot), []);

  // A snapshot taken before the console change: one aggregate.
  delete alert.metricIds;
  alert.metricId = 'zvenfit_schedule_runtime_errors_1m';
  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'alerts.zvenfit_schedule_runtime_errors.metricId: expected null, received "zvenfit_schedule_runtime_errors_1m"',
    'alerts.zvenfit_schedule_runtime_errors.metricIds: expected ["zvenfit_schedule_error_fields_1m","zvenfit_schedule_runtime_errors_1m"], received null',
  ]);
});

test('preserves per-alert notification delivery overrides', () => {
  const snapshot = liveSnapshot();
  const alert = snapshot.alerts.find(item => item.id === 'zvenfit_monium_metrics_failures');

  assert.deepEqual(alert.notificationChannelIds, ['zvenfit_email_alerts']);
  assert.deepEqual(alert.notificationStatuses, ['ALARM', 'WARNING', 'OK']);
  assert.equal(alert.repeatMinutes, 0);
  assert.deepEqual(diffMonitoringState(config, snapshot), []);

  alert.repeatMinutes = 30;
  assert.match(
    diffMonitoringState(config, snapshot).join('\n'),
    /alerts\.zvenfit_monium_metrics_failures\.repeatMinutes/,
  );
});

test('reports taxonomy, channel and dashboard drift in addition to metric thresholds', () => {
  const snapshot = liveSnapshot();
  snapshot.logMetrics.find(item => item.id === 'zvenfit_lead_storage_errors_1m').displayName =
    'ZvenFit lead storage errors';
  snapshot.logMetrics.find(item => item.id === 'zvenfit_lead_storage_errors_1m').selector = '{message=*"legacy"}';
  snapshot.logMetrics.find(item => item.id === 'zvenfit_lead_storage_errors_1m').groupBy = ['resource_id'];
  snapshot.alerts.find(item => item.id === 'zvenfit_lead_storage_errors').displayName = 'ZvenFit lead storage errors';
  snapshot.alerts.find(item => item.id === 'zvenfit_lead_storage_errors').delay = '4m';
  snapshot.alerts.find(item => item.id === 'zvenfit_lead_storage_errors').labels.service = 'wrong-service';
  snapshot.alerts.find(item => item.id === 'zvenfit_function_throttles').decomposeBy = [];
  snapshot.alerts.find(item => item.id === 'zvenfit_function_throttles').notificationChannelIds = [
    'zvenfit_email_alerts',
  ];
  snapshot.notificationChannels.find(item => item.id === 'zvenfit_telegram_alerts').name = 'Legacy Telegram name';
  snapshot.notificationPolicy.repeatMinutes = 15;
  snapshot.dashboard.runtimeErrors.metricSelector = '{name="legacy_runtime_errors"}';
  snapshot.alerts = snapshot.alerts.filter(item => item.id !== 'zvenfit_permanent_telegram_failures');
  snapshot.alerts.push({ id: 'zvenfit_legacy_alert' });

  const differences = diffMonitoringState(config, snapshot);
  const output = differences.join('\n');

  assert.match(output, /logMetrics\.zvenfit_lead_storage_errors_1m\.displayName/);
  assert.match(output, /logMetrics\.zvenfit_lead_storage_errors_1m\.selector/);
  assert.match(output, /logMetrics\.zvenfit_lead_storage_errors_1m\.groupBy/);
  assert.match(output, /alerts\.zvenfit_lead_storage_errors\.displayName/);
  assert.match(output, /alerts\.zvenfit_lead_storage_errors\.delay/);
  assert.match(output, /alerts\.zvenfit_lead_storage_errors\.labels/);
  assert.match(output, /alerts\.zvenfit_function_throttles\.decomposeBy/);
  assert.match(output, /alerts\.zvenfit_function_throttles\.notificationChannelIds/);
  assert.match(output, /notificationChannels\.zvenfit_telegram_alerts\.name/);
  assert.match(output, /notificationPolicy/);
  assert.match(output, /dashboard/);
  assert.match(output, /alerts\.zvenfit_permanent_telegram_failures: missing/);
  assert.match(output, /alerts\.zvenfit_legacy_alert: unexpected/);
});

test('reports the schedule aggregates of a snapshot from before #123 until both cards are switched', () => {
  // Form of a snapshot taken before #123 (Git then): old source, resource_type, grouping by resource_id. The live
  // cards on 10.12 also read service="default", with message="Code: 499" in both.
  const before = {
    zvenfit_schedule_client_cancellations_5m:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", resource_type="serverless.function", resource_id="d4e80noc1hjn2g8u0beq", level="ERROR", message=*"Code: 499"}',
    zvenfit_schedule_runtime_errors_1m:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", resource_type="serverless.function", resource_id="d4e80noc1hjn2g8u0beq", level="ERROR", message!=*"Code: 499"}',
  };
  const snapshot = liveSnapshot();
  const card = id => snapshot.logMetrics.find(item => item.id === id);
  const selector = id => JSON.stringify(config.logMetrics.find(item => item.id === id).selector);
  for (const [id, oldSelector] of Object.entries(before)) {
    Object.assign(card(id), { sourceType: 'platform-runtime', selector: oldSelector, grouping: ['resource_id'] });
  }
  const differences = fields =>
    Object.entries(before).flatMap(([id, oldSelector]) =>
      [
        ['selector', `${selector(id)}, received ${JSON.stringify(oldSelector)}`],
        ['sourceType', '"serverless-functions-log", received "platform-runtime"'],
        ['grouping', '[], received ["resource_id"]'],
      ]
        .filter(([field]) => fields.includes(field))
        .map(([field, values]) => `logMetrics.${id}.${field}: expected ${values}`),
    );

  assert.deepEqual(diffMonitoringState(config, snapshot), differences(['selector', 'sourceType', 'grouping']));

  // sourceType is a Git field: the snapshot takes it from Git, selector and grouping from the live card.
  for (const id of Object.keys(before)) card(id).sourceType = 'serverless-functions-log';
  assert.deepEqual(diffMonitoringState(config, snapshot), differences(['selector', 'grouping']));

  // Half-applied migration: the selector was switched, the grouping was left.
  for (const id of Object.keys(before)) card(id).selector = JSON.parse(selector(id));
  assert.deepEqual(diffMonitoringState(config, snapshot), differences(['grouping']));

  for (const id of Object.keys(before)) card(id).grouping = [];
  assert.deepEqual(diffMonitoringState(config, snapshot), []);
});

test('reports a half-applied migration: new selector with the old grouping', () => {
  // Snapshot taken from the live card after only the selector was switched (#146): grouping stays old.
  const snapshot = liveSnapshot();
  const metric = snapshot.logMetrics.find(item => item.id === 'zvenfit_fitbase_errors_5m');
  metric.grouping = ['meta.application', 'meta.environment', 'meta.service', 'resource_id'];

  assert.deepEqual(diffMonitoringState(config, snapshot), [
    'logMetrics.zvenfit_fitbase_errors_5m.grouping: expected [], received ' +
      '["meta.application","meta.environment","meta.service","resource_id"]',
  ]);
});

test('ignores ordering-only differences in label and channel collections', () => {
  const snapshot = liveSnapshot();
  snapshot.logMetrics.find(item => item.id === 'zvenfit_site_page_views_by_class_5m').grouping.reverse();
  snapshot.notificationPolicy.channelIds.reverse();
  snapshot.alerts.find(item => item.id === 'zvenfit_function_throttles').decomposeBy.reverse();
  snapshot.dashboard.trafficWidgets.reverse();

  assert.deepEqual(diffMonitoringState(config, snapshot), []);
});

test('CLI reads a canonical snapshot without modifying it', () => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'zvenfit-monitoring-drift-'));
  const snapshotPath = path.join(temporaryDirectory, 'monium-live.json');

  try {
    fs.writeFileSync(snapshotPath, JSON.stringify(liveSnapshot()), 'utf8');
    const before = fs.readFileSync(snapshotPath, 'utf8');
    const result = spawnSync(
      process.execPath,
      [path.join(ROOT, 'scripts/check-monitoring-drift.cjs'), '--snapshot', snapshotPath],
      { encoding: 'utf8' },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /live snapshot matches/);
    assert.equal(fs.readFileSync(snapshotPath, 'utf8'), before);
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
