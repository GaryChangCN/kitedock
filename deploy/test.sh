#!/usr/bin/env bash
# Offline end-to-end exercise of the command envelope and Compose rollback.
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export PATH="$root:$PATH" DEPLOY_DIR="$root" AZURE_RESOURCE_GROUP=test AZURE_VM=test
export IMAGE="ghcr.io/example/relay:1.2.3@sha256:$(printf '%064d' 0)"
export SSH_USER=deploy SSH_HOST=example.org SSH_KEY=dummy SSH_KNOWN_HOSTS=dummy
cat >"$root/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
case "$1" in
  pull)
    if [[ ${PULL_FAIL:-} == true ]]; then
      echo "private.example: i/o timeout" >&2
      exit 1
    fi
    [[ $2 == "$IMAGE" ]] ;;
  inspect) if [[ $3 == *Config.Image* ]]; then echo old; else cat active; fi ;;
  image) if [[ $5 == old ]]; then echo old; else echo new; fi ;;
  compose)
    [[ $2 == --env-file && $3 == .env && $5 == compose.yaml ]]
    case "$6" in
      config) ;;
      ps) echo container ;;
      exec) cat >/dev/null; [[ ${BAD:-} != true || $(cat active) == old ]] ;;
      up)
        if [[ ${KITEDOCK_IMAGE:-} == old ]]; then
          echo old >active
        else
          grep -Fxq "KITEDOCK_IMAGE=$IMAGE" .env
          echo new >active
        fi ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
MOCK
cat >"$root/az" <<'MOCK'
#!/usr/bin/env bash
for x; do
  if [[ $x == @* ]]; then
    echo '[stdout]'
    sh "${x#@}" || true
    exit 0
  fi
done
exit 1
MOCK
printf '#!/bin/sh\nexec sh -s\n' >"$root/ssh"
printf '#!/bin/sh\nexit 0\n' >"$root/flock"
cp "$root/flock" "$root/sleep"
chmod +x "$root"/{az,docker,ssh,sleep,flock}
touch "$root/compose.yaml"
printf 'SECRET=preserve\nKITEDOCK_IMAGE=old\n' >"$root/baseline"
for backend in azure ssh; do
  export DEPLOY_TARGET=$backend
  cp "$root/baseline" "$root/.env"
  echo old >"$root/active"
  if [[ $backend == ssh ]]; then
    if PULL_FAIL=true bash deploy/send.sh >"$root/result" 2>&1; then exit 1; fi
    grep -qx KITEDOCK_STAGE_PULL "$root/result"
    grep -qx 'i/o timeout' "$root/result"
    if grep -q 'private.example' "$root/result"; then exit 1; fi
    cmp "$root/baseline" "$root/.env"
    grep -qx old "$root/active"
  fi
  if BAD=true bash deploy/send.sh >"$root/result" 2>&1; then exit 1; fi
  grep -q 'Previous relay restored' "$root/result"
  cmp "$root/baseline" "$root/.env"
  grep -qx old "$root/active"
  bash deploy/send.sh
  grep -qx new "$root/active"
  grep -qx SECRET=preserve "$root/.env"
  [[ $(grep -c '^KITEDOCK_IMAGE=' "$root/.env") == 1 ]]
done
if VERSION='latest;exit 0' GITHUB_REPOSITORY=example/relay bash deploy/resolve.sh; then exit 1; fi
