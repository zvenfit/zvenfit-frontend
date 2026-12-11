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
