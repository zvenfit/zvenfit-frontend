'use strict';

// Run the planner against the site that quality just built. The bucket exists
// only in this process and exposes the same read operations in both modes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { options, planCleanup } = require('./cleanup-bucket-assets.cjs');
const { configDigest } = require('./lib/deployed-site-config.cjs');

const config = options({ CLEANUP_ENVIRONMENT: process.argv[2] });
const dist = path.join(__dirname, '..', 'dist');
const read = key => fs.readFileSync(path.join(dist, key));
const release = { sha: 'a'.repeat(40), version: 'fixture', digest: configDigest(read) };
const old = '2020-01-01T00:00:00Z';
const now = Date.parse('2020-02-01T00:00:00Z');
const objects = fs
  .readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => {
    const file = path.join(entry.parentPath, entry.name);
    return {
      Key: path.relative(dist, file).split(path.sep).join('/'),
      Size: fs.statSync(file).size,
      LastModified: old,
    };
  });
function absentKey(name) {
  while (fs.existsSync(path.join(dist, name))) name += '.png';
  return name;
}
const retired = { Key: absentKey('_astro/fixture-retired.png'), Size: 123, LastModified: old };
const fresh = { ...retired, Key: absentKey('_astro/fixture-fresh.png'), LastModified: new Date(now).toISOString() };
const outside = { ...retired, Key: absentKey('images/fixture-retired.png') };
const types = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
  '.png': 'image/png',
};
const client = {
  deployment: () => release,
  list: () => [...objects, retired, fresh, outside],
  readAsset: read,
  contentType: key => types[path.extname(key).toLowerCase()] ?? 'application/octet-stream',
  readHtml: key => ({ release, html: read(key) }),
};
for (const execute of [false, true]) {
  const plan = planCleanup({
    config: { ...config, execute },
    dist,
    client,
    sha: release.sha,
    now,
    report(summary) {
      assert.ok(summary.includes(retired.Key));
      assert.ok(summary.includes('Total bytes: **123**'));
    },
  });
  assert.deepEqual(plan, [retired]);
}
console.log(
  `check-cleanup-build: ${config.environment} · ${objects.length} built files · only ${retired.Key} in both plans`,
);
