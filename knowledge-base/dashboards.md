---
type: dashboard
title: ZvenFit production monitoring
updated: 2026-12-16
---

# Production monitoring dashboard

- URL: https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/dashboards/zvenfit-production-monitoring
- Native JSON snapshot: [`scripts/monitoring.dashboard.json`](../scripts/monitoring.dashboard.json).
- Purpose: production lead pipeline, Telegram delivery, Fitbase schedule, Cloud Functions, traffic, and YDB health.
- The compact alert status list («Состояние production») must show every production
  alert of the club and nothing else. Its `id` filter lists the fully-qualified IDs of all
  alerts in `scripts/monitoring.config.json`; the config test accepts only the
  `application`, `environment` and `id` filters and compares the ID set with the config.
  Live exports also carry `widgetScope: "projectId"` and an outer `widget: "alertList"`;
  after any edit check the zone on the live dashboard
  ([procedure](../docs/monitoring-operations.md#статусная-зона)).
- Reading order: alert statuses, Telegram queue and heartbeat, then application and Cloud Functions diagnostics.
- The first row contains `INFO за час` and `ERROR за час` links. They decode to
  `service="default"` with `meta.*` filters and currently open an empty result;
  use the [ready raw-log selectors](../docs/monitoring-operations.md#готовые-селекторы-raw-logs).
- Empty event graphs are normal while the corresponding alert is green. A green
  `zvenfit_schedule_runtime_errors` does not prove the schedule had no runtime
  errors: system lines are missing for some calls
  ([observation gap](../docs/monitoring.md#10-schedule-runtime-errors)).
- Slow YDB SQL pages only from `query_execute`; session acquire/create spikes
  use a separate diagnostic graph and do not page.
- Refresh interval: one minute.
- Layout grid: 36 columns. Paired charts use 18 columns each; when a section has
  an unpaired final chart, it spans all 36 columns so the section ends without
  a ragged empty area.

## Backup and restore

- Export/import path: **Dashboard settings → JSON**.
- Export with **Без diff**; restore by pasting the Git snapshot and reviewing
  **Встроенный diff** before **Применить**, then **Сохранить** (floppy icon).
- The snapshot covers only the dashboard. Alerts, log metrics and notification
  channels remain described by `scripts/monitoring.config.json` and are managed
  separately.
- After an intentional live change, reload the dashboard, export again and diff it
  against the pre-change export: expect only your change and threshold IDs; resolve any
  other difference per step 5 of the
  [procedure](../docs/monitoring-operations.md#статусная-зона) before committing the
  server-normalized JSON. Do not hand-maintain Monium-generated UUIDs.

## Taxonomy and naming

- Dashboard: `ZvenFit · production`.
- Labels: `application=zvenfit-frontend`, `environment=production`.
- Global resources use `ZvenFit · <meaning>`; graph titles inside the dashboard do not repeat the product name.
- Single-function alert rows expose exact component `service` and function
  `resource_id`; Cloud Functions multialert subalerts expose `resource_id`.
- Function widgets expose `resource_id`; runtime errors and throttling are
  decomposed by `resource_id`.
- Notification methods: `ZvenFit · production · Telegram` and `ZvenFit · production · Email`.

## Runtime visibility

- All three production functions page through the shared runtime multialert.
- All three functions are visible on the shared `functions_errors` graph.
- Schedule keeps its additional application and runtime log alerts.
- Runtime errors and throttling identify each function through a `resource_id` subalert.
- The errors, throttles, queue, inflight and max memory panels read `cluster="default"`,
  `service="__serverless-functions__"`; the old `service="serverless-functions"` form
  without a cluster left them empty. The p95 panel stays on the old form until #126.
  Queue duration is labelled in seconds: the metrics reference says milliseconds, but
  a raw point matches REPORT `Queuing Duration` of an isolated call of the same version
  only as seconds (16.12.2026: 0.045 ms in REPORT, point 0.00004458; second pair 0.052 ms
  and 0.000051949; details in `docs/monitoring.md`).
  Inflight shows fractions on averaged windows. Max memory is not the memory of one call:
  a sum per step inflates it, and on 14.12.2026 even the max per step exceeded the function
  memory (231 MB at 128 MB); mechanism not verified. REPORT does not give the peak of one
  call either: for Node.js `Max Memory Used` is documented as the reading at the start of
  request execution.
- A green runtime alert does not prove there were no error points: on 10.12.2026
  a site-traffic `functions_errors` point of 1 left the alert `OK` (by the 15.12
  re-evaluation, an empty series of the previous version under the strict no-data
  policy, #124).
  Any non-zero value on the errors panel, fractions included, is an error point.
