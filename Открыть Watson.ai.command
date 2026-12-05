#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")"
project="$(pwd -P)"
if [[ ! -f .env.local ]]; then
  (umask 077; cp -n .env.example .env.local)
fi
if [[ ! -d node_modules/@modelcontextprotocol/sdk ]]; then npm ci; fi

app_port="$(node --env-file=.env.local -e 'console.log(process.env.APP_PORT || 49173)')"
app_mode="$(node --env-file=.env.local -e 'console.log(process.env.APP_MODE || "fixture")')"
model_provider="$(node --env-file=.env.local -e 'console.log(process.env.MODEL_PROVIDER || "ollama")')"
origin="http://127.0.0.1:$app_port"
health="$(curl --noproxy '*' -fsS --max-time 2 "$origin/healthz" 2>/dev/null || true)"
if [[ "$health" != *'"status":"ready"'* ||
      "$health" != *'"mode":"'"$app_mode"'"'* ||
      "$health" != *'"model":"'"$model_provider"'"'* ]]; then
  bash tools/restart-dev.sh
fi

if [[ "$app_mode" == "fixture" ]]; then
  extension="$(node tools/build-extension.mjs --telegram-demo --port="$app_port")"
else
  extension="$(node tools/build-extension.mjs --port="$app_port")"
fi
browser="${OTMETKA_TEST_CHROME_APP:-}"
if [[ -z "$browser" ]]; then
  for candidate in "$HOME"/Library/Caches/ms-playwright/chromium-*/*/Google\ Chrome\ for\ Testing.app \
                   "/Applications/Google Chrome for Testing.app"; do
    if [[ -d "$candidate" ]]; then browser="$candidate"; fi
  done
fi
telegram_url="https://web.telegram.org/a/"
if [[ "${1:-}" == "--check" ]]; then
  printf 'Server %s\nExtension %s\nChrome %s\nTelegram %s\n' "$origin" "$extension" "${browser:-manual installation}" "$telegram_url"
  exit 0
fi
if [[ ! -d "$browser" ]]; then
  printf 'В Chrome выберите «Загрузить распакованное расширение» и папку\n%s\n' "$extension"
  open -a 'Google Chrome' 'chrome://extensions'
  exit 0
fi

mkdir -p "$project/.local/telegram-chrome"
open -n -a "$browser" --args \
  --user-data-dir="$project/.local/telegram-chrome" \
  --disable-extensions-except="$extension" \
  --load-extension="$extension" \
  --no-first-run --no-default-browser-check --window-size=1440,900 \
  "$telegram_url"
printf 'Telegram WebA открыт в отдельном профиле Chrome с расширением «Отметка».\n'
