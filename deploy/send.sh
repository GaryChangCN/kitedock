#!/usr/bin/env bash
set -euo pipefail
umask 077
dir=${DEPLOY_DIR:-/opt/kitedock}
file=${COMPOSE_FILE_NAME:-compose.yaml}
[[ $dir =~ ^/[a-zA-Z0-9_./-]+$ && $file =~ ^[a-zA-Z0-9_.-]+\.ya?ml$ ]]
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
{
  printf 'exec bash -s -- %q %q %q <<'\''KITEDOCK_SCRIPT'\''\n' "$dir" "$file" "$IMAGE"
  cat deploy/update.sh
  echo KITEDOCK_SCRIPT
} >"$tmp/script"
# Do not publish hostnames, command output, cloud IDs or Compose diagnostics.
case "$DEPLOY_TARGET" in
  azure)
    az vm run-command invoke -g "${AZURE_RESOURCE_GROUP:?}" -n "${AZURE_VM:?}" \
      --command-id RunShellScript --scripts "@$tmp/script" \
      --query 'value[].message' -o tsv >"$tmp/log" 2>"$tmp/error" || {
        grep -Eo 'AuthorizationFailed|ResourceNotFound|OperationNotAllowed|Conflict|InvalidParameter' "$tmp/error" | head -1 || true
        echo 'Azure invocation failed. Check VM permissions and Activity Log.' >&2
        exit 1
      }
    ;;
  ssh)
    [[ ${SSH_HOST:?} =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ && ${SSH_USER:?} =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]]
    [[ ${SSH_PORT:-22} =~ ^[0-9]{1,5}$ ]]
    printf '%s\n' "${SSH_KEY:?}" >"$tmp/key"
    printf '%s\n' "${SSH_KNOWN_HOSTS:?}" >"$tmp/known_hosts"
    ssh -T -F /dev/null -i "$tmp/key" -o BatchMode=yes -o IdentitiesOnly=yes \
      -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$tmp/known_hosts" -o ConnectTimeout=15 \
      -p "${SSH_PORT:-22}" "$SSH_USER@$SSH_HOST" 'sh -s' <"$tmp/script" >"$tmp/log" 2>"$tmp/error" || {
        result=$?
        if ! grep -q '^KITEDOCK_ROLL' "$tmp/log"; then
          # Only emit fixed categories. Docker and SSH errors contain private host data.
          grep -Ex 'KITEDOCK_STAGE_(BASELINE|PULL|UPDATE)' "$tmp/log" | tail -1 || true
          grep -Eio 'host key verification failed|permission denied|connection (reset|refused|closed|timed out)|no space left on device|manifest unknown|no such image|too many requests|unauthorized|denied|certificate has expired|i/o timeout|unexpected EOF|TLS handshake timeout|context deadline exceeded|no such host|bad gateway|existing relay unhealthy|deployment busy|syntax error' "$tmp/error" | sort -u || true
          echo "SSH or remote update failed (exit $result)" >&2
          exit 1
        fi
      }
    ;;
  *) echo "Configure DEPLOY_TARGET in the production environment (azure or ssh)" >&2; exit 1 ;;
esac
# A successful Run Command API response does not guarantee a successful script.
if grep -Eq '(^|[[:space:]])KITEDOCK_DEPLOYED([[:space:]]|$)' "$tmp/log"; then
  echo 'Relay image verified, login and unauthorized API checks passed.'
elif grep -Eq '(^|[[:space:]])KITEDOCK_ROLLED_BACK([[:space:]]|$)' "$tmp/log"; then
  echo 'Update failed. Previous relay restored.' >&2
  exit 1
else
  grep -Eo 'KITEDOCK_STAGE_(BASELINE|PULL|UPDATE)|KITEDOCK_ROLLBACK_FAILED' "$tmp/log" | tail -1 || true
  echo 'Deployment not confirmed. Check the server before retrying.' >&2
  exit 1
fi
