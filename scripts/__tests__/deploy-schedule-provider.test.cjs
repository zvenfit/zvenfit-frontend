'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const SCRIPT = path.resolve(__dirname, '../deploy-fitbase-schedule.sh');
const SAFE_PATH = process.env.PATH || '/usr/bin:/bin';

function runDeploy(environment) {
  return spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { PATH: SAFE_PATH, ...environment },
  });
}

test('rejects an unsupported deployment environment before any cloud command', () => {
  const result = runDeploy({ DEPLOYMENT_ENVIRONMENT: 'preview' });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /DEPLOYMENT_ENVIRONMENT must be production, staging or stand/);
});

test('requires a Fitbase token only for the production artifact', () => {
  const production = runDeploy({ DEPLOYMENT_ENVIRONMENT: 'production', FUNCTION_INVOKER_MODE: 'public' });
  assert.equal(production.status, 1);
  assert.match(production.stderr, /set FITBASE_API_TOKEN for production/);

  const staging = runDeploy({
    DEPLOYMENT_ENVIRONMENT: 'staging',
    FUNCTION_INVOKER_MODE: 'gateway',
    YC_GATEWAY_SERVICE_ACCOUNT_ID: 'gateway-service-account',
  });
  assert.equal(staging.status, 1);
  assert.doesNotMatch(staging.stderr, /FITBASE_API_TOKEN/);
});

test('rejects environment and access-mode combinations that could select the wrong artifact', () => {
  const publicStaging = runDeploy({ DEPLOYMENT_ENVIRONMENT: 'staging', FUNCTION_INVOKER_MODE: 'public' });
  const privateProduction = runDeploy({ DEPLOYMENT_ENVIRONMENT: 'production', FUNCTION_INVOKER_MODE: 'gateway' });

  assert.match(publicStaging.stderr, /staging must deploy the private staging artifact/);
  assert.match(privateProduction.stderr, /production must deploy the public production artifact/);
});

test('stand deploys only a private, separately named function with an explicit fault', () => {
  const publicStand = runDeploy({
    DEPLOYMENT_ENVIRONMENT: 'stand',
    FUNCTION_INVOKER_MODE: 'public',
    STAND_FAULT: 'none',
  });
  assert.equal(publicStand.status, 1);
  assert.match(publicStand.stderr, /stand must deploy a private function/);

  const productionName = runDeploy({
    DEPLOYMENT_ENVIRONMENT: 'stand',
    FUNCTION_INVOKER_MODE: 'private',
    STAND_FAULT: 'none',
    YC_SCHEDULE_FUNCTION_NAME: 'zvenfit-fitbase-schedule',
  });
  assert.equal(productionName.status, 1);
  assert.match(productionName.stderr, /stand function name must end with -stand/);

  for (const fault of ['', 'crash', 'production', '../index', 'TIMEOUT', ' oom', 'init/../../index']) {
    const result = runDeploy({ DEPLOYMENT_ENVIRONMENT: 'stand', FUNCTION_INVOKER_MODE: 'private', STAND_FAULT: fault });
    assert.equal(result.status, 1, fault);
    assert.match(result.stderr, /STAND_FAULT must be provider, schedule, none, timeout, oom or init/, fault);
  }
  // Runtime faults (#123) pass the same private, -stand checks as the application faults and stop at the
  // first cloud prerequisite.
  for (const fault of ['timeout', 'oom', 'init']) {
    const result = runDeploy({ DEPLOYMENT_ENVIRONMENT: 'stand', FUNCTION_INVOKER_MODE: 'private', STAND_FAULT: fault });
    assert.equal(result.status, 1, fault);
    assert.match(result.stderr, /install Yandex Cloud CLI|set YC_FOLDER_ID/, fault);
    assert.doesNotMatch(result.stderr, /stand must|stand uses|STAND_FAULT must|FITBASE_API_TOKEN/, fault);
    const publicFault = runDeploy({
      DEPLOYMENT_ENVIRONMENT: 'stand',
      FUNCTION_INVOKER_MODE: 'public',
      STAND_FAULT: fault,
    });
    assert.equal(publicFault.status, 1, fault);
    assert.match(publicFault.stderr, /stand must deploy a private function/, fault);
  }

  const privateProduction = runDeploy({
    DEPLOYMENT_ENVIRONMENT: 'production',
    FUNCTION_INVOKER_MODE: 'private',
    FITBASE_API_TOKEN: 'unused',
  });
  assert.equal(privateProduction.status, 1);
  assert.match(privateProduction.stderr, /private mode is only for the stand/);

  const valid = runDeploy({
    DEPLOYMENT_ENVIRONMENT: 'stand',
    FUNCTION_INVOKER_MODE: 'private',
    STAND_FAULT: 'schedule',
  });
  assert.equal(valid.status, 1);
  assert.doesNotMatch(valid.stderr, /stand must|STAND_FAULT must|FITBASE_API_TOKEN/);
});

test('stand keeps the production runtime, memory and timeout', () => {
  for (const name of ['YC_SCHEDULE_RUNTIME', 'YC_SCHEDULE_MEMORY', 'YC_SCHEDULE_TIMEOUT']) {
    for (const fault of ['none', 'timeout', 'oom']) {
      const result = runDeploy({
        DEPLOYMENT_ENVIRONMENT: 'stand',
        FUNCTION_INVOKER_MODE: 'private',
        STAND_FAULT: fault,
        [name]: { YC_SCHEDULE_RUNTIME: 'nodejs22', YC_SCHEDULE_MEMORY: '1024m', YC_SCHEDULE_TIMEOUT: '120s' }[name],
      });
      assert.equal(result.status, 1, `${name} ${fault}`);
      assert.match(result.stderr, /stand uses the production runtime, memory and timeout/, `${name} ${fault}`);
    }
  }
  // Production and staging keep their overrides.
  const staging = runDeploy({
    DEPLOYMENT_ENVIRONMENT: 'staging',
    FUNCTION_INVOKER_MODE: 'gateway',
    YC_GATEWAY_SERVICE_ACCOUNT_ID: 'gateway-service-account',
    YC_SCHEDULE_TIMEOUT: '30s',
  });
  assert.equal(staging.status, 1);
  assert.doesNotMatch(staging.stderr, /stand uses/);
});

test('stand selects a fixed stand entrypoint per fault and never passes runtime flags or secrets', () => {
  const script = require('node:fs').readFileSync(SCRIPT, 'utf8');

  assert.match(script, /run build:stand/);
  assert.match(script, /FUNCTION_ENTRYPOINT="entrypoints\/stand-\$\{STAND_FAULT_VALUE\}\.handler"/);
  assert.match(script, /--tags="stand-\$\{STAND_FAULT_VALUE\}"/);
  assert.doesNotMatch(script, /--environment "STAND_FAULT/);
  assert.match(
    script,
    /FUNCTION_INVOKER_MODE\}" != "public" \]\]; then\n  node "\$\{ROOT_DIR\}\/scripts\/assert-private-http\.cjs"/,
  );
});

// Runs the whole deploy against stub yc and npm in a copy of the repo layout: nothing reaches the cloud.
function runStubbedDeploy({ environment = 'production', exists = true, functionId, config, standFault = 'none' }) {
  const fs = require('node:fs');
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-schedule-'));
  try {
    const bin = path.join(root, 'bin');
    const schedule = path.join(root, 'functions/fitbase-schedule');
    for (const dir of ['build', 'build-staging', 'build-stand']) {
      fs.mkdirSync(path.join(schedule, dir), { recursive: true });
    }
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(root, 'scripts/lib'), { recursive: true });
    for (const file of [
      'deploy-fitbase-schedule.sh',
      'verify-function-invoker.cjs',
      'verify-schedule-function-id.cjs',
      'lib/monium-selector.cjs',
    ]) {
      fs.copyFileSync(path.resolve(__dirname, '..', file), path.join(root, 'scripts', file));
    }
    fs.writeFileSync(path.join(root, 'scripts/monitoring.config.json'), JSON.stringify(config));
    // The private boundary probe makes a network request; its own tests cover it.
    fs.writeFileSync(path.join(root, 'scripts/assert-private-http.cjs'), 'process.exit(0);\n');
    fs.writeFileSync(path.join(schedule, 'package.json'), '{}');
    fs.writeFileSync(path.join(schedule, 'package-lock.json'), '{}');

    const state = path.join(root, 'state');
    if (exists) fs.writeFileSync(`${state}.exists`, '');
    const bindings = {
      production: [{ role_id: 'functions.functionInvoker', subject: { type: 'system', id: 'allUsers' } }],
      staging: [{ role_id: 'functions.functionInvoker', subject: { type: 'serviceAccount', id: 'gateway-sa' } }],
      stand: [],
    }[environment];
    const stub = path.join(root, 'yc-stub.cjs');
    fs.writeFileSync(
      stub,
      `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(`${state}.calls`)}, args.join(' ') + '\\n');
if (args[0] === 'config') process.exit(0);
if (args[2] === 'create') { fs.writeFileSync(${JSON.stringify(`${state}.exists`)}, ''); process.exit(0); }
if (args[2] === 'get') {
  if (!fs.existsSync(${JSON.stringify(`${state}.exists`)})) process.exit(1);
  if (args.includes('--format=json')) process.stdout.write(JSON.stringify({ id: ${JSON.stringify(functionId)}, name: args.find(arg => arg.startsWith('--name=')).slice(7), http_invoke_url: 'https://functions.invalid/x' }));
  process.exit(0);
}
if (args[2] === 'list-access-bindings') { process.stdout.write(${JSON.stringify(JSON.stringify(bindings))}); process.exit(0); }
if (args[2] === 'version') process.exit(0);
process.exit(9);
`,
    );
    fs.writeFileSync(path.join(bin, 'yc'), `#!/bin/sh\nexec '${process.execPath}' '${stub}' "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });

    const result = spawnSync('bash', [path.join(root, 'scripts/deploy-fitbase-schedule.sh')], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${SAFE_PATH}`,
        DEPLOYMENT_ENVIRONMENT: environment,
        FUNCTION_INVOKER_MODE: { production: 'public', staging: 'gateway', stand: 'private' }[environment],
        STAND_FAULT: standFault,
        YC_GATEWAY_SERVICE_ACCOUNT_ID: 'gateway-sa',
        FITBASE_API_TOKEN: 'unused',
        YC_FOLDER_ID: 'folder',
      },
    });
    const calls = fs.existsSync(`${state}.calls`) ? fs.readFileSync(`${state}.calls`, 'utf8') : '';
    return {
      ...result,
      calls,
      callLines: calls
        .trim()
        .split('\n')
        .map(line => line.replace(/--source-path=\S+/, '--source-path=<tmp>')),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const monitoringConfig = require('../monitoring.config.json');
const PINNED_ID = monitoringConfig.logMetrics
  .find(item => item.id === 'zvenfit_fitbase_errors_5m')
  .selector.match(/resource_id="([^"]+)"/)[1];
// A valid-looking cloud ID of a function recreated under the same name.
const NEW_ID = 'd4enewfunction0000id';
const SCHEDULE_METRIC_IDS = [
  'zvenfit_fitbase_errors_5m',
  'zvenfit_schedule_runtime_errors_1m',
  'zvenfit_schedule_error_fields_1m',
  'zvenfit_schedule_client_cancellations_5m',
];
const GET = 'serverless function get --name=zvenfit-fitbase-schedule';
const IAM = 'serverless function list-access-bindings --name=zvenfit-fitbase-schedule --format=json';
const ORIGINS =
  '--environment ALLOWED_ORIGINS=https://zvenfit.ru,https://www.zvenfit.ru,https://zvenigorod.zvenfit.ru --environment LOG_LEVEL=info';
const PRODUCTION_CALLS = [
  'config set folder-id folder',
  GET,
  `${GET} --format=json`,
  IAM,
  `serverless function version create --function-name=zvenfit-fitbase-schedule --runtime=nodejs22 --entrypoint=index.handler --memory=128m --execution-timeout=15s --source-path=<tmp> --environment DEPLOYMENT_ENVIRONMENT=production ${ORIGINS} --environment NODE_ENV=production --environment FITBASE_API_TOKEN=unused --environment FITBASE_DOMAIN=zvenfit`,
  `${GET} --format=json`,
];
const PRODUCTION_STDOUT = 'deploy-fitbase-schedule: OK\nSCHEDULE_API_URL=https://functions.invalid/x\n';
const mismatchWarning = id =>
  `::warning::deploy-fitbase-schedule: zvenfit-fitbase-schedule has cloud ID ${id}, the Monium schedule selectors read ${PINNED_ID}; update resource_id (docs/monitoring.md, «3. Fitbase errors»)\n`;

test('production deploy compares the existing function ID with the Monium schedule selectors before IAM', () => {
  const same = runStubbedDeploy({ functionId: PINNED_ID, config: monitoringConfig });
  assert.equal(same.status, 0, same.stderr);
  assert.deepEqual(same.callLines, PRODUCTION_CALLS);
  assert.equal(same.stdout, PRODUCTION_STDOUT);

  // Recreated by an admin under the same name with the right IAM: the create branch is skipped,
  // the deploy warns and continues.
  const recreated = runStubbedDeploy({ functionId: NEW_ID, config: monitoringConfig });
  assert.equal(recreated.status, 0, recreated.stderr);
  assert.deepEqual(recreated.callLines, PRODUCTION_CALLS);
  assert.equal(recreated.stdout, mismatchWarning(NEW_ID) + PRODUCTION_STDOUT);
});

test('production deploy warns about a function created with a new ID', () => {
  const created = runStubbedDeploy({ exists: false, functionId: NEW_ID, config: monitoringConfig });
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(created.callLines, [
    'config set folder-id folder',
    GET,
    'serverless function create --name=zvenfit-fitbase-schedule',
    ...PRODUCTION_CALLS.slice(2),
  ]);
  assert.equal(created.stdout, mismatchWarning(NEW_ID) + PRODUCTION_STDOUT);
});

test('staging and stand deploys do not compare the function ID', () => {
  const staging = runStubbedDeploy({ environment: 'staging', functionId: 'staging-id', config: monitoringConfig });
  assert.equal(staging.status, 0, staging.stderr);
  assert.deepEqual(staging.callLines, [
    'config set folder-id folder',
    GET,
    IAM,
    `serverless function version create --function-name=zvenfit-fitbase-schedule --runtime=nodejs22 --entrypoint=entrypoints/staging.handler --memory=128m --execution-timeout=15s --source-path=<tmp> --tags=staging-live --environment DEPLOYMENT_ENVIRONMENT=staging ${ORIGINS} --environment NODE_ENV=staging`,
    `${GET} --format=json`,
  ]);
  assert.doesNotMatch(staging.stdout, /::warning::/);

  const stand = runStubbedDeploy({ environment: 'stand', functionId: 'stand-id', config: monitoringConfig });
  assert.equal(stand.status, 0, stand.stderr);
  assert.equal(stand.callLines.filter(line => line.endsWith('--format=json') && line.includes(' get ')).length, 1);
  assert.match(stand.calls, /version create .*--tags=stand-none/);
  assert.doesNotMatch(stand.stdout, /::warning::/);
});

test('stand deploys each runtime fault with its own entrypoint and tag at production limits', () => {
  for (const standFault of ['timeout', 'oom', 'init']) {
    const stand = runStubbedDeploy({
      environment: 'stand',
      standFault,
      functionId: 'stand-id',
      config: monitoringConfig,
    });
    assert.equal(stand.status, 0, stand.stderr);
    const version = [
      'serverless function version create --function-name=zvenfit-fitbase-schedule-stand',
      `--runtime=nodejs22 --entrypoint=entrypoints/stand-${standFault}.handler`,
      `--memory=128m --execution-timeout=15s --source-path=<tmp> --tags=stand-${standFault}`,
      `--environment DEPLOYMENT_ENVIRONMENT=stand ${ORIGINS} --environment NODE_ENV=stand`,
    ].join(' ');
    assert.deepEqual(stand.callLines, [
      'config set folder-id folder',
      'serverless function get --name=zvenfit-fitbase-schedule-stand',
      'serverless function list-access-bindings --name=zvenfit-fitbase-schedule-stand --format=json',
      version,
      'serverless function get --name=zvenfit-fitbase-schedule-stand --format=json',
    ]);
  }
});

test('production deploy stops when a schedule selector pins another or no single function ID', () => {
  // [name, metrics to change, change, expected error]
  const variants = [];
  for (const metricId of SCHEDULE_METRIC_IDS) {
    variants.push([
      `${metricId}: other ID`,
      [metricId],
      selector => selector.replace(PINNED_ID, NEW_ID),
      /schedule selectors pin different resource_id/,
    ]);
    variants.push([
      `${metricId}: contradiction`,
      [metricId],
      selector => selector.replace(/\}$/, `, resource_id!="${PINNED_ID}"}`),
      new RegExp(`${metricId} must have exactly one condition`),
    ]);
    // Owner's review of 6efe92a: the equality alone matched the function ID and the deploy passed.
    for (const extra of [
      'resource_id>0',
      'resource_id>=0',
      'resource_id<0',
      'resource_id =~ ".*"',
      'resource_id!~"x"',
      'resource_id!=="x"',
      "resource_id!=*'x'",
      'resource_id="-"',
    ]) {
      variants.push([
        `${metricId}: ${extra}`,
        [metricId],
        selector => selector.replace(/\}$/, `, ${extra}}`),
        new RegExp(`${metricId} must have exactly one condition`),
      ]);
    }
    variants.push([
      `${metricId}: unparsable`,
      [metricId],
      selector => selector.replace(/\}$/, ', resource_id}'),
      new RegExp(`${metricId}: monium selector`),
    ]);
  }
  // The same invalid value in every selector would still agree between them (owner's review of 47b47f3).
  for (const [name, value] of [
    ['empty', '""'],
    ['exact *', '=="*"'],
    ['exact -', '=="-"'],
    ['exact empty', '==""'],
    ['uppercase', `"${PINNED_ID.toUpperCase()}"`],
    ['short', `"${PINNED_ID.slice(0, 19)}"`],
  ]) {
    variants.push([
      `all selectors: ${name}`,
      SCHEDULE_METRIC_IDS,
      selector =>
        selector.replace(
          `resource_id="${PINNED_ID}"`,
          value.startsWith('==') ? `resource_id${value}` : `resource_id=${value}`,
        ),
      /must have exactly one condition|not a function ID/,
    ]);
  }
  // The same glob in every selector would still agree between them.
  variants.push([
    'all selectors: glob',
    SCHEDULE_METRIC_IDS,
    selector => selector.replace(PINNED_ID, `${PINNED_ID.slice(0, 6)}*`),
    /must have exactly one condition/,
  ]);
  for (const [name, metricIds, change, error] of variants) {
    const broken = structuredClone(monitoringConfig);
    for (const metricId of metricIds) {
      const metric = broken.logMetrics.find(item => item.id === metricId);
      metric.selector = change(metric.selector);
    }
    const result = runStubbedDeploy({ functionId: PINNED_ID, config: broken });
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, error, name);
    assert.match(result.stderr, /cannot compare the cloud ID of zvenfit-fitbase-schedule/, name);
    assert.doesNotMatch(result.calls, /version create/, name);
  }

  for (const functionId of ['', 'not-a-cloud-id']) {
    const noId = runStubbedDeploy({ functionId, config: monitoringConfig });
    assert.equal(noId.status, 1, functionId);
    assert.match(noId.stderr, /function JSON has no cloud id/, functionId);
    assert.doesNotMatch(noId.calls, /version create/, functionId);
  }

  // Every log metric that pins the schedule function is covered by the deploy check.
  const verifier = require('node:fs').readFileSync(
    path.resolve(__dirname, '../verify-schedule-function-id.cjs'),
    'utf8',
  );
  const pinning = monitoringConfig.logMetrics.filter(item => item.selector?.includes(`resource_id="${PINNED_ID}"`));
  assert.deepEqual(pinning.map(item => item.id).sort(), [...SCHEDULE_METRIC_IDS].sort());
  for (const metricId of SCHEDULE_METRIC_IDS) {
    assert.match(verifier, new RegExp(`'${metricId}'`), `${metricId} is not compared by the deploy check`);
  }
});
