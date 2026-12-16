---
type: runbook
title: ZvenFit alerts, metrics and logs runbook
updated: 2026-12-16
---

# Alerts, metrics and logs runbook

The complete tracked runbook is
[`docs/monitoring-operations.md`](../docs/monitoring-operations.md). This KB note
is the project entry point and intentionally does not duplicate every selector.

## Invariants

- Scope: `application=zvenfit-frontend`, `environment=production`.
- Components: `zvenfit-lead-intake`, `zvenfit-fitbase-schedule`, `zvenfit-site-traffic`.
- Exact function: `resource_id`.
- Runtime errors and throttling use multialerts decomposed by `resource_id`; notification
  grouping is enabled in Git but not confirmed in the console (no such field, 16.12.2026).
- Managed `functions_errors` uses `max` over `5m`: repeated `DGAUGE` samples are not
  presented as an invocation count. By threshold one failed invocation alarms when the
  point is in the window, but on 10.12.2026 a point of 1 left the alert `OK` (by the 15.12
  re-evaluation, an empty series of the previous version under the strict no-data
  policy, #124). Check the errors panel.
- Direct gauges require `application`, `environment`, `component`, and `resource_id`.
- The complete OTLP lifecycle shares one deadline of at most `5s`; timeout closes
  invocation-owned HTTP/HTTPS agents and blocks late connections and retries, and
  the warning names the failed `phase` (`collect`, `export`, `force_flush`,
  `shutdown`; YDB events use the same key with their own values, so always read
  the `phase` field together with the `event` field; in raw logs both are inside
  `meta.json_payload`);
  see the [timeout investigation](../docs/monitoring-operations.md#зависание-после-завершения-retry-worker-диагностика-28-сентября-2026).
  Logged exporter failures are counted through the independent
  `zvenfit_monium_metrics_failures_5m` log aggregate (currently empty: it reads
  `service="default"`; check raw logs).
- Exporter alert evaluates `30m`, warns after three failures, and alarms after
  six; it sends email once without Telegram or repeats, while isolated timeouts
  remain graph-only diagnostics.
- Critical retry-worker heartbeat uses the independent
  `zvenfit_retry_worker_log_heartbeat_v2_1m` aggregate (`__serverless-functions__`,
  function `resource_id`, no `meta.*`); direct OTLP heartbeat is diagnostic only.
  The previous `_1m` aggregate read `service="default"` and stayed empty. Until the alert itself
  recovers (see «Окончание ручного контроля» in the freshness check), a manual
  [freshness check](../docs/monitoring-operations.md#проверка-свежести-retry-worker)
  is proposed; its owner and frequency await approval in
  [#118](https://github.com/zvenfit/zvenfit-frontend/issues/118).
- Read-only retry-worker YDB queries recover transient session/query failures
  within one deadline; writes never opt in. The canonical recovery policy and
  module boundaries are in [backend architecture](../docs/backend-architecture.md#восстановление-чтений-ydb).
- YDB client-preparation failures record `initialization_attempts` separately from
  query/session `retry_attempts`; message-derived codes come only from a fixed safe allowlist.
- Transient YDB driver discovery uses up to three initialization attempts with
  `250ms` / `500ms` exponential backoff; permanent initialization errors fail immediately.
- Recovered YDB retries/slow queries use email diagnostics without repeats; they do not page Telegram.
- `retry_worker_deferred` means a known transient queue read could not recover in
  its budget. The next minute's timer resumes the durable outbox; no successful
  heartbeat or fabricated queue gauge is emitted. Three deferred passes in `10m`
  page via `zvenfit_retry_worker_deferred` after the `3m` ingestion delay.
- By design, missing successful passes page through the independent log
  heartbeat (`zvenfit_retry_worker_log_heartbeat_v2_1m`).
  Storage writes, permanent delivery failures and unknown runtime failures remain urgent.
- Rollback: restore the previous function version; retain the runtime, storage,
  heartbeat and backlog alerts. The new deferred metric can remain idle (`No data = OK`).
- Raw logs retain 14 days (documented; on 30.11.2026 Monium showed data from
  27.10, so the window needs re-checking).
- No Lockbox or new monitoring infrastructure without separate approval.
- CDN query masking remains out of scope while no separate raw CDN pipeline is created.
- Production smoke uses only synthetic non-personal records and requires explicit confirmation.

## Raw logs

- Open `https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs`.
- `project` alone is not an executable raw-log query in Monium. Add the required
  `service="__serverless-functions__"` label and run the query. For
  27.10–26.11.2026 there are no records in `service=default` (Monium shows no
  earlier data); application fields
  (`application`, `environment`, `service`, `event`) are one JSON string in
  `meta.json_payload`. See the ready selectors in
  [monitoring-operations](../docs/monitoring-operations.md#готовые-селекторы-raw-logs).
- Narrow by `resource_id`, `message`, `level`, `source` or a substring of
  `meta.json_payload` only when narrowing an incident.
- If the UI still says “select service”, the query has not run. If a complete
  query ran and the table is empty, expand the time range up to the raw-log
  retention window (documented as 14 days; on 30.11.2026 data from 27.10 was
  visible, so the window needs re-checking).

### Quick access

> **Stale links.** Both links below and the same two links in the first row of
> the production dashboard decode to `service="default"` with
> `meta.application` / `meta.environment` filters. Logs no longer arrive there
> and there are no separate `meta.application` / `meta.environment` labels, so
> they open an empty result and widening
> the window does not help. Use the
> [ready raw-log selectors](../docs/monitoring-operations.md#готовые-селекторы-raw-logs)
> instead; for retry-worker freshness use the production `resource_id` query in
> [the freshness check](../docs/monitoring-operations.md#проверка-свежести-retry-worker).

- [Recent production application events (INFO, one hour)][logs-info] (stale)
- [Recent production application errors (ERROR, one hour)][logs-error] (stale)

During an incident, start from a ready selector, set the alert time window
including its evaluation delay, then narrow by `resource_id`, `message` (event
name), `level`, `source`, or a substring of `meta.json_payload` (`=*"…"`) for
application fields such as `request_id` or `error_code`. Separate
`meta.service`, `meta.event`, `meta.request_id` and `meta.error_code` labels do
not exist in `__serverless-functions__`.

## Incident path

1. Open the alert and capture `service`, `resource_id`, window, and delay.
2. Check the same function on errors, throttles, queue, inflight, memory, and duration graphs.
3. Search raw logs by component and narrow by event/request/error fields.
4. Inspect the source log metric or direct/platform series.
5. Confirm the later `OK` transition and delivery to both notification methods.
   The documented exceptions are `zvenfit_monium_metrics_failures`,
   `zvenfit_ydb_retries` and `zvenfit_slow_ydb_operations`: email once, without
   Telegram or repeat delivery.

For `monium_metrics_export_error`, first check the `error_type`, `error_code` and
`duration_ms` fields in `meta.json_payload` and the
**Monium: сбои экспорта метрик** chart. By design the log-derived alert stays
observable when the direct OTLP path is degraded; while its aggregate reads
`service="default"` it is empty, so check raw logs directly.

[logs-info]: https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs?tab=logs&queries=NobwRAdghgtgpmAXGAgmANGAblANgVwWRAAcAnAewCs4BjAFwAIBeRgHTADMLcATOMgH1BAIwCMAczhi4AFgCWFEvXpUA7AE4AFp16cYHdIwDOArPNpwW7MP05R8ueoca44WOLmscAkgDkAMQB5F3h6KAA6KBISXAsoekUIbzAALw8ITnl6AFpOSgh6OAheULhwiOLzAvhClPIKXnwGJI4AXwwwLXlefggke1xTTF55YygRN14BvGGwIoAPegBZRqJB0zaAXSA&from=now-1h&to=now&columns=level%2Ctime%2Cmessage%2Chost&groupByField=level&chartType=column&linesMode=single&refresh=off
[logs-error]: https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs?tab=logs&queries=NobwRAdghgtgpmAXGAgmANGAblANgVwWRAAcAnAewCs4BjAFwAIBeRgHTADMLcATOMgH1BAIwCMAczhi4AFgCWFEvXpUA7AE4AFp16cYHdIwDOArPNpwW7MP05R8ueoca44WOLmscAogCU-AHk-F3h6KAA6KBISXAsoekUIbzAALw8ITnl6AFpOSgh6OAheULhwiOLzAvhClPIKXnwGJI4AXwwwLXlefggke1xTTF55YygRN14BvGGwIoAPegBZRqJB0zaAXSA&from=now-1h&to=now&columns=level%2Ctime%2Cmessage%2Chost&groupByField=level&chartType=column&linesMode=single&refresh=off
