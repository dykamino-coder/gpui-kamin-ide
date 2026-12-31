# Bridge на Linux: ручное развёртывание и обновление

Инструкция для одного контейнера Bridge в Docker Engine на Linux.
Имена контейнера и томов, адрес реестра, сетевые параметры и секреты
задаёт оператор. Храните их вне публичного репозитория.

Публикация новой версии происходит через
[release flow](../../../CONTRIBUTING.md#8-автоматическая-публикация-после-merge);
на Linux-хосте оператор разворачивает уже опубликованный versioned image, а не
собирает или перезаписывает релиз вручную. Тег `latest` для воспроизводимого
обновления не подходит: зафиксируйте версию, registry и resolved digest.

Если после обновления сервера клиент 1.1.12 открыл пустой чат на движке без входа в аккаунт, выберите доступный движок и один раз нажмите Reconnect в заголовке чата.

Файл `docker-compose.yml` рядом с этим runbook предназначен для локальной
сборки: в нём есть `build`, bind mount `./installer` и legacy sync volume. Его
нельзя запускать как production-манифест без проверки фактического deployment.

## Какое действие нужно

| Что меняется                      | Где хранится и как применяется                                                                                                                                                                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP Proxy, HTTPS Proxy, NO_PROXY | **Configuration → Settings → Network / Proxy → Save**. Bridge записывает значения в `/app/data/proxy.duckdb` и обновляет настройки работающего сервера. Приоритет у непустого значения в БД, затем у `CLAUDE_PROXY_HTTP_PROXY`, `CLAUDE_PROXY_HTTPS_PROXY`, `CLAUDE_PROXY_NO_PROXY` соответственно. |
| CA Certificate                    | Загрузка сразу сохраняет файл в `/app/data/certs` и путь в БД. Если путь не задан, используется `CLAUDE_PROXY_CA_CERT` внутри контейнера. Наличие файла не подтверждает успешную проверку TLS.                                                                                                      |
| Log Level, DB Max Requests        | Панель хранит их в той же БД. Резервные значения для формы задают `CLAUDE_PROXY_LOG_LEVEL` и `CLAUDE_PROXY_MAX_REQUESTS`. Серверный логгер выбирает уровень при старте по флагам и окружению.                                                                                                       |
| Доступ к панели, режим TLS        | `DASHBOARD_USER` и `DASHBOARD_PASSWORD` задавайте вместе через защищённый `--env-file` или систему развёртывания. Без одного из них авторизация панели отключена. `BRIDGE_TLS_VERIFY` управляет проверкой TLS. При изменении окружения пересоздайте контейнер даже при том же образе.               |
| Имя, образ, порты, сеть, тома     | Параметры Docker. Для новой версии укажите опубликованный тег или digest из Docker Hub либо зеркала (например, Harbor). Порядок замены ниже.                                                                                                                                                        |

### Зеркало для установки GitHub MCP

В **Configuration → Settings → Download Mirrors → GitHub Releases** администратор
указывает корень HTTPS-зеркала, например `https://mirror.example.org/github/`.
После **Save** Bridge хранит адрес в таблице `settings` в `/app/data/proxy.duckdb`.
Пустое поле или общий **Reset to Defaults** возвращает загрузку с GitHub.

Обновите сервер и клиенты. При **Add Connector → GitHub → Save** клиент Windows
запрашивает адрес у Bridge и сам скачивает официальный ZIP по относительному пути
`github/github-mcp-server/releases/download/v<версия>/<архив>`. Всем ПК нужен
доступ к зеркалу с доверенным сертификатом, без авторизации и перенаправлений.
Клиент проверяет размер и SHA-256 из поставки IDE. Если Bridge не ответил
или зеркало вернуло ошибку, установка остановится без обхода через GitHub.

Изменение действует для следующих установок без перезапуска. Установленные
коннекторы сохраняются. Авторизация пользователя в GitHub и доступ к GitHub API
по-прежнему нужны отдельно. Настройка едина для Claude Code, Codex и Antigravity.

### Только смена прокси

1. Согласуйте изменение с другими администраторами. После **Save** дождитесь **Saved** и заново откройте форму. Для проверки без браузера используйте авторизованный `GET /api/dashboard/proxy-settings`. Он показывает текущие настройки сервера. Не публикуйте ответ. **Reset to Defaults** очищает все переопределения в таблице `settings`.
2. Bridge передаёт прокси дочерним процессам при запуске. У работающих Claude Code и Codex могут остаться прежние значения. Несколько чатов Codex используют общий `app-server`, поэтому открытие нового чата не гарантирует смену маршрута. Пустой `HTTP_PROXY` в окружении Docker совместим с настроенным прокси в панели.
3. Для применения ко всем пользователям предупредите их и дождитесь окончания задач. Перезапуск прерывает активные сеансы. Задайте `BRIDGE_CONTAINER` по выводу `sudo docker ps` и выполните только эту команду.

```bash
sudo docker restart --time 60 "${BRIDGE_CONTAINER:?set existing container name}"
```

4. После запуска сверьте настройки и запустите **новую** проверку Dashboard → Network check. Проверьте реальный запрос в возобновлённой сессии. Для смены прокси через панель скачивать образ и заменять контейнер не требуется.

## Corporate TLS inspection / корпоративная проверка TLS

**Рекомендуемый режим:** включите проверку сертификатов исходящих HTTPS-запросов
Bridge через `BRIDGE_TLS_VERIFY=1` и предоставьте корпоративные корни в PEM.
Сервер объединяет стандартные корни Node, системное хранилище контейнера и
`CLAUDE_PROXY_CA_CERT` (либо CA, загруженный через dashboard). Пользовательский
CA дополняет стандартные корни. Debian runtime устанавливает `ca-certificates`;
хранилище Windows/Linux-хоста автоматически в контейнер не переносится.

По окончательному решению владельца от **2026-10-11** проверка сертификатов
исходящих HTTPS-запросов **серверного процесса Bridge выключена по умолчанию**.
Отсутствующий `BRIDGE_TLS_VERIFY`, пустое значение или `0` включают этот режим;
только `1` включает проверку, другое значение вызывает ошибку запуска.
При выключенной проверке сервер один раз при старте пишет `WARNING` независимо
от log level. Злоумышленник на сетевом пути может выдать себя за upstream,
**читать и изменять токены, prompts и transcripts**. Шифрование без проверки
подлинности сервера от этого не защищает. Это решение заменяет прежнее
предложение отключать проверку только отдельным opt-in переключателем.

Политика охватывает MITM upstream, HTTPS CONNECT proxy, остальные серверные
`fetch` и `node:https` запросы (например, HTTPS hooks). Она не отключает проверку
в дочернем Claude CLI и не меняет входящий TLS/reverse proxy. CLI получает
составной `NODE_EXTRA_CA_CERTS`: Bridge MITM CA, корпоративный CA и стандартные/
системные корни. `NODE_TLS_REJECT_UNAUTHORIZED=0` устанавливать не нужно.

Для системного bundle Linux добавьте к `docker run` перед именем образа
следующие параметры. Убедитесь, что bundle содержит нужный корень, доступен
пользователю `bridge` и не содержит закрытых ключей.

```bash
-e BRIDGE_TLS_VERIFY=1 \
-e CLAUDE_PROXY_CA_CERT=/app/certs/corporate-ca.pem \
--mount type=bind,source=/etc/ssl/certs/ca-certificates.crt,target=/app/certs/corporate-ca.pem,readonly
```

Вместо host bundle можно смонтировать отдельный корпоративный root PEM по тому
же пути. Если root уже установлен внутри системного хранилища контейнера,
`CLAUDE_PROXY_CA_CERT` не требуется. Настройки dashboard имеют приоритет над
этой переменной; удалите старую CA override, если она ссылается на устаревший
файл. Отсутствующий/некорректный явно заданный CA вызывает ошибку, а не переход
к непроверенному режиму. После изменения bind-mounted bundle перезапустите
контейнер; загрузка CA через dashboard обновляет серверные dispatchers, новые
CLI-сессии получают новый составной файл. Для существующих CLI-сессий нужен
перезапуск сессии. Для смены `BRIDGE_TLS_VERIFY` пересоздайте контейнер с новым окружением.

В режиме по умолчанию опустите `-e BRIDGE_TLS_VERIFY=1` (или явно задайте `0`).
Корпоративный PEM всё равно полезен CLI для HTTPS-трафика вне MITM; warning и
описанный риск сохраняются. Harbor mirror определяет, откуда Docker скачивает
image; доверие registry/daemon настраивается отдельно и не исправляет доверие
Node к upstream API.

Системные корни читаются через `tls.getCACertificates('system')`, без зависимости
от startup flags; `--use-system-ca` поддерживается Node 22 начиная с 22.15.0
([Node release notes](https://nodejs.org/en/blog/release/v22.15.0)). На проверенном
`node:22-bookworm-slim` Node `v22.23.3` этот флаг и API доступны. Не переносите
эту конфигурацию на более старый Node без проверки поддержки API.

## Что сохранять

| Путь в контейнере           | Данные                                                                                                                                                                                                                                             | Правило                                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/app/data`                 | DuckDB (`proxy.duckdb`), настройки, токены и новые sync snapshots (`bridge-sync/`)                                                                                                                                                                 | Сохранять существующий named volume и делать согласованный backup при остановленном Bridge.                                                                                                                   |
| `/home/bridge/.claude`      | Claude credentials/config, JSONL истории в `projects/`, настройки Bridge-сессий в `bridge-sessions/`                                                                                                                                               | Сохранять существующий named volume; считать его и backup секретными.                                                                                                                                         |
| `/home/bridge/.codex`       | ChatGPT-аккаунт сервера (Codex: auth, сессии, config Bridge). До 1.0.95 лежал в `~/.claude/codex-home` и переносится оттуда автоматически при первом старте                                                                                        | Отдельный named volume `$CODEX_VOLUME`; считать секретным.                                                                                                                                                    |
| `/home/bridge/.antigravity` | Google-аккаунт сервера для Antigravity: дом CLI `agy` (вход, настройки и родные журналы бесед **всех** пользователей в `brain/`). Вход делает администратор из консоли дашборда, один на сервер; сессионные MCP-настройки лежат в каталогах сессий | Отдельный named volume `$ANTIGRAVITY_VOLUME`, владелец `bridge`, режим `0700`; считать секретным.                                                                                                             |
| `/home/bridge/.claude.json` | Claude onboarding/account metadata                                                                                                                                                                                                                 | **Не входит** в перечисленные тома. Entrypoint создаёт базовый файл заново; перед заменой сохраните его отдельно и проверьте auth после запуска. Полную сохранность этого файла текущая схема не гарантирует. |
| `/app/logs`                 | Логи сервера могут содержать приватные данные.                                                                                                                                                                                                     | Сверьте существующий том и ограничьте доступ. В актуальном образе журнал жизненного цикла находится в `/app/data/logs/lifecycle`.                                                                             |
| `/home/bridge/bridge-sync`  | Возможные legacy snapshots                                                                                                                                                                                                                         | Если путь смонтирован в действующем контейнере, сохранять mount и backup до подтверждённой миграции по [BR-13](../RUNTIME_RELIABILITY.md).                                                                    |

Содержимое `/app/installer` поставляется с versioned image. Не подменяйте его
старым bind mount из локального compose: это может показать клиенту не тот
installer, который проверен release pipeline.
Удаление контейнера само по себе не удаляет **named** volumes, но уничтожает
данные вне mounts и прерывает все процессы. `docker volume rm/prune` к рабочим
volumes и backup не применять. Имена volumes из `docker run` и Compose могут
различаться: перед обновлением источником истины является `docker inspect`
действующего контейнера.

`VOLUME` в Dockerfile объявляет только путь внутри image. Если не указать
источник при запуске, Docker создаст **анонимный** volume: данные переживут
удаление контейнера без `-v`, но следующий `docker run` не подключит этот volume
автоматически. Поэтому data/auth и lifecycle-log paths всегда монтируйте явно, а перед заменой
сверяйте `Type`, `Name`/`Source` и `Destination` в `docker inspect`. Volume —
место хранения, а не бессрочный архив: очистка старых JSONL самим Claude Code
или Bridge действует и внутри него. Для сохранения истории сверх срока очистки
нужны отдельная настройка retention и проверенный backup; одно лишь повторное
подключение того же volume удалённые файлы не вернёт.

### MCP Task results

`/home/bridge/.claude/bridge-mcp/tasks` и `bridge-mcp/identity-key` находятся
в сохраняемом Claude volume. При обновлении подключайте тот же volume:
не удаляйте Task files и identity key ради освобождения лимита.

Выданный Task handle хранит результат до своего TTL (сейчас 24 часа от создания).
Store резервирует место для результата до запуска и использует bounded disk budget
512 MiB; полные terminal results не загружаются в постоянный RAM-реестр.
При исчерпании retained-count/byte budget обычные foreground-команды используют
существующий SSE-путь и ждут обычного execution timeout; новый explicit background
получает отказ до запуска. Лимиты одновременно выполняемых команд сохраняются.
`active_*`, `retained_*` и persistence failures различаются в bounded diagnostics.
Сбой записи не вызывает автоматического повторного выполнения команды.
Полный контракт и ограничения — [MCP_TASK_RETENTION.md](MCP_TASK_RETENTION.md).

## Обновление образа через Docker

Для контейнера, созданного через `docker run`, используйте его исходную команду
запуска с новой версией образа. Если сервисом управляет Compose, обновите образ
в рабочем манифесте и используйте тот же проект Compose. Соседний файл для
локальной сборки не описывает вашу установку.

### 1. Проверить параметры и скачать образ

Задайте `BRIDGE_CONTAINER` (текущее имя), `BRIDGE_IMAGE` (полный путь с тегом
или digest) и `BRIDGE_ENV_FILE` (путь к закрытому файлу вне Git, режим `0600`).
Файл содержит переменные в формате `ИМЯ=значение`. Сохраните используемый
способ передачи секретов, если он другой. Не печатайте `Config.Env` и не
копируйте пароли в команды, чат или репозиторий. У администраторов Docker
есть доступ к окружению контейнера.

```bash
sudo docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'
sudo docker inspect "${BRIDGE_CONTAINER:?set container name}" \
  --format 'image={{.Config.Image}} network={{.HostConfig.NetworkMode}} restart={{.HostConfig.RestartPolicy.Name}} ports={{json .HostConfig.PortBindings}}{{range .Mounts}}{{printf "\n%s %s %s -> %s rw=%t" .Type .Name .Source .Destination .RW}}{{end}}'
sudo docker pull "${BRIDGE_IMAGE:?set versioned image}"
```

Выполняйте шаги по очереди. При любой ошибке остановитесь и проверьте состояние через `sudo docker ps -a`. При ошибке загрузки оставьте работающий контейнер на месте. Сверьте digest,
наличие env-файла и все параметры запуска до остановки. Имя контейнера не
определяет имена томов. Если образ уже скачан, сверьте локальный digest.

### 2. Остановить прежнюю версию

Согласуйте перерыв. Сохраните параметры запуска и подготовьте команду из шага 3 заранее. После остановки проверьте состояние. Код 137 означает
возможное принудительное завершение. Проверьте `OOMKilled` и журнал перед
продолжением. Такой код сам по себе не доказывает нехватку памяти.

```bash
sudo docker stop --time 60 "$BRIDGE_CONTAINER"
sudo docker inspect "$BRIDGE_CONTAINER" --format 'state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}'
```

### Backup перед обновлением

Проверьте наличие согласованной копии данных по правилам вашей установки.
Для новой копии снимите snapshot томов при остановленном сервере, включая
дополнительные mounts, и отдельно сохраните важные данные вне томов
(в частности, `/home/bridge/.claude.json`). Не копируйте работающую DuckDB.
Храните копии в закрытом хранилище и проверяйте восстановление на отдельных
томах. Повторное скачивание образа восстанавливает программу, но не данные.

### 3. Запустить новую версию

В примере один временно переименованный контейнер позволяет повторно подключить
его тома через `--volumes-from`. Используйте этот вариант, только если **все**
старые mounts подходят новой версии. Сначала исключите подмену `/app/installer`.
Имя для прежнего контейнера должно быть свободно. Подставьте прежние настройки
сети, публикации порта, restart policy и дополнительные параметры своего запуска.
`BRIDGE_PUBLISH` задаёт привязку порта, например `127.0.0.1:3456:3456` для
локального reverse proxy. Не запускайте два Bridge на одной DuckDB.
Если старый контейнер автоматически запускается при рестарте Docker, после
остановки отключите для него автозапуск через `sudo docker update --restart=no "$BRIDGE_CONTAINER"`.
Для нового сохраните исходную политику.

```bash
: "${BRIDGE_ENV_FILE:?set private env file}" "${BRIDGE_PUBLISH:?set port binding}" \
  "${BRIDGE_NETWORK:?set network}" "${BRIDGE_RESTART:?set restart policy}" \
  "${BRIDGE_PREVIOUS_CONTAINER:?set temporary name}" "${BRIDGE_IMAGE:?set versioned image}" &&
sudo docker rename "$BRIDGE_CONTAINER" "$BRIDGE_PREVIOUS_CONTAINER" &&
sudo docker run -d --pull=never --name "$BRIDGE_CONTAINER" \
  --env-file "$BRIDGE_ENV_FILE" --network "$BRIDGE_NETWORK" \
  --restart "$BRIDGE_RESTART" --publish "$BRIDGE_PUBLISH" \
  --volumes-from "$BRIDGE_PREVIOUS_CONTAINER" "$BRIDGE_IMAGE"
```

Для **первой установки** пропустите осмотр старого контейнера, остановку и
переименование. Задайте имена новых томов и замените `--volumes-from` в
`docker run` следующими аргументами перед `"$BRIDGE_IMAGE"`. При обновлении
с явными именами проверьте каждый через `sudo docker volume inspect`. Опечатка
может создать пустой том. Сохраните и дополнительные mounts вашей установки.

```bash
-v "${DATA_VOLUME:?}:/app/data" \
-v "${CLAUDE_VOLUME:?}:/home/bridge/.claude" \
-v "${CODEX_VOLUME:?}:/home/bridge/.codex" \
-v "${ANTIGRAVITY_VOLUME:?}:/home/bridge/.antigravity" \
-v "${LOGS_VOLUME:?}:/app/logs"
```

### 4. Проверить результат

```bash
sudo docker exec "$BRIDGE_CONTAINER" node -e '
fetch("http://127.0.0.1:" + (process.env.CLAUDE_PROXY_PORT || 3456) + "/health", {signal: AbortSignal.timeout(5000)})
  .then(async r => { if (!r.ok) throw Error(String(r.status))
    const {status, version} = await r.json()
    console.log(status, version)
  }).catch(() => { console.error("Health check failed"); process.exitCode = 1 })'
```

После запуска проверьте версию в `GET /health`, `claude auth status`, доступ
авторизованного dashboard/клиента, прежние токены/настройки и историю сессий,
а также выдачу нужного installer. `/health` сообщает состояние процесса и
версию, **но не доказывает** работоспособность DuckDB, Claude auth или sync.
Если в исходной команде есть healthcheck, сохраните его. Сам по себе
статус `unhealthy` не запускает Docker restart policy.
Если запуск не удался до записи в тома, проверьте, свободно ли прежнее имя,
и что другой Bridge не запущен. Вернуть имя можно через
`sudo docker rename "$BRIDGE_PREVIOUS_CONTAINER" "$BRIDGE_CONTAINER"`, затем
восстановите исходную политику и выполните `sudo docker start "$BRIDGE_CONTAINER"`.
Проверьте `sudo docker logs --tail 200 "$BRIDGE_CONTAINER"` на ошибки запуска;
логи также считайте приватной диагностикой.

Если новая версия не прошла проверку, остановите её и исследуйте причину.
Простой запуск старого image на уже изменённых новым image volumes не является
гарантированным rollback: миграции данных могли изменить формат. Для отката
восстановите проверенный backup в отдельные volumes и только затем поднимайте
прежний image. После приёмки удалите только прежний остановленный контейнер командой
`sudo docker rm "$BRIDGE_PREVIOUS_CONTAINER"` без `-v`. Для копий соблюдайте срок хранения. `docker image prune -a` в процессе обновления
не запускайте: команда удаляет неиспользуемые images, включая возможный
rollback image после удаления старого контейнера; volumes она не заменяет и
не копирует.

Основа процедур backup/restart/prune: [Docker volumes](https://docs.docker.com/engine/storage/volumes/),
[restart policy](https://docs.docker.com/engine/containers/start-containers-automatically/),
[image prune](https://docs.docker.com/engine/manage-resources/pruning/).

<a id="lifecycle-journal-br-17"></a>

## Lifecycle journal (BR-17)

Образ задаёт `BRIDGE_LIFECYCLE_LOG_DIR=/app/data/logs/lifecycle`. При запуске без этой переменной используется `/app/logs/lifecycle`. Файл `lifecycle.jsonl`, резервные копии —
`.1`–`.4` (новейший — `.1`). Каждый файл ограничен 1 MiB, всего не более 5 MiB.
Один server process владеет этим каталогом; несколько реплик используют разные
volumes. Новый image создаёт каталог с владельцем `bridge`; новый named volume
получает эти права из image. Для существующего bind mount оператор заранее
обеспечивает права runtime UID, не запуская Bridge от root.

Журнал работает независимо от raw debug level и принимает только фиксированные
события/причины и числовые/boolean поля. `session` — boot-local HMAC-псевдоним,
`boot` меняется при запуске процесса; `sequence` задаёт порядок внутри boot.
Псевдоним связывает события внутри журнала, но не позволяет восстановить raw ID
или сопоставить старый client log без отдельной временной корреляции. Token,
user name, conversation path, prompt/tool payload, stdout/stderr и произвольный
error text в journal не копируются. На рестарте `server_start` добавляется к
существующим файлам. Отсутствие `server_shutdown` совместимо с аварийным exit,
но само по себе не доказывает его причину. Утраченные старые server logs журнал
не восстанавливает. Границы startup/shutdown отмечаются при запуске/остановке
server reaper после HTTP listen/в начале shutdown.

События чатов ChatGPT: `codex_recover_*` (app-server остановился, беседа
возобновлена на новом), `codex_move_*` (app-server заменён, причина в `reason`),
`codex_thread_replaced` (`/clear` или `/resume`) и `codex_turn_stalled`. Поле
`failure` называет только класс ошибки или системный код, без её текста.

Записи низкой частоты синхронные: нет неограниченной очереди или потерянного
буфера при обычном exit. Ошибка файловой системы не прерывает session lifecycle;
фиксированное предупреждение выводится не чаще раза в минуту. В этом случае
событие может отсутствовать — отсутствие записи не доказывает отсутствие
операции. `BRIDGE_LIFECYCLE_LOG_DIR` меняет каталог для локальных/изолированных
проверок; в compose оставьте default, соответствующий mount.

Оператор может читать или копировать **только** этот каталог без остановки PTY:

```bash
BRIDGE_JOURNAL=$(sudo docker exec "$BRIDGE_CONTAINER" node -p 'process.env.BRIDGE_LIFECYCLE_LOG_DIR || "/app/logs/lifecycle"')
sudo docker exec "$BRIDGE_CONTAINER" cat "$BRIDGE_JOURNAL/lifecycle.jsonl"
sudo docker cp "$BRIDGE_CONTAINER:${BRIDGE_JOURNAL:?}" "$PRIVATE_CAPTURE_DIR/lifecycle"
```

`PRIVATE_CAPTURE_DIR` — новая внешняя private inbox по diagnostic intake, не
checkout проекта. Запишите UTC interval, image digest, container start time,
размеры и SHA-256 всех поколений. Для backup используйте ту же read-only копию
или filesystem snapshot volume. Copy во время rotation является best effort:
проверьте поколения/sequence и повторите capture при разрыве; это не атомарный
snapshot. Не копируйте соседние `errors`, `sessions`, `captured` или `prompts` как
privacy-safe journal. Для Docker замену на Podman выполняйте последовательно
только в своём контуре.

Если оператору нужно удалить journal, сначала сохраните разрешённый backup,
затем удалите только пять имён через `docker exec`, без удаления volume или
остановки активных PTY:

```bash
sudo docker exec "$BRIDGE_CONTAINER" node -e 'const fs=require("fs"); const base=require("path").join(process.env.BRIDGE_LIFECYCLE_LOG_DIR || "/app/logs/lifecycle","lifecycle.jsonl"); for(let n=0;n<=4;n++) fs.rmSync(n?base+"."+n:base,{force:true})'
```

Следующее lifecycle-событие создаст новый файл; конкурентная запись при очистке
может быть потеряна. Проверка durability/rotation проводится на disposable
контейнере с отдельным named volume и случайным loopback port, без production
credentials. Только deployment owner подключает новый volume при обычной
выкладке после merge и отдельно подтверждает запись/retention; implementation
agent не пересоздаёт действующий service ради этой задачи.

## Гибернация простаивающих чатов

Каждый открытый чат держит свой процесс Claude CLI (~170 МБ в простое, ~220 МБ
в ходе). Чат без активности дольше порога «засыпает»: процесс CLI завершается
обычным путём (расшифровка сохраняется), а чат остаётся открытым у клиента.
Следующее сообщение поднимает CLI через `--resume` с той же моделью, effort,
папкой и инструментами клиента; сообщение ждёт в очереди и не теряется.
Чат не засыпает, пока в нём идёт ход, выполняется инструмент или MCP task,
работает фоновая оболочка клиента, ждёт ответа вопрос пользователю или
назначен `ScheduleWakeup`.

Чат ChatGPT (codex) засыпает так же: Bridge отпускает его поток, следующее
сообщение возобновляет тот же поток. Пока идёт ход, сообщение в пути или поток
восстанавливается, чат не засыпает. Отдельного процесса у такого чата нет,
поэтому `BRIDGE_MAX_AWAKE_SESSIONS` его не учитывает. Без сна такой чат через
30 минут простоя закрывал idle reaper, а открытый клиент сразу его возобновлял,
и так каждые полчаса, пока открыта вкладка.

| Переменная                      | По умолчанию | Смысл                                                                                                                                                                                         |
| ------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BRIDGE_HIBERNATE_IDLE_MIN`     | `15`         | минуты простоя до сна; `0` выключает гибернацию                                                                                                                                               |
| `BRIDGE_MAX_AWAKE_SESSIONS`     | `0`          | предел работающих CLI (`0` — без предела); при превышении засыпает давно не использованный простаивающий чат, новый пользователь не получает отказа                                           |
| `BRIDGE_HIBERNATE_EVICT_IDLE_S` | `60`         | минимальный простой чата, которого усыпляют ради предела                                                                                                                                      |
| `BRIDGE_WAKE_CONCURRENCY`       | CPU сервера  | сколько CLI поднимаются одновременно; по умолчанию — доступные процессу CPU с учётом квоты cgroup (`--cpus`); пробуждения с сообщением идут раньше прогрева, последнее место — только для них |

Пока чат спит, клиент видит его простаивающим; как только пользователь начинает
печатать в нём, клиент шлёт `session:warm`, и CLI поднимается заранее —
к отправке сообщение обычно уже принимает живой CLI. Сообщение, пришедшее
во время пробуждения, сервер сразу подтверждает (`queued`) и доставляет, когда
CLI готов принять ввод; клиент показывает статус «Waking up the session…».

Пробуждение одного чата на свободном сервере занимает около секунды. Память
сервера под нагрузку: примерно `N × 220 МБ` на одновременно работающие CLI
плюс ~0,4 ГБ на сам сервер; спящие чаты почти ничего не стоят. Подъём CLI
упирается в CPU: под нагрузкой это около 4 CPU-секунд на чат, поэтому волна
из 20 одновременных пробуждений на 10 CPU занимает около 8 секунд. В lifecycle
journal пишутся события `session_hibernate` и `session_wake`.

Туда же пишется связь Bridge с модом Claude CLI: `cli_mod_lost` (CLI молчит
дольше 3 с; `cliState` — состояние процесса в Linux, например `T` для
остановленного), `cli_mod_back` с длительностью `silentMs`,
`cli_mod_not_connected` (мод не подключился за 15 с после запуска),
`cli_mod_not_loaded` (мод не загружен: `modSkip` и версии) и
`cli_mod_unconfirmed` (CLI не подтвердил доставку сообщения).

`chat_readiness` пишется при каждой смене готовности чата или того, что его
держит: `ready`, `turnOpen` (мод не закрыл ход), `terminal` (`working` или
`blocked`), `screen` (`panel` или `busy` закрывает поле ввода), `startRefused`.
`lastedMs` — сколько длилось предыдущее состояние. Событие есть у чатов Claude
и Antigravity; у ChatGPT нет терминала, его ход виден по событиям app-server.

### Схемы инструментов

`BRIDGE_TOOL_SCHEMAS` задаёт, когда движок видит схемы инструментов Bridge
(`server/src/core/config/tool-schemas.ts`). Значение читается при старте
сервера; любое другое значение, кроме двух ниже, останавливает старт.

- `lazy` (по умолчанию). Сразу объявлен общий набор (`upFrontTool`):
  Read, Write, Edit, Glob, Grep, Bash, PowerShell и инструменты, ждущие
  человека (вопрос, переходы плана). Остальные инструменты движок находит по
  запросу: Claude — через tool search, Codex — через `tool_search`,
  Antigravity — через файлы схем по запросу. Claude получает общий набор с
  `anthropic/alwaysLoad`. Antigravity объявляет общий набор, пять
  инструментов, оставленных сразу после случая 06.12 (BashOutput, KillShell,
  WebFetch, TodoList, TodoWrite), и инструменты плана и навыков Bridge.
  Codex пока объявляет сразу только вопросы и переходы плана: Codex
  откладывает схемы целым MCP-сервером, а не по инструменту, поэтому каждый
  инструмент Bridge, включая общий набор, стоит ему шага поиска. Разделение
  сервера — отдельное изменение с живой проверкой на Codex.
- `eager`. Все схемы объявлены сразу: Claude получает
  `ENABLE_TOOL_SEARCH=false`, сервер `bridge` в Codex —
  `omit_tools_from: ['deferred']`, Antigravity — `eager` для всех
  инструментов.

Список инструментов в обоих режимах один и тот же. Режим `eager` нужен для
A/B-сравнения задачи 6 плана владельца. У Antigravity общий бюджет объявлений:
при переполнении он молча отбрасывает часть схем. Предупреждение о неявленных
встроенных инструментах (`antigravity-eager-tools.ts`) работает в обоих
режимах.

Замер на Claude (19.12, Claude Code 2.1.336, новый чат на каждый прогон, медиана
трёх прогонов; `bench/tool-schema-scenarios.ts` по журналам чатов).
«lazy 6.3.262» — lazy до общего набора (сразу только вопросы и план),
«lazy» — текущий:

| Сценарий                             | Режим        | Токены первого запроса | Шаги поиска | До первого инструмента, с | Ход, с | Стоимость, USD |
| ------------------------------------ | ------------ | ---------------------: | ----------: | ------------------------: | -----: | -------------: |
| без инструментов                     | lazy 6.3.262 |                  13646 |           0 |                         – |    2.6 |         0.0225 |
| без инструментов                     | lazy         |                  16609 |           0 |                         – |    2.4 |         0.0231 |
| без инструментов                     | eager        |                  29684 |           0 |                         – |    2.7 |         0.0258 |
| команда оболочки                     | lazy 6.3.262 |                  13664 |           1 |                       5.8 |    8.1 |         0.1080 |
| команда оболочки                     | lazy         |                  16629 |           0 |                       3.1 |    4.8 |         0.0964 |
| команда оболочки                     | eager        |                  29704 |           0 |                       3.1 |    5.4 |         0.0973 |
| редкий инструмент (LspDiagnostics)   | lazy 6.3.262 |                  13672 |           1 |                       7.9 |    9.6 |         0.1074 |
| редкий инструмент (LspDiagnostics)   | lazy         |                  16635 |           1 |                       7.4 |   12.2 |         0.1177 |
| редкий инструмент (LspDiagnostics)   | eager        |                  29714 |           0 |                       4.0 |    6.0 |         0.0995 |
| тот же редкий инструмент, второй ход | lazy         |                      – |           0 |                       2.9 |    4.5 |              – |
| вопрос (AskUserQuestion)             | lazy 6.3.262 |                  13672 |           0 |                       3.1 |    3.1 |         0.0247 |
| вопрос (AskUserQuestion)             | lazy         |                  16634 |           0 |                       3.0 |    3.0 |         0.0253 |
| вопрос (AskUserQuestion)             | eager        |                  29712 |           0 |                       3.1 |    3.1 |         0.0279 |

`lazy` с общим набором уменьшает первый запрос на 13 тыс. токенов против
`eager`. Чат без инструментов в этом режиме дешевле на 10%. Команда
оболочки обходится без шага поиска: до первого вызова и по стоимости — как
`eager`. Редкий инструмент стоит один шаг ToolSearch только при первом
вызове: во втором ходе тот же инструмент вызывается без поиска. Длительность
хода с LspDiagnostics зависит от ответа LSP. Строка «без инструментов, eager»
— два прогона. Codex и Antigravity ещё не замерены.

## Чтение соседних бесед проекта (INC-2026-0072)

CLI-сессия получает read-only MCP-инструменты `project_sessions_list`,
`project_session_read`, `project_session_raw`, `project_session_search`,
`project_session_outline`, `project_session_subagents` и
`project_session_brief`. Они выполняются в самом Bridge, а не на клиенте, и
видят только беседы того же token **и** того же проекта (папки клиента), включая
их subagents и копии из durable transcript archive. Чужие token, другие проекты,
symlink-каталоги/файлы и id с путями отклоняются одинаковым ответом «не найдено».
Инструменты ничего не изменяют; вывод ограничен на вызов и продолжается курсором,
credential-подобные строки заменяются на `[REDACTED:<kind>]`.

Каждый вызов записывается в lifecycle journal событием `project_session_access`
(`tool`, `outcome`, `conversationRef`, `tokenRef`, `bytes`, `entries`, `self`) и
в Bridge log; содержимое, запросы поиска и raw id в journal не попадают.
Отключить инструменты для всего сервера: `KAMIN_PROJECT_SESSION_TOOLS=off`
(в env-file, затем пересоздать контейнер).

### New ChatGPT sessions

ChatGPT subagents are available for every model, with the runtime the model's catalog entry declares (Codex decides it; Bridge does not name models). Children run under the same tool lockdown and Bridge endpoint as their chat and appear in the Agents panel. `BRIDGE_CODEX_SUBAGENTS_TOKEN_ID` is no longer read. A thread created while subagents were off keeps that restriction when resumed; start a new chat to use them.
Set `BRIDGE_CODEX_DEFAULT_EFFORT=xhigh` in the Bridge service environment to use Extra high across new Codex chats on that deployment. Bridge checks the selected model's advertised reasoning levels. A model that omits the configured level uses its native default. An existing chat keeps its selected level when resumed. An explicit choice for a chat takes precedence.
