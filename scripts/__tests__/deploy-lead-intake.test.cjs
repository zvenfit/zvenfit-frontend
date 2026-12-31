'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const deployScript = fs.readFileSync(path.join(ROOT, 'scripts/deploy-lead-intake.sh'), 'utf8');
const scheduleDeployScript = fs.readFileSync(path.join(ROOT, 'scripts/deploy-fitbase-schedule.sh'), 'utf8');
const trafficDeployScript = fs.readFileSync(path.join(ROOT, 'scripts/deploy-site-traffic.sh'), 'utf8');
const gatewayDeployScript = fs.readFileSync(path.join(ROOT, 'scripts/deploy-staging-gateway.sh'), 'utf8');
const productionWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/main.yml'), 'utf8');
const stagingWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/staging.yml'), 'utf8');
const reusableWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/_deploy-environment.yml'), 'utf8');
const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function workflowJob(workflow, jobId) {
  const start = workflow.indexOf(`\n  ${jobId}:\n`);
  assert.notEqual(start, -1, `workflow job ${jobId} is missing`);
  const job = workflow.slice(start + 1);
  const next = job.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);

  return next === -1 ? job : job.slice(0, next + 1);
}

function jobBlock(job, key) {
  const lines = job
    .slice(job.indexOf(`\n    ${key}:\n`) + 1)
    .split('\n')
    .slice(1);
  const end = lines.findIndex(line => !line.startsWith('      '));

  return lines.slice(0, end === -1 ? lines.length : end).join('\n');
}

const EMERGENCY_RELEASE = "github.event_name == 'workflow_dispatch' && inputs.skip_staging";

test('production wrapper keeps every existing production resource name', () => {
  const production = workflowJob(productionWorkflow, 'production');

  assert.match(production, /deployment_environment: production/);
  assert.match(production, /site_url: https:\/\/zvenfit\.ru/);
  assert.match(production, /s3_bucket: zvenfit-frontend(?:\n|$)/);
  assert.match(production, /lead_function_name: zvenfit-telegram-lead(?:\n|$)/);
  assert.match(production, /schedule_function_name: zvenfit-fitbase-schedule(?:\n|$)/);
  assert.match(production, /traffic_function_name: zvenfit-site-traffic(?:\n|$)/);
  assert.match(production, /lead_retry_trigger_name: zvenfit-lead-telegram-retry(?:\n|$)/);
  assert.match(production, /ydb_database_name: zvenfit-leads(?:\n|$)/);
});

test('release deploys staging, runs E2E and only then production', () => {
  const staging = workflowJob(productionWorkflow, 'staging');
  const e2e = workflowJob(productionWorkflow, 'e2e');
  const production = workflowJob(productionWorkflow, 'production');
  const release = workflowJob(productionWorkflow, 'release');

  assert.match(productionWorkflow, /on:\n {2}push:\n {4}branches:\n {6}- main\n/);
  assert.match(staging, /needs: release-path/);
  assert.match(staging, /deployment_environment: staging/);
  assert.match(e2e, /needs: staging/);
  assert.match(production, /needs: \[release-path, e2e\]/);
  assert.match(production, /!cancelled\(\)/);
  assert.match(production, /needs\.release-path\.result == 'success'/);
  assert.match(production, /needs\.e2e\.result == 'success'/);
  assert.doesNotMatch(production, /always\(\)|continue-on-error/);
  assert.match(release, /needs: production/);
});

test('emergency release requires an explicit dispatch from main with a reason', () => {
  const releasePath = workflowJob(productionWorkflow, 'release-path');
  const script = releasePath.slice(releasePath.indexOf('run: |'));

  assert.match(productionWorkflow, /skip_staging:\n\s+description: .+\n\s+type: boolean\n\s+default: false/);
  assert.match(productionWorkflow, /reason:\n\s+description: .+\n\s+type: string/);
  assert.match(releasePath, /REASON: \$\{\{ inputs\.reason \}\}/);
  assert.doesNotMatch(script, /\$\{\{/, 'dispatch inputs reach the script only through env');
  assert.match(script, /"\$GITHUB_REF" != "refs\/heads\/main"/);
  assert.match(script, /requires a reason/);
  assert.ok(workflowJob(productionWorkflow, 'staging').includes(`!(${EMERGENCY_RELEASE})`));
  assert.ok(workflowJob(productionWorkflow, 'production').includes(`(${EMERGENCY_RELEASE})`));
});

test('release staging matches the manual staging wrapper and receives no production secrets', () => {
  const releaseStaging = workflowJob(productionWorkflow, 'staging');
  const manualStaging = workflowJob(stagingWorkflow, 'deploy');

  const manualProfile = '      staging_cookie_analytics_profile: ${{ inputs.staging_cookie_analytics_profile }}\n';
  assert.ok(jobBlock(manualStaging, 'with').includes(manualProfile));
  assert.equal(jobBlock(releaseStaging, 'with'), jobBlock(manualStaging, 'with').replace(manualProfile, ''));
  assert.equal(jobBlock(releaseStaging, 'secrets'), jobBlock(manualStaging, 'secrets'));
  assert.doesNotMatch(releaseStaging, /TELEGRAM_BOT_TOKEN|FITBASE_API_TOKEN|MONIUM_API_KEY/);
});

test('manual staging alone can select the protected metrika profile', () => {
  assert.match(stagingWorkflow, /options: \[fixture, metrika\]\n\s+default: fixture/);
  assert.doesNotMatch(productionWorkflow, /staging_cookie_analytics_profile/);
  assert.match(reusableWorkflow, /staging_cookie_analytics_profile:\n(?:[^\n]+\n){2}\s+default: fixture/);
  assert.match(reusableWorkflow, /COOKIE_ANALYTICS_MODE: .+deployment_environment == 'staging' && inputs\.site_access_mode == 'authenticated-gateway'.+\|\| 'disabled'/);
  assert.match(workflowJob(stagingWorkflow, 'e2e'), /if: inputs\.staging_cookie_analytics_profile != 'metrika'/);
});

test('deploy workflows share one non-cancelling concurrency group', () => {
  for (const workflow of [productionWorkflow, stagingWorkflow]) {
    assert.match(workflow, /\nconcurrency:\n {2}group: deploy\n {2}cancel-in-progress: false\n/);
  }
});

test('every workflow job that runs on a runner fails within 20 minutes instead of hanging', () => {
  const workflowDirectory = path.join(ROOT, '.github/workflows');

  for (const file of fs.readdirSync(workflowDirectory).filter(name => /\.ya?ml$/.test(name))) {
    const workflow = fs.readFileSync(path.join(workflowDirectory, file), 'utf8');
    const jobIds = [...workflow.split('\njobs:\n')[1].matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map(match => match[1]);

    assert.notEqual(jobIds.length, 0, `${file} declares no jobs`);
    for (const jobId of jobIds) {
      const job = workflowJob(workflow, jobId);
      if (!/\n {4}runs-on:/.test(job)) continue;

      const timeout = job.match(/\n {4}timeout-minutes: (\d+)\n/);
      assert.ok(timeout, `${file} job ${jobId} must set timeout-minutes`);
      assert.ok(Number(timeout[1]) <= 20, `${file} job ${jobId} must fail within 20 minutes`);
    }
  }
});

test('pull requests keep the quality check that the main ruleset requires', () => {
  const qualityWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/quality.yml'), 'utf8');

  assert.match(qualityWorkflow, /\non:\n(?: {2}.*\n)* {2}pull_request:/);
  assert.doesNotMatch(
    qualityWorkflow,
    /\n {2}pull_request:\n(?: {4}.*\n)* {4}paths(?:-ignore)?:/,
    'a path filter would leave the required check pending',
  );
  assert.match(qualityWorkflow, /\njobs:\n {2}quality:\n/);
  assert.doesNotMatch(workflowJob(qualityWorkflow, 'quality'), /\n {4}name:/, 'a job name renames the check');
});

test('staging wrapper is manual-only and uses isolated resource names', () => {
  assert.match(stagingWorkflow, /on:\n  workflow_dispatch:/);
  assert.doesNotMatch(stagingWorkflow, /pull_request|push:/);
  assert.match(stagingWorkflow, /deployment_environment: staging/);
  assert.match(stagingWorkflow, /site_url: https:\/\/staging\.zvenfit\.ru/);

  for (const input of [
    's3_bucket: zvenfit-frontend-staging',
    'lead_function_name: zvenfit-telegram-lead-staging',
    'schedule_function_name: zvenfit-fitbase-schedule-staging',
    'traffic_function_name: zvenfit-site-traffic-staging',
    'lead_retry_trigger_name: zvenfit-lead-telegram-retry-staging',
    'ydb_database_name: zvenfit-leads-staging',
  ]) {
    assert.match(stagingWorkflow, new RegExp(`${input}(?:\\n|$)`));
  }

  assert.match(stagingWorkflow, /allowed_origins: https:\/\/staging\.zvenfit\.ru/);
});

test('staging E2E delegates to one immutable autotests revision after deploy', () => {
  const revisions = [
    { workflow: stagingWorkflow, deployJob: 'deploy' },
    { workflow: productionWorkflow, deployJob: 'staging' },
  ].map(({ workflow, deployJob }) => {
    const e2eJob = workflowJob(workflow, 'e2e');
    const workflowReference = e2eJob.match(
      /uses: zvenfit\/zvenfit-autotests\/\.github\/workflows\/staging-smoke\.yml@([0-9a-f]{40})/,
    );

    assert.match(e2eJob, new RegExp(`needs: ${deployJob}\\n`));
    assert.ok(workflowReference, 'staging E2E must call a commit-pinned autotests workflow');
    assert.match(e2eJob, new RegExp(`autotests_ref: ${workflowReference[1]}`));
    assert.match(e2eJob, /STAGING_BASIC_AUTH_USERNAME: \$\{\{ secrets\.STAGING_BASIC_AUTH_USERNAME \}\}/);
    assert.match(e2eJob, /STAGING_BASIC_AUTH_PASSWORD: \$\{\{ secrets\.STAGING_BASIC_AUTH_PASSWORD \}\}/);
    assert.doesNotMatch(e2eJob, /TELEGRAM_BOT_TOKEN|FITBASE_API_TOKEN|MONIUM_API_KEY/);
    assert.doesNotMatch(e2eJob, /npm (?:ci|run)|npx playwright|runs-on:/);

    return workflowReference[1];
  });

  assert.equal(revisions[0], revisions[1], 'release and manual staging must run the same E2E revision');
});

test('frontend does not own Playwright code or dependencies', () => {
  const allDependencies = {
    ...packageJson.dependencies,
    ...packageJson.devDependencies,
    ...packageJson.optionalDependencies,
    ...packageJson.peerDependencies,
  };

  for (const [name, command] of Object.entries(packageJson.scripts ?? {})) {
    assert.doesNotMatch(name, /playwright|e2e/i, `${name} belongs in zvenfit-autotests`);
    assert.doesNotMatch(command, /playwright|tests?[:/]e2e|tests?[:/]staging/i, `${name} belongs in zvenfit-autotests`);
  }
  for (const dependency of ['@playwright/test', 'playwright', 'playwright-core']) {
    assert.equal(allDependencies[dependency], undefined, `${dependency} belongs in zvenfit-autotests`);
  }
  const trackedFiles = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  const forbiddenPaths = trackedFiles.filter(
    relativePath =>
      /^(?:e2e|tests\/(?:e2e|staging))(?:\/|$)/.test(relativePath) ||
      /(?:^|\/)playwright(?:\.[^/]+)*\.config\.[cm]?[jt]s$/.test(relativePath),
  );
  assert.deepEqual(forbiddenPaths, [], `browser-test files belong in zvenfit-autotests: ${forbiddenPaths.join(', ')}`);

  const sourceExtensions = new Set(['.cjs', '.js', '.jsx', '.mjs', '.ts', '.tsx']);
  const guardPath = path.relative(ROOT, __filename);
  const playwrightImports = trackedFiles.filter(relativePath => {
    const sourcePath = path.join(ROOT, relativePath);
    if (relativePath === guardPath || !sourceExtensions.has(path.extname(relativePath)) || !fs.existsSync(sourcePath)) return false;
    const source = fs.readFileSync(sourcePath, 'utf8');
    return /(?:from\s*|require\(\s*|import\(\s*)['"](?:@playwright\/test|playwright(?:-core)?)(?:\/[^'"]*)?['"]/.test(
      source,
    );
  });
  assert.deepEqual(
    playwrightImports,
    [],
    `Playwright imports belong in zvenfit-autotests: ${playwrightImports.join(', ')}`,
  );

  for (const relativeDirectory of ['e2e', 'tests/e2e', 'tests/staging']) {
    const directory = path.join(ROOT, relativeDirectory);
    const files = fs.existsSync(directory) ? fs.readdirSync(directory, { recursive: true }) : [];
    assert.deepEqual(files, [], `${relativeDirectory} browser tests belong in zvenfit-autotests`);
  }
});

test('production and staging call the same reusable workflow without secret inheritance', () => {
  for (const workflow of [productionWorkflow, stagingWorkflow]) {
    assert.match(workflow, /uses: \.\/\.github\/workflows\/_deploy-environment\.yml/);
    assert.doesNotMatch(workflow, /secrets: inherit/);
  }
  assert.match(productionWorkflow, /TELEGRAM_BOT_TOKEN: \$\{\{ secrets\.TELEGRAM_BOT_TOKEN \}\}/);
  assert.doesNotMatch(stagingWorkflow, /TELEGRAM_BOT_TOKEN|FITBASE_API_TOKEN|MONIUM_API_KEY/);
  assert.match(stagingWorkflow, /LEAD_RATE_LIMIT_SECRET: \$\{\{ secrets\.LEAD_RATE_LIMIT_SECRET \}\}/);
  assert.match(stagingWorkflow, /STAGING_BASIC_AUTH_USERNAME: \$\{\{ secrets\.STAGING_BASIC_AUTH_USERNAME \}\}/);
  assert.match(stagingWorkflow, /STAGING_BASIC_AUTH_PASSWORD: \$\{\{ secrets\.STAGING_BASIC_AUTH_PASSWORD \}\}/);
  assert.match(reusableWorkflow, /STAGING_BASIC_AUTH_USERNAME:\n\s+required: false/);
  assert.match(reusableWorkflow, /STAGING_BASIC_AUTH_PASSWORD:\n\s+required: false/);
});

test('every deploy gets a unique asset cache version from its workflow run', () => {
  assert.match(reusableWorkflow, /ASSET_VERSION: \$\{\{ github\.run_number \}\}/);
  assert.doesNotMatch(reusableWorkflow, /vars\.ASSET_VERSION/);
});

test('reusable workflow validates config before cloud deploy jobs', () => {
  const validationJob = reusableWorkflow.indexOf('  validate-config:');
  const qualityJob = reusableWorkflow.indexOf('  quality-checks:');
  const leadDeployJob = reusableWorkflow.indexOf('  deploy-function:');
  const scheduleDeployJob = reusableWorkflow.indexOf('  deploy-schedule-function:');
  const trafficDeployJob = reusableWorkflow.indexOf('  deploy-traffic-function:');
  const authorizerDeployJob = reusableWorkflow.indexOf('  deploy-authorizer:');
  const siteDeployJob = reusableWorkflow.indexOf('  deploy-site:');

  assert.equal(validationJob >= 0, true);
  assert.equal(qualityJob > validationJob, true);
  assert.equal(leadDeployJob > qualityJob, true);
  assert.equal(scheduleDeployJob > leadDeployJob, true);
  assert.equal(trafficDeployJob > scheduleDeployJob, true);
  assert.equal(authorizerDeployJob > trafficDeployJob, true);
  assert.equal(siteDeployJob > authorizerDeployJob, true);
  // The production build checks the actual counter. Keep the workflow contract about its source and consumer.
  assert.ok(reusableWorkflow.slice(qualityJob, leadDeployJob).includes('vars.YANDEX_METRIKA_ID'));
  assert.ok(reusableWorkflow.slice(siteDeployJob).includes('needs.quality-checks.outputs.metrika_id'));
  assert.match(reusableWorkflow.slice(leadDeployJob, scheduleDeployJob), /needs: \[validate-config, quality-checks\]/);
  assert.match(
    reusableWorkflow.slice(scheduleDeployJob, trafficDeployJob),
    /needs: \[validate-config, quality-checks\]/,
  );
  assert.match(
    reusableWorkflow.slice(trafficDeployJob, authorizerDeployJob),
    /needs: \[validate-config, quality-checks\]/,
  );
  assert.match(
    reusableWorkflow.slice(siteDeployJob),
    /needs: \[validate-config, quality-checks, deploy-function, deploy-schedule-function, deploy-traffic-function, deploy-authorizer\]/,
  );
});

test('every deploy job is protected by the selected GitHub Environment', () => {
  const leadDeployJob = reusableWorkflow.indexOf('  deploy-function:');
  const scheduleDeployJob = reusableWorkflow.indexOf('  deploy-schedule-function:');
  const trafficDeployJob = reusableWorkflow.indexOf('  deploy-traffic-function:');
  const authorizerDeployJob = reusableWorkflow.indexOf('  deploy-authorizer:');
  const siteDeployJob = reusableWorkflow.indexOf('  deploy-site:');
  const environmentGuard = /environment: \$\{\{ inputs\.deployment_environment \}\}/;

  assert.match(reusableWorkflow.slice(leadDeployJob, scheduleDeployJob), environmentGuard);
  assert.match(reusableWorkflow.slice(scheduleDeployJob, trafficDeployJob), environmentGuard);
  assert.match(reusableWorkflow.slice(trafficDeployJob, authorizerDeployJob), environmentGuard);
  assert.match(reusableWorkflow.slice(authorizerDeployJob, siteDeployJob), environmentGuard);
  assert.match(reusableWorkflow.slice(siteDeployJob), environmentGuard);
});

test('reusable workflow passes resource identities explicitly instead of using production defaults', () => {
  assert.match(reusableWorkflow, /YC_LEAD_FUNCTION_NAME: \$\{\{ inputs\.lead_function_name \}\}/);
  assert.match(reusableWorkflow, /YC_LEAD_RETRY_TRIGGER_NAME: \$\{\{ inputs\.lead_retry_trigger_name \}\}/);
  assert.match(reusableWorkflow, /YC_SCHEDULE_FUNCTION_NAME: \$\{\{ inputs\.schedule_function_name \}\}/);
  assert.match(reusableWorkflow, /YC_TRAFFIC_FUNCTION_NAME: \$\{\{ inputs\.traffic_function_name \}\}/);
  assert.match(reusableWorkflow, /YDB_DATABASE_NAME: \$\{\{ inputs\.ydb_database_name \}\}/);
  assert.match(reusableWorkflow, /YDB_DATABASE_ID: \$\{\{ vars\.YDB_DATABASE_ID \}\}/);
  assert.match(reusableWorkflow, /YC_STAGING_GATEWAY_ID: \$\{\{ vars\.YC_STAGING_GATEWAY_ID \}\}/);
  assert.match(reusableWorkflow, /s3:\/\/\$\{\{ inputs\.s3_bucket \}\}/);
  assert.doesNotMatch(reusableWorkflow, /zvenfit-telegram-lead(?:\n|'|")/);
  assert.doesNotMatch(reusableWorkflow, /zvenfit-fitbase-schedule(?:\n|'|")/);
});

test('staging gateway deploy uses the resource ID when CI cannot list gateways in the folder', () => {
  assert.match(gatewayDeployScript, /GATEWAY_ID="\$\{YC_STAGING_GATEWAY_ID:-\}"/);
  assert.match(gatewayDeployScript, /GATEWAY_REF_ARGS=\(--id="\$\{GATEWAY_ID\}"\)/);
  assert.match(gatewayDeployScript, /api-gateway get "\$\{GATEWAY_REF_ARGS\[@\]\}"/);
  assert.match(gatewayDeployScript, /api-gateway update \\\n+  "\$\{GATEWAY_REF_ARGS\[@\]\}"/);
});

test('lead deploy verifies YDB, migrates schema, and only then creates a function version', () => {
  const integration = deployScript.indexOf('run test:integration');
  const migration = deployScript.indexOf('run migrate');
  const deploy = deployScript.indexOf('yc serverless function version create');

  assert.equal(integration >= 0, true);
  assert.equal(migration > integration, true);
  assert.equal(deploy > migration, true);
});

test('pre-deploy YDB checks get more driver attempts than the function itself', () => {
  for (const command of ['run test:integration', 'run migrate']) {
    const start = deployScript.lastIndexOf('\n\n', deployScript.indexOf(command));
    const invocation = deployScript.slice(start, deployScript.indexOf(command));
    assert.match(invocation, /YDB_READY_TIMEOUT_MS="\$\{YDB_CI_READY_TIMEOUT_MS\}"/, command);
    assert.match(invocation, /YDB_INIT_ATTEMPTS="\$\{YDB_CI_INIT_ATTEMPTS\}"/, command);
  }
  assert.match(deployScript, /YDB_CI_INIT_ATTEMPTS="\$\{YDB_CI_INIT_ATTEMPTS:-[2-9]\}"/);
  assert.doesNotMatch(deployScript, /--environment[^\n]*YDB_INIT_ATTEMPTS/, 'the function keeps its own defaults');
});

test('pre-deploy YDB checks are repeated on fresh processes a bounded number of times and cannot hang', () => {
  assert.match(
    deployScript,
    /run_ydb_check\(\) \{[\s\S]*?until "\$@"; do[\s\S]*?if \(\( attempt >= attempts \)\); then[\s\S]*?return 1/,
  );
  assert.match(
    deployScript,
    /run_ydb_check "YDB integration test" "\$\{YDB_CI_TEST_ATTEMPTS\}" \\\n  env [\s\S]*?run test:integration/,
  );
  assert.match(
    deployScript,
    /run_ydb_check "YDB migration" "\$\{YDB_CI_MIGRATE_ATTEMPTS\}" \\\n  env [\s\S]*?run migrate/,
  );
  assert.match(deployScript, /YDB_CI_TEST_ATTEMPTS="\$\{YDB_CI_TEST_ATTEMPTS:-[2-5]\}"/);
  const functionPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'functions/lead-intake/package.json'), 'utf8'));
  assert.match(
    functionPackage.scripts['test:integration'],
    /--test --test-force-exit /,
    'a leaked YDB driver must not keep the test process alive',
  );
});

test('direct Monium metrics require and deploy the environment-scoped API key secret', () => {
  assert.match(reusableWorkflow, /MONIUM_API_KEY: \$\{\{ secrets\.MONIUM_API_KEY \}\}/);
  assert.match(deployScript, /set MONIUM_API_KEY when direct metrics are enabled/);
  assert.match(deployScript, /if \[\[ -n "\$\{MONIUM_API_KEY\}" \]\]; then/);
  assert.match(deployScript, /--environment MONIUM_API_KEY="\$\{MONIUM_API_KEY\}"/);
});

test('production deploy requires and passes bounded Telegram fallback routes', () => {
  assert.match(reusableWorkflow, /TELEGRAM_API_FALLBACK_IPV4S: \$\{\{ vars\.TELEGRAM_API_FALLBACK_IPV4S \}\}/);
  assert.match(deployScript, /TELEGRAM_API_FALLBACK_IPV4S="\$\{TELEGRAM_API_FALLBACK_IPV4S:-\}"/);
  assert.match(deployScript, /must contain 1-5 IPv4 addresses/);
  assert.match(deployScript, /--environment TELEGRAM_API_FALLBACK_IPV4S=/);
  assert.match(envExample, /^TELEGRAM_API_FALLBACK_IPV4S=$/m);
});

test('lead direct metrics deploy the canonical application and function taxonomy', () => {
  assert.match(reusableWorkflow, /MONIUM_APPLICATION: zvenfit-frontend/);
  assert.match(reusableWorkflow, /MONIUM_ENVIRONMENT: \$\{\{ inputs\.deployment_environment \}\}/);
  assert.match(reusableWorkflow, /MONIUM_COMPONENT: zvenfit-lead-intake/);
  assert.match(reusableWorkflow, /MONIUM_RESOURCE_ID: \$\{\{ inputs\.lead_function_name \}\}/);

  for (const variable of ['MONIUM_APPLICATION', 'MONIUM_ENVIRONMENT', 'MONIUM_COMPONENT', 'MONIUM_RESOURCE_ID']) {
    assert.match(deployScript, new RegExp(`--environment ${variable}="\\$\\{${variable}\\}"`));
  }

  assert.match(reusableWorkflow, /MONIUM_METRICS_TIMEOUT_MS: '5000'/);
  assert.match(deployScript, /MONIUM_METRICS_TIMEOUT_MS="\$\{MONIUM_METRICS_TIMEOUT_MS:-5000\}"/);
  assert.match(envExample, /^MONIUM_METRICS_TIMEOUT_MS=5000$/m);
});

test('lead deployment packages the environment-specific artifact with its own entrypoint', () => {
  assert.match(deployScript, /run build:staging/);
  assert.match(deployScript, /BUILD_DIR=.*lead-intake\/build-staging/);
  assert.match(deployScript, /FUNCTION_ENTRYPOINT="entrypoints\/staging\.handler"/);
  assert.match(deployScript, /BUILD_DIR=.*lead-intake\/build"/);
  assert.match(deployScript, /FUNCTION_ENTRYPOINT="index\.handler"/);
  assert.match(deployScript, /cp -R/);
});

test('regular CI keeps retry-trigger administration bootstrap-only', () => {
  assert.match(deployScript, /MANAGE_LEAD_RETRY_TRIGGER/);
  assert.match(reusableWorkflow, /MANAGE_LEAD_RETRY_TRIGGER: 'false'/);
  assert.match(deployScript, /TRIGGER_ID=.*serverless trigger get/);
  assert.match(deployScript, /serverless trigger update timer[\s\\]+--id="\$\{TRIGGER_ID\}"/);
});

test('regular deploy verifies public access without mutating function IAM', () => {
  for (const script of [deployScript, scheduleDeployScript, trafficDeployScript]) {
    assert.match(script, /serverless function list-access-bindings/);
    assert.match(script, /verify-function-invoker\.cjs/);
    assert.doesNotMatch(script, /^yc serverless function allow-unauthenticated-invoke/m);
  }
});

test('staging deploy uses private gateway IAM while production remains public', () => {
  assert.match(productionWorkflow, /site_access_mode: public/);
  assert.match(stagingWorkflow, /site_access_mode: authenticated-gateway/);
  assert.match(stagingWorkflow, /gateway_name: zvenfit-staging/);
  assert.match(stagingWorkflow, /authorizer_function_name: zvenfit-staging-authorizer/);
  assert.match(reusableWorkflow, /FUNCTION_INVOKER_MODE:/);
  assert.match(reusableWorkflow, /YC_GATEWAY_SERVICE_ACCOUNT_ID:/);
  assert.match(reusableWorkflow, /bash scripts\/deploy-staging-authorizer\.sh/);
  assert.match(reusableWorkflow, /bash scripts\/deploy-staging-gateway\.sh/);
  assert.match(deployScript, /must be provisioned before private gateway deploy/);
  assert.match(scheduleDeployScript, /must be provisioned before private gateway deploy/);
  assert.match(trafficDeployScript, /must be provisioned before private gateway deploy/);
});

test('traffic deploy remains stateless and carries no paid secret or storage chain', () => {
  assert.match(trafficDeployScript, /--entrypoint="index\.handler"/);
  assert.match(trafficDeployScript, /--memory="\$\{MEMORY\}"/);
  assert.match(trafficDeployScript, /--execution-timeout="\$\{TIMEOUT\}"/);
  assert.doesNotMatch(trafficDeployScript, /Lockbox|secret|HMAC|YDB|Object Storage|service-account-id/i);
  assert.doesNotMatch(reusableWorkflow, /cdn-analytics|CDN_ANALYTICS|LOCKBOX|SESSION_STATE/i);
});

test('deploy jobs use OIDC and ephemeral storage keys instead of long-lived cloud credentials', () => {
  assert.match(reusableWorkflow, /id-token: write/);
  assert.doesNotMatch(reusableWorkflow, /^  id-token: write$/m);
  assert.equal((reusableWorkflow.match(/^      id-token: write$/gm) || []).length, 6);

  for (const jobName of [
    'deploy-function',
    'deploy-schedule-function',
    'deploy-traffic-function',
    'deploy-authorizer',
    'deploy-site',
    'rollback-staging-authorizer',
  ]) {
    assert.match(
      reusableWorkflow,
      new RegExp(`  ${jobName}:\\n[\\s\\S]*?    permissions:\\n      contents: read\\n      id-token: write`),
    );
  }

  for (const jobName of ['validate-config', 'quality-checks']) {
    const jobStart = reusableWorkflow.indexOf(`  ${jobName}:`);
    const nextJob = reusableWorkflow.slice(jobStart + 1).search(/\n  [a-z0-9-]+:\n/);
    const jobBlock = reusableWorkflow.slice(
      jobStart,
      nextJob === -1 ? reusableWorkflow.length : jobStart + 1 + nextJob,
    );
    assert.doesNotMatch(jobBlock, /id-token: write/);
  }

  assert.match(reusableWorkflow, /bash scripts\/auth-yc-wif\.sh/);
  assert.match(reusableWorkflow, /bash scripts\/issue-ephemeral-storage-key\.sh/);
  assert.match(reusableWorkflow, /OBJECT_STORAGE_BUCKET: \$\{\{ inputs\.s3_bucket \}\}/);
  const ephemeralStorageKey = fs.readFileSync(path.join(ROOT, 'scripts/issue-ephemeral-storage-key.sh'), 'utf8');
  assert.match(
    ephemeralStorageKey,
    /https:\/\/iam\.api\.cloud\.yandex\.net\/iam\/aws-compatibility\/v1\/ephemeralAccessKeys/,
  );
  assert.match(ephemeralStorageKey, /Authorization: Bearer %s/);
  assert.match(ephemeralStorageKey, /--header "@\$\{AUTH_HEADER\}"/);
  assert.match(ephemeralStorageKey, /subjectId: process\.argv\[3\]/);
  assert.match(ephemeralStorageKey, /duration: "3600s"/);
  assert.equal((ephemeralStorageKey.match(/Principal: "\*"/g) || []).length, 2);
  assert.match(ephemeralStorageKey, /\["accessKeyId", "secret", "sessionToken"\]/);
  assert.match(ephemeralStorageKey, /join\(" "\)\}\s*\\n/);
  assert.doesNotMatch(ephemeralStorageKey, /yc iam access-key issue-ephemeral/);
  assert.match(ephemeralStorageKey, /arn:aws:s3:::\$\{bucket\}\/\*/);
  const workloadIdentityAuth = fs.readFileSync(path.join(ROOT, 'scripts/auth-yc-wif.sh'), 'utf8');
  assert.doesNotMatch(workloadIdentityAuth, /config set token/);
  assert.match(workloadIdentityAuth, /YC_IAM_TOKEN/);
  assert.match(workloadIdentityAuth, /requested_token_type=urn:ietf:params:oauth:token-type:access_token/);
  assert.doesNotMatch(workloadIdentityAuth, /requested_token_type=urn:ietf:params:oauth-token-type/);
  assert.doesNotMatch(reusableWorkflow, /YC_SA_JSON_KEY|YC_ACCESS_KEY_ID|YC_SECRET_ACCESS_KEY/);
  assert.doesNotMatch(reusableWorkflow, /curl -sSL[^\n]+install\.sh \| bash/);
  assert.doesNotMatch(reusableWorkflow, /docker:\/\//);
});

test('deploy scripts bound the connection and total time of every curl call', () => {
  const scriptsDirectory = path.join(ROOT, 'scripts');
  let calls = 0;

  for (const file of fs.readdirSync(scriptsDirectory).filter(name => name.endsWith('.sh'))) {
    const source = fs.readFileSync(path.join(scriptsDirectory, file), 'utf8').replace(/^\s*#.*$/gm, '');

    for (const call of source.match(/\bcurl (?:[^\n]*\\\n)*[^\n]*/g) || []) {
      calls += 1;
      assert.match(call, /--connect-timeout \d+/, `${file}: ${call.split('\n')[0]}`);
      assert.match(call, /--max-time \d+/, `${file}: ${call.split('\n')[0]}`);
    }
  }
  assert.ok(calls >= 4, 'the curl call scan found fewer calls than the deploy scripts make');
});

test('yc CLI download resumes a slow transfer, bounds every attempt and verifies the pinned binary', () => {
  const installer = fs.readFileSync(path.join(ROOT, 'scripts/install-yc-cli.sh'), 'utf8');

  assert.match(installer, /--speed-limit \d+ --speed-time \d+/);
  assert.match(installer, /--max-time \d+/);
  assert.match(installer, /--continue-at -/, 'a retry must resume the partial download');
  assert.doesNotMatch(installer, /--retry /, 'curl --retry restarts from scratch; the loop resumes instead');
  assert.match(installer, /attempt > MAX_ATTEMPTS/, 'the download loop must be bounded');
  assert.match(installer, /MAX_ATTEMPTS=\d+/);
  assert.match(installer, /--no-progress-meter/);
  assert.doesNotMatch(installer, /--silent/, 'curl warnings must stay visible in the job log');
  assert.match(installer, /sha256sum --check/);
  assert.match(installer, /using the cached binary/, 'a verified cached binary must skip the download');
});

test('every deploy job restores the pinned yc CLI from the Actions cache right before installing it', () => {
  const installer = fs.readFileSync(path.join(ROOT, 'scripts/install-yc-cli.sh'), 'utf8');
  const version = installer.match(/YC_CLI_VERSION='([^']+)'/)[1];
  const sha = installer.match(/YC_CLI_SHA256='([0-9a-f]{64})'/)[1];
  const restoreName = '- name: Restore the Yandex Cloud CLI from the Actions cache';
  const installName = '- name: Install Yandex Cloud CLI';
  const installs = reusableWorkflow.split(installName).length - 1;
  const restores = reusableWorkflow.split(restoreName).slice(1);

  assert.ok(installs >= 1);
  assert.equal(restores.length, installs, 'each install step needs its own restore step');
  for (const block of restores) {
    const end = block.indexOf(installName);
    assert.ok(end > 0, 'the restore step must precede its install step');
    const restore = block.slice(0, end);
    assert.doesNotMatch(restore, /- name:/, 'no other step between restore and install');
    assert.match(restore, /uses: actions\/cache@[0-9a-f]{40} # v\d/);
    assert.ok(restore.includes(`zvenfit-yc-cli-${version}`), 'cache path must carry the pinned version');
    assert.ok(
      restore.includes(`yc-cli-${version}-linux-amd64-${sha.slice(0, 8)}`),
      'cache key must carry version and checksum',
    );
    const installStep = block.slice(end).split(/\n\s*- name:/)[0];
    const installCondition = installStep.match(/^\s*if: (.*)$/m);
    const restoreCondition = restore.match(/^\s*if: (.*)$/m);
    assert.equal(restoreCondition?.[1], installCondition?.[1], 'restore must run under the same condition as install');
  }
});

test('staging checks bucket privacy before upload and rechecks object ACL afterwards', () => {
  const preflight = reusableWorkflow.indexOf('Preflight private staging storage boundary');
  const upload = reusableWorkflow.indexOf('Upload immutable assets');
  const postflight = reusableWorkflow.indexOf('Verify uploaded staging objects remain private');

  assert.equal(preflight >= 0, true);
  assert.equal(upload > preflight, true);
  assert.equal(postflight > upload, true);
  assert.match(reusableWorkflow, /get-bucket-acl/);
  assert.match(reusableWorkflow, /get-bucket-policy/);
  assert.match(reusableWorkflow, /get-object-acl/);
  assert.doesNotMatch(reusableWorkflow, /--acl (?:public|private)/);
});

const SYNC_COMMAND = /aws s3 sync [\s\S]*?--metadata-directive REPLACE/g;
const syncFilters = command =>
  (command.match(/--(?:delete|exclude "[^"]*"|include "[^"]*"|cache-control "[^"]*")/g) || []).join(' ');

test('every Object Storage sync keeps all flags in one shell command', () => {
  const syncCommands = reusableWorkflow.match(SYNC_COMMAND) || [];

  assert.equal(syncCommands.length, 4);
  for (const command of syncCommands) {
    const lines = command.split('\n');
    for (const line of lines.slice(0, -1)) {
      assert.match(line, /\\$/);
    }
  }
});

test('staging uses isolated artifacts instead of runtime provider switches and keeps stable authorizer rollback', () => {
  assert.doesNotMatch(reusableWorkflow, /lead_notification_mode|schedule_provider/i);
  assert.doesNotMatch(deployScript, /TELEGRAM_DELIVERY_MODE/);
  assert.doesNotMatch(scheduleDeployScript, /SCHEDULE_PROVIDER/);
  assert.match(reusableWorkflow, /rollback-staging-authorizer:/);
  assert.match(reusableWorkflow, /previous_version_id/);
  assert.match(reusableWorkflow, /candidate_version_id/);
});

test('regular deploy requires a pre-provisioned database', () => {
  assert.match(deployScript, /must be provisioned before CI deploy/);
  assert.match(deployScript, /set YDB_DATABASE_ID for resource-scoped CI access/);
  assert.match(deployScript, /YDB_DATABASE_GET_ARGS=\(--id="\$\{YDB_DATABASE_ID\}"\)/);
  assert.match(deployScript, /yc ydb database get "\$\{YDB_DATABASE_GET_ARGS\[@\]\}"/);
  assert.doesNotMatch(deployScript, /^\s*yc ydb database create/m);
});

test('schedule deploy selects an immutable artifact and requires production credentials only for production', () => {
  assert.match(scheduleDeployScript, /run build:staging/);
  assert.match(scheduleDeployScript, /FUNCTION_ENTRYPOINT="entrypoints\/staging\.handler"/);
  assert.match(scheduleDeployScript, /FUNCTION_ENTRYPOINT="index\.handler"/);
  assert.match(scheduleDeployScript, /DEPLOYMENT_ENVIRONMENT=\$\{DEPLOYMENT_ENVIRONMENT_VALUE\}/);
  assert.match(scheduleDeployScript, /set FITBASE_API_TOKEN for production/);
});

test('a release never deletes assets and refreshes runtime configs before the HTML that uses them', () => {
  const [assets, crawl, configs, html, ...rest] = reusableWorkflow.match(SYNC_COMMAND) || [];

  assert.equal(rest.length, 0);
  assert.doesNotMatch(assets, /--delete/);
  assert.match(
    assets,
    /--exclude "\*\.html"[\s\S]*--exclude "robots\.txt"[\s\S]*--exclude "sitemap\.xml"[\s\S]*--exclude "js\/\*-config\.js"/,
  );
  assert.match(assets, /max-age=31536000, immutable/);
  assert.match(
    crawl,
    /--delete[\s\S]*--exclude "\*"[\s\S]*--include "robots\.txt"[\s\S]*--include "sitemap\.xml"[\s\S]*no-cache, must-revalidate/,
  );
  assert.match(
    configs,
    /--delete[\s\S]*--exclude "\*"[\s\S]*--include "js\/\*-config\.js"[\s\S]*no-cache, must-revalidate/,
  );
  assert.match(html, /--delete[\s\S]*--exclude "\*"[\s\S]*--include "\*\.html"[\s\S]*no-cache, must-revalidate/);
  assert.doesNotMatch(configs, /immutable/);
  assert.doesNotMatch(html, /immutable/);
});

test('the built site is verified before the first upload and no upload step can be skipped', () => {
  const start = reusableWorkflow.indexOf('\n  deploy-site:');
  const end = reusableWorkflow.indexOf('\n  rollback-staging-authorizer:');
  const job = reusableWorkflow.slice(start, end);
  const build = job.indexOf('name: Build app');
  const verify = job.indexOf('name: Verify built site before upload');
  const upload = job.indexOf('aws s3 sync');

  assert.ok(start >= 0 && end > start);
  assert.ok(
    build >= 0 && verify > build && upload > verify,
    'guard must run after the build and before the first sync',
  );
  assert.match(job, /node scripts\/check-routes\.cjs/);
  assert.match(job, /node scripts\/check-build\.cjs/);
  assert.match(job, /node scripts\/check-staging-build\.cjs/);
  assert.doesNotMatch(job, /continue-on-error|always\(\)/);
});

test('the deploy guard takes its profile from deploy.config.json and no arguments', () => {
  const start = reusableWorkflow.indexOf('\n  deploy-site:');
  const job = reusableWorkflow.slice(start, reusableWorkflow.indexOf('\n  rollback-staging-authorizer:'));
  const verify = job.slice(job.indexOf('name: Verify built site before upload'));
  const step = verify.slice(0, verify.indexOf('\n      - name:'));

  assert.match(step, /node scripts\/check-routes\.cjs\n/);
  assert.match(step, /node scripts\/check-build\.cjs\n/);
  assert.doesNotMatch(step, /--profile|--source/, 'the guard must derive its profile from scripts/deploy.config.json');
  const deployConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/deploy.config.json'), 'utf8'));
  assert.ok(['a', 'b'].includes(deployConfig.profile), 'deploy.config.json names a deploy profile');
});

test('every Node.js setup resolves the latest release of the pinned major', () => {
  const qualityWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/quality.yml'), 'utf8');

  for (const [file, workflow] of [
    ['quality.yml', qualityWorkflow],
    ['_deploy-environment.yml', reusableWorkflow],
  ]) {
    const setups = workflow.match(/node-version: [^\n]+\n(?: +[a-z-]+: [^\n]+\n)*/g) || [];
    assert.ok(setups.length > 0, `${file} sets up Node.js`);
    for (const setup of setups) {
      assert.match(setup, /check-latest: true/, `${file}: ${setup.split('\n')[0]} must set check-latest`);
    }
  }
});

test('local deploy:yc uploads the verified build with the same HTML metadata and filters as CI', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'local-site-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, 'source'));
  const index = '<script src="https://storage.yandexcloud.net/zvenfit/v2/js/webflow.js?v=release-12"></script>';
  fs.writeFileSync(path.join(dir, 'source/index.html'), index);
  fs.mkdirSync(path.join(dir, 'source/js'));
  for (const name of ['lead', 'schedule', 'traffic', 'maps']) {
    fs.writeFileSync(path.join(dir, 'source/js', name + '-config.js'), 'public fixture ' + name);
  }
  const { configDigest } = require('../lib/deployed-site-config.cjs');
  const digest = configDigest(key => fs.readFileSync(path.join(dir, 'source', key)));
  fs.cpSync(path.join(dir, 'source'), path.join(dir, 'dist'), { recursive: true });
  for (const check of ['check-routes', 'check-build', 'check-staging-build']) {
    fs.mkdirSync(path.join(dir, 'guards'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'guards', check + '.cjs'), '');
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('add', 'source', 'guards');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--quiet',
    '--no-gpg-sign',
    '-m',
    'site',
  );
  const sha = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, '.env.staging'), 'LEAD_API_URL=https://fixture.invalid/lead\n');
  fs.writeFileSync(
    path.join(dir, 'npm'),
    [
      '#!/usr/bin/env bash',
      'set -eu',
      'if [[ "$1" == ci ]]; then exit 0; fi',
      '[[ "$*" == "run build" && "$NODE_ENV" == staging && "$ASSET_VERSION" == release-12 ]]',
      '[[ "$LEAD_API_URL" == https://fixture.invalid/lead && -z "${AWS_SESSION_TOKEN:-}" ]]',
      'cp -R source dist',
      'cp -R guards scripts',
    ].join('\n'),
    { mode: 0o755 },
  );
  const log = path.join(dir, 'storage');
  fs.writeFileSync(
    path.join(dir, 'aws'),
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "if (!fs.readFileSync('dist/index.html', 'utf8').includes('release-12')) process.exit(1);",
      "fs.appendFileSync(process.env.STORAGE_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
    ].join('\n'),
    { mode: 0o755 },
  );
  const publish = () =>
    execFileSync('bash', ['-ec', packageJson.scripts['deploy:yc']], {
      cwd: dir,
      stdio: 'pipe',
      env: {
        PATH: dir + path.delimiter + process.env.PATH,
        STORAGE_LOG: log,
        YC_S3_BUCKET: 'zvenfit-frontend-staging',
        AWS_SESSION_TOKEN: 'fixture',
      },
    });
  assert.throws(publish); // A site release must be reproducible from origin/main.
  assert.equal(fs.existsSync(log), false);
  git('update-ref', 'refs/remotes/origin/main', sha);
  fs.writeFileSync(path.join(dir, 'dist/index.html'), index + 'changed');
  assert.throws(publish);
  assert.equal(fs.existsSync(log), false);
  fs.writeFileSync(path.join(dir, 'dist/index.html'), index);
  publish();
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(
    calls.map(args => args[1]),
    ['sync', 'sync', 'sync', 'cp', 'sync'],
  );
  const workflow = reusableWorkflow.match(SYNC_COMMAND);
  for (const [i, args] of [calls[0], calls[1], calls[2], calls[4]].entries()) {
    const quoted = args.map(arg => (arg.startsWith('--') ? arg : JSON.stringify(arg))).join(' ');
    assert.equal(syncFilters(quoted), syncFilters(workflow[i]));
  }
  assert.match(
    workflow[3],
    /--metadata "deployed-sha=\$\{GITHUB_SHA\},asset-version=\$\{GITHUB_RUN_NUMBER\},runtime-config-sha256=\$\{config_digest\}"/,
  );
  for (const args of calls.slice(3)) {
    assert.equal(
      args[args.indexOf('--metadata') + 1],
      'deployed-sha=' + sha + ',asset-version=release-12,runtime-config-sha256=' + digest,
    );
    assert.equal(args[args.indexOf('--include') + 1], '*.html');
  }
  assert.ok(calls[3].includes('--recursive'));
  assert.ok(calls[4].includes('--size-only'));

  // Exercise the actual CI HTML pass against the same inert storage command.
  fs.writeFileSync(log, '');
  const ciHtml = reusableWorkflow
    .split('      - name: Upload HTML (no-cache)\n')[1]
    .split('\n      - name:')[0]
    .split('        run: |\n')[1]
    .replaceAll('${{ inputs.s3_bucket }}', 'zvenfit-frontend-staging');
  execFileSync('bash', ['-ec', ciHtml], {
    cwd: dir,
    env: { PATH: dir + path.delimiter + process.env.PATH, STORAGE_LOG: log, GITHUB_SHA: sha, GITHUB_RUN_NUMBER: '123' },
  });
  const stamped = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(
    stamped.map(args => args[1]),
    ['cp', 'sync'],
  );
  for (const [i, args] of stamped.entries()) {
    assert.equal(
      args[args.indexOf('--metadata') + 1],
      'deployed-sha=' + sha + ',asset-version=123,runtime-config-sha256=' + digest,
    );
    for (const flag of ['--include', '--exclude', '--cache-control']) {
      assert.equal(args[args.indexOf(flag) + 1], calls[i + 3][calls[i + 3].indexOf(flag) + 1]);
    }
  }
  assert.ok(stamped[0].includes('--recursive'));
  assert.ok(stamped[1].includes('--delete') && stamped[1].includes('--size-only'));
});
