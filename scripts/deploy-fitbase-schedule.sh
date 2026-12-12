#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="$(mktemp -d /tmp/zvenfit-schedule.XXXXXX)"
trap 'rm -rf -- "${SOURCE_DIR}"' EXIT
DEPLOYMENT_ENVIRONMENT_VALUE="${DEPLOYMENT_ENVIRONMENT:-}"
if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "stand" ]]; then
  FUNCTION_NAME="${YC_SCHEDULE_FUNCTION_NAME:-zvenfit-fitbase-schedule-stand}"
else
  FUNCTION_NAME="${YC_SCHEDULE_FUNCTION_NAME:-zvenfit-fitbase-schedule}"
fi
RUNTIME="${YC_SCHEDULE_RUNTIME:-nodejs22}"
MEMORY="${YC_SCHEDULE_MEMORY:-128m}"
TIMEOUT="${YC_SCHEDULE_TIMEOUT:-15s}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-https://zvenfit.ru,https://www.zvenfit.ru,https://zvenigorod.zvenfit.ru}"
FITBASE_DOMAIN="${FITBASE_DOMAIN:-zvenfit}"
LOG_LEVEL="${LOG_LEVEL:-info}"
STAND_FAULT_VALUE="${STAND_FAULT:-}"
FUNCTION_INVOKER_MODE="${FUNCTION_INVOKER_MODE:-public}"
GATEWAY_SERVICE_ACCOUNT_ID="${YC_GATEWAY_SERVICE_ACCOUNT_ID:-}"

case "${DEPLOYMENT_ENVIRONMENT_VALUE}" in
  production | staging | stand) ;;
  *)
    echo "deploy-fitbase-schedule: DEPLOYMENT_ENVIRONMENT must be production, staging or stand" >&2
    exit 1
    ;;
esac

if [[ "${FUNCTION_INVOKER_MODE}" != "public" && "${FUNCTION_INVOKER_MODE}" != "gateway" && "${FUNCTION_INVOKER_MODE}" != "private" ]]; then
  echo "deploy-fitbase-schedule: FUNCTION_INVOKER_MODE must be public, gateway or private" >&2
  exit 1
fi

# The stand (#122) is a private fault-injection artifact with production event
# names. It must never replace the production or staging site function.
if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "stand" ]]; then
  if [[ "${FUNCTION_INVOKER_MODE}" != "private" ]]; then
    echo "deploy-fitbase-schedule: stand must deploy a private function" >&2
    exit 1
  fi
  if [[ "${FUNCTION_NAME}" != *-stand ]]; then
    echo "deploy-fitbase-schedule: stand function name must end with -stand" >&2
    exit 1
  fi
  # The runtime faults (#123) are read against the production runtime, memory and execution timeout.
  if [[ -n "${YC_SCHEDULE_RUNTIME:-}${YC_SCHEDULE_MEMORY:-}${YC_SCHEDULE_TIMEOUT:-}" ]]; then
    echo "deploy-fitbase-schedule: stand uses the production runtime, memory and timeout; unset YC_SCHEDULE_RUNTIME, YC_SCHEDULE_MEMORY and YC_SCHEDULE_TIMEOUT" >&2
    exit 1
  fi
  # Stand records must reach the test metric regardless of the caller's env.
  LOG_LEVEL="info"
  case "${STAND_FAULT_VALUE}" in
    provider | schedule | none | timeout | oom | init) ;;
    *)
      echo "deploy-fitbase-schedule: STAND_FAULT must be provider, schedule, none, timeout, oom or init" >&2
      exit 1
      ;;
  esac
elif [[ "${FUNCTION_INVOKER_MODE}" == "private" ]]; then
  echo "deploy-fitbase-schedule: private mode is only for the stand" >&2
  exit 1
fi

if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "production" && "${FUNCTION_INVOKER_MODE}" != "public" ]]; then
  echo "deploy-fitbase-schedule: production must deploy the public production artifact" >&2
  exit 1
fi

if [[ "${FUNCTION_INVOKER_MODE}" == "gateway" && -z "${GATEWAY_SERVICE_ACCOUNT_ID}" ]]; then
  echo "deploy-fitbase-schedule: YC_GATEWAY_SERVICE_ACCOUNT_ID is required for gateway mode" >&2
  exit 1
fi

if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "staging" && "${FUNCTION_INVOKER_MODE}" != "gateway" ]]; then
  echo "deploy-fitbase-schedule: staging must deploy the private staging artifact" >&2
  exit 1
fi

if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "production" && -z "${FITBASE_API_TOKEN:-}" ]]; then
  echo "deploy-fitbase-schedule: set FITBASE_API_TOKEN for production" >&2
  exit 1
fi

if ! command -v yc >/dev/null 2>&1; then
  echo "deploy-fitbase-schedule: install Yandex Cloud CLI (yc)" >&2
  exit 1
fi

if [[ -z "${YC_FOLDER_ID:-}" ]]; then
  echo "deploy-fitbase-schedule: set YC_FOLDER_ID" >&2
  exit 1
fi

yc config set folder-id "${YC_FOLDER_ID}" >/dev/null

if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "production" ]]; then
  npm --prefix "${ROOT_DIR}/functions/fitbase-schedule" run build
  BUILD_DIR="${ROOT_DIR}/functions/fitbase-schedule/build"
  FUNCTION_ENTRYPOINT="index.handler"
elif [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "stand" ]]; then
  npm --prefix "${ROOT_DIR}/functions/fitbase-schedule" run build:stand
  BUILD_DIR="${ROOT_DIR}/functions/fitbase-schedule/build-stand"
  FUNCTION_ENTRYPOINT="entrypoints/stand-${STAND_FAULT_VALUE}.handler"
else
  npm --prefix "${ROOT_DIR}/functions/fitbase-schedule" run build:staging
  BUILD_DIR="${ROOT_DIR}/functions/fitbase-schedule/build-staging"
  FUNCTION_ENTRYPOINT="entrypoints/staging.handler"
fi

cp -R "${BUILD_DIR}/." "${SOURCE_DIR}/"
cp \
  "${ROOT_DIR}/functions/fitbase-schedule/package.json" \
  "${ROOT_DIR}/functions/fitbase-schedule/package-lock.json" \
  "${SOURCE_DIR}/"

npm pkg delete devDependencies --prefix "${SOURCE_DIR}"

if ! yc serverless function get --name="${FUNCTION_NAME}" >/dev/null 2>&1; then
  if [[ "${FUNCTION_INVOKER_MODE}" == "gateway" ]]; then
    echo "deploy-fitbase-schedule: ${FUNCTION_NAME} must be provisioned before private gateway deploy" >&2
    exit 1
  fi
  if [[ "${FUNCTION_INVOKER_MODE}" == "private" ]]; then
    echo "deploy-fitbase-schedule: ${FUNCTION_NAME} must be provisioned before private stand deploy" >&2
    exit 1
  fi
  yc serverless function create --name="${FUNCTION_NAME}"
fi

if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "production" ]]; then
  # Monium selectors pin the cloud ID of the production function (docs/monitoring.md, Fitbase errors):
  # checked on both paths, a function recreated by an admin under the same name skips the create branch.
  if ! yc serverless function get --name="${FUNCTION_NAME}" --format=json |
    node "${ROOT_DIR}/scripts/verify-schedule-function-id.cjs"; then
    echo "deploy-fitbase-schedule: cannot compare the cloud ID of ${FUNCTION_NAME} with scripts/monitoring.config.json" >&2
    exit 1
  fi
fi

if ! yc serverless function list-access-bindings --name="${FUNCTION_NAME}" --format=json |
  node "${ROOT_DIR}/scripts/verify-function-invoker.cjs" "${FUNCTION_INVOKER_MODE}" "${GATEWAY_SERVICE_ACCOUNT_ID}"; then
  echo "deploy-fitbase-schedule: ${FUNCTION_NAME} has an invalid ${FUNCTION_INVOKER_MODE} functionInvoker policy" >&2
  if [[ "${FUNCTION_INVOKER_MODE}" == "private" ]]; then
    echo "Remove functionInvoker bindings from ${FUNCTION_NAME} with an admin identity before deploy" >&2
  else
    echo "Provision the required binding with an admin identity before deploy" >&2
  fi
  exit 1
fi

ENV_ARGS=(
  --environment "DEPLOYMENT_ENVIRONMENT=${DEPLOYMENT_ENVIRONMENT_VALUE}"
  --environment "ALLOWED_ORIGINS=${ALLOWED_ORIGINS}"
  --environment "LOG_LEVEL=${LOG_LEVEL}"
  --environment "NODE_ENV=${DEPLOYMENT_ENVIRONMENT_VALUE}"
)

VERSION_TAG_ARGS=()
if [[ "${FUNCTION_INVOKER_MODE}" == "gateway" ]]; then
  VERSION_TAG_ARGS+=(--tags=staging-live)
elif [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "stand" ]]; then
  VERSION_TAG_ARGS+=(--tags="stand-${STAND_FAULT_VALUE}")
fi

if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "production" ]]; then
  ENV_ARGS+=(
    --environment "FITBASE_API_TOKEN=${FITBASE_API_TOKEN}"
    --environment "FITBASE_DOMAIN=${FITBASE_DOMAIN}"
  )

  if [[ -n "${FITBASE_CLUB_ID:-}" ]]; then
    ENV_ARGS+=(--environment "FITBASE_CLUB_ID=${FITBASE_CLUB_ID}")
  fi
fi

yc serverless function version create \
  --function-name="${FUNCTION_NAME}" \
  --runtime="${RUNTIME}" \
  --entrypoint="${FUNCTION_ENTRYPOINT}" \
  --memory="${MEMORY}" \
  --execution-timeout="${TIMEOUT}" \
  --source-path="${SOURCE_DIR}" \
  ${VERSION_TAG_ARGS[@]+"${VERSION_TAG_ARGS[@]}"} \
  "${ENV_ARGS[@]}"

INVOKE_URL="$(yc serverless function get --name="${FUNCTION_NAME}" --format=json | node -e "
const fs = require('fs');
const data = JSON.parse(fs.readFileSync(0, 'utf8'));
const url = data.http_invoke_url || '';
process.stdout.write(url);
")"

if [[ -z "${INVOKE_URL}" ]]; then
  echo "deploy-fitbase-schedule: function deployed, but http_invoke_url is empty" >&2
  echo "deploy-fitbase-schedule: check function HTTP invoke in YC console" >&2
  exit 0
fi

if [[ "${FUNCTION_INVOKER_MODE}" != "public" ]]; then
  node "${ROOT_DIR}/scripts/assert-private-http.cjs" "${INVOKE_URL}"
fi

echo "deploy-fitbase-schedule: OK"
if [[ "${DEPLOYMENT_ENVIRONMENT_VALUE}" == "stand" ]]; then
  echo "deploy-fitbase-schedule: stand version tagged stand-${STAND_FAULT_VALUE}"
  echo "deploy-fitbase-schedule: invoke with an IAM token: ${INVOKE_URL}?tag=stand-${STAND_FAULT_VALUE} (docs/monitoring-operations.md, «Стенд ошибок расписания»)"
else
  echo "SCHEDULE_API_URL=${INVOKE_URL}"
fi
