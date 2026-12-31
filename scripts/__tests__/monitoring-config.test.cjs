'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  parseSelector,
  querySelectors,
  repeatedLabels,
  exactLabelValue,
} = require('../lib/monium-selector.cjs');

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

// «Состояние production» must list every production alert of the club and nothing else (#120).
// The selector is parsed into `label = "value"` filters: exactly application, environment and id,
// each once. The id allowlist bounds the zone and is compared with config.alerts as a set, so a
// foreign ID, a missing or duplicate alert, an extra filter (`id =~ …`, `service = …`) or a missing
// one fails. Live exports from the Monium JSON editor also carry `alertList.widgetScope: "projectId"`
// and an outer `widget: "alertList"` (the first export on 16.08 and the live exports of 07.12 had
// them); on 08.12 the zone showed only the club alerts, so their presence is allowed, but when present
// they must agree with the widget: outer `widget` is "alertList", the scope is the club project.
// All tiles stay on one page (`pageSize` from config) and a multi-alert stays one tile (`groupMultiAlert`).
const statusZoneExpectedIds = () => config.alerts.map(alert => `${config.project}_${alert.id}`);

function statusZoneFilters(selectors) {
  const body = /^\{(.*)\}$/s.exec(selectors.trim())?.[1];
  assert.ok(body, `status zone selector is not a {…} filter list: ${selectors}`);
  const filters = new Map();
  for (const part of body.split(',')) {
    const filter = /^\s*([\w.]+)\s*=\s*"([^"]*)"\s*$/.exec(part);
    assert.ok(filter, `status zone selector has an unsupported filter: ${part.trim()}`);
    assert.ok(!filters.has(filter[1]), `status zone selector repeats the ${filter[1]} filter`);
    filters.set(filter[1], filter[2]);
  }
  return filters;
}

function assertStatusZoneMatchesConfig(selectors) {
  const { id, ...scope } = Object.fromEntries(statusZoneFilters(selectors));
  assert.deepEqual(scope, { application: 'zvenfit-frontend', environment: 'production' });
  assert.ok(id !== undefined, 'status zone selector has no id filter');
  const ids = id.split('|');
  assert.equal(new Set(ids).size, ids.length, 'status zone allowlist has duplicate alert IDs');
  assert.deepEqual([...ids].sort(), statusZoneExpectedIds().sort());
}

function assertStatusZoneWidget(widget) {
  const { alertList } = widget;
  if ('widget' in widget) assert.equal(widget.widget, 'alertList', 'status zone outer widget type is not alertList');
  assert.equal(alertList.projectId, config.project, 'status zone widget reads another project');
  if ('widgetScope' in alertList) assert.equal(alertList.widgetScope, 'projectId');
  assert.equal(alertList.pageSize, config.dashboard.alertOverview.pageSize, 'status zone tiles do not fit one page');
  assert.ok(alertList.pageSize >= config.alerts.length);
  assert.equal(alertList.groupMultiAlert, true, 'status zone splits multi-alerts into tiles');
  assert.deepEqual(
    { groupByLabels: alertList.groupByLabels, allLabelsGrouping: alertList.allLabelsGrouping },
    { groupByLabels: [], allLabelsGrouping: false },
    'status zone groups tiles by labels',
  );
  assertStatusZoneMatchesConfig(alertList.selectors);
}

test('status zone widget check accepts the live export fields and rejects inconsistent ones', () => {
  const base = dashboardExport.widgets.find(widget => widget.alertList);
  const variant = mutate => {
    const copy = structuredClone(base);
    mutate(copy);
    return copy;
  };
  assertStatusZoneWidget(
    variant(widget => {
      widget.widget = 'alertList';
      widget.alertList.widgetScope = 'projectId';
    }),
  );
  for (const [name, invalid] of Object.entries({
    'outer widget text': variant(widget => (widget.widget = 'text')),
    'another project': variant(widget => (widget.alertList.projectId = 'folder__another')),
    'no project': variant(widget => delete widget.alertList.projectId),
    'another widgetScope': variant(widget => (widget.alertList.widgetScope = 'folderId')),
    'pageSize 1': variant(widget => (widget.alertList.pageSize = 1)),
    'groupMultiAlert off': variant(widget => (widget.alertList.groupMultiAlert = false)),
  })) {
    assert.throws(() => assertStatusZoneWidget(invalid), assert.AssertionError, name);
  }
});

test('status zone check rejects foreign, missing or duplicate alert IDs and extra filters', () => {
  const expected = statusZoneExpectedIds();
  const selectors = (ids, extra = '') =>
    `{application = "zvenfit-frontend", environment = "production", id = "${ids.join('|')}"${extra}}`;

  assertStatusZoneMatchesConfig(selectors([...expected].reverse()));
  for (const [name, invalid] of Object.entries({
    'foreign zfe_ ID': selectors([...expected, `${config.project}_zfe_retry_worker_heartbeat`]),
    'foreign zvenfit_estetika_ ID': selectors([
      ...expected.slice(1),
      `${config.project}_zvenfit_estetika_storage_errors`,
    ]),
    'missing ID': selectors(expected.slice(1)),
    'duplicate ID': selectors([...expected, expected[0]]),
    'extra id =~ filter': selectors(expected, ', id =~ ".*"'),
    'extra service filter': selectors(expected, ', service = "zvenfit-lead-intake"'),
    'no id filter': '{application = "zvenfit-frontend", environment = "production"}',
  })) {
    assert.throws(() => assertStatusZoneMatchesConfig(invalid), assert.AssertionError, name);
  }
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

  for (const [index, widget] of dashboardExport.widgets.entries()) {
    const bodies = ['text', 'title', 'alertList', 'multiSourceChart'].filter(key => key in widget);
    assert.equal(bodies.length, 1, `widget ${index} has bodies: ${bodies.join(', ') || 'none'}`);
    if ('widget' in widget) assert.equal(widget.widget, bodies[0], `widget ${index} type differs from its body`);
  }
  const alertListWidgets = dashboardExport.widgets.filter(widget => widget.alertList);
  assert.equal(alertListWidgets.length, 1);
  const alertList = alertListWidgets[0];
  assert.equal(alertList.alertList.title, config.dashboard.alertOverview.title);
  assertStatusZoneWidget(alertList);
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

// Mandatory labels of a log-aggregate query: each must occur exactly once, as an equality (`=` or `==`) with
// the expected value (undefined — any value). Conditions are ANDed: name="X" with name!="X" matches nothing.
function mandatoryLabelProblems(conditions, expected) {
  const problems = [];
  for (const [label, value] of Object.entries(expected)) {
    const matches = conditions.filter(item => item.label === label);
    if (matches.length !== 1) {
      problems.push(`${label}: ${matches.length} conditions, expected exactly one`);
    } else if (!['=', '=='].includes(matches[0].operator)) {
      problems.push(`${label}: operator ${matches[0].operator}, expected =`);
    } else if (value !== undefined && matches[0].value !== value) {
      problems.push(`${label}: ${matches[0].value}, expected ${value}`);
    }
  }
  return problems;
}

// Monium `=` value: a glob with `*`, `?` and `|` alternatives over the whole value.
function globMatches(pattern, value) {
  return pattern.split('|').some(alternative => {
    const source = alternative
      .replace(/[.+^${}()[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    return new RegExp(`^${source}$`, 's').test(value);
  });
}

const AGGREGATE_LABELS = ['project', 'cluster', 'service', 'name'];
const logMetricsById = new Map(config.logMetrics.map(metric => [metric.id, metric]));

// Problems of one selector of a chart or alert query. A selector reads log aggregates when any value of its
// `name` conditions is a log metric id, whatever its `service` says: service="default" next to a known
// aggregate name is a broken aggregate query, not a query to skip. An alert names its aggregate in metricId,
// so its selector is checked even when both its name and its service were changed. Every label other than
// project, cluster, service and name must be emitted by the grouping of each aggregate it reads
// (version_id="never" on an aggregate without that grouping matches nothing) and be an exact equality.
// No label may repeat (repeatedLabels).
function selectorProblems(conditions, { metricIds } = {}) {
  const problems = repeatedLabels(conditions);
  const names = conditions.filter(item => item.label === 'name').flatMap(item => item.value.split('|'));
  const service = conditions.find(item => item.label === 'service')?.value || '';
  const aggregates = names.filter(name => logMetricsById.has(name));
  if (!metricIds && aggregates.length === 0 && !service.split('|').includes('logging_aggregates')) return problems;

  problems.push(
    ...mandatoryLabelProblems(conditions, {
      project: config.project,
      cluster: 'default',
      service: 'logging_aggregates',
      name: undefined,
    }),
  );
  for (const name of names.filter(item => !logMetricsById.has(item))) {
    problems.push(`name: ${name} is not a log metric in monitoring.config.json`);
  }
  if (
    metricIds &&
    (names.length !== metricIds.length ||
      new Set(names).size !== names.length ||
      names.some(name => !metricIds.includes(name)))
  ) {
    problems.push(`name: ${names.join('|')}, expected ${metricIds.join('|')}`);
  }
  for (const condition of conditions.filter(item => !AGGREGATE_LABELS.includes(item.label))) {
    const { label } = condition;
    // Only exact equalities, as in every current query: resource_id>0 casts a cloud ID to a number and fails,
    // resource_id="-" keeps only series without the label, a glob widens the filter.
    const { value, error } = exactLabelValue([condition], label);
    if (error) problems.push(error);
    for (const name of aggregates) {
      const metric = logMetricsById.get(name);
      if (!(metric.grouping || []).includes(label)) {
        problems.push(`${label}: ${name} does not emit it in grouping`);
      }
      // The aggregate keeps only records matching its filter on this label: another value reads nothing
      // (owner's reviews of e7eac91 and 45ec783). Aggregates without their own selector also inherit the
      // shared source labels (meta.application, meta.environment).
      const filters = metric.selector ? metric.filters || {} : { ...config.source.labels, ...metric.filters };
      const pattern = filters[label];
      if (value !== undefined && pattern !== undefined && !globMatches(pattern, value)) {
        problems.push(`${label}="${value}": ${name} keeps only ${label}="${pattern}"`);
      }
    }
  }
  return problems;
}

// Every chart target with its position: two charts may share one query text.
function dashboardTargets(dashboard) {
  return dashboard.widgets.flatMap((widget, widgetIndex) =>
    (widget.multiSourceChart?.targets || []).map((target, targetIndex) => ({
      title: widget.multiSourceChart.title,
      target,
      widgetIndex,
      targetIndex,
    })),
  );
}

function dashboardProblems(dashboard) {
  return dashboardTargets(dashboard).flatMap(({ title, target }) =>
    querySelectors(target.query || '').flatMap(conditions =>
      selectorProblems(conditions).map(problem => `${title}: ${problem}`),
    ),
  );
}

// The log aggregates an alert reads: metricId, or metricIds when it reads several series (#124).
function alertMetricIds(alert) {
  return (alert.metricIds || [alert.metricId]).filter(id => logMetricsById.has(id));
}

function alertProblems(alert) {
  const ids = alertMetricIds(alert);
  const metricIds = ids.length > 0 ? ids : undefined;
  const problems = querySelectors(alert.metricSelector).flatMap(conditions =>
    selectorProblems(conditions, { metricIds }),
  );
  if (alert.metricIds) {
    if (alert.metricId !== undefined) problems.push('metricId and metricIds are mutually exclusive');
    if (ids.length < 2 || ids.length !== alert.metricIds.length) {
      problems.push('metricIds must list at least two known log aggregates');
    }
  }
  for (const label of alert.decomposeBy || []) {
    for (const id of ids) {
      if (!(logMetricsById.get(id).grouping || []).includes(label)) {
        problems.push(`decomposeBy ${label}: ${id} does not emit it in grouping`);
      }
    }
  }
  return problems;
}

test('selector parser reads every documented operator and rejects what it cannot read', () => {
  assert.deepEqual(
    parseSelector(`{a="x", b == 'y', c!=*"z", d>0, e<=1k, f=~"r.*", g!~"s", h!=="t", i=*"u", j>=2, k<3, l!=-}`).map(
      ({ label, operator, value }) => `${label}${operator}${value}`,
    ),
    ['a=x', 'b==y', 'c!=*z', 'd>0', 'e<=1k', 'f=~r.*', 'g!~s', 'h!==t', 'i=*u', 'j>=2', 'k<3', 'l!=-'],
  );
  for (const broken of ['', '{}', '{a}', '{a="x"', '{a="x"} b', '{a="x" b="y"}', '{a=}', '{a="x\\"y"}', 'a="x"']) {
    assert.throws(() => parseSelector(broken), /monium selector/, broken);
  }
  // A backslash fails even outside an escaped quote (RE2 \d): fail closed, in this suite and in the deploy check.
  assert.throws(() => parseSelector('{a=~"\\d+"}'), /escaped strings are not supported/);
  assert.deepEqual(
    querySelectors('histogram_percentile(95, {a="x"})').map(item => item.length),
    [1],
  );
  assert.deepEqual(
    querySelectors('{a="x", b="y"} / {c="z"}').map(item => item.length),
    [2, 1],
  );
  assert.deepEqual(repeatedLabels(parseSelector('{a="x", b="y", a!="x"}')), ['a: 2 conditions']);
  assert.deepEqual(exactLabelValue(parseSelector('{r="id"}'), 'r'), { value: 'id' });
  assert.deepEqual(exactLabelValue(parseSelector('{r=="id*"}'), 'r'), { value: 'id*' });
  for (const selector of ['{r="id*"}', '{r="a|b"}', '{r="-"}', '{r=id}', '{r!="id"}', '{r="id", r>0}', '{s="x"}']) {
    assert.ok(exactLabelValue(parseSelector(selector), 'r').error, selector);
  }
});

test('mandatory label check rejects contradictory, duplicated and non-equality conditions', () => {
  const expected = { project: 'p', cluster: 'default', service: 'logging_aggregates', name: 'X' };
  const parts = Object.entries(expected).map(([label, value]) => `${label}="${value}"`);
  const check = list => mandatoryLabelProblems(parseSelector(`{${list.join(', ')}}`), expected);
  assert.deepEqual(check(parts), []);
  assert.deepEqual(check(parts.map(item => item.replace('="', '=="'))), []);
  for (const extra of [
    'name!="X"',
    'name="X"',
    'project!="p"',
    'cluster=~"def.*"',
    'service!=*"aggregates"',
    "name!=='X'",
  ]) {
    assert.notDeepEqual(check([...parts, extra]), [], extra);
  }
  for (const [index, [label, value]] of Object.entries(expected).entries()) {
    assert.notDeepEqual(check(parts.filter((_, i) => i !== index)), [], `no ${label}`);
    const replaced = replacement => parts.map((item, i) => (i === index ? replacement : item));
    assert.notDeepEqual(check(replaced(`${label}=~"${value}"`)), [], `${label}=~`);
    assert.deepEqual(check(replaced(`${label}="other"`)), [`${label}: other, expected ${value}`]);
  }
});

test('every log-aggregate chart reads the aggregate service and filters only by labels it emits', () => {
  assert.deepEqual(dashboardProblems(dashboardExport), []);
  // The checked charts are the ones naming a log metric, not the ones that already say logging_aggregates.
  const aggregateCharts = dashboardTargets(dashboardExport).filter(({ target }) =>
    querySelectors(target.query).some(conditions =>
      conditions.some(item => item.label === 'name' && item.value.split('|').some(name => logMetricsById.has(name))),
    ),
  );
  // Exact count: a chart that loses both its log metric name and its service drops out of the selection above,
  // and only the count notices. A dashboard change that adds or removes such a chart updates it.
  // The page-views tile counts twice: the value and the start time of its five-minute bucket.
  assert.equal(aggregateCharts.length, 10, aggregateCharts.map(({ title }) => title).join('; '));

  // Owner's review of 6efe92a: both edits left the old test green. Each must fail on every aggregate chart.
  const mutate = (index, change) => {
    const copy = structuredClone(dashboardExport);
    const { widgetIndex, targetIndex } = aggregateCharts[index];
    const target = copy.widgets[widgetIndex].multiSourceChart.targets[targetIndex];
    target.query = change(target.query);
    return dashboardProblems(copy);
  };
  for (const index of aggregateCharts.keys()) {
    const { title } = aggregateCharts[index];
    for (const [name, change] of [
      ['service="default"', query => query.replace(/service\s*=\s*"logging_aggregates"/, 'service="default"')],
      ['version_id="never"', query => query.replace(/\}/g, ', version_id="never"}')],
      ['resource_id>0', query => query.replace(/\}/g, ', resource_id>0}')],
      ['resource_id="-"', query => query.replace(/\}/g, ', resource_id="-"}')],
      ['repeated name', query => query.replace(/\}/g, ', name!="zvenfit_leads_persisted_5m"}')],
      ['unknown name', query => query.replace(/name\s*=\s*"/, 'name="zvenfit_missing_5m|')],
    ]) {
      assert.notDeepEqual(mutate(index, change), [], `${title}: ${name}`);
    }
    // A value the aggregate filters out (owner's reviews of e7eac91 and 45ec783): its own filter and the
    // inherited source label, on every chart that filters them.
    for (const [label, from, to] of [
      ['meta.service', 'zvenfit-lead-intake', 'zvenfit-fitbase-schedule'],
      ['meta.environment', 'production', 'staging'],
    ]) {
      const pattern = new RegExp(`${label.replace('.', '\\.')}\\s*=\\s*"${from}"`);
      if (pattern.test(aggregateCharts[index].target.query)) {
        const outside = query => query.replace(pattern, `${label} = "${to}"`);
        assert.notDeepEqual(mutate(index, outside), [], `${title}: ${label} outside the aggregate filter`);
      }
    }
  }
  assert.deepEqual(
    ['zvenfit-lead-intake', '*', 'a|b*'].map((pattern, index) => globMatches(pattern, ['zvenfit-lead-intake', 'x', 'bc'][index])),
    [true, true, true],
  );
  assert.equal(globMatches('zvenfit-lead-intake', 'zvenfit-fitbase-schedule'), false);
  assert.equal(globMatches('a.c', 'abc'), false);
});

test('alerts over log aggregates read their own aggregate and filter only by labels it emits', () => {
  for (const alert of config.alerts.filter(item => item.metricSelector)) {
    assert.deepEqual(alertProblems(alert), [], `${alert.id}: ${alert.metricSelector}`);
  }
  // Owner's review of 6efe92a: a contradiction on a grouped label passed.
  const grouped = config.alerts.find(item => item.id === 'zvenfit_monium_metrics_failures');
  for (const extra of [
    'meta.service!="zvenfit-lead-intake"',
    'meta.service="other"',
    'resource_id>0',
    'version_id="never"',
    'name!="zvenfit_monium_metrics_failures_5m"',
  ]) {
    const alert = { ...grouped, metricSelector: grouped.metricSelector.replace(/\}$/, `, ${extra}}`) };
    assert.notDeepEqual(alertProblems(alert), [], extra);
  }
  assert.notDeepEqual(
    alertProblems({
      ...grouped,
      metricSelector: grouped.metricSelector.replace('cluster="default"', 'cluster="other"'),
    }),
    [],
  );
  // Ungrouped aggregate (#124): it emits no meta.* labels, the old filters would match no series.
  const ungrouped = config.alerts.find(item => item.id === 'zvenfit_lead_storage_errors');
  const withMeta = ungrouped.metricSelector.replace(/\}$/, ', meta.service="zvenfit-lead-intake"}');
  assert.notDeepEqual(alertProblems({ ...ungrouped, metricSelector: withMeta }), []);
  assert.notDeepEqual(alertProblems({ ...grouped, decomposeBy: ['version_id'] }), []);
  const otherService = grouped.metricSelector.replace(
    'meta.service="zvenfit-lead-intake"',
    'meta.service="zvenfit-fitbase-schedule"',
  );
  assert.notDeepEqual(alertProblems({ ...grouped, metricSelector: otherService }), []);
  const otherEnvironment = grouped.metricSelector.replace(
    'meta.environment="production"',
    'meta.environment="staging"',
  );
  assert.notDeepEqual(alertProblems({ ...grouped, metricSelector: otherEnvironment }), []);
  // Another aggregate's name, and both markers of an aggregate query gone: metricId still names the aggregate.
  const sibling = config.logMetrics.find(item => item.id !== grouped.metricId).id;
  for (const metricSelector of [
    grouped.metricSelector.replace(/name="[^"]+"/, `name="${sibling}"`),
    grouped.metricSelector
      .replace('service="logging_aggregates"', 'service="default"')
      .replace(/name="([^"]+)"/, 'name="$1*"'),
  ]) {
    assert.notDeepEqual(alertProblems({ ...grouped, metricSelector }), [], metricSelector);
  }

  // An alert over two aggregates (#124): its query must read exactly the aggregates in metricIds.
  const schedule = config.alerts.find(item => item.id === 'zvenfit_schedule_runtime_errors');
  assert.deepEqual(alertProblems(schedule), []);
  const [first, second] = schedule.metricIds;
  assert.deepEqual(alertProblems({ ...schedule, metricIds: [second, first] }), []);
  for (const metricSelector of [
    schedule.metricSelector.replace(second, first),
    schedule.metricSelector.replace('|zvenfit_schedule_error_fields_1m', ''),
    schedule.metricSelector.replace('zvenfit_schedule_error_fields_1m', 'zvenfit_schedule_client_cancellations_5m'),
  ]) {
    assert.notDeepEqual(alertProblems({ ...schedule, metricSelector }), [], metricSelector);
  }
  assert.notDeepEqual(alertProblems({ ...schedule, metricIds: [first, second, 'unknown'] }), []);
  assert.notDeepEqual(alertProblems({ ...schedule, metricId: first }), []);
  assert.notDeepEqual(alertProblems({ ...schedule, decomposeBy: ['resource_id'] }), []);
});

test('log metric selectors filter each label once and only by labels verified for their source', () => {
  // Labels of the current pinned selectors, all found in raw logs of their source. Conditions are ANDed: a typo or
  // a label the source does not write (sourse="user") matches nothing and noData: OK hides it. A new label is
  // added here once its records are found in raw logs.
  const verifiedLabels = {
    // level: system lines of the schedule function, the 25.11 cancellation found with source="system", level="ERROR" (#123).
    'serverless-functions-log': [
      'project',
      'cluster',
      'service',
      'resource_id',
      'source',
      'level',
      'message',
      // Checked in search and in a counter on staging, 22.12.2026 (#121).
      'meta.stream_name',
    ],
    'platform-runtime': ['project', 'cluster', 'service', 'resource_type', 'resource_id', 'level', 'message'],
  };
  const unverified = metric =>
    parseSelector(metric.selector)
      .map(item => item.label)
      .filter(label => !(verifiedLabels[metric.sourceType] || []).includes(label));
  for (const metric of config.logMetrics.filter(item => item.selector)) {
    assert.deepEqual(repeatedLabels(parseSelector(metric.selector)), [], metric.id);
    assert.deepEqual(unverified(metric), [], metric.id);
  }
  const fitbase = config.logMetrics.find(item => item.id === 'zvenfit_fitbase_errors_5m');
  assert.deepEqual(repeatedLabels(parseSelector(fitbase.selector.replace(/\}$/, ', source!="user"}'))), [
    'source: 2 conditions',
  ]);
  assert.deepEqual(unverified({ ...fitbase, selector: fitbase.selector.replace('source=', 'sourse=') }), ['sourse']);
});

test('log metrics preserve the live taxonomy required to isolate products and functions', () => {
  const applicationGrouping = ['meta.application', 'meta.environment', 'meta.service', 'resource_id'];
  const applicationMetricIds = [
    'zvenfit_lead_storage_errors_1m',
    'zvenfit_telegram_delivery_failed_1m',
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
    const hasLogMetric = (alert.metricIds || [alert.metricId]).some(id => id && metricIds.has(id));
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
  const logAlerts = config.alerts.filter(alert => (alert.metricIds || [alert.metricId]).some(id => metricIds.has(id)));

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
const SCHEDULE_ERROR_FIELDS_SELECTOR =
  '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level!="ERROR", message=*"errorType|errorMessage"}';
const SCHEDULE_CANCELLATION_SELECTOR =
  '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="system", level="ERROR", message=*"Code: 499"}';

// Conditions of a Monium log selector with the meaning the schedule selectors rely on (#123): `=` — glob over the
// whole value (`*`, `?`, alternatives `a|b`; the docs do not state its letter case, the model compares exactly and no
// assertion relies on it), `!=` — its negation, `=*` — substring in any letter case, `!=*` — its negation. In `=*`
// the model reads `|` as alternative substrings. On the stand 18.12.2026 (#124) a copy with
// message=*"errorType|errorMessage" counted lines with both fields and without that literal text, so `|` is not a
// literal; that one field is enough is an assumption of the model, not observed. Any other operator,
// quoting or token fails the parse, and so does `=*` outside message and meta.* or with a `*`/`?` glob or a `|` in
// `!=*` (not modelled).
function parseLogSelector(selector) {
  const body = /^\{(.*)\}$/s.exec(selector)?.[1];
  if (body === undefined) throw new Error(`not a log selector: ${selector}`);
  const conditions = [];
  for (let rest = body; rest.trim() !== ''; ) {
    const match = /^\s*([\w.-]+)\s*(!=\*|=\*|!=|=)\s*"([^"]*)"\s*(?:,|$)/.exec(rest);
    if (!match) throw new Error(`unsupported condition in ${selector}: ${rest.trim()}`);
    const [, label, operator, value] = match;
    if (
      operator.endsWith('*') &&
      (!/^(message|meta\..+)$/.test(label) || /[*?]/.test(value) || (operator === '!=*' && value.includes('|')))
    ) {
      throw new Error(`substring condition outside the model in ${selector}: ${rest.trim()}`);
    }
    conditions.push({ label, operator, value });
    rest = rest.slice(match[0].length);
  }
  return conditions;
}

// Whether a log record (its labels, message included) matches the selector. A label the record lacks fails the
// check: the records below carry every label the selectors read.
function matchesLogSelector(selector, record) {
  return parseLogSelector(selector).every(({ label, operator, value }) => {
    if (!Object.hasOwn(record, label)) throw new Error(`the record has no label ${label}`);
    const contains = value
      .split('|')
      .some(part => record[label].toLowerCase().includes(part.toLowerCase()));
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
  const errorFieldsMetric = config.logMetrics.find(metric => metric.id === 'zvenfit_schedule_error_fields_1m');

  // The runtime alert keeps the console text verbatim (spaces around "="), so match on the compacted form.
  const generalRuntimeSelector = generalRuntimeAlert.metricSelector.replace(/ = /g, '=');
  assert.match(generalRuntimeSelector, /name="functions_errors"/);
  assert.match(generalRuntimeSelector, /resource_id="zvenfit-telegram-lead\|/);
  assert.match(generalRuntimeSelector, /zvenfit-fitbase-schedule/);
  assert.match(generalRuntimeSelector, /zvenfit-site-traffic/);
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
  assert.doesNotMatch(generalRuntimeSelector, /cdn-analytics/);
  assert.doesNotMatch(generalRuntimeSelector, /resource_id="d4e/);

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
  // The second branch (#124): system lines of any level but ERROR with the error fields of the platform. On the stand
  // 14.12.2026 a timeout and an out-of-memory stop wrote only such INFO lines, without a system ERROR.
  assert.deepEqual(errorFieldsMetric, {
    id: 'zvenfit_schedule_error_fields_1m',
    sourceType: 'serverless-functions-log',
    selector: SCHEDULE_ERROR_FIELDS_SELECTOR,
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
    // Two series without a sum, max over 5 minutes, relaxed policy application (#124, B2 on the stand 18.12.2026):
    // under the strict one an empty series of the other branch turns the evaluation OK.
    metricIds: ['zvenfit_schedule_runtime_errors_1m', 'zvenfit_schedule_error_fields_1m'],
    metricSelector:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_schedule_runtime_errors_1m|zvenfit_schedule_error_fields_1m"}',
    aggregation: 'max',
    operator: '>',
    warning: 0,
    alarm: 0.5,
    window: '5m',
    delay: '3m',
    noData: 'OK',
    relaxedPolicy: true,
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
  assert.equal(matchesLogSelector('{message=*"x|code: 499"}', line), true);
  assert.equal(matchesLogSelector('{message=*"x|y"}', line), false);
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

test('the second schedule branch counts system lines with error fields that are not system ERROR lines', () => {
  const runtime = config.logMetrics.find(item => item.id === 'zvenfit_schedule_runtime_errors_1m').selector;
  const fields = config.logMetrics.find(item => item.id === 'zvenfit_schedule_error_fields_1m').selector;
  const cancellations = config.logMetrics.find(item => item.id === 'zvenfit_schedule_client_cancellations_5m').selector;
  // Synthetic lines with made-up request IDs. On the stand (#124, 18.12.2026) a timeout wrote only an INFO line with
  // errorMessage, an out-of-memory stop wrote it next to a system ERROR, a too long response only the ERROR.
  const line = (message, labels = {}) => ({
    project: 'folder__b1ge1e4iopttj79hfdfm',
    cluster: 'default',
    service: '__serverless-functions__',
    resource_id: SCHEDULE_FUNCTION_ID,
    source: 'system',
    level: 'INFO',
    message,
    ...labels,
  });
  const withMessage = '{"errorMessage":"execution timeout exceeded","errorType":"Timeout"}';
  const RUNTIME = [true, false, false];
  const FIELDS = [false, true, false];
  const NONE = [false, false, false];
  const cases = [
    ['INFO with errorMessage and errorType', line(withMessage), FIELDS],
    // One field only: not observed on the stand, the model's reading of `|` (see parseLogSelector).
    ['INFO with errorMessage only', line('{"errorMessage":"user code crashed"}'), FIELDS],
    ['INFO with errorType only', line('{"errorType":"Error"}'), FIELDS],
    ['WARN with errorMessage', line(withMessage, { level: 'WARN' }), FIELDS],
    ['system ERROR with errorMessage', line(withMessage, { level: 'ERROR' }), RUNTIME],
    [
      'system ERROR Code: 502',
      line('ERROR RequestID: 6f1d0c2a-0000-4000-8000-000000000007 Code: 502', { level: 'ERROR' }),
      RUNTIME,
    ],
    ['system START', line('START RequestID: 6f1d0c2a-0000-4000-8000-000000000008'), NONE],
    ['application line with errorMessage', line(withMessage, { source: 'user' }), NONE],
    ['another function', line(withMessage, { resource_id: 'd4ea7c6tcac97hu62rab' }), NONE],
  ];
  for (const [name, record, expected] of cases) {
    assert.deepEqual(
      [runtime, fields, cancellations].map(selector => matchesLogSelector(selector, record)),
      expected,
      name,
    );
  }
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
  for (const metricId of [
    'zvenfit_schedule_runtime_errors_1m',
    'zvenfit_schedule_error_fields_1m',
    'zvenfit_schedule_client_cancellations_5m',
  ]) {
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
    const alert = config.alerts.find(item => (item.metricIds || [item.metricId]).includes(metricId));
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

test('lead alerts read function records through ungrouped aggregates checked on the stand', () => {
  // Stand run 29.12.2026 (#124): only the project and the function ID differ. The aggregates have no grouping, so
  // a meta.* filter in the alert would match no series and noData: OK would keep it green.
  const project = 'folder__b1ge1e4iopttj79hfdfm';
  const heartbeat = config.logMetrics.find(item => item.id === 'zvenfit_retry_worker_log_heartbeat_v2_1m');
  const functionId = heartbeat.selector.match(/resource_id="([^"]+)"/)[1];
  for (const [alertId, metricId, events] of [
    [
      'zvenfit_lead_storage_errors',
      'zvenfit_lead_storage_errors_v2_1m',
      ['lead_storage_error', 'telegram_delivery_retry_error'],
    ],
    [
      'zvenfit_permanent_telegram_failures',
      'zvenfit_telegram_delivery_failed_v2_1m',
      ['telegram_delivery_failed_permanently'],
    ],
    ['zvenfit_retry_worker_deferred', 'zvenfit_retry_worker_deferred_v2_1m', ['retry_worker_deferred']],
  ]) {
    assert.deepEqual(
      config.logMetrics.find(item => item.id === metricId),
      {
        id: metricId,
        events,
        sourceType: 'serverless-functions-log',
        selector: `{project="${project}", cluster="default", service="__serverless-functions__", source="user", message="${events.join('|')}", resource_id="${functionId}"}`,
        aggregation: 'count',
        window: '1m',
        grouping: [],
        synthetic: false,
      },
    );
    const alert = config.alerts.find(item => item.id === alertId);
    assert.equal(alert.metricId, metricId);
    assert.equal(
      alert.metricSelector,
      `{project="${project}", cluster="default", service="logging_aggregates", name="${metricId}"}`,
    );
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
  // The aggregate has no grouping, so its output series carries no meta.* labels: any meta.* filter
  // in the alert query would match nothing, and noData: OK would hide the miss.
  assert.equal(
    alert.metricSelector,
    '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_fitbase_errors_5m"}',
  );
  const { aggregation, operator, warning, alarm, window, delay, noData, notificationChannelIds } = alert;
  assert.deepEqual(
    { aggregation, operator, warning, alarm, window, delay, noData, notificationChannelIds },
    {
      aggregation: 'max',
      operator: '>',
      warning: 0,
      alarm: 0.5,
      window: '10m',
      delay: '3m',
      noData: 'OK',
      notificationChannelIds: undefined,
    },
  );
  assert.ok(monitoringDocs.includes(alert.metricSelector), 'docs/monitoring.md shows another Fitbase alert selector');

  // Selector verified on the staging stand in #122 (500 and 502: one record and one point each, 200: none);
  // only the project and the function ID differ. Records in __serverless-functions__ carry no
  // meta.application/environment/service labels, so no grouping. The synthetic smoke writes through
  // yc logging write without the function resource_id and cannot reach this aggregate.
  const metric = config.logMetrics.find(item => item.id === 'zvenfit_fitbase_errors_5m');
  assert.deepEqual(metric, {
    id: 'zvenfit_fitbase_errors_5m',
    events: ['fitbase_schedule_error', 'fitbase_schedule_misconfigured'],
    sourceType: 'serverless-functions-log',
    selector:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4e80noc1hjn2g8u0beq", source="user", message="fitbase_schedule_error|fitbase_schedule_misconfigured"}',
    aggregation: 'count',
    window: '5m',
    grouping: [],
    synthetic: false,
  });
  // The stderr fallback stays log-only (#141).
  assert.doesNotMatch(metric.selector, /log_write_failed/);
  const resourceId = selector => selector.match(/resource_id="([^"]+)"/)?.[1];
  const scheduleRuntime = config.logMetrics.find(item => item.id === 'zvenfit_schedule_runtime_errors_1m');
  assert.equal(resourceId(metric.selector), resourceId(scheduleRuntime.selector));
  assert.ok(monitoringDocs.includes(metric.selector), 'docs/monitoring.md shows another Fitbase selector');
  assert.match(source, /catch \(error\)[\s\S]*failurePolicy\.unavailableEvent[\s\S]*jsonResponse\(502/);
});

test('docs show every pinned log selector verbatim and only pinned function IDs', () => {
  const operationsDocs = fs.readFileSync(path.join(ROOT, 'docs/monitoring-operations.md'), 'utf8');
  const pinned = config.logMetrics.filter(item => item.selector);
  for (const metric of pinned) {
    assert.ok(monitoringDocs.includes(metric.selector), `docs/monitoring.md shows another ${metric.id} selector`);
  }
  const ids = new Set(pinned.map(item => item.selector.match(/resource_id="([^"]+)"/)?.[1]).filter(Boolean));
  for (const [name, text] of [
    ['docs/monitoring.md', monitoringDocs],
    ['docs/monitoring-operations.md', operationsDocs],
  ]) {
    for (const [, id] of text.matchAll(/resource_id="([a-z0-9]{20})"/g)) {
      assert.ok(ids.has(id), `${name}: resource_id="${id}" is not pinned in monitoring.config.json`);
    }
  }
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

test('page views have one total counter and one exact counter per traffic class', () => {
  const total = config.logMetrics.find(item => item.id === 'zvenfit_site_page_views_5m');
  const expected = {
    events: ['site_page_view'],
    sourceType: 'serverless-functions-log',
    aggregation: 'count',
    window: '5m',
    grouping: [],
    synthetic: false,
  };

  assert.deepEqual(total, { id: total.id, selector: total.selector, ...expected });
  assert.equal(
    total.selector,
    '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="site_page_view", resource_id="d4e78qoqhjlgnpo9l5d8"}',
  );
  for (const trafficClass of config.trafficAnalytics.trafficClasses) {
    const id = `zvenfit_site_page_views_${trafficClass}_5m`;
    assert.deepEqual(
      config.logMetrics.find(item => item.id === id),
      { id, selector: total.selector.replace(/\}$/, `, meta.stream_name="${trafficClass}"}`), ...expected },
    );
  }
  assert.equal(config.logMetrics.filter(item => item.selector?.includes('message="site_page_view"')).length, 5);
});

test('page-view charts read the total counter and the four class counters, not the empty old metric', () => {
  const target = title => {
    const widgets = dashboardExport.widgets.filter(widget => widget.multiSourceChart?.title === title);
    assert.equal(widgets.length, 1, title);
    const { targets } = widgets[0].multiSourceChart;
    assert.equal(targets.length, 1, title);
    assert.equal(targets[0].hidden, false, title);
    return Object.fromEntries(parseSelector(targets[0].query).map(({ label, value }) => [label, value]));
  };
  const output = { project: config.project, cluster: 'default', service: 'logging_aggregates' };

  const tile = dashboardExport.widgets
    .map(widget => widget.multiSourceChart)
    .find(chart => chart?.title === 'Просмотры страниц за 5 минут');
  const selector = `{project="${config.project}", service="logging_aggregates", cluster="default", name="zvenfit_site_page_views_5m"}`;
  assert.deepEqual(
    tile.targets.map(({ name, query, hidden }) => ({ name, query, hidden })),
    [
      { name: 'A', query: `alias(${selector}, "Просмотры")`, hidden: false },
      {
        name: 'B',
        query: `alias((timestamps(${selector}) + 10800) * 1000, "Начало пятиминутки, МСК")`,
        hidden: false,
      },
    ],
  );
  const [{ downsampling }] = tile.dataSources;
  assert.equal(downsampling.mode, 'gridInterval');
  assert.equal(downsampling.gridInterval, '300000');
  assert.equal(tile.visualizationSettings.aggregation, 'SERIES_AGGREGATION_LAST');
  assert.equal(tile.visualizationSettings.tilesSettings.showTitle, true);
  assert.deepEqual(
    tile.seriesOverrides.map(({ matcher, settings }) => [matcher.query.names, settings.unitFormat]),
    [[['B'], 'UNIT_DATETIME_UTC']],
  );
  assert.deepEqual(target('Просмотры страниц по классам трафика'), {
    ...output,
    name: config.trafficAnalytics.trafficClasses.map(item => `zvenfit_site_page_views_${item}_5m`).join('|'),
  });
  assert.ok(!dashboardExportText.includes('zvenfit_site_page_views_by_class_5m'));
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
  assert.equal(config.trafficAnalytics.pageViewMetricId, 'zvenfit_site_page_views_5m');
  assert.equal(config.trafficAnalytics.pageViewsChart.source, 'zvenfit_site_page_views_5m');
  assert.equal(
    config.trafficAnalytics.pageViewsChart.query,
    `{project="${config.project}", cluster="default", service="logging_aggregates", name="zvenfit_site_page_views_5m"}`,
  );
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

test('only the shared runtime-error alert and the schedule runtime alert use relaxed policy application', () => {
  // #124 (18.12.2026): relaxed policy application for zvenfit_function_runtime_errors; query, decomposition,
  // max over 5 minutes, 30 s delay, thresholds and notifications stay as they were.
  const runtimeAlert = config.alerts.find(alert => alert.id === 'zvenfit_function_runtime_errors');
  assert.equal(runtimeAlert.relaxedPolicy, true);
  assert.deepEqual(
    config.alerts.filter(alert => Object.prototype.hasOwnProperty.call(alert, 'relaxedPolicy')).map(alert => alert.id),
    ['zvenfit_function_runtime_errors', 'zvenfit_schedule_runtime_errors'],
  );
  assert.equal(
    runtimeAlert.metricSelector,
    '{project = "folder__b1ge1e4iopttj79hfdfm", service = "__serverless-functions__", cluster = "default", ' +
      'name = "functions_errors", resource_id = "zvenfit-telegram-lead|zvenfit-fitbase-schedule|zvenfit-site-traffic"}',
  );
  const { aggregation, operator, warning, alarm, window, delay, noData, level, decomposeBy, groupNotifications } =
    runtimeAlert;
  assert.deepEqual(
    { aggregation, operator, warning, alarm, window, delay, noData, level, decomposeBy, groupNotifications },
    {
      aggregation: 'max',
      operator: '>',
      warning: 0,
      alarm: 0.5,
      window: '5m',
      delay: '30s',
      noData: 'OK',
      level: 'CRITICAL',
      decomposeBy: ['resource_id'],
      groupNotifications: true,
    },
  );
  assert.deepEqual(runtimeAlert.notificationChannelIds, ['zvenfit_telegram_alerts', 'zvenfit_email_alerts']);
  assert.equal(runtimeAlert.notificationStatuses, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(runtimeAlert, 'repeatMinutes'), false);
});

// Cloud Functions metrics live in cluster="default", service="__serverless-functions__"
// (https://yandex.cloud/ru/docs/functions/metrics). The explorer does not run the old form without a cluster
// (service="serverless-functions"), and the panels on it were empty (#124, console 09.12 and 11.12.2026).
// resource_id carries the function name, not the cloud ID.
const FUNCTION_NAMES = 'zvenfit-telegram-lead|zvenfit-fitbase-schedule|zvenfit-site-traffic';
const functionMetricQuery = (name, spaced) =>
  spaced
    ? `{project = "${config.project}", cluster = "default", service = "__serverless-functions__", name = "${name}", resource_id = "${FUNCTION_NAMES}"}`
    : `{project="${config.project}", cluster="default", service="__serverless-functions__", name="${name}", resource_id="${FUNCTION_NAMES}"}`;

test('Cloud Functions panels and the runtime multialert read the platform metrics service', () => {
  const charts = dashboardExport.widgets.filter(widget => widget.multiSourceChart);
  const panels = new Map(charts.map(widget => [widget.multiSourceChart.title, widget.multiSourceChart]));
  assert.equal(panels.size, charts.length, 'chart titles are not unique');
  const expected = {
    'Cloud Functions: ошибки': 'functions_errors',
    'Cloud Functions: ограничения запуска': 'functions_throttles',
    'Cloud Functions: максимум ожидания в очереди': 'functions_max_queue_duration',
    'Cloud Functions: одновременные вызовы': 'functions_inflight',
    'Cloud Functions: максимум памяти': 'functions_max_memory',
  };
  for (const [title, name] of Object.entries(expected)) {
    const panel = panels.get(title);
    assert.ok(panel, `${title} is missing`);
    assert.deepEqual(
      panel.targets.map(target => target.query),
      [functionMetricQuery(name, true)],
      title,
    );
    // A hidden query leaves the chart as empty as the old form did.
    assert.deepEqual(panel.targets.map(target => target.hidden), [false], `${title}: hidden query`);
  }
  // Labelled seconds: the metrics reference says milliseconds, but a raw point (0.00004458) matches the REPORT
  // Queuing Duration (0.045 ms) of an isolated call of the same version only as seconds (16.12.2026,
  // docs/monitoring.md).
  assert.equal(
    panels.get('Cloud Functions: максимум ожидания в очереди').visualizationSettings.yaxisSettings.left.title,
    'с',
  );
  for (const title of [
    'Cloud Functions: максимум ожидания в очереди',
    'Cloud Functions: одновременные вызовы',
    'Cloud Functions: максимум памяти',
  ]) {
    assert.match(panels.get(title).description, /\S/, `${title} has no reading note`);
  }
  // Max Memory Used in REPORT is documented for Node.js as the reading at the start of the request, not a peak.
  assert.doesNotMatch(panels.get('Cloud Functions: максимум памяти').description, /Память одного вызова/);
  assert.match(panels.get('Cloud Functions: максимум памяти').description, /на начало выполнения запроса/);

  const runtimeAlert = config.alerts.find(alert => alert.id === 'zvenfit_function_runtime_errors');
  assert.equal(config.dashboard.runtimeErrors.metricSelector, functionMetricQuery('functions_errors', false));
  // Git keeps the alert query verbatim as the console stores it (runbook, 14.12.2026), so the drift-check compares it
  // equal; its conditions are the reference form's. docs/monitoring.md shows the same text.
  const conditions = selector =>
    parseSelector(selector)
      .map(({ label, operator, value }) => `${label}${operator}${value}`)
      .sort();
  const operationsDocs = fs.readFileSync(path.join(ROOT, 'docs/monitoring-operations.md'), 'utf8');
  const consoleQuery = /Его запрос в консоли [\d.]+:\n\n```text\n(\{[^\n]*\})\n```/.exec(operationsDocs)?.[1];
  assert.ok(consoleQuery, 'docs/monitoring-operations.md does not record the console query');
  assert.equal(runtimeAlert.metricSelector, consoleQuery);
  assert.deepEqual(conditions(runtimeAlert.metricSelector), conditions(functionMetricQuery('functions_errors', false)));
  assert.ok(monitoringDocs.includes(runtimeAlert.metricSelector), 'docs/monitoring.md shows another runtime query');
  // Rule fields compared with the console on 14.12.2026.
  const verified = ['aggregation', 'operator', 'warning', 'alarm', 'window', 'delay', 'noData', 'level'];
  assert.deepEqual(Object.fromEntries(verified.map(key => [key, runtimeAlert[key]])), {
    aggregation: 'max',
    operator: '>',
    warning: 0,
    alarm: 0.5,
    window: '5m',
    delay: '30s',
    noData: 'OK',
    level: 'CRITICAL',
  });

  // Still on the old form, outside this change: p95 (#126); trigger errors (no error series in a month, checked
  // on a stand in step 10 of #124); the throttles alert (it finds its series, see docs/monitoring.md).
  const oldForm = /service ?= ?"serverless-functions"/;
  // Every place a metric query lives: chart targets, desired-state dashboard entries, alert selectors and queries.
  const remaining = [
    ...charts.flatMap(widget =>
      widget.multiSourceChart.targets.map(target => [widget.multiSourceChart.title, target.query]),
    ),
    ...Object.entries(config.dashboard).flatMap(([key, entry]) =>
      [entry?.query, entry?.metricSelector].filter(Boolean).map(query => [`dashboard.${key}`, query]),
    ),
    ...config.alerts.flatMap(alert => [
      [alert.id, alert.metricSelector || ''],
      ...(alert.queries || []).map(query => [alert.id, query.query]),
    ]),
  ]
    .filter(([, query]) => oldForm.test(query))
    .map(([name]) => name)
    .sort();
  assert.deepEqual(remaining, [
    'Cloud Functions: длительность p95',
    'Retry-trigger и rate limiter: ошибки',
    'dashboard.functionDurationP95',
    'zvenfit_function_throttles',
    'zvenfit_retry_trigger_errors',
  ]);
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

function runSmokeWithStubCli(args = ['--confirm']) {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zvenfit-smoke-'));
  try {
    const callsFile = path.join(dir, 'calls.jsonl');
    // Stub yc: records each call's arguments and writes nothing to the cloud.
    const recorder = path.join(dir, 'record.cjs');
    fs.writeFileSync(
      recorder,
      `require('fs').appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`,
    );
    fs.writeFileSync(path.join(dir, 'yc'), `#!/bin/sh\nexec '${process.execPath}' '${recorder}' "$@"\n`, {
      mode: 0o755,
    });
    const result = spawnSync('bash', [path.join(ROOT, 'scripts/test-monitoring-alerts.sh'), ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      // Only these variables: no inherited BASH_ENV, exported shell functions (BASH_FUNC_yc%%) or YC_* credentials.
      env: { PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, NODE_ENV: 'production' },
    });
    const lines = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').split('\n') : [];
    const calls = lines.filter(Boolean).map(line => JSON.parse(line));
    return { result, calls };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('monitoring smoke script requires confirmation and writes the events of every synthetic log metric', () => {
  assert.match(smokeScript, /\$\{1:-\}.*--confirm/);

  const { result, calls } = runSmokeWithStubCli();
  assert.equal(result.status, 0, result.stderr);
  const option = (args, name) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  assert.ok(calls.length > 0);
  for (const args of calls) assert.deepEqual(args.slice(0, 2), ['logging', 'write']);
  const messages = calls.map(args => option(args, 'message'));
  const payloads = calls.map(args => JSON.parse(option(args, 'json-payload')));

  for (const metric of config.logMetrics.filter(item => item.synthetic !== false)) {
    assert.ok(
      metric.events.some(event => messages.includes(event)),
      `${metric.id} is missing from smoke test`,
    );
  }
  assert.ok(payloads.some(payload => payload.event === 'lead_submission_blocked' && payload.reason === 'rate_limit'));
  for (const payload of payloads) assert.equal(payload.synthetic, true);
  // Fitbase is covered by the stand (#122): no write may carry its events.
  assert.deepEqual(
    messages.filter(message => /^fitbase_schedule_/.test(message)),
    [],
  );
  assert.ok(payloads.every(payload => !/^fitbase_schedule_/.test(payload.event)));
  assert.ok(messages.every(Boolean), 'every yc call passes --message=<event>');
  assert.doesNotMatch(JSON.stringify(calls), /fitbase_schedule_/);
  assert.doesNotMatch(
    smokeScript.replace(/(^|\s)#.*$/gm, '$1'),
    /fitbase_schedule_/,
    'a branch not run here writes a Fitbase event',
  );
  assert.match(monitoringDocs, new RegExp(`(?<!\\d)${calls.length}\\s+синтетических записей`));

  const unconfirmed = runSmokeWithStubCli([]);
  assert.equal(unconfirmed.result.status, 2);
  assert.deepEqual(unconfirmed.calls, []);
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
  const storage = config.logMetrics.find(item => item.id === 'zvenfit_lead_storage_errors_v2_1m');
  assert.deepEqual(storage.events, ['lead_storage_error', 'telegram_delivery_retry_error']);
});

test('email-only alerts are named wherever delivery to both channels is checked', () => {
  const emailOnly = config.alerts
    .filter(alert => alert.notificationChannelIds?.join() === 'zvenfit_email_alerts')
    .map(alert => alert.id);
  assert.equal(emailOnly.length, 3);
  const operations = fs.readFileSync(path.join(ROOT, 'docs/monitoring-operations.md'), 'utf8');
  const section = (text, start, end) => {
    const from = text.indexOf(start);
    assert.notEqual(from, -1, `section not found: ${start.trim()}`);
    return text.slice(from + start.length).split(end)[0];
  };
  const sections = {
    'monitoring.md «Проверка доставки алертов»': section(monitoringDocs, '\n## Проверка доставки алертов\n', '\n## '),
    'monitoring-operations.md step 6': section(operations, '\n6. После восстановления проверить переход', '\n\n'),
    'monitoring-runbook.md Incident path': section(monitoringRunbook, '\n## Incident path\n', '\n## '),
  };
  for (const [name, text] of Object.entries(sections)) {
    for (const id of emailOnly) assert.ok(text.includes(`\`${id}\``), `${id} is missing from ${name}`);
  }
});
