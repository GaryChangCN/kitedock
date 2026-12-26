#!/usr/bin/env bash
# The runner sends this file to an existing Compose host. Never source .env.
set -euo pipefail
umask 077
dir=${1:?deployment directory}
compose_file=${2:?compose file}
image=${3:?image with digest}
[[ $dir =~ ^/[a-zA-Z0-9_./-]+$ && $compose_file =~ ^[a-zA-Z0-9_.-]+\.ya?ml$ ]]
[[ $image =~ ^ghcr\.io/[a-z0-9_.-]+/[a-z0-9_.-]+:[a-z0-9.-]+@sha256:[a-f0-9]{64}$ ]]
cd "$dir"
[[ -f $compose_file && -f .env && ! -L .env ]]
exec 9>.kitedock-deploy.lock
flock -n 9 || { echo 'Deployment busy' >&2; exit 1; }
unset KITEDOCK_IMAGE
compose() { docker compose --env-file .env -f "$compose_file" "$@" </dev/null; }

# Probe inside the container so tunnel and direct deployments work alike.
healthy() {
  local attempts=${1:-15}
  for ((n=0; n<attempts; n++)); do
    if compose exec -T relay node -e '
      const http = require("node:http");
      const host = new URL(process.env.PUBLIC_ORIGIN).host;
      function check(path, status, content) {
        const request = http.get({host:"127.0.0.1",port:8080,path,headers:{host}}, res => {
          let body = "";
          res.on("data", chunk => { body += chunk; });
          res.on("end", () => { if (res.statusCode !== status || !body.includes(content)) process.exitCode=1; });
        });
        request.setTimeout(3000, () => request.destroy());
        request.on("error", () => { process.exitCode=1; });
      }
      check("/", 200, "/auth/login");
      check("/api/devices", 401, "");
      // Older images must still pass the baseline and rollback checks.
      if (require("node:fs").existsSync("public/manifest.webmanifest")) {
        check("/manifest.webmanifest", 200, "standalone");
        check("/install.js", 200, "beforeinstallprompt");
      }
    ' </dev/null >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
compose config --quiet
previous=$(compose ps -q relay)
[[ -n $previous ]]
echo KITEDOCK_STAGE_BASELINE
old_id=$(docker inspect -f '{{.Image}}' "$previous")
old_ref=$(docker inspect -f '{{.Config.Image}}' "$previous")
healthy 2 || { echo 'Existing relay unhealthy' >&2; exit 1; }
[[ $(docker image inspect -f '{{.Id}}' "$old_ref") == "$old_id" ]]
echo KITEDOCK_STAGE_PULL
for delay in 3 8 0; do
  if docker pull "$image" >/dev/null; then break; fi
  ((delay > 0)) || exit 1
  sleep "$delay"
done
wanted=$(docker image inspect -f '{{.Id}}' "$image")
# Atomic replacement keeps unrelated settings, including credentials, on this host.
work=$(mktemp -d ./.deploy.XXXXXXXX)
cleanup() { rm -f "$work/old" "$work/new"; rmdir "$work"; }
trap cleanup EXIT
cp .env "$work/old"
awk '!/^[[:space:]]*(export[[:space:]]+)?KITEDOCK_IMAGE[[:space:]]*=/' .env > "$work/new"
printf 'KITEDOCK_IMAGE=%s\n' "$image" >> "$work/new"
chmod 600 "$work/new" "$work/old"
rollback() {
  trap - EXIT
  mv "$work/old" .env
  if KITEDOCK_IMAGE="$old_ref" compose up -d --no-deps --pull never relay >/dev/null 2>&1 &&
      healthy && [[ $(docker inspect -f '{{.Image}}' "$(compose ps -q relay)") == "$old_id" ]]; then
    echo KITEDOCK_ROLLED_BACK
  else
    echo KITEDOCK_ROLLBACK_FAILED
  fi
  cleanup
  exit 1
}
echo KITEDOCK_STAGE_UPDATE
mv "$work/new" .env
trap rollback EXIT
compose config --quiet
compose up -d --no-deps --pull never relay
healthy
actual=$(compose ps -q relay)
[[ $(docker inspect -f '{{.Image}}' "$actual") == "$wanted" ]]
trap cleanup EXIT
echo KITEDOCK_DEPLOYED
