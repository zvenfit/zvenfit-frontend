'use strict';

/* eslint-disable no-console */

// Weekly lead → Telegram delivery report from one read-only YDB snapshot of the `leads` table.
// Input: the result of the query below copied from the YDB console (columns aligned with spaces,
// or TSV), or exported as CSV with a header.
// Output: aggregates only. No lead IDs, names, phones or payloads are printed.
//
// The Telegram history import (scripts/import-leads.cjs) writes the message date into both
// created_at and telegram_notified_at with status 'sent', so a delivered row's origin cannot be told
// from the table. Equal dates or the UUID version prove nothing. Origin comes from explicit ID lists
// prepared in the closed environment (see docs/monitoring.md, «Время доставки заявок»):
//   --import-ids <file>    lead_id of the applied import, one per line;
//   --regular-ids <file>   lead_id confirmed as regular intake, one per line;
//   --week-origin regular  the owner confirmed that the selected week has regular intake only;
//   --week-origin regular-except-import
//                          the owner confirmed that --import-ids lists every applied import, so
//                          every other row of the week is regular intake.
// Other rows are of unknown origin. Delivery shares and quantiles cover regular intake only.
//
// Before running, check YDB_LEADS_TABLE of the function version and replace `leads` if it is
// overridden. Keep the backticks: YQL parses a name with '-' only when quoted.
// Set the Monday (MSK) of the week in the first line. One statement, so every read uses one snapshot.
//
// $week = Date('2026-11-16');
// $start = CAST($week AS Timestamp) - Interval('PT3H');
// $end = $start + Interval('P7D');
// $rows = (
//     SELECT
//         lead_id AS id,
//         created_at,
//         telegram_status AS status,
//         telegram_attempts AS attempts,
//         telegram_notified_at AS notified_at
//     FROM `leads`
//     WHERE created_at >= $start AND created_at < $end
// );
// $count = (SELECT COUNT(*) AS expected_rows FROM $rows);
// $latest = (
//     SELECT MAX(created_at) AS latest_created_at, MAX(telegram_notified_at) AS latest_notified_at
//     FROM `leads`
// );
// $meta = (
//     SELECT
//         0 AS sort_key,
//         'meta'u AS row_type,
//         CurrentUtcTimestamp() AS snapshot_t,
//         $week AS week_start_msk,
//         c.expected_rows AS expected_rows,
//         l.latest_created_at AS latest_created_at,
//         l.latest_notified_at AS latest_notified_at
//     FROM $count AS c CROSS JOIN $latest AS l
// );
// $data = (SELECT 1 AS sort_key, 'lead'u AS row_type, CurrentUtcTimestamp() AS snapshot_t, r.* FROM $rows AS r);
// SELECT * FROM (SELECT * FROM $meta UNION ALL SELECT * FROM $data)
// ORDER BY sort_key, created_at;
//
// Usage: node scripts/telegram-delivery-report.cjs [--week 2026-11-16] [--threshold-minutes 10]
//        [--cutoff 2026-11-23T00:00:00+03:00] [--import-ids file] [--regular-ids file]
//        [--week-origin regular|regular-except-import] < snapshot.tsv

const fs = require('node:fs');

const US_PER_MS = 1000;
const US_PER_SECOND = 1000 * US_PER_MS;
const US_PER_MINUTE = 60 * US_PER_SECOND;
const MSK_OFFSET_US = 3 * 60 * US_PER_MINUTE;
const DAY_US = 24 * 60 * US_PER_MINUTE;
const DEFAULT_THRESHOLD_MINUTES = '10';
const LEAD_COLUMNS = ['id', 'created_at', 'status', 'attempts', 'notified_at'];
const META_COLUMNS = ['snapshot_t', 'week_start_msk', 'expected_rows', 'latest_created_at', 'latest_notified_at'];
const OPEN_STATUSES = new Set(['pending', 'sending']);
const STATUSES = ['pending', 'sending', 'sent', 'failed'];
const LEAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WEEK_ORIGINS = new Set(['regular', 'regular-except-import']);

// RFC 4180 fields: quotes, doubled quotes and separators inside quotes.
function splitDelimited(line, separator) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (char === separator) {
      cells.push(cell);
      cell = '';
    } else cell += char;
  }
  if (quoted) throw new Error('unterminated_quote');
  cells.push(cell);
  return cells.map(value => value.trim());
}

function parseTable(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
  if (lines.length === 0) throw new Error('empty_input');
  const separator = lines[0].includes('\t') ? '\t' : lines[0].includes(',') ? ',' : null;
  const split = line => (separator ? splitDelimited(line, separator) : line.trim().split(/ {2,}/));
  const header = split(lines[0]);
  for (const column of ['row_type', ...LEAD_COLUMNS, ...META_COLUMNS]) {
    if (!header.includes(column)) throw new Error(`missing_column_${column}`);
  }
  return lines.slice(1).map(line => {
    const cells = split(line);
    if (cells.length !== header.length) throw new Error('column_count_mismatch');
    return Object.fromEntries(header.map((column, index) => [column, cells[index]]));
  });
}

// One lead_id per line; blank lines are skipped. A file that yields no IDs is rejected so that a
// wrong path or an empty export is not read as "nothing imported". Every line must be a UUID, as
// the function accepts (functions/lead-intake/src/lead-payload.ts) and the import derives: a header,
// a quoted value or a table row (for example the snapshot passed by mistake) stops the report.
function parseIdList(text, name) {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.some(line => !LEAD_ID_PATTERN.test(line))) throw new Error(`invalid_id_list_${name}`);
  const ids = new Set(lines);
  if (ids.size === 0) throw new Error(`empty_id_list_${name}`);
  return ids;
}

const isNull = value => value === undefined || value === '' || /^null$/i.test(value);

// ISO 8601 with a zone, kept to the microsecond as YDB stores it. Rejects dates
// that do not exist instead of rolling them over (2026-02-30 is not 2 March).
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
function timeUs(value, field) {
  if (isNull(value)) return null;
  const match = ISO.exec(value);
  if (!match) throw new Error(`invalid_time_${field}`);
  const [, y, mo, d, h, mi, s, fraction = '', zone] = match;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== Number(y) ||
    check.getUTCMonth() !== Number(mo) - 1 ||
    check.getUTCDate() !== Number(d) ||
    check.getUTCHours() !== Number(h) ||
    check.getUTCMinutes() !== Number(mi) ||
    check.getUTCSeconds() !== Number(s)
  ) {
    throw new Error(`invalid_time_${field}`);
  }
  let offsetUs = 0;
  if (zone !== 'Z') {
    const [oh, om] = zone.slice(1).split(':').map(Number);
    if (oh > 23 || om > 59) throw new Error(`invalid_time_${field}`);
    offsetUs = (zone[0] === '+' ? 1 : -1) * (oh * 60 + om) * US_PER_MINUTE;
  }
  return ms * US_PER_MS + Number(fraction.padEnd(6, '0')) - offsetUs;
}

function isoUs(us) {
  const ms = Math.floor(us / US_PER_MS);
  const micros = us - Math.floor(us / US_PER_SECOND) * US_PER_SECOND;
  return `${new Date(ms).toISOString().slice(0, 19)}.${String(micros).padStart(6, '0')}Z`;
}

function count(value, field) {
  if (!/^\d+$/.test(value ?? '')) throw new Error(`invalid_count_${field}`);
  return Number(value);
}

// Decimal minutes to whole microseconds without binary rounding: 4.1 → 246000000.
function thresholdUs(minutes) {
  const text = String(minutes).trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error('invalid_threshold');
  const [, whole, fraction = ''] = match;
  const scale = 10n ** BigInt(fraction.length);
  const numerator = (BigInt(whole) * scale + BigInt(fraction || '0')) * BigInt(US_PER_MINUTE);
  if (numerator % scale !== 0n) throw new Error('invalid_threshold');
  const us = numerator / scale;
  if (us <= 0n || us > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid_threshold');
  return Number(us);
}

function weekStartUs(week) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week ?? '')) throw new Error('invalid_week');
  const day = timeUs(`${week}T00:00:00Z`, 'week');
  if (new Date(day / US_PER_MS).getUTCDay() !== 1) throw new Error('week_must_start_on_monday');
  return day - MSK_OFFSET_US;
}

function normalizeLead(raw) {
  if (isNull(raw.id)) throw new Error('invalid_id');
  const createdAt = timeUs(raw.created_at, 'created_at');
  if (createdAt === null) throw new Error('invalid_time_created_at');
  return {
    id: raw.id,
    createdAt,
    status: isNull(raw.status) ? '' : raw.status,
    attempts: isNull(raw.attempts) ? null : count(raw.attempts, 'attempts'),
    notifiedAt: timeUs(raw.notified_at, 'notified_at'),
  };
}

function normalizeMeta(raw) {
  const latest = ['latest_created_at', 'latest_notified_at']
    .map(field => timeUs(raw[field], field))
    .filter(value => value !== null);
  const snapshot = timeUs(raw.snapshot_t, 'snapshot_t');
  if (snapshot === null) throw new Error('invalid_time_snapshot_t');
  // The console prints a Date as midnight UTC: 2026-11-23T00:00:00.000000Z.
  const week = /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?Z$/.test(raw.week_start_msk ?? '')
    ? raw.week_start_msk.slice(0, 10)
    : raw.week_start_msk;
  return {
    snapshot,
    week,
    expectedRows: count(raw.expected_rows, 'expected_rows'),
    latestWrite: latest.length === 0 ? null : Math.max(...latest),
  };
}

// Nearest-rank percentile (p95). The median of an even sample averages the two central values.
function percentile(sorted, p) {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function share(numerator, denominator) {
  return denominator === 0 ? null : { numerator, denominator, value: numerator / denominator };
}

const seconds = us => Math.round(us / (US_PER_SECOND / 10)) / 10;
const exactSeconds = us => us / US_PER_SECOND;

function originOf(id, { importIds, regularIds, weekOrigin }) {
  const imported = importIds.has(id);
  const regular = regularIds.has(id);
  if (imported && regular) throw new Error('origin_conflict');
  if (imported && weekOrigin === 'regular') throw new Error('week_origin_conflicts_with_import');
  if (imported) return 'import';
  if (regular || weekOrigin !== undefined) return 'regular';
  return 'unknown';
}

function report(
  rows,
  {
    week,
    thresholdMinutes = DEFAULT_THRESHOLD_MINUTES,
    cutoff,
    importIds = new Set(),
    regularIds = new Set(),
    weekOrigin,
  } = {},
) {
  if (weekOrigin !== undefined && !WEEK_ORIGINS.has(weekOrigin)) throw new Error('invalid_week_origin');
  if (weekOrigin === 'regular-except-import' && importIds.size === 0) throw new Error('import_ids_required');
  for (const id of regularIds) if (importIds.has(id)) throw new Error('origin_conflict');
  // 'meta'/'lead' as base64 means the console showed String columns as binary.
  if (rows.some(row => row.row_type === 'bWV0YQ==' || row.row_type === 'bGVhZA==')) {
    throw new Error('row_type_shown_as_binary');
  }
  const metaRows = rows.filter(row => row.row_type === 'meta');
  if (metaRows.length !== 1) throw new Error('expected_one_meta_row');
  const meta = normalizeMeta(metaRows[0]);
  if (week !== undefined && week !== meta.week) throw new Error('week_mismatch');
  const D = thresholdUs(thresholdMinutes);
  const snapshot = meta.snapshot;
  const T = cutoff === undefined ? snapshot : timeUs(cutoff, 'cutoff');
  if (T > snapshot) throw new Error('cutoff_after_snapshot');
  const start = weekStartUs(meta.week);
  const end = start + 7 * DAY_US;
  if (T < start) throw new Error('cutoff_before_week');
  // The console does not expose the read version of the snapshot. Assuming the function and YDB
  // clocks agree, it lies between the latest write seen in the data and the query clock, so the
  // report describes the observed snapshot. An earlier cutoff cannot be reconstructed: rows saved
  // after it are indistinguishable.
  const historical = T !== snapshot;

  const leadRows = rows.filter(row => row.row_type !== 'meta');
  if (leadRows.some(row => row.row_type !== 'lead')) throw new Error('unknown_row_type');
  // Every row carries the query clock, so rows from different runs cannot be mixed.
  if (leadRows.some(row => timeUs(row.snapshot_t, 'snapshot_t') !== snapshot)) throw new Error('expected_one_snapshot');
  // One record per full lead_id; an identical repeat is ignored, a conflicting one stops the report.
  const byId = new Map();
  let duplicatesIgnored = 0;
  for (const row of leadRows.map(normalizeLead)) {
    const seenRow = byId.get(row.id);
    if (!seenRow) byId.set(row.id, row);
    else if (JSON.stringify(seenRow) === JSON.stringify(row)) duplicatesIgnored += 1;
    else throw new Error('conflicting_duplicate_id');
  }
  const unique = [...byId.values()];
  // The console truncates long results; the row count from the same snapshot detects it.
  if (unique.length !== meta.expectedRows) throw new Error('row_count_mismatch');

  // In the observed snapshot every visible row of the week counts, even one stamped after the
  // query clock (clock skew). A historical cutoff keeps rows stamped by T only.
  const inWeek = at => at >= start && at < end && (!historical || at <= T);
  const seen = unique.filter(row => inWeek(row.createdAt));
  const groups = { regular: [], import: [], unknown: [] };
  for (const row of seen) groups[originOf(row.id, { importIds, regularIds, weekOrigin })].push(row);
  const cohort = groups.regular;

  const stampedAfterClock = seen.filter(row => row.createdAt > snapshot).length;
  // In the observed snapshot a visible delivery counts even if stamped after the query clock.
  const isDelivered = row => row.notifiedAt !== null && (!historical || row.notifiedAt <= T);
  const deliveredBeforeCreated = seen.filter(row => isDelivered(row) && row.notifiedAt < row.createdAt).length;
  const skew =
    (meta.latestWrite !== null && meta.latestWrite > snapshot) || stampedAfterClock > 0 || deliveredBeforeCreated > 0;
  // The read version is at least the latest write seen. Only if that write is not earlier than T
  // does the snapshot contain every row committed before T (clocks agreeing). Imported rows carry
  // old message dates: they enter latest_write_seen but rarely move it.
  const coversCutoff = meta.latestWrite !== null && meta.latestWrite >= T && !skew;

  const buckets = { delivered: 0, open: 0, failed: 0, unknown_at_cutoff: 0 };
  const currentStatus = { pending: 0, sending: 0, sent: 0, failed: 0, other: 0 };
  const delays = [];
  const openAges = [];
  let mature = 0;
  let onTime = 0;
  let retried = 0;
  let delayUnknown = 0;
  let ageUnknown = 0;
  for (const lead of cohort) {
    currentStatus[STATUSES.includes(lead.status) ? lead.status : 'other'] += 1;
    const delivered = isDelivered(lead);
    if (lead.attempts !== null && lead.attempts > 1) retried += 1;
    // Delivery stamped before creation (another instance's clock): the delivery counts, its
    // duration does not, and it is left out of on-time shares and quantiles.
    const validDelay = delivered && lead.notifiedAt >= lead.createdAt;
    if (delivered) {
      buckets.delivered += 1;
      if (validDelay) delays.push(lead.notifiedAt - lead.createdAt);
      else delayUnknown += 1;
    } else if (historical) buckets.unknown_at_cutoff += 1;
    else if (OPEN_STATUSES.has(lead.status)) {
      buckets.open += 1;
      if (lead.createdAt <= T) openAges.push(T - lead.createdAt);
      else ageUnknown += 1;
    } else if (lead.status === 'failed') buckets.failed += 1;
    else buckets.unknown_at_cutoff += 1;

    if (lead.createdAt + D <= T && !(delivered && !validDelay)) {
      mature += 1;
      if (validDelay && lead.notifiedAt - lead.createdAt <= D) onTime += 1;
    }
  }
  delays.sort((a, b) => a - b);
  const insufficient = cohort.length === 0 && groups.unknown.length > 0;
  const unknownStatus = { pending: 0, sending: 0, sent: 0, failed: 0, other: 0 };
  for (const row of groups.unknown) unknownStatus[STATUSES.includes(row.status) ? row.status : 'other'] += 1;
  const known = value => (insufficient ? null : value);

  return {
    week_start_msk: meta.week,
    basis: historical ? 'historical_cutoff' : 'observed_snapshot',
    cutoff: isoUs(T),
    snapshot: {
      query_clock: isoUs(snapshot),
      latest_write_seen: meta.latestWrite === null ? null : isoUs(meta.latestWrite),
      // If the clocks agree, rows committed inside this window may be missing from the snapshot.
      // Exact to the microsecond; null when the clocks disagree and the window is not valid.
      read_version_window_seconds:
        meta.latestWrite === null || skew ? null : exactSeconds(snapshot - meta.latestWrite),
      // A write stamped after the query clock, or a delivery stamped before its lead, means the
      // clocks disagree.
      clock_skew_suspected: skew,
    },
    period: T >= end ? 'full' : 'interim',
    threshold_minutes: D / US_PER_MINUTE,
    rows: { expected: meta.expectedRows, duplicates_ignored: duplicatesIgnored },
    // All unique records of the week split by origin; the three groups sum to the total.
    // For a historical cutoff the total is unknown: the visible rows may include ones saved after T.
    records: {
      total: historical ? null : seen.length,
      seen_created_by_cutoff: seen.length,
      regular: groups.regular.length,
      import: groups.import.length,
      unknown: groups.unknown.length,
      // The import writes only 'sent' with telegram_notified_at: other statuses here are not imported rows.
      unknown_current_status: unknownStatus,
    },
    origin_sources: {
      import_ids: importIds.size,
      regular_ids: regularIds.size,
      week_origin: weekOrigin ?? null,
    },
    regular_coverage: historical ? null : share(groups.regular.length, seen.length),
    // Without confirmed regular intake, delays and on-time shares are not reported.
    delivery: insufficient ? 'insufficient_data' : 'regular_intake',
    // Everything below covers confirmed regular intake only.
    leads: historical ? null : known(cohort.length),
    buckets: known(buckets),
    // Status in the snapshot, which may be later than T; buckets are the status at T.
    current_status: known(currentStatus),
    delivered_by_cutoff: historical ? null : share(buckets.delivered, cohort.length),
    delivered_within_threshold: historical ? null : share(onTime, mature),
    young: historical || insufficient ? null : cohort.filter(lead => lead.createdAt + D > T).length,
    // A lead delivered by T was saved before T (it is saved before the first send), so its count is
    // exact and the shares over all visible regular leads are lower bounds, provided no lead was
    // deleted after T and the clocks of function instances and YDB agree.
    // Only when the snapshot is known to contain T: if the latest write seen is earlier than T, the
    // read version may precede T and rows saved before T may be missing.
    historical_lower_bounds:
      historical && coversCutoff && !insufficient
        ? {
            delivered_by_cutoff: share(buckets.delivered, cohort.length),
            delivered_within_threshold: share(onTime, mature),
          }
        : null,
    historical_lower_bounds_unknown: historical && !coversCutoff ? 'snapshot_may_precede_cutoff' : null,
    // Durations of the deliveries visible in the snapshot; with a historical cutoff that the
    // snapshot may not cover they describe visible rows only.
    delivery_seconds:
      delays.length === 0
        ? null
        : {
            rows: historical && !coversCutoff ? 'visible_only' : 'snapshot',
            n: delays.length,
            median: seconds(median(delays)),
            p95: seconds(percentile(delays, 0.95)),
            max: seconds(delays[delays.length - 1]),
          },
    delivery_duration_unknown: known(delayUnknown),
    open: historical || insufficient
      ? null
      : {
          n: openAges.length + ageUnknown,
          max_age_seconds: openAges.length === 0 ? null : seconds(Math.max(...openAges)),
          overdue: openAges.filter(age => age > D).length,
          age_unknown: ageUnknown,
        },
    // Attempts are stored without history: retries are those known at the snapshot, even after T.
    retried_leads: known({ n: retried, as_of: 'snapshot' }),
    recipient_messages: 'unknown',
  };
}

function args(argv, readFile = path => fs.readFileSync(path, 'utf8')) {
  const options = {};
  const seenFlags = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    // Error codes never echo a value: an argument may be a lead ID or a path.
    const name = /^--[a-z-]+$/.test(flag) ? flag : 'argument';
    if (value === undefined) throw new Error(`missing_value_${name}`);
    if (seenFlags.has(flag)) throw new Error(`duplicate_argument_${name}`);
    seenFlags.add(flag);
    if (flag === '--week') options.week = value;
    else if (flag === '--threshold-minutes') options.thresholdMinutes = value;
    else if (flag === '--cutoff') options.cutoff = value;
    else if (flag === '--import-ids') options.importIds = parseIdList(readFile(value), 'import_ids');
    else if (flag === '--regular-ids') options.regularIds = parseIdList(readFile(value), 'regular_ids');
    else if (flag === '--week-origin') options.weekOrigin = value;
    else throw new Error(`unknown_argument_${name}`);
  }
  return options;
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    input += chunk;
  });
  process.stdin.on('end', () => {
    try {
      const options = args(process.argv.slice(2));
      console.log(JSON.stringify(report(parseTable(input), options), null, 2));
    } catch (error) {
      // Only our own error codes are printed; a file-system error is reduced to its code.
      const message = error instanceof Error ? error.code ?? error.message : 'report_failed';
      console.error(message);
      process.exitCode = 1;
    }
  });
}

module.exports = { args, parseIdList, parseTable, report, thresholdUs, timeUs };
