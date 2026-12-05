#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
project="$(pwd -P)"
port="$(node --env-file-if-exists=.env.local -e 'const p=Number(process.env.APP_PORT || 49173); if(!Number.isInteger(p)||p<1||p>65535) process.exit(1); console.log(p)')"
origin="http://127.0.0.1:$port"
mkdir -p .local
log="$project/.local/server.log"

owns_listener() {
  local pid="$1" cwd command
  cwd="$(lsof -a -p "$pid" -d cwd -Fn | sed -n 's/^n//p')"
  command="$(ps -p "$pid" -o args=)"
  [[ "$cwd" == "$project" && "$command" == *"node"* && "$command" == *"server/main.mjs" ]]
}

listeners="$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN || true)"
for pid in $listeners; do
  if ! owns_listener "$pid"; then
    printf 'Port %s belongs to a different process (%s).\n' "$port" "$pid" >&2
    exit 1
  fi
done
for pid in $listeners; do kill -TERM "$pid"; done
for _ in {1..120}; do
  if ! lsof -nP -tiTCP:"$port" -sTCP:LISTEN >/dev/null; then break; fi
  sleep .25
done
if lsof -nP -tiTCP:"$port" -sTCP:LISTEN >/dev/null; then
  printf 'The previous server did not release port %s.\n' "$port" >&2
  exit 1
fi

umask 077
new_pid="$(node - "$log" <<'JS'
const { openSync } = require('node:fs');
const { spawn } = require('node:child_process');
const log = openSync(process.argv[2], 'a', 0o600);
const server = spawn(process.execPath, ['--env-file-if-exists=.env.local', 'server/main.mjs'], {
  detached: true,
  stdio: ['ignore', log, log]
});
server.unref();
console.log(server.pid);
JS
)"
for _ in {1..60}; do
  if health="$(curl --noproxy '*' -fsS --max-time 1 "$origin/healthz" 2>/dev/null)"; then
    printf 'API %s/healthz %s\n' "$origin" "$health"
    if [[ "$health" == *'"mode":"fixture"'* ]]; then
      curl --noproxy '*' -fsS "$origin/demo/" > /dev/null
      curl --noproxy '*' -fsS "$origin/demo/demo.js" > /dev/null
      printf 'Frontend %s/demo/ ready\n' "$origin"
    else
      node -e 'const m=require("./extension/manifest.json"); if(m.manifest_version!==3) process.exit(1)'
      printf 'Frontend manifest ready. Load the extension in Telegram WebA.\n'
    fi
    printf '%s\n' "$new_pid" > .local/server.pid
    exit 0
  fi
  kill -0 "$new_pid" 2>/dev/null || break
  sleep .25
done
tail -n 8 "$log" >&2
exit 1
