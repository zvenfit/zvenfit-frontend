'use strict';

/* eslint-disable @typescript-eslint/no-var-requires */

const assert = require('node:assert/strict');
const test = require('node:test');

const { args, parseIdList, parseTable, report, thresholdUs, timeUs } = require('../telegram-delivery-report.cjs');

// Week 2026-11-16 (Mon) .. 2026-11-23 (Mon) 00:00 MSK = 2026-11-15T21:00Z .. 2026-11-22T21:00Z.
// Rows are shaped like parseTable output of the console copy: strings, NULL for missing values.
const WEEK = '2026-11-16';
let seq = 0;
function lead({ created, delivered = null, status = delivered ? 'sent' : 'pending', attempts = 1, id }) {
  seq += 1;
  return {
    row_type: 'lead',
    id: id ?? `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    created_at: created,
    status,
    attempts: String(attempts),
    notified_at: delivered ?? 'NULL',
  };
}
function meta(snapshot, leads, { week = WEEK, expected = leads.length } = {}) {
  const created = leads.map(row => row.created_at).sort().at(-1) ?? 'NULL';
  const notified = leads.map(row => row.notified_at).filter(v => v !== 'NULL').sort().at(-1) ?? 'NULL';
  return {
    row_type: 'meta',
    snapshot_t: snapshot,
    week_start_msk: week,
    expected_rows: String(expected),
    latest_created_at: created,
    latest_notified_at: notified,
  };
}
// Every lead row carries the query clock of its run, as the console prints it.
const stamp = (snapshot, leads) => leads.map(row => ({ ...row, snapshot_t: snapshot }));
const snap = (snapshot, leads, options) => [meta(snapshot, leads, options), ...stamp(snapshot, leads)];
const pair = s => [s.numerator, s.denominator];
const sum = buckets => Object.values(buckets).reduce((a, b) => a + b, 0);
// Most cases test the delivery arithmetic: the owner confirmed the week as regular intake.
const run = (rows, options = {}) => report(rows, { week: WEEK, weekOrigin: 'regular', ...options });

test('control example: three delivered rows with equal dates fall into three groups of one', () => {
  const at = '2026-11-17T10:00:00.000000Z';
  const imported = lead({ created: at, delivered: at });
  const regular = lead({ created: at, delivered: at });
  const unknown = lead({ created: at, delivered: at });
  const r = report(snap('2026-11-20T12:00:00.000000Z', [imported, regular, unknown]), {
    week: WEEK,
    importIds: new Set([imported.id]),
    regularIds: new Set([regular.id]),
  });
  assert.deepEqual(r.records, {
    total: 3, seen_created_by_cutoff: 3, regular: 1, import: 1, unknown: 1,
    unknown_current_status: { pending: 0, sending: 0, sent: 1, failed: 0, other: 0 },
  });
  assert.equal(r.records.regular + r.records.import + r.records.unknown, r.records.total);
  assert.deepEqual(pair(r.regular_coverage), [1, 3]);
  assert.equal(r.delivery, 'regular_intake');
  // Proven regular intake keeps its real zero delay; the other two are out of delays and shares.
  assert.equal(r.leads, 1);
  assert.deepEqual(r.delivery_seconds, { rows: 'snapshot', n: 1, median: 0, p95: 0, max: 0 });
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 1]);
  assert.deepEqual(pair(r.delivered_within_threshold), [1, 1]);
  assert.doesNotMatch(JSON.stringify(r), /00000000-0000-4000-8000/);
});

test('without origin evidence the cohort is unknown, not zero; unknown rows keep their status', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:03.000000Z' }),
    lead({ created: '2026-11-18T10:00:00.000000Z' }),
    lead({ created: '2026-11-18T11:00:00.000000Z', status: 'failed', attempts: 12 }),
  ]);
  const r = report(rows, { week: WEEK });
  assert.equal(r.records.unknown, 3);
  assert.equal(r.records.regular, 0);
  assert.deepEqual(r.records.unknown_current_status, { pending: 1, sending: 0, sent: 1, failed: 1, other: 0 });
  assert.equal(r.delivery, 'insufficient_data');
  assert.deepEqual(pair(r.regular_coverage), [0, 3]);
  for (const field of ['leads', 'buckets', 'current_status', 'young', 'open', 'retried_leads', 'delivered_by_cutoff',
    'delivered_within_threshold', 'delivery_seconds', 'delivery_duration_unknown']) {
    assert.equal(r[field], null, field);
  }
  // A historical cutoff the snapshot covers still gives no bounds without regular intake.
  const past = report(rows, { week: WEEK, cutoff: '2026-11-18T10:30:00Z' });
  assert.equal(past.historical_lower_bounds_unknown, null);
  assert.equal(past.historical_lower_bounds, null);
  // Imports and unknown rows without any regular intake are still insufficient.
  const mixed = report(rows, { week: WEEK, importIds: new Set([rows[1].id]) });
  assert.deepEqual([mixed.records.import, mixed.records.unknown], [1, 2]);
  assert.equal(mixed.delivery, 'insufficient_data');
  // An import-only week is not "insufficient": there is simply no regular intake to measure.
  const imported = report(rows, { week: WEEK, importIds: new Set(rows.slice(1).map(row => row.id)) });
  assert.equal(imported.records.import, 3);
  assert.equal(imported.delivery, 'regular_intake');
  assert.equal(imported.leads, 0);
});

test('regular-except-import: every row not in the applied import is regular intake', () => {
  const imported = lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:00.000000Z' });
  const pending = lead({ created: '2026-11-18T10:00:00.000000Z' });
  const sent = lead({ created: '2026-11-18T11:00:00.000000Z', delivered: '2026-11-18T11:00:04.000000Z' });
  const rows = snap('2026-11-20T12:00:00.000000Z', [imported, pending, sent]);
  const r = report(rows, { week: WEEK, importIds: new Set([imported.id]), weekOrigin: 'regular-except-import' });
  assert.deepEqual([r.records.regular, r.records.import, r.records.unknown], [2, 1, 0]);
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 2]);
  assert.equal(r.delivery_seconds.median, 4);
  assert.throws(() => report(rows, { week: WEEK, weekOrigin: 'regular-except-import' }), /import_ids_required/);
  // Without the import list an asserted regular week would count the imported row with a zero delay.
  assert.throws(() => report(rows, { week: WEEK, importIds: new Set([imported.id]), weekOrigin: 'regular' }),
    /week_origin_conflicts_with_import/);
});

test('contradictory origin evidence stops the report', () => {
  const one = lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:03.000000Z' });
  const rows = snap('2026-11-20T12:00:00.000000Z', [one]);
  const ids = new Set([one.id]);
  assert.throws(() => report(rows, { importIds: ids, regularIds: ids }), /origin_conflict/);
  assert.throws(() => report(rows, { importIds: ids, weekOrigin: 'regular' }), /week_origin_conflicts_with_import/);
  assert.throws(() => report(rows, { weekOrigin: 'import' }), /invalid_week_origin/);
  // An ID in both lists stops the report even when it is not in the selected week.
  assert.throws(() => report(rows, { importIds: new Set(['outside']), regularIds: new Set(['outside']) }), /origin_conflict/);
});

test('ID lists: one per line, blank lines skipped, an empty list or a missing file is an error', () => {
  assert.deepEqual([...parseIdList('00000000-0000-4000-8000-0000000000a1\n\n 00000000-0000-4000-8000-0000000000a2 \r\n00000000-0000-4000-8000-0000000000a3\n', 'x')], ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3']);
  assert.throws(() => parseIdList('\n  \n', 'import_ids'), /empty_id_list_import_ids/);
  const files = { 'imp.txt': '00000000-0000-4000-8000-0000000000a1\n', 'reg.txt': '00000000-0000-4000-8000-0000000000a2\n00000000-0000-4000-8000-0000000000a3\n' };
  const options = args(['--import-ids', 'imp.txt', '--regular-ids', 'reg.txt', '--week-origin', 'regular'], path => files[path]);
  assert.deepEqual([...options.importIds], ['00000000-0000-4000-8000-0000000000a1']);
  assert.deepEqual([...options.regularIds], ['00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3']);
  assert.equal(options.weekOrigin, 'regular');
  assert.throws(() => args(['--import-ids', 'imp.txt', '--import-ids', 'imp.txt'], path => files[path]),
    /duplicate_argument_--import-ids/);
  assert.throws(() => args(['--import-ids', '/nonexistent/zvenfit-ids.txt']), /ENOENT/);
  // A table passed as a list is rejected; error codes never echo a value.
  for (const bad of ['id\tcreated_at\n', 'lead_id\n00000000-0000-4000-8000-0000000000a1\n', '"00000000-0000-4000-8000-0000000000a1"\n', '00000000-0000-4000-8000-0000000000a1,00000000-0000-4000-8000-0000000000a2\n']) {
    assert.throws(() => parseIdList(bad, 'import_ids'), /invalid_id_list_import_ids/);
  }
  assert.throws(() => args(['secret-id-1']), error => error.message === 'missing_value_argument');
  assert.throws(() => args(['secret-id-1', 'x']), error => error.message === 'unknown_argument_argument');
  assert.throws(() => args(['--bogus', 'x']), error => error.message === 'unknown_argument_--bogus');
});

test('a truly empty result carries the snapshot and gives zero leads and no numeric shares', () => {
  const r = run(snap('2026-11-23T09:00:00.000000Z', []));
  assert.equal(r.leads, 0);
  assert.equal(r.records.total, 0);
  assert.equal(r.regular_coverage, null);
  assert.equal(r.delivery, 'regular_intake');
  assert.equal(r.delivered_by_cutoff, null);
  assert.equal(r.delivered_within_threshold, null);
  assert.equal(r.delivery_seconds, null);
  assert.equal(r.snapshot.latest_write_seen, null);
});

test('club example: one mature on-time delivery and one young pending lead → 1/2 by cutoff, 1/1 on time', () => {
  const r = run(snap('2026-11-18T12:00:00.000000Z', [
    lead({ created: '2026-11-18T11:00:00.000000Z', delivered: '2026-11-18T11:00:30.000000Z' }),
    lead({ created: '2026-11-18T11:55:00.000000Z' }),
  ]), { thresholdMinutes: '10' });
  assert.equal(r.basis, 'observed_snapshot');
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 2]);
  assert.deepEqual(pair(r.delivered_within_threshold), [1, 1]);
  assert.equal(r.young, 1);
  assert.deepEqual(r.open, { n: 1, max_age_seconds: 300, overdue: 0, age_unknown: 0 });
  assert.equal(sum(r.buckets), r.leads);
  assert.equal(r.snapshot.read_version_window_seconds, 300);
});

test('interim Wednesday cutoff counts the Monday delivery only; the full-week boundary also gives 1/1', () => {
  const monday = lead({ created: '2026-11-16T07:00:00.000000Z', delivered: '2026-11-16T07:00:04.000000Z' });
  const thursday = lead({ created: '2026-11-19T07:00:00.000000Z' });
  const interim = run(snap('2026-11-20T12:00:00.000000Z', [monday, thursday]), { cutoff: '2026-11-18T12:00:00Z' });
  assert.equal(interim.period, 'interim');
  assert.equal(interim.records.seen_created_by_cutoff, 1);
  assert.deepEqual(pair(interim.historical_lower_bounds.delivered_by_cutoff), [1, 1]);

  const full = run(snap('2026-11-22T21:00:00.000000Z', [monday]));
  assert.equal(full.period, 'full');
  assert.equal(full.basis, 'observed_snapshot');
  assert.deepEqual(pair(full.delivered_by_cutoff), [1, 1]);
});

test('a lead saved after a historical cutoff makes its shares unknown; retries are as of the snapshot', () => {
  const midnight = '2026-11-22T21:00:00.000000Z';
  const monday = lead({ created: '2026-11-16T07:00:00.000000Z', delivered: '2026-11-16T07:00:04.000000Z' });
  // A snapshot taken at midnight: the late-saved lead is not in it yet.
  const atMidnight = run(snap(midnight, [monday]));
  assert.equal(atMidnight.leads, 1);
  assert.equal(atMidnight.open.n, 0);
  // A later snapshot cannot tell when the Sunday lead was saved, nor when it was retried.
  const late = lead({ created: '2026-11-22T20:59:59.000000Z', attempts: 2 });
  const r = run(snap('2026-11-23T09:00:00.000000Z', [monday, late]), { cutoff: midnight });
  assert.equal(r.basis, 'historical_cutoff');
  assert.equal(r.leads, null);
  assert.equal(r.records.total, null);
  assert.equal(r.regular_coverage, null);
  assert.equal(r.delivered_by_cutoff, null);
  assert.equal(r.delivered_within_threshold, null);
  assert.equal(r.open, null);
  assert.equal(r.records.seen_created_by_cutoff, 2);
  // The latest write seen (20:59:59) is earlier than T: the read version may precede T.
  assert.equal(r.historical_lower_bounds, null);
  assert.equal(r.historical_lower_bounds_unknown, 'snapshot_may_precede_cutoff');
  assert.deepEqual(r.retried_leads, { n: 1, as_of: 'snapshot' });
});

test('historical lower bounds only when the snapshot is known to contain the cutoff', () => {
  const T = '2026-11-20T12:00:00.000000Z';
  const delivered = lead({ created: '2026-11-18T10:00:00.000000Z', delivered: '2026-11-18T10:00:05.000000Z' });
  const held = run(snap('2026-11-21T12:00:00.000000Z', [delivered]), { cutoff: T });
  assert.equal(held.historical_lower_bounds, null);
  assert.equal(held.historical_lower_bounds_unknown, 'snapshot_may_precede_cutoff');
  assert.equal(held.delivery_seconds.rows, 'visible_only');
  // A write at or after T proves the read version is not earlier than T.
  const later = lead({ created: '2026-11-20T13:00:00.000000Z' });
  const covered = run(snap('2026-11-21T12:00:00.000000Z', [delivered, later]), { cutoff: T });
  assert.deepEqual(pair(covered.historical_lower_bounds.delivered_by_cutoff), [1, 1]);
  assert.equal(covered.historical_lower_bounds_unknown, null);
  assert.equal(covered.delivery_seconds.rows, 'snapshot');
});

test('delivery after the cutoff does not count as delivered by the cutoff; status now is shown apart', () => {
  const r = run(snap('2026-11-23T09:00:00.000000Z', [
    lead({ created: '2026-11-22T20:30:00.000000Z', delivered: '2026-11-22T21:30:00.000000Z' }),
  ]), { cutoff: '2026-11-22T21:00:00Z' });
  assert.equal(r.buckets.delivered, 0);
  assert.equal(r.buckets.unknown_at_cutoff, 1);
  assert.deepEqual(r.current_status, { pending: 0, sending: 0, sent: 1, failed: 0, other: 0 });
  assert.deepEqual(pair(r.historical_lower_bounds.delivered_by_cutoff), [0, 1]);
  assert.deepEqual(pair(r.historical_lower_bounds.delivered_within_threshold), [0, 1]);
});

test('long delivery, terminal failure and overdue open leads stay in the mature denominator', () => {
  const r = run(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:45:00.000000Z', attempts: 4 }),
    lead({ created: '2026-11-17T11:00:00.000000Z', status: 'failed', attempts: 12 }),
    lead({ created: '2026-11-20T10:00:00.000000Z', attempts: 2 }),
  ]), { thresholdMinutes: 10 });
  assert.deepEqual(r.buckets, { delivered: 1, open: 1, failed: 1, unknown_at_cutoff: 0 });
  assert.deepEqual(pair(r.delivered_within_threshold), [0, 3]);
  assert.equal(r.delivery_seconds.max, 2700);
  assert.deepEqual(r.open, { n: 1, max_age_seconds: 7200, overdue: 1, age_unknown: 0 });
  assert.deepEqual(r.retried_leads, { n: 3, as_of: 'snapshot' });
  assert.equal(r.recipient_messages, 'unknown');
});

test('IDs sharing a prefix are different leads; an identical repeat is ignored, a conflicting one stops', () => {
  const snapshot = '2026-11-20T12:00:00.000000Z';
  const a = lead({ id: '1234abcd-0000-4000-8000-000000000001', created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' });
  const b = lead({ id: '1234abcd-0000-4000-8000-000000000002', created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' });
  assert.equal(run(snap(snapshot, [a, b])).leads, 2);

  const repeated = run([meta(snapshot, [a]), ...stamp(snapshot, [a, { ...a }])]);
  assert.equal(repeated.leads, 1);
  assert.equal(repeated.rows.duplicates_ignored, 1);
  assert.throws(() => run([meta(snapshot, [a]), ...stamp(snapshot, [a, { ...a, notified_at: 'NULL', status: 'pending' }])]),
    /conflicting_duplicate_id/);
});

test('a truncated copy is rejected even when the missing rows belong to the selected week', () => {
  const leads = [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' }),
    lead({ created: '2026-11-18T10:00:00.000000Z' }),
  ];
  const [header, first] = snap('2026-11-20T12:00:00.000000Z', leads);
  assert.throws(() => run([header, first]), /row_count_mismatch/);
});

test('snapshot metadata is required once, and wrong weeks or cutoffs are rejected', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [lead({ created: '2026-11-17T10:00:00.000000Z' })]);
  assert.throws(() => run(rows.slice(1)), /expected_one_meta_row/);
  assert.throws(() => run([rows[0], ...rows]), /expected_one_meta_row/);
  assert.throws(() => run([rows[0], { ...rows[1], snapshot_t: '2026-11-20T12:00:01.000000Z' }]), /expected_one_snapshot/);
  assert.throws(() => run(rows, { week: '2026-11-23' }), /week_mismatch/);
  assert.throws(() => run(rows, { cutoff: '2026-11-21T00:00:00Z' }), /cutoff_after_snapshot/);
  assert.throws(() => run(rows, { cutoff: '2026-11-15T20:59:59Z' }), /cutoff_before_week/);
  assert.throws(() => report(snap('2026-11-20T12:00:00.000000Z', [], { week: '2026-11-17' })), /week_must_start_on_monday/);
  assert.throws(() => report(snap('2026-11-20T12:00:00.000000Z', [], { week: '2026-02-30' })), /invalid_time_week/);
});

test('snapshot and cutoff are compared to the microsecond', () => {
  const rows = snap('2026-11-22T21:00:00.000900Z', [lead({ created: '2026-11-17T10:00:00.000000Z' })]);
  const r = run(rows, { cutoff: '2026-11-22T21:00:00.000000Z' });
  assert.equal(r.basis, 'historical_cutoff');
  assert.equal(r.open, null);
  assert.equal(run(rows, { cutoff: '2026-11-22T21:00:00.000900Z' }).basis, 'observed_snapshot');
  assert.equal(timeUs('2026-11-22T21:00:00.000900Z', 't') - timeUs('2026-11-22T21:00:00Z', 't'), 900);
});

test('the median of an even sample averages the two central delays; p95 uses the nearest rank', () => {
  const r = run(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' }),
    lead({ created: '2026-11-17T11:00:00.000000Z', delivered: '2026-11-17T11:01:40.000000Z' }),
  ]));
  assert.equal(r.delivery_seconds.median, 51);
  assert.equal(r.delivery_seconds.p95, 100);
  const leads = Array.from({ length: 20 }, (_, i) => {
    const second = String(i + 1).padStart(2, '0');
    return lead({ created: '2026-11-17T10:00:00.000000Z', delivered: `2026-11-17T10:00:${second}.000000Z` });
  });
  const larger = run(snap('2026-11-20T12:00:00.000000Z', leads));
  assert.equal(larger.delivery_seconds.p95, 19);
  assert.equal(larger.delivery_seconds.median, 10.5);
});

test('a fractional threshold keeps its inclusive boundary for maturity, on-time delivery and overdue', () => {
  assert.equal(thresholdUs('4.1'), 246_000_000);
  const r = run(snap('2026-11-17T10:04:06.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:04:06.000000Z' }),
    lead({ created: '2026-11-17T10:00:00.000000Z' }),
  ]), { thresholdMinutes: '4.1' });
  assert.equal(r.young, 0);
  assert.deepEqual(pair(r.delivered_within_threshold), [1, 2]);
  assert.equal(r.open.overdue, 0);
});

test('CLI values must be unambiguous: a zone is required, impossible dates and endless thresholds fail', () => {
  const rows = snap('2026-11-23T09:00:00.000000Z', [lead({ created: '2026-11-22T19:00:00.000000Z', delivered: '2026-11-22T19:00:05.000000Z' })]);
  assert.throws(() => run(rows, { cutoff: '2026-11-23T00:00:00' }), /invalid_time_cutoff/);
  assert.throws(() => run(rows, { cutoff: '2026-02-30T12:00:00Z' }), /invalid_time_cutoff/);
  for (const bad of ['Infinity', '0', '-5', '1e3', '']) {
    assert.throws(() => run(rows, { thresholdMinutes: bad }), /invalid_threshold/);
  }
  assert.deepEqual(run(rows, { cutoff: '2026-11-23T00:00:00+03:00' }), run(rows, { cutoff: '2026-11-22T21:00:00Z' }));
  assert.throws(() => timeUs('2026-11-22T21:00:00+24:00', 'cutoff'), /invalid_time_cutoff/);
  assert.throws(() => run(rows, { thresholdMinutes: '1.00000001' }), /invalid_threshold/);
});

// The YDB console layout: columns aligned with spaces, lowercase null, a Date printed as midnight UTC.
// Values are synthetic.
test('reads a week exactly as the console prints it', () => {
  const header = 'sort_key    row_type    attempts    created_at    expected_rows    id    latest_created_at    latest_notified_at    notified_at    snapshot_t    status    week_start_msk';
  const metaLine = '0    meta    null    null    1    null    2026-11-23T10:00:00.000000Z    2026-11-23T10:01:30.000000Z    null    2026-11-30T12:00:00.123456Z    null    2026-11-23T00:00:00.000000Z';
  const leadLine = '1    lead    2    2026-11-23T10:00:00.000000Z    null    00000000-0000-4000-8000-00000000c0de    null    null    2026-11-23T10:01:30.000000Z    2026-11-30T12:00:00.123456Z    sent    null';
  const r = report(parseTable([header, metaLine, leadLine].join('\n')), { week: '2026-11-23', weekOrigin: 'regular' });
  assert.equal(r.week_start_msk, '2026-11-23');
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 1]);
  assert.equal(r.delivery_seconds.median, 90);
  assert.deepEqual(r.retried_leads, { n: 1, as_of: 'snapshot' });
  assert.equal(r.snapshot.latest_write_seen, '2026-11-23T10:01:30.000000Z');
  assert.equal(r.snapshot.clock_skew_suspected, false);
  assert.equal(r.period, 'full');
});

test('parses the console copy as TSV or quoted CSV and prints no IDs', () => {
  const columns = ['sort_key', 'row_type', 'snapshot_t', 'week_start_msk', 'expected_rows', 'latest_created_at',
    'latest_notified_at', 'id', 'created_at', 'status', 'attempts', 'notified_at'];
  const values = [
    ['0', 'meta', '2026-11-20T12:00:00.000000Z', WEEK, '2', '2026-11-18T10:00:00.000000Z', '2026-11-17T10:01:30.000000Z',
      'NULL', 'NULL', 'NULL', 'NULL', 'NULL'],
    ['1', 'lead', '2026-11-20T12:00:00.000000Z', 'NULL', 'NULL', 'NULL', 'NULL', 'synth-0001', '2026-11-17T10:00:00.000000Z',
      'sent', '2', '2026-11-17T10:01:30.000000Z'],
    ['1', 'lead', '2026-11-20T12:00:00.000000Z', 'NULL', 'NULL', 'NULL', 'NULL', 'synth-0002', '2026-11-18T10:00:00.000000Z',
      'pending', '0', 'NULL'],
  ];
  const tsv = [columns, ...values].map(row => row.join('\t')).join('\n');
  const csv = [columns, ...values].map(row => row.map(cell => `"${cell}"`).join(',')).join('\r\n');
  for (const text of [tsv, csv]) {
    const r = run(parseTable(text));
    assert.equal(r.leads, 2);
    assert.equal(r.buckets.open, 1);
    assert.equal(r.delivery_seconds.median, 90);
    assert.doesNotMatch(JSON.stringify(r), /synth-/);
  }
  assert.throws(() => parseTable('snapshot_t\tid\n'), /missing_column_row_type/);
  assert.throws(() => parseTable(`${columns.join('\t')}\n1\tlead`), /column_count_mismatch/);
});

test('a lead created exactly at the end of the week belongs to the next week', () => {
  const r = run(snap('2026-11-23T09:00:00.000000Z', [
    lead({ created: '2026-11-22T20:59:59.999999Z', delivered: '2026-11-22T21:00:01.000000Z' }),
    lead({ created: '2026-11-22T21:00:00.000000Z' }),
  ]));
  assert.equal(r.leads, 1);
});

test('clock skew: a write after the query clock or a delivery before creation voids the window and bounds', () => {
  const after = run(snap('2026-11-20T12:00:00.000000Z', [lead({ created: '2026-11-20T12:00:05.000000Z' })]));
  assert.equal(after.snapshot.clock_skew_suspected, true);
  assert.deepEqual(after.open, { n: 1, max_age_seconds: null, overdue: 0, age_unknown: 1 });
  assert.equal(after.snapshot.read_version_window_seconds, null);

  const before = run(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-20T10:00:00.000000Z', delivered: '2026-11-20T09:59:58.000000Z' }),
  ]));
  assert.deepEqual(pair(before.delivered_by_cutoff), [1, 1]);
  assert.equal(before.delivery_seconds, null);
  assert.equal(before.delivery_duration_unknown, 1);
  assert.equal(before.delivered_within_threshold, null);
  assert.equal(before.snapshot.clock_skew_suspected, true);

  const T = '2026-11-20T12:00:00.000000Z';
  const voided = run(snap('2026-11-21T12:00:00.000000Z', [
    lead({ created: '2026-11-18T11:00:00.000000Z', delivered: '2026-11-18T10:59:58.000000Z' }),
    lead({ created: '2026-11-20T13:00:00.000000Z' }),
  ]), { cutoff: T });
  assert.equal(voided.historical_lower_bounds, null);
});

test('row_type shown as base64 by the console stops the report with a clear error', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', []).map(row => ({ ...row, row_type: 'bWV0YQ==' }));
  assert.throws(() => run(rows), /row_type_shown_as_binary/);
});

test('the SQL template quotes both table references and types row_type as Utf8', () => {
  const template = require('node:fs').readFileSync(require.resolve('../telegram-delivery-report.cjs'), 'utf8')
    .split('\n').filter(line => line.startsWith('//')).join('\n');
  assert.equal((template.match(/FROM `leads`/g) ?? []).length, 2);
  assert.doesNotMatch(template, /FROM leads\b/);
  assert.match(template, /'meta'u AS row_type/);
  assert.match(template, /'lead'u AS row_type/);
});

test('the CLI reduces a file error to its code and prints no path', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, [require.resolve('../telegram-delivery-report.cjs'), '--import-ids',
    '/nonexistent/zvenfit-secret-ids.txt'], { input: '', encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'ENOENT');
});

test('boundaries: week start, creation at T and delivery exactly at T are inclusive', () => {
  const T = '2026-11-20T12:00:00.000000Z';
  const r = run(snap('2026-11-21T12:00:00.000000Z', [
    lead({ created: '2026-11-15T21:00:00.000000Z', delivered: '2026-11-15T21:00:01.000000Z' }),
    lead({ created: '2026-11-20T11:59:00.000000Z', delivered: T }),
    lead({ created: T }),
    lead({ created: '2026-11-15T20:59:59.999999Z', delivered: '2026-11-15T21:00:01.000000Z' }),
  ], { expected: 4 }), { cutoff: T });
  assert.equal(r.records.seen_created_by_cutoff, 3);
  assert.equal(r.buckets.delivered, 2);
  assert.deepEqual(pair(r.historical_lower_bounds.delivered_by_cutoff), [2, 3]);
});

test('a lead pending now is of unknown status at a historical cutoff; young and bounds use regular rows only', () => {
  const T = '2026-11-20T12:00:00.000000Z';
  const imported = lead({ created: '2026-11-20T11:58:00.000000Z', delivered: '2026-11-20T11:58:00.000000Z' });
  const rows = snap('2026-11-21T12:00:00.000000Z', [
    lead({ created: '2026-11-18T10:00:00.000000Z' }),
    lead({ created: '2026-11-20T13:00:00.000000Z' }),
    imported,
  ]);
  const options = { week: WEEK, cutoff: T, importIds: new Set([imported.id]), weekOrigin: 'regular-except-import' };
  const r = report(rows, options);
  assert.deepEqual(r.buckets, { delivered: 0, open: 0, failed: 0, unknown_at_cutoff: 1 });
  assert.deepEqual(r.current_status, { pending: 1, sending: 0, sent: 0, failed: 0, other: 0 });
  assert.deepEqual(pair(r.historical_lower_bounds.delivered_by_cutoff), [0, 1]);
  const now = report(snap('2026-11-20T12:00:00.000000Z', [lead({ created: '2026-11-20T11:58:00.000000Z' }), imported]),
    { week: WEEK, importIds: new Set([imported.id]), weekOrigin: 'regular-except-import' });
  assert.equal(now.young, 1);
});

test('an unknown-origin delivery stamped before creation still flags clock skew', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-20T10:00:00.000000Z', delivered: '2026-11-20T09:59:58.000000Z' }),
  ]);
  const r = report(rows, { week: WEEK });
  assert.equal(r.snapshot.clock_skew_suspected, true);
  assert.equal(r.snapshot.read_version_window_seconds, null);
});

test('from the Estetika suite: delivery after the query clock, a write exactly at T, sub-second window', () => {
  const after = run(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-20T11:59:00.000000Z', delivered: '2026-11-20T12:00:03.000000Z' }),
  ]));
  assert.deepEqual(pair(after.delivered_by_cutoff), [1, 1]);
  assert.equal(after.snapshot.clock_skew_suspected, true);

  const T = '2026-11-20T12:00:00.000000Z';
  const delivered = lead({ created: '2026-11-18T10:00:00.000000Z', delivered: '2026-11-18T10:00:05.000000Z' });
  const covered = run(snap('2026-11-21T12:00:00.000000Z', [delivered, lead({ created: T })]), { cutoff: T });
  assert.deepEqual(pair(covered.historical_lower_bounds.delivered_by_cutoff), [1, 2]);

  const window = run(snap('2026-11-20T12:00:00.040000Z', [lead({ created: '2026-11-20T12:00:00.000000Z' })]));
  assert.equal(window.snapshot.read_version_window_seconds, 0.04);
});

test('an observed Wednesday snapshot gives the exact 1/1; more rows than expected are rejected', () => {
  const monday = lead({ created: '2026-11-16T07:00:00.000000Z', delivered: '2026-11-16T07:00:04.000000Z' });
  const r = run(snap('2026-11-18T12:00:00.000000Z', [monday]));
  assert.equal(r.period, 'interim');
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 1]);
  const extra = lead({ created: '2026-11-17T07:00:00.000000Z' });
  assert.throws(() => run([meta('2026-11-18T12:00:00.000000Z', [monday]), ...stamp('2026-11-18T12:00:00.000000Z', [monday, extra])]),
    /row_count_mismatch/);
});
