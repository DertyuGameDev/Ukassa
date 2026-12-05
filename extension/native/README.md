# Watson.ai × Bratan

Локальный адаптер нужен для сбора до 10 000 исходящих текстовых сообщений Telegram в Right Like Me. Он работает в том же процессе, который уже держит авторизованную сессию Bratan. Обычные MCP-инструменты, их токен и политика чатов продолжают работать штатно.

На компьютере должны быть авторизованный Bratan и распакованное расширение Watson.ai. Возьмите ID расширения на странице `chrome://extensions` и укажите фактические каталог и порт Bratan. Если `BRATAN_DATA_DIR` задан, используйте его для файла `watson-style.token`.

```sh
watson_root="$(pwd -P)"
bratan_root="$watson_root/.local/bratan-mcp"
watson_extension_id="<ID расширения>"
watson_bratan_port=8787
watson_style_token="$bratan_root/data/watson-style.token"

"$bratan_root/.venv/bin/python" -B "$watson_root/extension/native/install_style_host.py" \
  --extension-id "$watson_extension_id" --port "$watson_bratan_port" \
  --token-file "$watson_style_token"
```

По умолчанию манифест регистрируется в пользовательском каталоге Google Chrome. Для другого браузера задайте `--browser chromium` или `--browser chrome-testing`. Если сборка читает манифесты из отдельного каталога, укажите его через `--host-directory`. На Mac адаптер запускается из `~/Library/Application Support/Watson.ai/NativeHost`. Если исходный локальный токен находится в защищённой папке, установщик создаёт для Chrome закрытую копию с правами `0600`. Повторите установку после замены этого локального токена.

Завершите текущий процесс Bratan штатным способом и запустите обёртку из того же рабочего каталога. Она запускает Bratan с прежней базой и сессией через его обычную команду и блокировку. Параллельный экземпляр не нужен.

```sh
cd "$bratan_root"
BRATAN_HOST=127.0.0.1 WATSON_BRATAN_STYLE_TOKEN_FILE="$watson_style_token" \
  "$bratan_root/.venv/bin/python" -B "$watson_root/extension/native/bratan_style.py"
```

Если Bratan запускает менеджер процессов, используйте ту же команду с прежним рабочим каталогом, портом и конфигурацией. Откройте настройки Watson.ai → «Стиль ответа» → Right Like Me и нажмите «Создать из моих сообщений». Chrome при первом запуске запросит доступ к локальному адаптеру. Расширение соберёт до 10 000 исходящих из личных переписок, групп и архива в порядке от новых к старым. Проверка автора проходит локально. Пересылки, сообщения с вложениями, служебные события и защищённые переписки пропускаются. Если текстов меньше, модель использует доступные. Watson.ai показывает количество реплик и сохраняет описание стиля. Отметки прочтения и данные в Telegram остаются прежними.

Мост доступен только на Bratan по адресу `127.0.0.1` с отдельным токеном из локального файла. Chrome разрешает запуск хоста только указанному расширению. Путь приватного маршрута не требуется на Vercel. [Формат Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging?hl=en) · [Telegram messages.search](https://core.telegram.org/method/messages.search)
