# Bridge на Linux: ручное развёртывание и обновление

Этот runbook — пример для оператора **одного** Bridge-контейнера на Linux-хосте
с Docker Engine. Он не задаёт registry, сетевой адрес, TLS/proxy, доступ к
Docker host или значения credentials: эти параметры зависят от окружения и
хранятся вне публичного репозитория. Имена контейнера и volumes, а также host
port в командах ниже служат примерами; сверяйте их с действующим deployment.
Публикация новой версии происходит через
[release flow](../../../CONTRIBUTING.md#8-автоматическая-публикация-после-merge);
на Linux-хосте оператор разворачивает уже опубликованный versioned image, а не
собирает или перезаписывает релиз вручную. Тег `latest` для воспроизводимого
обновления не подходит: зафиксируйте версию, registry и resolved digest.

Файл `docker-compose.yml` рядом с этим runbook предназначен для локальной
сборки: в нём есть `build`, bind mount `./installer` и legacy sync volume. Его
нельзя запускать как production-манифест без проверки фактического deployment.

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

Пример `docker run` на Linux-хосте, **вместо** обычного запуска контейнера:
задайте `BRIDGE_IMAGE` с утверждённой версией/digest и `BRIDGE_ENV_FILE` как в
основном runbook. Сохраните реальные имена volumes, ports и restart policy.
Host bundle должен содержать корпоративный корень, быть читаемым пользователем
`bridge` и не содержать private keys. Пример монтирует host bundle только для
чтения как отдельный операторский PEM; системные корни контейнера сохраняются:

```bash
sudo docker run -d --name open-claude-bridge --restart unless-stopped \
  --env-file "$BRIDGE_ENV_FILE" \
  -e BRIDGE_TLS_VERIFY=1 \
  -e CLAUDE_PROXY_CA_CERT=/app/certs/corporate-ca.pem \
  --mount type=bind,source=/etc/ssl/certs/ca-certificates.crt,target=/app/certs/corporate-ca.pem,readonly \
  --mount type=volume,source=open-claude-bridge-data,target=/app/data \
  --mount type=volume,source=open-claude-bridge-claude,target=/home/bridge/.claude \
  --mount type=volume,source=open-claude-bridge-codex,target=/home/bridge/.codex \
  --mount type=volume,source=open-claude-bridge-antigravity,target=/home/bridge/.antigravity \
  --mount type=volume,source=open-claude-bridge-lifecycle-logs,target=/app/logs/lifecycle \
  -p 127.0.0.1:3456:3456 "$BRIDGE_IMAGE"
```

Вместо host bundle можно смонтировать отдельный корпоративный root PEM по тому
же пути. Если root уже установлен внутри системного хранилища контейнера,
`CLAUDE_PROXY_CA_CERT` не требуется. Настройки dashboard имеют приоритет над
этой переменной; удалите старую CA override, если она ссылается на устаревший
файл. Отсутствующий/некорректный явно заданный CA вызывает ошибку, а не переход
к непроверенному режиму. После изменения bind-mounted bundle перезапустите
контейнер; загрузка CA через dashboard обновляет серверные dispatchers, новые
CLI-сессии получают новый составной файл. Для существующих CLI-сессий нужен
перезапуск сессии. `BRIDGE_TLS_VERIFY` меняется только перезапуском контейнера.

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

| Путь в контейнере           | Данные                                                                                                                                                                                                                                             | Правило                                                                                                                                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/app/data`                 | DuckDB (`proxy.duckdb`), настройки, токены и новые sync snapshots (`bridge-sync/`)                                                                                                                                                                 | Сохранять существующий named volume и делать согласованный backup при остановленном Bridge.                                                                                                                |
| `/home/bridge/.claude`      | Claude credentials/config, JSONL истории в `projects/`, настройки Bridge-сессий в `bridge-sessions/`                                                                                                                                               | Сохранять существующий named volume; считать его и backup секретными.                                                                                                                                      |
| `/home/bridge/.codex`       | ChatGPT-аккаунт сервера (Codex: auth, сессии, config Bridge). До 1.0.95 лежал в `~/.claude/codex-home` и переносится оттуда автоматически при первом старте                                                                                        | Отдельный named volume `open-claude-bridge-codex`; считать секретным.                                                                                                                                      |
| `/home/bridge/.antigravity` | Google-аккаунт сервера для Antigravity: дом CLI `agy` (вход, настройки и родные журналы бесед **всех** пользователей в `brain/`). Вход делает администратор из консоли дашборда, один на сервер; сессионные MCP-настройки лежат в каталогах сессий | Отдельный named volume `open-claude-bridge-antigravity`, владелец `bridge`, режим `0700`; считать секретным.                                                                                               |
| `/home/bridge/.claude.json` | Claude onboarding/account metadata                                                                                                                                                                                                                 | **Не входит** в два volume выше. Entrypoint создаёт базовый файл заново; перед заменой сохраните его отдельно и проверьте auth после запуска. Полную сохранность этого файла текущая схема не гарантирует. |
| `/app/logs/lifecycle`       | Allowlisted lifecycle journal, максимум 5 MiB                                                                                                                                                                                                      | Отдельный named volume; не монтировать весь `/app/logs`, содержащий raw payloads.                                                                                                                          |
| `/home/bridge/bridge-sync`  | Возможные legacy snapshots                                                                                                                                                                                                                         | Если путь смонтирован в действующем контейнере, сохранять mount и backup до подтверждённой миграции по [BR-13](../RUNTIME_RELIABILITY.md).                                                                 |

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

## Перед первым запуском или заменой контейнера

1. Уточните у владельца deployment нужные registry/image digest, способ
   доступа клиентов (TLS, reverse proxy, VPN), расположение secret file и
   место шифрованных backup. В публичный репозиторий эти сведения не записывайте.
2. Если контейнер уже существует, сверьте его image, **имена и назначения**
   mounts, restart policy и legacy sync mount. Не переносите данные в новые
   volume только потому, что они так названы в примере ниже. Не выводите
   `Config.Env` в ticket или общий лог: там могут быть credentials.

   ```bash
   sudo docker inspect open-claude-bridge \
     --format 'image={{.Config.Image}} mounts={{range .Mounts}}{{.Type}}:{{.Name}}:{{.Source}}:{{.Destination}} {{end}} restart={{.HostConfig.RestartPolicy.Name}}'
   sudo docker volume inspect open-claude-bridge-data open-claude-bridge-claude
   ```

3. Перед остановкой назначьте окно обслуживания: `docker stop` завершает
   работающие PTY-процессы, а новый контейнер может восстановить историю из
   JSONL, но **не продолжает выполнявшийся процесс с того же места**. Сверьте
   число активных сессий и предупредите пользователей. Сначала `docker pull`
   целевой versioned image, затем остановка и backup; не используйте
   `docker rm -f` как шаг обновления.
4. Для нового deployment создайте named volumes явно. Для существующего
   сначала убедитесь через `docker volume inspect`, что используете именно его
   старые volumes; Docker может автоматически создать пустой volume при опечатке
   в имени. Secret file держите вне Git, с доступом только операторам:
   `DASHBOARD_USER` и `DASHBOARD_PASSWORD` сейчас читаются из environment.
   Для локального env file проверьте владельца и режим `0600`; не создавайте
   его пустым поверх уже действующего файла при обновлении. `--env-file` ниже —
   способ передачи credentials в этом примере, а не обязательный файл Bridge.
   Если deployment уже передаёт environment variables иначе, сохраните его
   способ и не используйте `BRIDGE_ENV_FILE`/`--env-file` из примера.
   `--env-file` убирает пароль из shell history, но **не скрывает** его от
   администраторов Docker и `docker inspect`. Если это не соответствует требованиям
   deployment, нужен подходящий secret manager и отдельная поддержка file-based
   secret в Bridge; текущий env file не является Docker secret.
   Dashboard credentials защищают dashboard, но не заменяют сетевую изоляцию
   всего Bridge API и TLS. Для первой установки (не при обновлении) volumes
   создаются так:

   ```bash
   sudo docker volume create open-claude-bridge-data
   sudo docker volume create open-claude-bridge-claude
    sudo docker volume create open-claude-bridge-codex
   sudo docker volume create open-claude-bridge-antigravity
   sudo docker volume create open-claude-bridge-lifecycle-logs
   ```

Если существующий `/home/bridge/.claude.json` содержит настройки, которые
нельзя потерять, остановитесь и согласуйте его перенос/отдельное persistence
до замены контейнера: текущие два mounts этот файл не сохраняют.

## Backup перед обновлением

Остановите контейнер штатно, пока он ещё существует, и снимите backup каждого
фактически смонтированного volume. Для DuckDB нельзя считать простое копирование
живого файла согласованным backup. Пример использует `BACKUP_IMAGE` — выбранный
оператором utility image с `tar`; подставьте реальный защищённый путь
и **проверенные** имена volumes из предыдущего шага:

Перед выполнением задайте `BRIDGE_IMAGE` (целевой image/digest), `BACKUP_IMAGE`,
`BRIDGE_BACKUP_DIR`, `BRIDGE_ENV_FILE` и уникальное имя
`BRIDGE_PREVIOUS_CONTAINER`. Ни один из этих параметров не должен содержать
секрет в командной строке. Проверьте, что обязательные значения заданы:

```bash
: "${BRIDGE_IMAGE:?set approved versioned image}"
: "${BACKUP_IMAGE:?set approved tar-capable image}"
: "${BRIDGE_BACKUP_DIR:?set restricted backup directory}"
: "${BRIDGE_ENV_FILE:?set restricted env-file path}"
: "${BRIDGE_PREVIOUS_CONTAINER:?set unique previous-container name}"
sudo docker pull "$BRIDGE_IMAGE"
```

```bash
sudo docker stop --time 30 open-claude-bridge
sudo docker run --rm \
  --mount type=volume,source=open-claude-bridge-data,target=/source,readonly \
  --mount type=bind,source="$BRIDGE_BACKUP_DIR",target=/backup \
  --entrypoint tar "$BACKUP_IMAGE" -C /source -cf /backup/bridge-data.tar .
sudo docker run --rm \
  --mount type=volume,source=open-claude-bridge-claude,target=/source,readonly \
  --mount type=bind,source="$BRIDGE_BACKUP_DIR",target=/backup \
  --entrypoint tar "$BACKUP_IMAGE" -C /source -cf /backup/claude-home.tar .
sudo docker cp open-claude-bridge:/home/bridge/.claude.json \
  "$BRIDGE_BACKUP_DIR/claude.json"
```

Backup directory должен уже существовать с режимом `0700`, а готовые файлы
должны быть доступны только операторам (`0600`). Если есть
legacy или дополнительные mounts, сохраните их отдельно. Проверьте ненулевой
размер, читаемость архивов, checksums и возможность восстановить копию в **новые
тестовые volumes**; не тестируйте restore на действующих данных. Храните backup
и манифест `image digest + mount names + время + checksums` в защищённом хранилище.
Не отправляйте архивы, `docker inspect` целиком или логи в public repo.

## Запуск обновлённого контейнера

После подтверждённого backup переименуйте остановленный контейнер для
диагностики и запуска прежнего image при необходимости. Пустой новый volume
создавать не нужно: укажите **те же** имена. Пример слушает только loopback
Docker host; внешний доступ требует отдельно настроенного TLS reverse proxy/VPN
с поддержкой WebSocket и нужных длительных соединений.
При первой установке (без старого контейнера) пропустите `docker rename`:

```bash
sudo docker rename open-claude-bridge "$BRIDGE_PREVIOUS_CONTAINER"
```

```bash
sudo docker run -d --name open-claude-bridge \
  --restart unless-stopped --stop-timeout 30 \
  --publish 127.0.0.1:3456:3456 \
  --health-cmd "node -e 'fetch(\"http://127.0.0.1:3456/health\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'" \
  --health-interval 15s --health-timeout 5s --health-retries 5 --health-start-period 30s \
  --env-file "$BRIDGE_ENV_FILE" \
  --mount type=volume,source=open-claude-bridge-data,target=/app/data \
  --mount type=volume,source=open-claude-bridge-claude,target=/home/bridge/.claude \
  --mount type=volume,source=open-claude-bridge-codex,target=/home/bridge/.codex \
  --mount type=volume,source=open-claude-bridge-antigravity,target=/home/bridge/.antigravity \
  --mount type=volume,source=open-claude-bridge-lifecycle-logs,target=/app/logs/lifecycle \
  "$BRIDGE_IMAGE"
```

`BRIDGE_IMAGE` — утверждённый versioned image/digest из registry, а не
копия команды для предыдущей версии. Если старый контейнер использует
legacy sync mount, добавьте его **с тем же volume** и сохраните до закрытия
BR-13. Для первой установки создайте все три named volumes до `docker run` и
авторизуйте Claude поддерживаемым способом внутри контейнера; результаты
`claude auth status` и dashboard-login проверяйте локально, не публикуя их.

После запуска проверьте версию в `GET /health`, `claude auth status`, доступ
авторизованного dashboard/клиента, прежние токены/настройки и историю сессий,
а также выдачу нужного installer. `/health` сообщает состояние процесса и
версию, **но не доказывает** работоспособность DuckDB, Claude auth или sync.
`unhealthy` помогает обнаружить сбой, но Docker restart policy перезапускает
контейнер при завершении процесса, а не только из-за `unhealthy`.
Проверьте `sudo docker logs --tail 200 open-claude-bridge` на ошибки запуска;
логи также считайте приватной диагностикой.

Если новая версия не прошла проверку, остановите её и исследуйте причину.
Простой запуск старого image на уже изменённых новым image volumes не является
гарантированным rollback: миграции данных могли изменить формат. Для отката
восстановите проверенный backup в отдельные volumes и только затем поднимайте
прежний image. Старый контейнер, image и backup удаляйте после приёмки и
закреплённого срока хранения. `docker image prune -a` в процессе обновления
не запускайте: команда удаляет неиспользуемые images, включая возможный
rollback image после удаления старого контейнера; volumes она не заменяет и
не копирует.

Основа процедур backup/restart/prune: [Docker volumes](https://docs.docker.com/engine/storage/volumes/),
[restart policy](https://docs.docker.com/engine/containers/start-containers-automatically/),
[image prune](https://docs.docker.com/engine/manage-resources/pruning/).

<a id="lifecycle-journal-br-17"></a>

## Lifecycle journal (BR-17)

Постоянный журнал находится в `/app/logs/lifecycle/lifecycle.jsonl`, backups —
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

Записи низкой частоты синхронные: нет неограниченной очереди или потерянного
буфера при обычном exit. Ошибка файловой системы не прерывает session lifecycle;
фиксированное предупреждение выводится не чаще раза в минуту. В этом случае
событие может отсутствовать — отсутствие записи не доказывает отсутствие
операции. `BRIDGE_LIFECYCLE_LOG_DIR` меняет каталог для локальных/изолированных
проверок; в compose оставьте default, соответствующий mount.

Оператор может читать или копировать **только** этот каталог без остановки PTY:

```bash
docker exec open-claude-bridge cat /app/logs/lifecycle/lifecycle.jsonl
docker cp open-claude-bridge:/app/logs/lifecycle "$PRIVATE_CAPTURE_DIR/lifecycle"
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
docker exec open-claude-bridge node -e 'const fs=require("fs"); const base="/app/logs/lifecycle/lifecycle.jsonl"; for(let n=0;n<=4;n++) fs.rmSync(n?base+"."+n:base,{force:true})'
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
