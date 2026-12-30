#!/usr/bin/env bash
set -euo pipefail

# Private fault-injection stand of lead-intake (#124). It takes no secrets, YDB or
# Telegram settings, so it is separate from deploy-lead-intake.sh and cannot
# replace the production or staging function.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FUNCTION_NAME="${YC_LEAD_STAND_FUNCTION_NAME:-zvenfit-lead-intake-stand}"
FOLDER_ID="${YC_FOLDER_ID:-}"
FAULT="${STAND_FAULT:-}"

fail() {
  echo "deploy-lead-intake-stand: $1" >&2
  exit 1
}

case "${FAULT}" in
  storage | telegram | deferred | none) ;;
  *) fail "STAND_FAULT must be storage, telegram, deferred or none" ;;
esac

[[ "${FUNCTION_NAME}" == *-stand ]] || fail "function name must end with -stand"
[[ -n "${FOLDER_ID}" ]] || fail "set YC_FOLDER_ID to the staging folder"

PRODUCTION_PROJECT="$(node -p 'require(process.argv[1]).project' "${ROOT_DIR}/scripts/monitoring.config.json")"
[[ "folder__${FOLDER_ID}" != "${PRODUCTION_PROJECT}" ]] || fail "the stand must not be deployed to the production folder"

command -v yc >/dev/null 2>&1 || fail "install Yandex Cloud CLI (yc)"

# The folder is passed to every command: the caller's yc profile stays unchanged.
yc serverless function get --folder-id="${FOLDER_ID}" --name="${FUNCTION_NAME}" >/dev/null 2>&1 ||
  fail "${FUNCTION_NAME} must be provisioned before deploy"

yc serverless function list-access-bindings --folder-id="${FOLDER_ID}" --name="${FUNCTION_NAME}" --format=json |
  node "${ROOT_DIR}/scripts/verify-function-invoker.cjs" private ||
  fail "remove functionInvoker bindings from ${FUNCTION_NAME} with an admin identity before deploy"

SOURCE_DIR="$(mktemp -d /tmp/zvenfit-lead-stand.XXXXXX)"
trap 'rm -rf -- "${SOURCE_DIR}"' EXIT

npm --prefix "${ROOT_DIR}/functions/lead-intake" run build:stand
cp -R "${ROOT_DIR}/functions/lead-intake/build-stand/." "${SOURCE_DIR}/"
cp \
  "${ROOT_DIR}/functions/lead-intake/package.json" \
  "${ROOT_DIR}/functions/lead-intake/package-lock.json" \
  "${SOURCE_DIR}/"
npm pkg delete devDependencies --prefix "${SOURCE_DIR}"

# Runtime, memory and timeout equal the defaults of deploy-lead-intake.sh.
yc serverless function version create \
  --folder-id="${FOLDER_ID}" \
  --function-name="${FUNCTION_NAME}" \
  --runtime=nodejs22 \
  --entrypoint="entrypoints/stand-${FAULT}.handler" \
  --memory=256m \
  --execution-timeout=120s \
  --source-path="${SOURCE_DIR}" \
  --tags="stand-${FAULT}" \
  --environment LOG_LEVEL=info \
  --environment NODE_ENV=stand

# The bindings above are the function's own; an anonymous request also covers inherited access.
INVOKE_URL="$(yc serverless function get --folder-id="${FOLDER_ID}" --name="${FUNCTION_NAME}" --format=json |
  node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).http_invoke_url || "")')"
[[ -n "${INVOKE_URL}" ]] || fail "version deployed, but http_invoke_url is empty; private access is not proven"
node "${ROOT_DIR}/scripts/assert-private-http.cjs" "${INVOKE_URL}?tag=stand-${FAULT}"

echo "deploy-lead-intake-stand: OK, version tagged stand-${FAULT}"
