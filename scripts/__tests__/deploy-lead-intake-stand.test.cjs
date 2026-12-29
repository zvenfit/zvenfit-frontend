'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const SCRIPTS = path.resolve(__dirname, '..');
const NAME = 'zvenfit-lead-intake-stand';
const { project } = require('../monitoring.config.json');

// The script runs from a temporary root. yc and npm are stubs that record their
// arguments and fetch is replaced: nothing reaches the cloud or the repository.
function runDeploy(t, environment, { bindings = '[]', bindingsExit = 0, anonymousStatus = 403 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-stand-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'calls.log');
  const write = (file, text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text, { mode });
  };
  for (const file of [
    'deploy-lead-intake-stand.sh',
    'verify-function-invoker.cjs',
    'assert-private-http.cjs',
    'monitoring.config.json',
  ]) {
    write(`scripts/${file}`, fs.readFileSync(path.join(SCRIPTS, file)));
  }
  write('functions/lead-intake/package.json', '{}');
  write('functions/lead-intake/package-lock.json', '{}');
  write('functions/lead-intake/build/entrypoints/production.js', '');
  write('calls.log', '');
  write(
    'bin/npm',
    `#!/bin/sh
echo "npm $*" >> "${log}"
case "$*" in *build:stand*)
  mkdir -p "${root}/functions/lead-intake/build-stand/entrypoints"
  touch "${root}/functions/lead-intake/build-stand/entrypoints/stand-$STAND_FAULT.js" ;;
esac
`,
    0o755,
  );
  write(
    'bin/yc',
    `#!/bin/sh
echo "yc $*" >> "${log}"
case "$*" in
  *list-access-bindings*) echo '${bindings}'; exit ${bindingsExit} ;;
  *"function get"*json*) echo '{"http_invoke_url":"https://functions.invalid/x"}' ;;
  *"version create"*)
    for argument in "$@"; do
      case "$argument" in --source-path=*) (cd "\${argument#*=}" && find . -type f | sort | sed 's/^/file /') >> "${log}" ;; esac
    done ;;
esac
`,
    0o755,
  );
  write(
    'fetch.cjs',
    `globalThis.fetch = async url => {
  require('node:fs').appendFileSync(${JSON.stringify(log)}, 'fetch ' + url + '\\n');
  return { status: ${anonymousStatus} };
};
`,
  );
  const result = spawnSync('bash', [path.join(root, 'scripts/deploy-lead-intake-stand.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${root}/bin:${process.env.PATH}`,
      NODE_OPTIONS: `--require=${root}/fetch.cjs`,
      ...environment,
    },
  });
  const calls = fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => line.replace(/\/tmp\/zvenfit-lead-stand\.\w+/, '<tmp>').replace(root, '<root>'));

  return { ...result, calls };
}

const VALID = { STAND_FAULT: 'storage', YC_FOLDER_ID: 'staging-folder' };

test('rejects an unknown fault, a site function name and the production folder before any cloud command', t => {
  const cases = [
    [{ ...VALID, STAND_FAULT: '' }, /STAND_FAULT must be/],
    [{ ...VALID, STAND_FAULT: '../index' }, /STAND_FAULT must be/],
    [{ ...VALID, YC_LEAD_STAND_FUNCTION_NAME: 'zvenfit-telegram-lead' }, /must end with -stand/],
    [{ STAND_FAULT: 'none' }, /set YC_FOLDER_ID/],
    [{ ...VALID, YC_FOLDER_ID: project.replace('folder__', '') }, /must not be deployed to the production folder/],
  ];
  for (const [environment, message] of cases) {
    const result = runDeploy(t, environment);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(result.calls, []);
  }
});

test('stops before the version when access bindings are public or unreadable', t => {
  const publicBinding = JSON.stringify([
    { role_id: 'functions.functionInvoker', subject: { type: 'system', id: 'allUsers' } },
  ]);
  for (const options of [{ bindings: publicBinding }, { bindingsExit: 1 }]) {
    const result = runDeploy(t, VALID, options);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /remove functionInvoker bindings/);
    assert.equal(result.calls.length, 2);
  }
});

test('fails when the deployed stand answers an anonymous request', t => {
  const result = runDeploy(t, VALID, { anonymousStatus: 503 });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /private boundary is not proven/);
  assert.doesNotMatch(result.stdout, /OK/);
});

test('each fault deploys its own tagged entrypoint with production limits and no secrets', t => {
  const get = `yc serverless function get --folder-id=staging-folder --name=${NAME}`;
  for (const fault of ['storage', 'telegram', 'deferred', 'none']) {
    const result = runDeploy(t, {
      ...VALID,
      STAND_FAULT: fault,
      LOG_LEVEL: 'error',
      NODE_ENV: 'production',
      TELEGRAM_BOT_TOKEN: 'must-not-leak',
      MONIUM_API_KEY: 'must-not-leak',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls, [
      get,
      `yc serverless function list-access-bindings --folder-id=staging-folder --name=${NAME} --format=json`,
      'npm --prefix <root>/functions/lead-intake run build:stand',
      'npm pkg delete devDependencies --prefix <tmp>',
      [
        `yc serverless function version create --folder-id=staging-folder --function-name=${NAME}`,
        `--runtime=nodejs22 --entrypoint=entrypoints/stand-${fault}.handler --memory=256m --execution-timeout=120s`,
        `--source-path=<tmp> --tags=stand-${fault} --environment LOG_LEVEL=info --environment NODE_ENV=stand`,
      ].join(' '),
      `file ./entrypoints/stand-${fault}.js`,
      'file ./package-lock.json',
      'file ./package.json',
      `${get} --format=json`,
      `fetch https://functions.invalid/x?tag=stand-${fault}`,
    ]);
  }
});

test('the stand limits equal the defaults of the site function', () => {
  const site = fs.readFileSync(path.join(SCRIPTS, 'deploy-lead-intake.sh'), 'utf8');

  for (const [variable, value] of [
    ['YC_LEAD_RUNTIME', 'nodejs22'],
    ['YC_LEAD_MEMORY', '256m'],
    ['YC_LEAD_TIMEOUT', '120s'],
  ]) {
    assert.ok(site.includes(`\${${variable}:-${value}}`), variable);
  }
});
