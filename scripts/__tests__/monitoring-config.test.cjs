'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/monitoring.config.json'), 'utf8'));
const dashboardExportText = fs.readFileSync(path.join(ROOT, 'scripts/monitoring.dashboard.json'), 'utf8');
const dashboardExport = JSON.parse(dashboardExportText);
const source = [
  'functions/lead-intake/src/handler.ts',
  'functions/lead-intake/src/notification/worker.ts',
  'functions/lead-intake/src/notification/delivery.ts',
  'functions/lead-intake/src/observability/metrics.ts',
  'functions/lead-intake/src/telegram/delivery.ts',
  'functions/lead-intake/src/observability/ydb.ts',
  'functions/fitbase-schedule/src/handler.ts',
  'functions/fitbase-schedule/src/composition/production.ts',
  'functions/fitbase-schedule/src/composition/production-failure-policy.ts',
  'functions/fitbase-schedule/src/observability/logger.ts',
  'functions/site-traffic/src/handler.ts',
]
  .map(file => fs.readFileSync(path.join(ROOT, file), 'utf8'))
  .join('\n');
const monitoringDocs = fs.readFileSync(path.join(ROOT, 'docs/monitoring.md'), 'utf8');
const monitoringRunbook = fs.readFileSync(path.join(ROOT, 'knowledge-base/monitoring-runbook.md'), 'utf8');
const smokeScript = fs.readFileSync(path.join(ROOT, 'scripts/test-monitoring-alerts.sh'), 'utf8');
const directMetricsSource = [
  'functions/lead-intake/src/handler.ts',
  'functions/lead-intake/src/notification/worker.ts',
  'functions/lead-intake/src/observability/metrics.ts',
  'functions/lead-intake/src/observability/otel-transport.ts',
]
  .map(file => fs.readFileSync(path.join(ROOT, file), 'utf8'))
  .join('\n');

test('dashboard exposes the canonical one-hour INFO and ERROR log links', () => {
  const quickAccess = config.dashboard.quickLogAccess;

  assert.equal(quickAccess.title, 'Быстрый доступ к логам');
  assert.equal(quickAccess.position, 'top');
  assert.deepEqual(quickAccess.layout, { widthColumns: 36, heightRows: 2 });
  assert.deepEqual(
    quickAccess.links.map(({ label, level, window }) => ({ label, level, window })),
    [
      { label: 'INFO за час', level: 'INFO', window: '1h' },
      { label: 'ERROR за час', level: 'ERROR', window: '1h' },
    ],
  );

  for (const link of quickAccess.links) {
    const url = new URL(link.url);

    assert.equal(url.hostname, 'monium.yandex.cloud');
    assert.equal(url.pathname, `/projects/${config.project}/logs`);
    assert.ok(url.searchParams.get('queries'), `${link.label} has no encoded log query`);
    assert.equal(url.searchParams.get('from'), 'now-1h');
    assert.equal(url.searchParams.get('to'), 'now');
    assert.ok(monitoringRunbook.includes(link.url), `${link.label} is not tracked in the project runbook`);
  }

  assert.notEqual(quickAccess.links[0].url, quickAccess.links[1].url);
});

test('native dashboard JSON is restorable and matches critical desired-state invariants', () => {
  assert.deepEqual(config.dashboard.nativeJson, {
    artifact: 'scripts/monitoring.dashboard.json',
    scope: 'dashboard-only',
    workflow: 'settings-json-export-import',
  });
  assert.equal(dashboardExport.title, 'ZvenFit · production');
  assert.equal(dashboardExport.name, 'zvenfit-production-monitoring');
  assert.equal(dashboardExport.widgets.length, 26);

  const quickAccessWidget = dashboardExport.widgets.find(
    widget => widget.widget === 'text' && widget.text?.text?.includes('Быстрый доступ к логам'),
  );
  assert.ok(quickAccessWidget, 'native dashboard export has no quick log access widget');
  assert.deepEqual(quickAccessWidget.position, { x: '0', y: '0', w: '36', h: '2' });
  for (const link of config.dashboard.quickLogAccess.links) {
    assert.ok(
      quickAccessWidget.text.text.includes(`[${link.label}](${link.url})`),
      `${link.label} is missing from native dashboard export`,
    );
  }

  const alertListWidgets = dashboardExport.widgets.filter(widget => widget.alertList);
  assert.equal(alertListWidgets.length, 1);
  const alertList = alertListWidgets[0];
  const alertIdAllowlist = config.alerts.map(alert => `${config.project}_${alert.id}`).join('|');
  assert.equal(alertList.widget, undefined);
  assert.equal(alertList.alertList.widgetScope, undefined);
  assert.equal(alertList.alertList.title, config.dashboard.alertOverview.title);
  assert.equal(
    alertList.alertList.selectors,
    `{application = "zvenfit-frontend", environment = "production", id = "${alertIdAllowlist}"}`,
  );
  assert.deepEqual(alertList.position, { x: '0', y: '9', w: '36', h: '5' });

  const chartTitles = dashboardExport.widgets
    .filter(widget => widget.multiSourceChart)
    .map(widget => widget.multiSourceChart.title);
  assert.equal(
    chartTitles.some(title => title.startsWith('ZvenFit')),
    false,
  );
  assert.ok(chartTitles.includes('Cloud Functions: длительность p95'));
  assert.ok(chartTitles.includes('Поставка событий: heartbeat retry-worker'));
  assert.ok(chartTitles.includes('YDB: медленные фазы сессий'));
  assert.ok(chartTitles.includes('Monium: сбои экспорта метрик'));

  const ydbSessionPhasesWidget = dashboardExport.widgets.find(
    item => item.multiSourceChart?.title === config.dashboard.ydbSessionPhases.title,
  );
  assert.equal(
    ydbSessionPhasesWidget.multiSourceChart.targets[0].query,
    config.dashboard.ydbSessionPhases.query,
    'YDB session phases query differs between desired config and native dashboard export',
  );

  for (const title of [
    'Cloud Functions: длительность p95',
    'Поставка событий: heartbeat retry-worker',
    'YDB: медленные фазы сессий',
  ]) {
    const widget = dashboardExport.widgets.find(item => item.multiSourceChart?.title === title);
    assert.deepEqual(widget.position, {
      x: '0',
      y:
        title === 'Cloud Functions: длительность p95'
          ? '64'
          : title === 'Поставка событий: heartbeat retry-worker'
            ? '90'
            : '98',
      w: '36',
      h: '8',
    });
  }

  assert.doesNotMatch(dashboardExportText, /authorization|bearer\s|api[_-]?key|password|secret/i);
  assert.doesNotMatch(dashboardExportText, /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i);
});

test('dashboard log-aggregate filters are preserved by each metric grouping', () => {
  const metricsById = new Map(config.logMetrics.map(metric => [metric.id, metric]));

  for (const widget of dashboardExport.widgets.filter(item => item.widget === 'multiSourceChart')) {
    for (const target of widget.multiSourceChart.targets || []) {
      if (!target.query?.includes('service = "logging_aggregates"')) continue;

      const metricNames = target.query.match(/name = "([^"]+)"/)?.[1].split('|') || [];
      const filteredMetadata = [...target.query.matchAll(/(meta\.[a-z_]+) = /g)].map(match => match[1]);

      for (const metricName of metricNames) {
        const metric = metricsById.get(metricName);
        assert.ok(metric, `${widget.multiSourceChart.title} references unknown log metric ${metricName}`);
        for (const label of filteredMetadata) {
          assert.ok(
            metric.grouping?.includes(label),
            `${metricName} filters by ${label}, but the log metric does not preserve it in grouping`,
          );
        }
      }
    }
  }
});

test('log metrics preserve the live taxonomy required to isolate products and functions', () => {
  const applicationGrouping = ['meta.application', 'meta.environment', 'meta.service', 'resource_id'];
  const applicationMetricIds = [
    'zvenfit_lead_storage_errors_1m',
    'zvenfit_telegram_delivery_failed_1m',
    'zvenfit_fitbase_errors_5m',
    'zvenfit_ydb_retries_5m',
    'zvenfit_ydb_slow_operations_5m',
    'zvenfit_rate_limit_errors_5m',
    'zvenfit_lead_rate_limited_5m',
    'zvenfit_leads_persisted_5m',
    'zvenfit_retry_worker_log_heartbeat_1m',
    'zvenfit_monium_metrics_failures_5m',
  ];

  for (const metricId of applicationMetricIds) {
    const metric = config.logMetrics.find(item => item.id === metricId);
    assert.deepEqual(metric.grouping, applicationGrouping, `${metricId} has stale taxonomy grouping`);
  }

  // System lines in __serverless-functions__ name the function only by resource_id, which the selector pins (#123).
  for (const metricId of ['zvenfit_schedule_runtime_errors_1m', 'zvenfit_schedule_client_cancellations_5m']) {
    const metric = config.logMetrics.find(item => item.id === metricId);
    assert.deepEqual(metric.grouping, []);
  }
});

test('every monitored event exists in application code and documentation', () => {
  for (const metric of config.logMetrics) {
    for (const event of metric.events || []) {
      assert.match(source, new RegExp(`['\"]${event}['\"]`), `${event} is missing from code`);
      assert.match(monitoringDocs, new RegExp(`\\b${event}\\b`), `${event} is missing from docs`);
    }

    if (!metric.events) {
      assert.equal(typeof metric.selector, 'string', `${metric.id} has no log selector`);
      assert.match(monitoringDocs, new RegExp(`\\b${metric.id}\\b`), `${metric.id} is missing from docs`);
    }
  }
});

test('every log metric declares an application event or an exact platform selector', () => {
  for (const metric of config.logMetrics) {
    const hasEvents = Array.isArray(metric.events) && metric.events.length > 0;
    const hasPlatformSelector = metric.sourceType === 'serverless-functions-log' && typeof metric.selector === 'string';

    assert.equal(hasEvents || hasPlatformSelector, true, `${metric.id} has no log source`);
  }
});

test('every alert references a metric and is documented', () => {
  const metricIds = new Set(config.logMetrics.map(metric => metric.id));
  const alertIds = new Set();

  for (const alert of config.alerts) {
    const hasLogMetric = alert.metricId && metricIds.has(alert.metricId);
    const hasPlatformMetric = typeof alert.metricSelector === 'string';
    const hasMetricQueries = Array.isArray(alert.queries) && alert.queries.length > 0;

    assert.equal(
      Boolean(hasLogMetric || hasPlatformMetric || hasMetricQueries),
      true,
      `${alert.id} references an unknown metric`,
    );
    assert.equal(alertIds.has(alert.id), false, `${alert.id} is duplicated`);
    assert.match(monitoringDocs, new RegExp(`\\b${alert.id}\\b`), `${alert.id} is missing from docs`);
    const expectedNoData =
      alert.id === 'zvenfit_ydb_storage_usage'
        ? 'WARNING'
        : alert.id === 'zvenfit_retry_worker_heartbeat'
          ? 'ALARM'
          : 'OK';
    assert.equal(alert.noData, expectedNoData);
    assert.equal(typeof alert.warning, 'number', `${alert.id} has no Warning threshold`);
    assert.equal(typeof alert.alarm, 'number', `${alert.id} has no Alarm threshold`);
    const alarmIsMoreSevere = alert.operator === '<' ? alert.alarm < alert.warning : alert.alarm > alert.warning;
    assert.equal(alarmIsMoreSevere, true, `${alert.id} has inverted Warning and Alarm thresholds`);
    assert.equal(typeof alert.delay, 'string', `${alert.id} has no evaluation delay`);
    alertIds.add(alert.id);
  }

  assert.equal(alertIds.size, 18);
});

test('every alert keeps the human-readable name and product taxonomy tracked in Git', () => {
  for (const alert of config.alerts) {
    assert.match(alert.displayName, /^ZvenFit · /, `${alert.id} has no canonical display name`);
    assert.equal(alert.labels?.application, 'zvenfit-frontend', `${alert.id} has no application label`);
    assert.equal(alert.labels?.environment, 'production', `${alert.id} has no environment label`);

    if (alert.decomposeBy?.includes('resource_id')) {
      continue;
    }

    assert.equal(typeof alert.labels?.service, 'string', `${alert.id} has no service label`);
    assert.equal(typeof alert.labels?.resource_id, 'string', `${alert.id} has no resource_id label`);
  }
});

test('anti-spam and accepted lead volume thresholds are explicit', () => {
  const rateMetric = config.logMetrics.find(metric => metric.id === 'zvenfit_lead_rate_limited_5m');
  const rateAlert = config.alerts.find(alert => alert.id === 'zvenfit_rate-limited_leads');
  const volumeAlert = config.alerts.find(alert => alert.id === 'zvenfit_persisted_leads_volume');

  assert.deepEqual(rateMetric.filters, {
    'meta.service': 'zvenfit-lead-intake',
    'meta.reason': 'rate_limit',
    resource_id: '*',
  });
  assert.deepEqual(
    { warning: rateAlert.warning, alarm: rateAlert.alarm, window: rateAlert.window },
    { warning: 0, alarm: 5, window: '10m' },
  );
  assert.deepEqual(
    { warning: volumeAlert.warning, alarm: volumeAlert.alarm, window: volumeAlert.window },
    { warning: 10, alarm: 20, window: '10m' },
  );
});

test('count-sensitive and caught application alerts use the log aggregate pipeline', () => {
  const metricIds = new Set(config.logMetrics.map(metric => metric.id));
  const logAlerts = config.alerts.filter(alert => metricIds.has(alert.metricId));

  assert.deepEqual(logAlerts.map(alert => alert.id), [
    'zvenfit_lead_storage_errors',
    'zvenfit_permanent_telegram_failures',
    'zvenfit_fitbase_errors',
    'zvenfit_schedule_runtime_errors',
    'zvenfit_schedule_cancellations',
    'zvenfit_ydb_retries',
    'zvenfit_slow_ydb_operations',
    'zvenfit_rate-limited_leads',
    'zvenfit_persisted_leads_volume',
    'zvenfit_retry_worker_deferred',
    'zvenfit_retry_worker_heartbeat',
    'zvenfit_rate_limit_health_errors',
    'zvenfit_monium_metrics_failures',
  ]);
});

test('YDB retry thresholds expose reachable Warning and Alarm states', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_ydb_retries');

  assert.deepEqual(
    { warning: alert.warning, alarm: alert.alarm, operator: alert.operator },
    { warning: 4.5, alarm: 5.5, operator: '>' },
  );
});

test('slow YDB alert ignores one event, warns on two, and alarms on three in ten minutes', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_slow_ydb_operations');

  assert.deepEqual(
    {
      warning: alert.warning,
      alarm: alert.alarm,
      aggregation: alert.aggregation,
      operator: alert.operator,
      window: alert.window,
    },
    { warning: 1.5, alarm: 2.5, aggregation: 'sum', operator: '>', window: '10m' },
  );
  assert.match(monitoringDocs, /единичное превышение остаётся диагностикой/);
  assert.match(monitoringDocs, /`Warning` требует минимум два превышения за 10 минут/);
  assert.match(monitoringDocs, /`Alarm` требует минимум три превышения за 10 минут/);
  assert.equal(alert.metricId, 'zvenfit_ydb_slow_operations_5m');
  assert.match(alert.metricSelector, /service="logging_aggregates"/);
  assert.equal(alert.delay, '3m');
});

test('slow YDB session phases are diagnostic and never page', () => {
  const metric = config.logMetrics.find(item => item.id === 'zvenfit_ydb_slow_session_phases_5m');
  const chart = config.dashboard.ydbSessionPhases;

  assert.deepEqual(metric.events, ['ydb_slow_session_phase']);
  assert.deepEqual(metric.grouping, [
    'meta.application',
    'meta.environment',
    'meta.service',
    'meta.phase',
  ]);
  assert.equal(metric.synthetic, false);
  assert.equal(config.alerts.some(item => item.metricId === metric.id), false);
  assert.equal(chart.source, metric.id);
  assert.match(chart.query, /service=\"logging_aggregates\"/);
  assert.match(chart.query, /name=\"zvenfit_ydb_slow_session_phases_5m\"/);
  assert.deepEqual(chart.decomposeBy, ['meta.phase']);
  assert.equal(chart.pagingAlert, false);
});

test('log metrics stay within the Monium four-label grouping limit', () => {
  for (const metric of config.logMetrics) {
    assert.ok(
      metric.grouping.length <= 4,
      `${metric.id} has ${metric.grouping.length} grouping labels; Monium allows at most 4`,
    );
  }
});

test('YDB storage alert uses live database metrics and 70/85 percent thresholds', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_ydb_storage_usage');
  const queryText = alert.queries.map(query => query.query).join('\n');

  assert.match(queryText, /project="folder__b1ge1e4iopttj79hfdfm"/);
  assert.match(queryText, /name="resources\.storage\.used_bytes"/);
  assert.match(queryText, /name="resources\.storage\.limit_bytes"/);
  assert.match(queryText, /service="ydb"/);
  assert.match(queryText, /database\.serverless="zvenfit-leads"/);
  assert.equal(alert.signal, 'C');
  assert.equal(alert.warning, 70);
  assert.equal(alert.alarm, 85);
  assert.equal(alert.noData, 'WARNING');
});

test('lead health alerts select the same canonical taxonomy emitted by the function', () => {
  const expectedLabels = {
    application: 'zvenfit-frontend',
    environment: 'production',
    service: 'zvenfit-lead-intake',
    resource_id: 'zvenfit-telegram-lead',
  };

  const heartbeat = config.alerts.find(item => item.id === 'zvenfit_retry_worker_heartbeat');
  const backlog = config.alerts.find(item => item.id === 'zvenfit_telegram_delivery_backlog');

  // Platform log records carry no meta.* labels; the aggregate isolates site and
  // environment by the production project and the club function's cloud ID.
  const heartbeatMetric = config.logMetrics.find(item => item.id === heartbeat.metricId);
  assert.match(heartbeatMetric.selector, /project="folder__b1ge1e4iopttj79hfdfm"/);
  assert.match(heartbeatMetric.selector, /resource_id="d4ea7c6tcac97hu62rab"/);
  assert.match(heartbeat.metricSelector, /name="zvenfit_retry_worker_log_heartbeat_v2_1m"/);
  assert.deepEqual(heartbeat.labels, expectedLabels);

  assert.match(backlog.metricSelector, /application="zvenfit-frontend"/);
  assert.match(backlog.metricSelector, /environment="production"/);
  assert.match(backlog.metricSelector, /component="zvenfit-lead-intake"/);
  assert.match(backlog.metricSelector, /resource_id="zvenfit-telegram-lead"/);
  assert.deepEqual(backlog.labels, expectedLabels);
});

// Production schedule function (zvenfit-fitbase-schedule) and the selectors of its system-line aggregates (#123).
const SCHEDULE_FUNCTION_ID = 'd4e80noc1hjn2g8u0beq';
const SCHEDULE_RUNTIME_SELECTOR =
  '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message!=*"Code: 499"}';
const SCHEDULE_CANCELLATION_SELECTOR =
  '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message=*"Code: 499"}';

// Conditions of a Monium log selector with the meaning the schedule selectors rely on (#123): `=` — glob over the
// whole value (`*`, `?`, alternatives `a|b`; the docs do not state its letter case, the model compares exactly and no
// assertion relies on it), `!=` — its negation, `=*` — substring in any letter case, `!=*` — its negation. Any other
// operator, quoting or token fails the parse, and so does `=*` outside message and meta.* or with a glob substring
// (documented, not modelled).
function parseLogSelector(selector) {
  const body = /^\{(.*)\}$/s.exec(selector)?.[1];
  if (body === undefined) throw new Error(`not a log selector: ${selector}`);
  const conditions = [];
  for (let rest = body; rest.trim() !== ''; ) {
    const match = /^\s*([\w.-]+)\s*(!=\*|=\*|!=|=)\s*"([^"]*)"\s*(?:,|$)/.exec(rest);
    if (!match) throw new Error(`unsupported condition in ${selector}: ${rest.trim()}`);
    const [, label, operator, value] = match;
    if (operator.endsWith('*') && (!/^(message|meta\..+)$/.test(label) || /[*?|]/.test(value))) {
      throw new Error(`substring condition outside the model in ${selector}: ${rest.trim()}`);
    }
    conditions.push({ label, operator, value });
    rest = rest.slice(match[0].length);
  }
  return conditions;
}

function globMatches(pattern, value) {
  return pattern.split('|').some(alternative => {
    const source = alternative
      .replace(/[.+^${}()[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    return new RegExp(`^${source}$`, 's').test(value);
  });
}

// Whether a log record (its labels, message included) matches the selector. A label the record lacks fails the
// check: the records below carry every label the selectors read.
function matchesLogSelector(selector, record) {
  return parseLogSelector(selector).every(({ label, operator, value }) => {
    if (!Object.hasOwn(record, label)) throw new Error(`the record has no label ${label}`);
    const contains = record[label].toLowerCase().includes(value.toLowerCase());
    return {
      '=': globMatches(value, record[label]),
      '!=': !globMatches(value, record[label]),
      '=*': contains,
      '!=*': !contains,
    }[operator];
  });
}

test('runtime multialert covers every production function and keeps schedule cancellations separate', () => {
  const generalRuntimeAlert = config.alerts.find(alert => alert.id === 'zvenfit_function_runtime_errors');
  const throttlesAlert = config.alerts.find(alert => alert.id === 'zvenfit_function_throttles');
  const scheduleRuntimeAlert = config.alerts.find(alert => alert.id === 'zvenfit_schedule_runtime_errors');
  const cancellationAlert = config.alerts.find(alert => alert.id === 'zvenfit_schedule_cancellations');
  const scheduleRuntimeMetric = config.logMetrics.find(
    metric => metric.id === 'zvenfit_schedule_runtime_errors_1m',
  );
  const cancellationMetric = config.logMetrics.find(
    metric => metric.id === 'zvenfit_schedule_client_cancellations_5m',
  );

  assert.match(generalRuntimeAlert.metricSelector, /name="functions_errors"/);
  assert.match(generalRuntimeAlert.metricSelector, /resource_id="zvenfit-telegram-lead\|/);
  assert.match(generalRuntimeAlert.metricSelector, /zvenfit-fitbase-schedule/);
  assert.match(generalRuntimeAlert.metricSelector, /zvenfit-site-traffic/);
  assert.equal(generalRuntimeAlert.aggregation, 'max');
  assert.equal(generalRuntimeAlert.scope, 'production-functions');
  assert.deepEqual(generalRuntimeAlert.decomposeBy, ['resource_id']);
  assert.equal(generalRuntimeAlert.groupNotifications, true);
  assert.deepEqual(generalRuntimeAlert.labels, {
    application: 'zvenfit-frontend',
    environment: 'production',
  });
  assert.deepEqual(
    generalRuntimeAlert.notificationChannelIds,
    config.notificationPolicy.channelIds,
  );
  assert.doesNotMatch(generalRuntimeAlert.metricSelector, /cdn-analytics/);
  assert.doesNotMatch(generalRuntimeAlert.metricSelector, /resource_id="d4e/);

  assert.match(throttlesAlert.metricSelector, /name="functions_throttles"/);
  for (const resourceId of [
    'zvenfit-telegram-lead',
    'zvenfit-fitbase-schedule',
    'zvenfit-site-traffic',
  ]) {
    assert.match(throttlesAlert.metricSelector, new RegExp(resourceId));
  }
  assert.deepEqual(throttlesAlert.decomposeBy, ['resource_id']);
  assert.equal(throttlesAlert.groupNotifications, true);
  assert.deepEqual(throttlesAlert.notificationChannelIds, config.notificationPolicy.channelIds);

  // Both aggregates read system lines of the production schedule function in __serverless-functions__ (#123): the
  // five-minute counter takes client cancellations (Code: 499), the one-minute counter any other system ERROR.
  // Application records (source="user") belong to zvenfit_fitbase_errors_5m.
  assert.deepEqual(scheduleRuntimeMetric, {
    id: 'zvenfit_schedule_runtime_errors_1m',
    sourceType: 'serverless-functions-log',
    selector: SCHEDULE_RUNTIME_SELECTOR,
    aggregation: 'count',
    window: '1m',
    grouping: [],
    synthetic: false,
  });
  assert.deepEqual(cancellationMetric, {
    id: 'zvenfit_schedule_client_cancellations_5m',
    sourceType: 'serverless-functions-log',
    selector: SCHEDULE_CANCELLATION_SELECTOR,
    aggregation: 'count',
    window: '5m',
    grouping: [],
    synthetic: false,
  });
  // Without grouping the output series has only the labels of logging_aggregates: the alerts read it by name. A filter
  // by resource_id or meta.* would match no series, and noData: OK would keep the alert green.
  const scheduleLabels = {
    application: 'zvenfit-frontend',
    environment: 'production',
    service: 'zvenfit-fitbase-schedule',
    resource_id: 'zvenfit-fitbase-schedule',
  };
  assert.deepEqual(scheduleRuntimeAlert, {
    id: 'zvenfit_schedule_runtime_errors',
    displayName: 'ZvenFit · Расписание: серверные ошибки',
    metricId: 'zvenfit_schedule_runtime_errors_1m',
    metricSelector:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_runtime_errors_1m"}',
    aggregation: 'max',
    operator: '>',
    warning: 0,
    alarm: 0.5,
    window: '5m',
    delay: '3m',
    noData: 'OK',
    labels: scheduleLabels,
  });
  assert.deepEqual(cancellationAlert, {
    id: 'zvenfit_schedule_cancellations',
    displayName: 'ZvenFit · Расписание: отмены клиентом',
    metricId: 'zvenfit_schedule_client_cancellations_5m',
    metricSelector:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_client_cancellations_5m"}',
    aggregation: 'sum',
    operator: '>',
    warning: 0,
    alarm: 9.5,
    window: '10m',
    delay: '3m',
    noData: 'OK',
    labels: scheduleLabels,
  });
  assert.doesNotMatch(monitoringDocs, /кнопк[^\n]*тестирован[^\n]*канал/i);
});

test('selector evaluator reproduces the console check of the 25.11 cancellation line', () => {
  const base =
    '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR"';
  // 25.11.2026 19:00–19:15 МСК (#123): `=*` found the 19:07 cancellation line and `!=*` nothing, so the window held
  // this one system ERROR line. The request ID was not copied; the one here is made up.
  const line = {
    project: 'folder__b1ge1e4iopttj79hfdfm',
    cluster: 'default',
    service: '__serverless-functions__',
    resource_id: 'd4e80noc1hjn2g8u0beq',
    source: 'system',
    level: 'ERROR',
    message: 'ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000001 Code: 499 Message: Request cancelled',
  };
  const count = condition => [line].filter(record => matchesLogSelector(`${base}, ${condition}}`, record)).length;
  assert.equal(count('message=*"Code: 499"'), 1);
  assert.equal(count('message!=*"Code: 499"'), 0);
  assert.equal(count('message="Code: 499"'), 0);

  assert.equal(matchesLogSelector('{message="Code: 499"}', { message: 'Code: 499' }), true);
  assert.equal(matchesLogSelector('{message="*Code: 499*"}', line), true);
  assert.equal(matchesLogSelector('{message="START*|*Request cancelled"}', line), true);
  // Each alternative covers the whole value: neither the prefix ERROR nor the substring Code: 499 is enough.
  assert.equal(matchesLogSelector('{message="ERROR|Code: 499"}', line), false);
  assert.equal(matchesLogSelector('{message="ERROR RequestID: ????????-*"}', line), true);
  assert.equal(matchesLogSelector('{message!="Code: 499"}', line), true);
  assert.equal(matchesLogSelector('{message=*"code: 499 message"}', line), true);
  assert.equal(matchesLogSelector('{message!=*"CODE: 499"}', line), false);
  for (const selector of [
    '{message=="x"}',
    '{message!=="x"}',
    '{message=~"x"}',
    '{message!~"x"}',
    "{message='x'}",
    '{message=x}',
    '{message>"x"}',
    '{message="x" level="ERROR"}',
    'message="x"',
    '{level=*"ERROR"}',
    '{message=*"Code: 4*"}',
    '{message!=*"Code: 499|x"}',
  ]) {
    assert.throws(() => parseLogSelector(selector), Error, selector);
  }
  assert.throws(() => matchesLogSelector('{level="ERROR"}', { message: 'x' }), /no label level/);
});

test('schedule aggregates count a client cancellation only as a cancellation and other system errors only as runtime errors', () => {
  const runtime = config.logMetrics.find(item => item.id === 'zvenfit_schedule_runtime_errors_1m').selector;
  const cancellations = config.logMetrics.find(item => item.id === 'zvenfit_schedule_client_cancellations_5m').selector;
  // Synthetic lines with made-up request IDs. The cancellation text is that of the 25.11 line; the other system texts
  // only illustrate: the runtime counter takes any system ERROR without Code: 499.
  const line = (message, labels = {}) => ({
    project: 'folder__b1ge1e4iopttj79hfdfm',
    cluster: 'default',
    service: '__serverless-functions__',
    resource_id: SCHEDULE_FUNCTION_ID,
    source: 'system',
    level: 'ERROR',
    message,
    ...labels,
  });
  const cancellation = 'ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000001 Code: 499 Message: Request cancelled';
  const timeout = 'ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000002 Code: 504 Message: Execution timeout exceeded';
  const RUNTIME = [true, false];
  const CANCELLATION = [false, true];
  const NEITHER = [false, false];
  const cases = [
    ['system Code: 499', line(cancellation), CANCELLATION],
    ['system Code: 499 in upper case', line(cancellation.toUpperCase()), CANCELLATION],
    ['system timeout', line(timeout), RUNTIME],
    ['system timeout with 499 in the request ID', line(timeout.replace('000000000002', '000000004990')), RUNTIME],
    [
      'system ERROR without a code',
      line('ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000003 Runtime exited'),
      RUNTIME,
    ],
    ['system START', line('START RequestID: 6f1d0c2a-0000-4000-8000-000000000004', { level: 'INFO' }), NEITHER],
    ['system END', line('END RequestID: 6f1d0c2a-0000-4000-8000-000000000004', { level: 'INFO' }), NEITHER],
    ['system REPORT', line('REPORT RequestID: 6f1d0c2a-0000-4000-8000-000000000004', { level: 'INFO' }), NEITHER],
    ['application ERROR', line('fitbase_schedule_error', { source: 'user' }), NEITHER],
    ['application ERROR with Code: 499 in the message', line(cancellation, { source: 'user' }), NEITHER],
    [
      'system Code: 499 with another message text',
      line('ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000005 Code: 499 Message: Client closed request'),
      CANCELLATION,
    ],
    [
      'system error with another code and Request cancelled in the text',
      line('ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000006 Code: 502 Message: Request cancelled'),
      RUNTIME,
    ],
  ];
  // A line that differs from a counted one in a single label is counted by neither.
  for (const [label, value] of [
    ['project', 'folder__other'],
    ['cluster', 'other'],
    ['service', 'default'],
    ['resource_id', 'd4ea7c6tcac97hu62rab'],
    ['source', 'user'],
    ['level', 'WARN'],
    ['level', 'INFO'],
    ['level', 'FATAL'],
  ]) {
    cases.push([`Code: 499 with ${label}=${value}`, line(cancellation, { [label]: value }), NEITHER]);
    cases.push([`timeout with ${label}=${value}`, line(timeout, { [label]: value }), NEITHER]);
  }

  for (const [name, record, expected] of cases) {
    assert.deepEqual([matchesLogSelector(runtime, record), matchesLogSelector(cancellations, record)], expected, name);
  }
});

test('docs show the schedule system-line selectors verbatim and pin the production schedule function', () => {
  const operationsDocs = fs.readFileSync(path.join(ROOT, 'docs/monitoring-operations.md'), 'utf8');
  // The same cloud ID as the runbook selector of the schedule application records (Fitbase).
  const runbookId = /Расписание\/Fitbase \(production\):\s*```text\s*\{[^}\n]*resource_id="([^"]+)"/.exec(
    operationsDocs,
  )?.[1];
  assert.equal(runbookId, SCHEDULE_FUNCTION_ID);
  for (const metricId of ['zvenfit_schedule_runtime_errors_1m', 'zvenfit_schedule_client_cancellations_5m']) {
    const metric = config.logMetrics.find(item => item.id === metricId);
    assert.deepEqual(
      parseLogSelector(metric.selector).filter(item => item.label === 'resource_id'),
      [{ label: 'resource_id', operator: '=', value: SCHEDULE_FUNCTION_ID }],
      metricId,
    );
    assert.ok(monitoringDocs.includes(metric.selector), `docs/monitoring.md shows another ${metricId} selector`);
    assert.ok(
      operationsDocs.includes(metric.selector),
      `docs/monitoring-operations.md shows another ${metricId} selector`,
    );
    const alert = config.alerts.find(item => item.metricId === metricId);
    assert.ok(monitoringDocs.includes(alert.metricSelector), `docs/monitoring.md shows another ${alert.id} query`);
  }
  // The selectors before #123 read service="default" with resource_type and found nothing.
  assert.doesNotMatch(`${monitoringDocs}\n${operationsDocs}`, /resource_type=/);

  const section = (from, to) => {
    const start = monitoringDocs.indexOf(from);
    const end = monitoringDocs.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `docs/monitoring.md has no section ${from}`);
    return monitoringDocs.slice(start, end);
  };
  const runtimeDocs = section('### 10. Schedule runtime errors', '### 11. Schedule client cancellations');
  assert.match(runtimeDocs, /Пробел в наблюдении/);
  assert.match(runtimeDocs, /`zvenfit_function_runtime_errors`/);
  const cancellationDocs = section('### 11. Schedule client cancellations', '## Alerts');
  assert.match(cancellationDocs, /issues\/123#issuecomment-7218760494/);
});

test('critical lead events use durable log aggregates with exact production selectors', () => {
  for (const [id, metricId] of [
    ['zvenfit_lead_storage_errors', 'zvenfit_lead_storage_errors_1m'],
    ['zvenfit_permanent_telegram_failures', 'zvenfit_telegram_delivery_failed_1m'],
  ]) {
    const alert = config.alerts.find(item => item.id === id);
    assert.equal(alert.metricId, metricId);
    assert.match(alert.metricSelector, /service="logging_aggregates"/);
    assert.match(alert.metricSelector, new RegExp(`name="${metricId}"`));
    assert.match(alert.metricSelector, /meta\.application="zvenfit-frontend"/);
    assert.match(alert.metricSelector, /meta\.environment="production"/);
    assert.match(alert.metricSelector, /meta\.service="zvenfit-lead-intake"/);
    assert.equal(alert.delay, '3m');
  }
});

test('direct OTLP metrics are limited to current-state gauges', () => {
  const directIds = ['zvenfit_telegram_delivery_backlog'];

  for (const id of directIds) {
    const alert = config.alerts.find(item => item.id === id);
    assert.match(alert.metricSelector, /service="zvenfit-frontend"/, `${id} is not direct`);
    assert.equal(alert.delay, '30s', `${id} should use direct metric latency`);
  }
  assert.doesNotMatch(directMetricsSource, /addCounter/);
  assert.match(directMetricsSource, /recordGauge\('zvenfit_retry_worker_heartbeat'/);
  assert.match(directMetricsSource, /recordGauge\('zvenfit_telegram_oldest_pending_age_seconds'/);
  assert.doesNotMatch(directMetricsSource, /zvenfit_lead_storage_errors/);
  assert.doesNotMatch(directMetricsSource, /zvenfit_telegram_delivery_failed_1m/);
});

test('count-sensitive lead pipeline alerts use true log counts', () => {
  const countSensitiveIds = [
    'zvenfit_ydb_retries',
    'zvenfit_slow_ydb_operations',
    'zvenfit_rate-limited_leads',
    'zvenfit_persisted_leads_volume',
    'zvenfit_rate_limit_health_errors',
  ];

  for (const id of countSensitiveIds) {
    const alert = config.alerts.find(item => item.id === id);
    assert.match(alert.metricSelector, /service="logging_aggregates"/, `${id} is not a log count`);
    assert.equal(alert.delay, '3m', `${id} should wait for log ingestion`);
  }
  assert.match(monitoringDocs, /единичная точка может стать\s+значением больше `1`/);
});

test('Fitbase alert uses the application error aggregate because the handler catches upstream failures', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_fitbase_errors');

  assert.equal(alert.metricId, 'zvenfit_fitbase_errors_5m');
  assert.match(alert.metricSelector, /service="logging_aggregates"/);
  assert.match(alert.metricSelector, /name="zvenfit_fitbase_errors_5m"/);
  assert.equal(alert.delay, '3m');
  assert.match(source, /catch \(error\)[\s\S]*failurePolicy\.unavailableEvent[\s\S]*jsonResponse\(502/);
});

test('retry worker health covers missing heartbeats, delivery backlog, and trigger failures', () => {
  const heartbeat = config.alerts.find(item => item.id === 'zvenfit_retry_worker_heartbeat');
  const backlog = config.alerts.find(item => item.id === 'zvenfit_telegram_delivery_backlog');
  const trigger = config.alerts.find(item => item.id === 'zvenfit_retry_trigger_errors');

  assert.equal(heartbeat.noData, 'ALARM');
  assert.equal(heartbeat.metricId, 'zvenfit_retry_worker_log_heartbeat_v2_1m');
  assert.equal(heartbeat.aggregation, 'max');
  assert.equal(heartbeat.operator, '<');
  assert.deepEqual({ warning: heartbeat.warning, alarm: heartbeat.alarm }, { warning: 0.9, alarm: 0.5 });
  assert.ok(heartbeat.alarm < heartbeat.warning);
  assert.match(heartbeat.metricSelector, /service="logging_aggregates"/);
  assert.equal(
    heartbeat.metricSelector,
    '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_retry_worker_log_heartbeat_v2_1m"}',
  );
  assert.doesNotMatch(heartbeat.metricSelector, /meta\./);
  assert.equal(heartbeat.window, '5m');
  assert.equal(heartbeat.delay, '3m');
  assert.deepEqual(
    { warning: backlog.warning, alarm: backlog.alarm, aggregation: backlog.aggregation },
    { warning: 600, alarm: 1800, aggregation: 'last' },
  );
  assert.match(backlog.metricSelector, /name="zvenfit_telegram_oldest_pending_age_seconds"/);
  assert.match(trigger.metricSelector, /serverless\.triggers\.access_error_per_second/);
  assert.match(trigger.metricSelector, /serverless\.triggers\.error_per_second/);
  assert.match(trigger.metricSelector, /trigger="a1smkp9ng1f4g9vqgm7u"/);

  const logHeartbeat = config.logMetrics.find(item => item.id === 'zvenfit_retry_worker_log_heartbeat_1m');
  assert.deepEqual(logHeartbeat, {
    id: 'zvenfit_retry_worker_log_heartbeat_1m',
    displayName: 'ZvenFit · Retry-worker: поставка событий',
    events: ['retry_worker_completed'],
    filters: { 'meta.service': 'zvenfit-lead-intake', resource_id: '*' },
    aggregation: 'count',
    window: '1m',
    grouping: ['meta.application', 'meta.environment', 'meta.service', 'resource_id'],
    synthetic: false,
  });
  assert.match(source, /['"]retry_worker_completed['"]/);

  // Platform log route verified in #119: records live in __serverless-functions__ without meta.* labels.
  const platformHeartbeat = config.logMetrics.find(item => item.id === 'zvenfit_retry_worker_log_heartbeat_v2_1m');
  assert.deepEqual(platformHeartbeat, {
    id: 'zvenfit_retry_worker_log_heartbeat_v2_1m',
    displayName: 'ZvenFit · Retry-worker: поставка событий (тест v2)',
    sourceType: 'serverless-functions-log',
    selector:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="retry_worker_completed", resource_id="d4ea7c6tcac97hu62rab"}',
    aggregation: 'count',
    window: '1m',
    grouping: [],
    synthetic: false,
  });
});

test('dashboard includes diagnostic p95 duration and an independent log-pipeline heartbeat', () => {
  const duration = config.dashboard.functionDurationP95;
  const logHeartbeat = config.dashboard.logPipelineHeartbeat;

  assert.equal(duration.title, 'Cloud Functions: длительность p95');
  assert.match(duration.query, /^histogram_percentile\(95,/);
  assert.match(duration.query, /name="duration_ms_histogram"/);
  assert.match(duration.query, /zvenfit-telegram-lead/);
  assert.match(duration.query, /zvenfit-fitbase-schedule/);
  assert.match(duration.query, /zvenfit-site-traffic/);
  assert.deepEqual(duration.decomposeBy, ['resource_id']);
  assert.equal(duration.pagingAlert, false);
  assert.deepEqual(duration.layout, { widthColumns: 36, heightRows: 8 });

  assert.equal(logHeartbeat.source, 'zvenfit_retry_worker_log_heartbeat_v2_1m');
  const heartbeatWidget = dashboardExport.widgets.find(
    item => item.multiSourceChart?.title === logHeartbeat.title,
  );
  assert.equal(heartbeatWidget.multiSourceChart.targets[0].query, logHeartbeat.query);
  assert.match(logHeartbeat.query, /service="logging_aggregates"/);
  assert.match(logHeartbeat.query, /name="zvenfit_retry_worker_log_heartbeat_v2_1m"/);
  assert.equal(logHeartbeat.pagingAlert, true);
  assert.deepEqual(logHeartbeat.layout, { widthColumns: 36, heightRows: 8 });
});

test('metrics exporter failures use logs so the alert survives a broken OTLP path', () => {
  const metric = config.logMetrics.find(item => item.id === 'zvenfit_monium_metrics_failures_5m');
  const alert = config.alerts.find(item => item.id === 'zvenfit_monium_metrics_failures');
  const chart = config.dashboard.metricsExporterFailures;
  const widget = dashboardExport.widgets.find(
    item => item.multiSourceChart?.title === 'Monium: сбои экспорта метрик',
  );

  assert.deepEqual(metric.events, [
    'monium_metrics_export_error',
    'monium_metrics_init_error',
    'monium_metrics_misconfigured',
  ]);
  assert.deepEqual(metric.grouping, [
    'meta.application',
    'meta.environment',
    'meta.service',
    'resource_id',
  ]);
  assert.equal(metric.synthetic, false);
  assert.equal(alert.metricId, metric.id);
  assert.match(alert.metricSelector, /service="logging_aggregates"/);
  assert.deepEqual(
    { warning: alert.warning, alarm: alert.alarm, window: alert.window, delay: alert.delay },
    { warning: 2, alarm: 5, window: '30m', delay: '3m' },
  );
  assert.match(monitoringDocs, /Три ошибки за 30 минут дают `Warning`/);
  assert.match(monitoringDocs, /шесть —\s+`Alarm`/);
  assert.equal(alert.level, 'INFO');
  assert.deepEqual(alert.notificationChannelIds, ['zvenfit_email_alerts']);
  assert.deepEqual(alert.notificationStatuses, ['ALARM', 'WARNING', 'OK']);
  assert.equal(alert.repeatMinutes, 0);
  assert.match(source, /event === 'monium_metrics_export_error' && logger\.warn/);
  assert.match(source, /['"]monium_metrics_export_completed['"]/);
  assert.match(monitoringDocs, /`monium_metrics_export_completed`/);
  assert.equal(chart.source, metric.id);
  assert.equal(chart.query, widget.multiSourceChart.targets[0].query);
  assert.equal(chart.pagingAlert, false);
  assert.deepEqual(widget.position, { x: '0', y: '106', w: '36', h: '8' });
});

test('rate limiter fail-open path has a count-based health alert', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_rate_limit_health_errors');

  assert.equal(alert.metricId, 'zvenfit_rate_limit_errors_5m');
  assert.match(alert.metricSelector, /service="logging_aggregates"/);
  assert.match(alert.metricSelector, /name="zvenfit_rate_limit_errors_5m"/);
  assert.equal(alert.delay, '3m');
  assert.deepEqual(
    { warning: alert.warning, alarm: alert.alarm, window: alert.window },
    { warning: 0, alarm: 2, window: '10m' },
  );
});

test('scheduled Telegram retries remain log-only while delivery storage failures page', () => {
  const monitoredEvents = config.logMetrics.flatMap(metric => metric.events || []);

  assert.equal(monitoredEvents.includes('telegram_delivery_retry_scheduled'), false);
  assert.equal(monitoredEvents.includes('telegram_delivery_retry_error'), true);
  assert.match(monitoringDocs, /`telegram_delivery_retry_scheduled`\s+\| Telegram временно недоступен/);
  assert.match(monitoringDocs, /`telegram_delivery_retry_error`\s+\| Retry-задача не смогла обработать заявку/);
});

test('production log source and retention are explicit', () => {
  assert.equal(config.project, 'folder__b1ge1e4iopttj79hfdfm');
  assert.deepEqual(config.source, {
    cluster: 'default',
    service: 'default',
    labels: {
      'meta.application': 'zvenfit-frontend',
      'meta.environment': 'production',
    },
    retentionDays: 14,
  });
  assert.deepEqual(config.metricOutput, {
    cluster: 'default',
    service: 'logging_aggregates',
    idLabel: 'name',
  });
});

test('technical traffic analytics uses a stateless page-view log and built-in edge metrics', () => {
  const metric = config.logMetrics.find(item => item.id === 'zvenfit_site_page_views_by_class_5m');

  assert.equal(config.trafficAnalytics.cdnResourceId, 'bc8rubabuwzpqqp7rifz');
  assert.equal(config.trafficAnalytics.ingestion, 'browser-beacon-cloud-function-cloud-logging');
  assert.equal(config.trafficAnalytics.productionFunctionName, 'zvenfit-site-traffic');
  assert.deepEqual(config.trafficAnalytics.siteHosts, [
    'zvenfit.ru',
    'www.zvenfit.ru',
    'zvenigorod.zvenfit.ru',
  ]);
  assert.deepEqual(config.trafficAnalytics.trafficClasses, [
    'browser_like',
    'known_bot',
    'synthetic',
    'unknown',
  ]);
  assert.deepEqual(config.trafficAnalytics.measures, ['edge_requests', 'page_views']);
  assert.equal(config.trafficAnalytics.pageViewsChart.title, 'Просмотры страниц за 5 минут');
  assert.equal(config.trafficAnalytics.pageViewsChart.source, 'zvenfit_site_page_views_by_class_5m');
  assert.match(config.trafficAnalytics.pageViewsChart.query, /^series_sum\(/);
  assert.match(config.trafficAnalytics.pageViewsChart.query, /name="zvenfit_site_page_views_by_class_5m"/);
  assert.equal(config.trafficAnalytics.pageViewsChart.visualization, 'chart');
  assert.equal(config.trafficAnalytics.pageViewsChart.bucket, '5m');
  assert.equal(config.trafficAnalytics.pageViewsChart.pagingAlert, false);
  assert.deepEqual(metric, {
    id: 'zvenfit_site_page_views_by_class_5m',
    events: ['site_page_view'],
    filters: {
      'meta.service': 'zvenfit-site-traffic',
      'meta.traffic_class': '*',
      host: '*',
      resource_id: '*',
    },
    aggregation: 'count',
    window: '5m',
    grouping: ['meta.traffic_class', 'meta.application', 'meta.service', 'resource_id'],
    synthetic: false,
  });
  for (const metricName of [
    'edge.requests',
    'edge.requests_status',
    'edge.requests_cache_status',
    'edge.bytes_sent',
    'edge.request_time_seconds',
  ]) {
    assert.match(
      Object.values(config.trafficAnalytics.monitoringSelectors).join('\n'),
      new RegExp(metricName.replace('.', '\\.')),
    );
  }
  assert.deepEqual(config.trafficAnalytics.privacy, {
    rawIpInLogs: true,
    rawUserAgentInLogs: true,
    rawUrlInLogs: true,
    rawFieldsInMetricLabels: false,
    persistentClientState: false,
  });
  assert.match(monitoringDocs, /browser_like.*known_bot.*synthetic.*unknown/s);
  assert.doesNotMatch(monitoringDocs, /provision:cdn-raw-logs|Cloud CDN raw logs →/i);
});

test('traffic runtime errors page through the shared multialert and legacy stateful widgets are removed', () => {
  const runtimeErrors = config.dashboard.runtimeErrors;
  const criticalRuntimeAlert = config.alerts.find(alert => alert.id === 'zvenfit_function_runtime_errors');

  assert.equal(runtimeErrors.title, 'Cloud Functions: ошибки');
  assert.match(runtimeErrors.metricSelector, /name="functions_errors"/);
  assert.match(runtimeErrors.metricSelector, /zvenfit-telegram-lead/);
  assert.match(runtimeErrors.metricSelector, /zvenfit-fitbase-schedule/);
  assert.match(runtimeErrors.metricSelector, /zvenfit-site-traffic/);
  assert.equal(runtimeErrors.pagingAlert, true);
  assert.deepEqual(runtimeErrors.decomposeBy, ['resource_id']);
  assert.match(criticalRuntimeAlert.metricSelector, /zvenfit-site-traffic/);
  assert.deepEqual(config.dashboard.trafficWidgets, [
    'Cloud CDN: запросы',
    'Cloud CDN: HTTP-статусы',
    'Просмотры страниц за 5 минут',
    'Просмотры страниц по классам трафика',
  ]);
  assert.deepEqual(config.dashboard.removeTrafficWidgets, [
    'Трафик: запросы по классам',
    'Трафик: технические сессии людей',
  ]);
  assert.match(monitoringDocs, /zvenfit-site-traffic.*zvenfit_function_runtime_errors/is);
});

test('every log selector is isolated by repository and environment', () => {
  const functionLogMetrics = config.logMetrics.filter(metric => metric.sourceType === 'serverless-functions-log');

  assert.equal((monitoringDocs.match(/application="zvenfit-frontend"/g) || []).length >= 8, true);
  assert.equal((monitoringDocs.match(/environment="production"/g) || []).length >= 8, true);
  assert.match(smokeScript, /APPLICATION_NAME="zvenfit-frontend"/);
  assert.match(smokeScript, /MONITORING_ENVIRONMENT="\$\{NODE_ENV:-production\}"/);
  assert.match(monitoringDocs, /service="logging_aggregates"/);
  assert.doesNotMatch(monitoringDocs, /[,{]\s*application="zvenfit-frontend"/);
  assert.doesNotMatch(monitoringDocs, /[,{]\s*environment="production"/);

  // Records in __serverless-functions__ carry no meta.* labels: the production project and exactly one cloud function
  // ID isolate the site and the environment. A glob or a second condition on a label would not.
  assert.ok(functionLogMetrics.some(metric => metric.id === 'zvenfit_schedule_runtime_errors_1m'));
  assert.ok(functionLogMetrics.some(metric => metric.id === 'zvenfit_schedule_client_cancellations_5m'));
  for (const metric of functionLogMetrics) {
    const conditions = parseLogSelector(metric.selector);
    for (const [label, value] of [
      ['project', config.project],
      ['cluster', 'default'],
      ['service', '__serverless-functions__'],
      ['resource_id', undefined],
      ['source', undefined],
    ]) {
      const matches = conditions.filter(item => item.label === label);
      assert.equal(matches.length, 1, `${metric.id}: ${matches.length} conditions on ${label}`);
      assert.equal(matches[0].operator, '=', `${metric.id}: ${label}${matches[0].operator}`);
      if (value !== undefined) assert.equal(matches[0].value, value, `${metric.id}: ${label}`);
    }
    assert.match(conditions.find(item => item.label === 'resource_id').value, /^[a-z0-9]{20}$/, metric.id);
    assert.match(conditions.find(item => item.label === 'source').value, /^(user|system)$/, metric.id);
  }
});

test('native dashboard import and manual resource provisioning are explicit', () => {
  assert.deepEqual(config.provisioning, {
    dashboard: 'native-json-import',
    logMetrics: 'manual-console',
    notificationChannels: 'manual-console',
    alerts: 'manual-console',
    reason:
      'The dashboard uses Monium native JSON export/import; log metrics, alert rules and notification channels remain console-managed',
  });
  assert.deepEqual(config.notificationChannels, [
    {
      id: 'zvenfit_telegram_alerts',
      name: 'ZvenFit · production · Telegram',
      method: 'telegram',
      recipient: 'cloud-account',
      sendScreenshot: true,
    },
    {
      id: 'zvenfit_email_alerts',
      name: 'ZvenFit · production · Email',
      method: 'email',
      recipient: 'cloud-account',
    },
  ]);
  assert.deepEqual(config.notificationPolicy, {
    channelIds: ['zvenfit_telegram_alerts', 'zvenfit_email_alerts'],
    statuses: ['ALARM', 'WARNING', 'OK'],
    repeatMinutes: 30,
  });
});

test('monitoring smoke script requires confirmation and covers every application log metric', () => {
  assert.match(smokeScript, /\$\{1:-\}.*--confirm/);

  for (const metric of config.logMetrics.filter(item => item.synthetic !== false)) {
    assert.equal(
      metric.events.some(event => new RegExp(`\\b${event}\\b`).test(smokeScript)),
      true,
      `${metric.id} is missing from smoke test`,
    );
  }

  assert.match(smokeScript, /reason\\?":\\?"rate_limit/);
  assert.match(smokeScript, /synthetic Fitbase event intentionally exercises the production Fitbase alert/);
});


test('recovered YDB latency and retries are email diagnostics without repeated paging', () => {
  for (const id of ['zvenfit_ydb_retries', 'zvenfit_slow_ydb_operations']) {
    const alert = config.alerts.find(item => item.id === id);
    assert.deepEqual(alert.notificationChannelIds, ['zvenfit_email_alerts']);
    assert.equal(alert.level, 'INFO');
    assert.equal(alert.repeatMinutes, 0);
  }
});

test('repeated deferred passes page independently of OTLP and successful heartbeats', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_retry_worker_deferred');
  const metric = config.logMetrics.find(item => item.id === alert.metricId);
  assert.deepEqual(metric.events, ['retry_worker_deferred']);
  assert.equal(metric.window, '1m');
  assert.equal(metric.aggregation, 'count');
  assert.equal(alert.aggregation, 'sum');
  assert.equal(alert.window, '10m');
  assert.equal(alert.delay, '3m');
  assert.equal(alert.noData, 'OK');
  assert.equal(alert.alarm, 2.5);
  assert.equal(alert.operator, '>');
  assert.deepEqual(alert.notificationChannelIds, config.notificationPolicy.channelIds);
  for (const count of [0, 1, 2]) assert.equal(count > alert.alarm, false);
  for (const count of [3, 5, 10]) assert.equal(count > alert.alarm, true);
  const storage = config.logMetrics.find(item => item.id === 'zvenfit_lead_storage_errors_1m');
  assert.deepEqual(storage.events, ['lead_storage_error', 'telegram_delivery_retry_error']);
});
