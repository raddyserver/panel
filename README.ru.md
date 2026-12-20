# Raddy Panel

Raddy Panel (`raddy-panel`) — централизованная панель управления (control plane) со встроенным веб-интерфейсом для кластеров обратного прокси и Layer 4 маршрутизатора [Raddy](https://github.com/raddyserver/raddy), работающая через агент узла [`raddy-agent`](https://github.com/raddyserver/agent).

[English](README.md) · [История изменений](CHANGELOG.md) · [Безопасность](SECURITY.md) · [Релизы](https://github.com/raddyserver/panel/releases) · [Raddy Proxy](https://github.com/raddyserver/raddy) · [Node Agent](https://github.com/raddyserver/agent)

## Ключевые возможности и архитектура

- **Единый бинарный файл на Rust (`~20 МиБ` ОЗУ)**:
  - **Бэкенд**: Rust (`axum` + `sqlx`) и **PostgreSQL 17** (`JSONB`), образы `linux/amd64` и `linux/arm64` без требования AVX, сжатие ответов gzip.
  - **Встроенный веб-интерфейс**: React 19 + TypeScript + Vite + Tailwind CSS встроены непосредственно в бинарный файл `raddy-panel` (`rust-embed`) с поддержкой русского и английского языков.
  - **Локальная валидация конфигураций**: официальный Docker-образ (`ghcr.io/raddyserver/panel:v0.1.0-rc.8`) включает бинарный файл `raddy` (`v0.6.0-rc.14`, `/usr/local/bin/raddy`), что позволяет проверять профили (включая `tls internal` и `tls managed/...`) на стороне панели до выкатки на боевые узлы.
- **Встроенный сервер Model Context Protocol (MCP — Streamable HTTP + `stdio`) и токены `rpk_`**:
  - Нативный JSON-RPC 2.0 MCP-сервер (`POST/GET/DELETE /api/v1/mcp`, версии протокола `2025-06-18`, `2025-03-26`, `2024-11-05`) и локальный CLI-мост `raddy-panel mcp` (`stdio`) для **Antigravity**, **Cursor**, **Claude Desktop** и **Claude Code CLI**.
  - Доступ по ограниченным Bearer-токенам `rpk_` (`read` или `admin`, хранение только SHA-256 хеша, срок действия и мгновенный отзыв), которые никогда не раскрывают секретные файлы, закрытые TLS-ключи, токены Cloudflare или `NODE_CERT` и не дают доступа к управлению токенами, паролями администратора или ротации PKI.
- **Zero-trust TLS 1.3 mTLS PKI (`Панель -> Узел`, пиннинг без привязки к адресу)**:
  - При первом запуске панель создаёт в PostgreSQL внутренний **корневой УЦ ECDSA P-256** (срок действия 10 лет) и клиентский сертификат панели (срок действия 2 года).
  - Узлы никогда не инициируют соединения к панели и не знают IP-адрес панели, её домен или закрытый ключ УЦ.
  - При добавлении узла выпускается подписанный УЦ сертификат `NODE_CERT`, закреплённый по отпечатку SHA-256 и не зависящий от IP, домена или имени узла (`CN = raddy-node`, `SAN = raddy-agent.internal`). Смена `host`, `name`, `agent_port` или `region` (`PATCH /api/v1/nodes/{id}`) не требует перевыпуска сертификата на агенте, а актуальные сниппеты установки (`compose.yaml`, `agent.env`, `systemd`) доступны в любой момент во вкладке **Установка** (`GET /api/v1/nodes/{id}/setup`).
  - Клиентский mTLS-сертификат панели автоматически продлевается при старте, если до истечения осталось `< 30 дней`, а также поддерживает бесшовную ротацию без простоя через `POST /api/v1/pki/rotate-client-cert`.
- **Шифрование секретов write-only на диске (`PANEL_MASTER_KEY`)**:
  - API-токены Cloudflare, закрытые ключи ACME и самоподписанных сертификатов, сохранённые бандлы `NODE_CERT` и секретные управляемые файлы (`is_secret`) шифруются в PostgreSQL с помощью **HKDF-SHA256 + AES-256-GCM** (`v2:` с криптографической привязкой AAD к таблице, колонке и UUID записи).
  - Секретные файлы (`0600` на узлах) работают строго в режиме write-only: API редактирует их содержимое при чтении, а попытка снять флаг `is_secret: true -> false` без передачи нового содержимого блокируется (`400 Bad Request`).
- **Контроль дрейфа (Fleet Drift), предпросмотр Diff и синхронизация в 1 клик**:
  - Непрерывно сверяет SHA-256 целевого отрендеренного конфига, SHA-256 пакета прикреплённых файлов и выпущенных сертификатов, а также SHA-256 фактического конфига на диске узла (`drift_reasons`: `disk`, `config`, `files`).
  - Позволяет просмотреть построчный **Diff preview** (`GET /api/v1/nodes/{id}/diff`) относительно живого конфига на узле, синхронизировать все отставшие узлы одной кнопкой (**Синхронизировать** / `POST /api/v1/nodes/sync-drifted`) и откатиться к любой ревизии.

## Быстрый старт (Docker Compose)

```sh
cd deploy
cp -n .env.example .env
# Отредактируйте .env и сгенерируйте случайные 32-байтные ключи (`openssl rand -hex 32`)
# для POSTGRES_PASSWORD, JWT_SECRET и PANEL_MASTER_KEY:
docker compose up -d
```

1. **Проверка готовности контейнеров**: сервисы `postgres` (`postgres:17-alpine`) и `panel` (`ghcr.io/raddyserver/panel:v0.1.0-rc.8`) оснащены встроенными Docker `healthcheck` (`raddy-panel --healthcheck` проверяет `GET /api/v1/readyz`).
2. **Первичная настройка администратора**:
   - По умолчанию `deploy/docker-compose.yml` публикует порт только на локальном интерфейсе `127.0.0.1:8480:8480`.
   - При первом запуске (если таблица `admins` пуста и `ADMIN_PASSWORD` не задан) панель генерирует одноразовый 24-символьный пароль и выводит его в `docker compose logs panel`.
   - Войдите под пользователем `admin` с одноразовым паролем. До установки постоянного логина и пароля (`POST /api/v1/auth/complete-setup`) флаг `must_change_credentials` блокирует все управляющие API (`403 Forbidden`); сразу после завершения настройки `token_version` увеличивается, аннулируя одноразовую сессию.

## Развёртывание за Raddy / обратным прокси

Для публикации панели по HTTPS (HTTP/2 и TLS 1.3) поставьте перед `127.0.0.1:8480` экземпляр Raddy:

```caddyfile
panel.example.com {
    reverse_proxy 127.0.0.1:8480
}
```

В `deploy/.env` включите флаг `Secure` для cookie и укажите доверенные IP/CIDR обратного прокси:

```dotenv
COOKIE_SECURE=true
PANEL_TRUSTED_PROXIES=127.0.0.1,::1,172.16.0.0/12
```

- **Защита от подмены клиентского IP**: заголовки `X-Forwarded-For` и `X-Real-IP` учитываются **только** если непосредственный TCP-пир входит в `PANEL_TRUSTED_PROXIES` (выбирается крайний правый недоверенный адрес по IPv4/IPv6 CIDR).
- **HTTP/2 CSRF и строгий CSP**: изменяющие состояние запросы с сессионной cookie проверяют `Origin` / `Referer` как по HTTP/1.1 `Host`, так и по HTTP/2 `:authority` (отклоняя запросы без обоих заголовков кодом `403`), а все ответы содержат строгий заголовок `Content-Security-Policy`.
- **Rate limiting только неудачных входов**: `LOGIN_RATE_LIMIT_PER_MIN` учитывает только ошибочные попытки входа по паре `(client_ip, username)` (плюс `5×` лимит на один IP против password spraying) и освобождает слот при успешной аутентификации.

## Переменные окружения и флаги запуска

Все параметры можно задать через переменные окружения или флаги CLI (`raddy-panel --help`):

| Переменная | Флаг CLI | По умолчанию | Описание |
| --- | --- | --- | --- |
| `DATABASE_URL` | `--database-url` | *(обязательно)* | Строка подключения к PostgreSQL 17 (`postgres://user:pass@host:5432/db`) |
| `JWT_SECRET` | `--jwt-secret` | *(эпемерный в dev; обязателен в prod)* | Секрет от 32 байт для подписи сессионных JWT (`openssl rand -hex 32`) |
| `PANEL_MASTER_KEY` | `--panel-master-key` | *(HKDF fallback; рекомендуется в prod)* | Мастер-ключ от 32 байт для шифрования секретов AES-256-GCM в PostgreSQL |
| `PANEL_LISTEN` | `--listen` | `0.0.0.0:8480` | Адрес и порт HTTP-сервера API и встроенного веб-интерфейса |
| `COOKIE_SECURE` | `--cookie-secure` | `false` | Добавляет атрибут `Secure` к cookie `HttpOnly; SameSite=Lax` |
| `LOGIN_RATE_LIMIT_PER_MIN` | `--login-rate-limit-per-min` | `30` | Лимит неудачных попыток входа на `(IP, username)` в минуту (`0` — выкл.) |
| `PANEL_TRUSTED_PROXIES` | `--trusted-proxies` | *(пусто)* | Список IP/CIDR доверенных прокси через запятую для `X-Forwarded-For` / `X-Real-IP` |
| `ADMIN_USERNAME` | `--admin-username` | `admin` | Имя первичного администратора при начальной инициализации БД |
| `ADMIN_PASSWORD` | `--admin-password` | *(случайный 24 симв.)* | Одноразовый пароль первого входа; если не задан — генерируется и пишется в лог |
| `RADDY_BIN` | `--raddy-bin` | `raddy` | Путь к локальному бинарному файлу `raddy` для проверки профилей (`/usr/local/bin/raddy` в Docker) |
| `RADDY_IMAGE` | *(только env)* | `ghcr.io/raddyserver/raddy:v0.6.0-rc.14` | Docker-образ Raddy, подставляемый в генерируемый `compose.yaml` узла |
| `AGENT_IMAGE` | *(только env)* | `ghcr.io/raddyserver/agent:v0.1.0-rc.6` | Docker-образ агента, подставляемый в генерируемый `compose.yaml` узла |
| `POLL_INTERVAL_SECS` | `--poll-interval-secs` | `10` | Интервал фонового опроса метрик и состояния узлов в секундах |
| `METRICS_RETENTION_DAYS` | `--metrics-retention-days` | `14` | Срок хранения исторических метрик `node_metrics` в сутках |
| *(только CLI)* | `--healthcheck` | `false` | Однократная проверка локального `/api/v1/readyz` (код выхода `0`, если сервис готов) |

## Подключение узлов (3 режима развёртывания)

При создании узла (**Узлы → Добавить узел**) панель выпускает закреплённый сертификат `NODE_CERT` и формирует инструкции в трёх вкладках:

1. **Docker Compose (`compose.yaml`)**:
   - Запускает `raddy` (`v0.6.0-rc.14`) и `raddy-agent` (`v0.1.0-rc.6`) с `network_mode: host`, `pid: "service:raddy"` (горячая перезагрузка `SIGUSR1` без `root`) и общими именованными томами (`raddy_etc:/etc/raddy`, `raddy_data:/data`), собирая метрики через приватный Unix-сокет `/etc/raddy/metrics.sock`.
2. **`agent.env`**:
   - Готовый env-файл (`AGENT_PORT`, `NODE_CERT`, `RADDY_BIN`, `RADDY_CONFIG_PATH`), совместимый со штатным [`deploy/docker-compose.yml` репозитория `raddyserver/agent`](https://github.com/raddyserver/agent) (включая init-контейнер `raddy-init` для чистых томов).
3. **`systemd (Linux)`**:
   - Создаёт `/etc/raddy/agent.env` (`0600`, `raddy:raddy`) и unit `/etc/systemd/system/raddy-agent.service` под непривилегированным пользователем `User=raddy`, `Group=raddy` (`UMask=0027`, `ProtectSystem=strict`, `ReadWritePaths=/etc/raddy -/run/raddy`, `MemoryDenyWriteExecute=true`).
   - Полностью согласован с `raddy.service` (`RuntimeDirectory=raddy`): агент автоматически находит `/etc/raddy/metrics.sock` и `/run/raddy/metrics.sock` без жёсткой привязки `RADDY_METRICS_URL`.

**Статусы узлов, независимость `NODE_CERT` от адреса и вкладка «Установка»**:
- **`online`**: mTLS-соединение с агентом установлено, `raddy` и его сокет метрик здоровы.
- **`degraded`**: агент доступен по mTLS, но процесс `raddy` или его сокет метрик недоступен (отображается отдельным янтарным индикатором на главной странице и в мастере добавления узла).
- **`offline`**: mTLS-порт агента недоступен или не прошёл проверку отпечатка сертификата.
- `NODE_CERT` криптографически привязан к корневому УЦ панели и точному отпечатку SHA-256 узла без вшивания IP или домена, поэтому перенос узла на новый IP/DNS или его переименование сохраняет mTLS-связь без каких-либо действий на сервере.
- В любой момент можно открыть **Узел → Установка** (или нажать кнопку быстрого доступа **Установка / Конфиг** в списке узлов), чтобы скопировать актуальные `compose.yaml`, `agent.env` и `systemd` с учётом текущего порта и формата конфига, либо вручную перевыпустить ключ через **Перевыпустить сертификат** (`POST /api/v1/nodes/{id}/rotate-cert`).

## Профили, `tls internal` и форматозависимые шаблоны `{{var}}`

Профили поддерживают оба формата конфигурации — **`Raddyfile`** и **`raddy.json`** — и по умолчанию создаются с минимальным готовым шаблоном (`:80 { respond "Hello world from Raddy!" }`):

- **Встроенная поддержка `tls internal`**: профили могут использовать директиву `tls internal` (`raddy v0.6.0-rc.14`) для локального/внутреннего УЦ Raddy наряду с управляемыми самоподписанными и ACME-сертификатами панели.
- **Переменные в двойных скобках**: задавайте значения по умолчанию на уровне профиля (`{{domain}}`, `{{upstream}}`, `{{xhttp_path}}`) и переопределяйте их на конкретных узлах; одинарные runtime-плейсхолдеры Raddy (`{client_ip}`, `{request_id}`) сохраняются без изменений.
- **Встроенные переменные узла**: `{{node.name}}`, `{{node.host}}` и `{{node.region}}` подставляются автоматически (поля `node.name` и `node.region` проходят строгую валидацию идентификаторов для защиты от инъекции директив).
- **Учёт формата при рендеринге**: в `Raddyfile` переменные подставляются напрямую, а в `raddy.json` значения внутри `"..."` корректно экранируются по правилам JSON, тогда как отдельные токены `"{{port}}"` / `{{port}}` формируют валидные JSON-примитивы или строки одинаково на бэкенде, в предпросмотре UI и при валидации.

## Управляемые файлы и безопасная офлайн-проверка TLS

Общие файлы конфигурации хранятся централизованно в разделе **Файлы** и прикрепляются к нужным узлам:

- **5 типов файлов (`kind`)**: `snippet`, `cidr_list` (`trusted_proxies_file` / `remote_ip_file`), `waf_rules`, `tls_cert` и `tls_key` (тип автоматически определяется по расширениям `.key`/`.crt`/`.pem`/`.rules` и PEM-заголовкам).
- **Пути относительно каталога конфига**: файлы атомарно доставляются в `managed/<rel_path>` (`0644` для обычных файлов и `0600` для секретных `is_secret`). Открепление файла от узла автоматически удаляет его при следующей выкатке (атомарный обмен каталога `RENAME_EXCHANGE` на стороне агента).
- **Офлайн-валидация TLS без расшифровки ключей**: `POST /api/v1/templates/validate` запускает `raddy validate` в изолированном временном каталоге `0700`, извлекает SAN из публичных `tls_cert` и выпущенных ACME-сертификатов и подставляет одноразовую эфемерную пару `(dummy_cert, dummy_key)`, благодаря чему директивы `tls managed/...` проверяются без доступа к реальным закрытым ключам.

## Дрейф флота, предпросмотр Diff, ревизии и сертификаты (самоподписанные + ACME)

- **Трёхмерное отслеживание дрейфа**: узел помечается как **Drifted** в трёх случаях:
  - `disk`: SHA-256 живого файла конфигурации на диске узла отличается от последней развёрнутой ревизии (например, ручная правка на сервере).
  - `config`: изменился шаблон профиля, формат или переменные узла.
  - `files`: изменился набор или содержимое прикреплённых управляемых файлов либо выпущенных сертификатов.
- **Предпросмотр Diff и синхронизация в 1 клик**: откройте **Узел → Конфигурация → Предпросмотр изменений (Diff preview)**, чтобы увидеть точный построчный diff относительно живого конфига на узле, затем разверните изменения точечно или нажмите **Синхронизировать (Sync drifted)** для обновления всех отставших узлов разом. Каждая выкатка сохраняется в истории ревизий с возможностью отката в один клик.
- **Самоподписанные сертификаты (без внешних провайдеров)**: мгновенный выпуск сертификатов ECDSA P-256 (`BasicConstraints: CA:FALSE`, `DigitalSignature`, `ExtendedKeyUsage: ServerAuth`) без привязки к DNS/ACME-аккаунтам — с поддержкой DNS, `*.wildcard`, локальных хостов (`localhost`), IPv4 и IPv6 (`10.0.0.5`, `::1`), выбором срока действия (`30` / `90` / `365` / `3650` дней или произвольного), ручным перевыпуском, фоновым автопродлением и автоматической доставкой в `managed/certs/<name>.{crt,key}` на привязанные узлы.
- **Сертификаты ACME DNS-01 (Cloudflare)**: хранение зашифрованных токенов Cloudflare с проверкой доступных зон, автоматический выпуск и продление wildcard/SAN сертификатов Let's Encrypt (production и staging) с доставкой `.crt` (`0644`) и `.key` (`0600`) в `managed/certs/<name>.{crt,key}`.

## Встроенный сервер Model Context Protocol (MCP) и токены API

В `raddy-panel` встроен нативный сервер **Model Context Protocol**, работающий как по **Streamable HTTP** (`POST/GET/DELETE /api/v1/mcp`, алиас `/mcp`, версии `2025-06-18`, `2025-03-26`, `2024-11-05`), так и через локальный **`stdio`-мост** (`raddy-panel mcp`).

### 1. Выпуск токена `rpk_`

Откройте **Другое → API & MCP** в верхней капсуле навигации (или нажмите `⌘K` / `Ctrl+K` → **API & MCP**):

- **`Только чтение` (`read`)**: открывает 14 безопасных инструментов мониторинга и офлайн-проверки (`dashboard_summary`, `list_nodes`, `get_node`, `get_node_metrics`, `get_node_live_config`, `get_node_diff`, `list_node_deployments`, `list_profiles`, `get_profile`, `validate_template`, `list_files`, `list_certificates`, `list_acme_providers`, `pki_status`), ресурсы (`raddy://fleet/summary`, `raddy://syntax/reference`, `raddy://nodes/{node_id}`, `raddy://profiles/{profile_id}`) и промпты (`diagnose-fleet`, `author-and-deploy-profile`). Любые изменяющие инструменты строго блокируются.
- **`Администратор` (`admin`)**: добавляет 17 инструментов управления флотом (`poll_node`, `create_node`, `update_node`, `delete_node`, `create_profile`, `update_profile`, `delete_profile`, `upsert_file`, `delete_file`, `create_self_signed_certificate`, `create_acme_certificate`, `renew_certificate`, `delete_certificate`, `deploy_node`, `sync_drifted_nodes`, `reload_node`, `rollback_node_deployment`).
- **Изоляция привилегий**: в PostgreSQL сохраняется только хеш SHA-256 (`token_sha256`), а открытый токен `rpk_<64-hex>` показывается один раз при создании. Токены `rpk_` не имеют доступа к `/api/v1/tokens`, смене учётных данных администратора, ротации PKI/сертификатов узлов и `/api/v1/nodes/{id}/setup`, а также никогда не раскрывают содержимое `is_secret`-файлов, закрытые TLS-ключи, токены Cloudflare или ключи `NODE_CERT`.

### 2. Подключение AI-клиентов

- **Antigravity (`mcp_config.json` — Streamable HTTP)**:
  ```json
  {
    "mcpServers": {
      "raddy-panel": {
        "serverUrl": "https://panel.example.com/api/v1/mcp",
        "headers": {
          "Authorization": "Bearer rpk_<ваш_токен>"
        }
      }
    }
  }
  ```
- **Cursor / Claude Desktop (`stdio`-мост через `raddy-panel mcp`)**:
  ```json
  {
    "mcpServers": {
      "raddy-panel": {
        "command": "raddy-panel",
        "args": ["mcp"],
        "env": {
          "PANEL_URL": "https://panel.example.com",
          "PANEL_API_TOKEN": "rpk_<ваш_токен>"
        }
      }
    }
  }
  ```
  *(При использовании собственного УЦ укажите `--ca-cert /path/to/ca.crt` или `PANEL_CA_CERT`, либо `--insecure` для локальной отладки.)*
- **Claude Code CLI**:
  ```sh
  claude mcp add --transport http raddy-panel https://panel.example.com/api/v1/mcp \
    --header "Authorization: Bearer rpk_<ваш_токен>"
  ```

## Проверки здоровья (Health / Readiness) и операции PKI

- `GET /api/v1/healthz` — публичная проверка liveness (`{"ok": true, "version": "0.1.0-rc.8", "git_commit": "..."}`).
- `GET /api/v1/readyz` — публичная проверка readiness: запрос `SELECT 1` к PostgreSQL (таймаут 3 с) и проверка срока действия сертификатов `panel_pki` (`200 OK` или `503 Service Unavailable`).
- `GET /api/v1/pki/status` — сводка по отпечаткам и оставшемуся сроку действия корневого УЦ и клиентского mTLS-сертификата панели.
- `POST /api/v1/pki/rotate-client-cert` — выпуск нового клиентского mTLS-сертификата и горячая замена активного `AgentClient` без простоя.

## Интерактивный демо-режим и сборка из исходников

Собрать полностью автономную статическую демо-версию веб-интерфейса (со встроенным в браузер mock-API, поддерживающим дрейф, Diff Preview, синхронизацию в 1 клик, 3 вкладки сниппетов и защиту секретов — без запуска бэкенда):

```sh
cd web
npm ci
npm run build:demo
# Статическая сборка сохраняется в web/dist-demo/
```

Сборка боевого бинарного файла панели из исходников (требуются Rust `1.94+` и Node.js `22+`):

```sh
cd web
npm ci
npm run build
cd ..
cargo build --release --locked
./target/release/raddy-panel --version
```
