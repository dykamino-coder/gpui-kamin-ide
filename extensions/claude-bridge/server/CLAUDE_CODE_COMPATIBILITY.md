# Совместимость Claude Code CLI

Образ закрепляет [Claude Code 2.1.354](https://github.com/anthropics/claude-code/releases/tag/v2.1.354).
Dockerfile, сервер, транспорт и тесты используют `CLI_MOD_VERSION` из
`src/cli-mod/hooks/version.js`.

## Переход с 2.1.336 на 2.1.354

CLI называет класс каждого запроса к модели в заголовке
`x-claude-code-request-class`. Проверено запуском CLI с локальным имитатором
API без сети: ход чата и пробуждение от фоновой задачи идут как `main`,
помощник как `subagent`, сжатие как `compaction`, а название чата, `/recap`,
`/btw` и итог простоя (через 3 минуты) как `auxiliary`. Bridge показывает в
ленте только ответ `main`. Ответ `/btw` CLI нигде не сохраняет, поэтому чат,
который его задал, получает живую копию. При обновлении CLI проверить, что
заголовок и его значения остались.

Для новых чатов по умолчанию выбран Opus 5.6. В каталоге Opus и Sonnet 5.6
начинают с Medium. Версии 5.5 этих моделей остались в истории и расчёте
стоимости. Селектор скрывает их даже при восстановлении старого чата.
Доступность моделей зависит от аккаунта.

В Linux проверен интерактивный запуск CLI с плагином Bridge и локальным
имитатором API. Плагин принял сообщение, ответ появился в терминале без
резервной отправки. CLI mod закреплён на точную версию 2.1.354. В отдельном
прогоне CLI продолжил после Opus диалог на Sonnet. Все 30 записей JSONL удалось разобрать, включая служебную
`api-request-route`. Запись не создаёт отдельного сообщения в ленте.

В новом бинарном файле не найден прежний реестр типов. В [карте форматов](test-support/native-format-map/data/COMPARISON.md)
статические сведения 2.1.336 отмечены отдельно. Проверка обычного диалога
не подтверждает перенос всех типов записей и доступ к моделям по подписке.

## Переход с 2.1.328 на 2.1.336

Источник: официальный [changelog 2.1.329–2.1.336](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md).

- В 2.1.336 `context_window.used_percentage` и `remaining_percentage`
  считаются относительно окна автосжатия. Bridge передаёт долю полного окна
  и отдельно его порог, поэтому status-line script теперь вычисляет процент
  из `total_input_tokens / context_window_size`. Невалидный или неполный
  снимок не даёт процента; version-specific fallback отсутствует.
- CLI mod в этом обновлении был закреплён на точную версию 2.1.336. Новые API
  модов, hooks и управление плагинами в него не вошли.
- С 2.1.333 `--tools` и `--allowedTools` принимают один список через запятую.
  Bridge не передаёт несколько позиционных значений этих флагов.
- Исправления resume, позднего `SessionStart`, Stop и MCP требуют живой
  приёмки на авторизованном стенде. Предыдущие результаты ниже относятся
  только к указанным в них версиям и не доказывают эту приёмку.

## Проверка перехода с 2.1.327 на 2.1.328

Источники: официальный changelog 2.1.328 и сравнение Linux x64 binaries
`2.1.327` / `2.1.328` по множествам токенов (model id, env-переменные,
`type:"…"`, имена hook events).

| Контракт       | Изменения upstream и решение Bridge                                                                                                                                                                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSONL / resume | Новая служебная запись `api-request-resumed` (без uuid, рядом с `api-request`/`-shape`/`-blob`) и attachment `tool_offer_record`. Webview рисует только `RENDERABLE_ENTRY_TYPES` и allowlist attachments — обе невидимы (`cli-328-types.test.ts`). 2.1.328 исправляет потерю сводки сжатия при позднем сохранении и ускоряет resume больших сессий. |
| CLI mod        | API `prompt.submit`/`http.fetch`/`session.version` присутствует; `claude plugin test` для `src/cli-mod`: 4/4 на 2.1.328. Upstream исправил перезагрузку mod посреди хода.                                                                                                                                                                           |
| Model / effort | Множество model id не изменилось (`claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`); страница models overview на 2026-11-19 нового model id не называет. Auto mode для Opus/Sonnet 4.6 у сторонних провайдеров Bridge не затрагивает.                                                                                 |
| Environment    | Все env-переменные CLI из `server/src` присутствуют в 2.1.328; удалена только неиспользуемая Bridge `CLAUDE_CODE_CCR_SKIP_NEEDLESS_STARTUP_READS`. Новая `CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME` относится к `-p --resume`, Bridge её не задаёт. Автосжатие теперь пересобирает system prompt, как `/compact`.                                   |
| Hooks          | Имена hook events не изменились. Managed `PostToolUse` больше не вызывается для вызовов, отклонённых до запуска; Bridge не использует managed settings. `mcp_tool` hooks получили `"onFailure": "block"` — Bridge их не задаёт.                                                                                                                     |

Gate 2.1.328 (2026-11-19, кандидат-образ на `kamin-acc-302`, установленный
KaminIDE): новый чат Opus 5.5 — размышления показаны, Bash вызван, Stop hook
отработал (`stop_hook_summary`), ответ получен; после перезапуска контейнера
чат продолжился с контекстом (cold resume).

## Проверка перехода с 2.1.322 на 2.1.327

Источники: официальный changelog 2.1.323–2.1.327 и сравнение Linux x64
binaries `2.1.322` / `2.1.327` (строки контрактов, env-переменные, типы
записей transcript).

| Контракт       | Изменения upstream и решение Bridge                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSONL / resume | Новые служебные записи `derived-from`, `data-flow-records`, `data-flow-incomplete` добавлены в списки не отображаемых типов webview и server segment index. Новые attachment-типы (`agent_ask_notice`, `linked_plugin_tools_note`, `plugin_note`, `tool_results_cut`) уже скрыты allowlist-предикатом. 2.1.326/2.1.327 исправляют потерю хвоста при resume после сбоя; Bridge не опирается на прежнее поведение.                                                                      |
| CLI mod        | API `prompt.submit`/`turn.*`/`http.fetch`/`session.version` для Bridge совпадает; `claude plugin test` для `src/cli-mod`: 4/4 на 2.1.327. 2.1.327 пропускает hook `prompt.submit`, вернувший ни `{ text }`, ни `{ drop }` (тестовый мок Bridge так отвечает, результат не меняется).                                                                                                                                                                                                  |
| Model / effort | Строки cache-warning диалога, `PreModelSwitch`, `hook-agent-` и model id (`claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`) присутствуют; новых model id нет. 2.1.323 меняет окно контекста неизвестного model id с 200K на 1M — Bridge передаёт только известные id.                                                                                                                                                                                   |
| Environment    | Все env-переменные из `session-env.ts`/`session-settings.ts` присутствуют в 2.1.327. `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` и `CLAUDE_CODE_AUTO_COMPACT_WINDOW` читаются как прежде; формула порога `auto-compact.ts` заново выведена из binary 2.1.336 (стенд): окно из `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (минимум 100k) ограничено окном модели, резерв min(maxOutputTokens, 20k), процент читается `parseFloat` (дробный принимается, 0 < p ≤ 100), порог min(floor(w·p/100), w − 13k). |
| Hooks          | 2.1.326 меняет `"decision": "block"` и `updatedInput` при нескольких hooks, HTTP hooks игнорируют `Content-Length`/`Transfer-Encoding` в `headers`. Bridge отвечает одним hook на событие и эти заголовки не задаёт. Сравнение http/command hooks (ниже, для 2.1.322) на 2.1.327 не повторялось.                                                                                                                                                                                      |

Gate 2.1.327 (2026-11-18, кандидат-образ на `kamin-acc-302`, KaminIDE 1.0.115):
новый чат Opus 5.5 — размышления показаны, ToolSearch и Bash вызваны, ответ
получен; после перезапуска контейнера чат продолжился с контекстом (cold
resume); in-session `/resume <id>` своей беседы завершился без ошибки.

## Проверка перехода с 2.1.312 на 2.1.322

Источники: changelog 2.1.313–2.1.322 из npm package `2.1.322` и сравнение
Linux x64 binaries `2.1.312` / `2.1.322` (строки контрактов и env-переменных).

| Контракт            | Изменения upstream и решение Bridge                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI mod             | 2.1.318 оставляет вложения мода из `prompt.submit` в user turn (Bridge ничего не прикладывает). 2.1.321 автоматически включает моды, _написанные Claude_, в auto/bypass и не грузит их в `dontAsk`; это не касается `--plugin-dir` и не меняется Bridge. API `prompt.submit`/`session.append`/`turn.*`/`http.fetch` для Bridge совпадает: `claude plugin test` проходит на обеих версиях, синтетическая проба (ниже) даёт одинаковые hello, submit-ack, read-receipt, turn start/complete и abort.               |
| JSONL / resume      | Новые служебные записи `session-owner`, `resume-head-vouch`, `repl-mode` добавлены в списки не отображаемых типов webview и server segment index. Новые attachment-типы `message_pdf_reads`, `widget_context_hint`, `claude_app_notice` уже скрыты allowlist-предикатом; удалённые `file_unchanged` (Read stub) и `output_limit_note` в старых transcripts тоже остаются скрытыми. 2.1.314 исправляет resume/rewind после смены модели; 2.1.317 больше не хранит прежний thinking при resume (снят fix 2.1.288). |
| Model / effort      | Тексты cache-warning диалога (`Switch model?`, `Change effort level?`, `This conversation is cached for the current …`, `Yes, switch to …`) и `PreModelSwitch` сохранены. `/model` picker с 2.1.319/2.1.321 группирует старые модели под «More models», но Bridge передаёт `/model <id>` и по строкам picker не навигирует. 2.1.321 добавляет `claude-fable-5-2` и переводит alias `fable` на него; сохранённые выборы 5.1 переходят на `fable`.                                                                 |
| MCP                 | 2.1.319: MCP Tasks в терминале работают без fetch feature flags; `CLAUDE_CODE_DISABLE_MCP_TASKS=1` выключает их, `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND=1` заставляет ждать внутри tool call. Bridge снова включает `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` и удаляет унаследованные оба opt-out, чтобы длинные локальные tools оставались фоновыми задачами.                                                                                                                                             |
| Environment         | Все env-переменные из `session-env.ts`/`session-settings.ts` присутствуют в 2.1.322. 2.1.319 меняет auto mode без feature flags (Bridge использует bypass) и self-paced `/loop` (Bridge не использует).                                                                                                                                                                                                                                                                                                          |
| Statusline / limits | `rate_limits.five_hour/seven_day`, `Current session` / `Current week` в `/usage` сохранены. При essential-traffic стартовый quota probe пропускается; `account-limits.ts` сохраняет последние окна.                                                                                                                                                                                                                                                                                                              |

Gate 2.1.322 (2026-11-10, временные Podman-контейнеры `bridge-cli322-*` из
`open-claude-bridge:6.3.164` с подмонтированным binary 2.1.322):

- `claude plugin test` для `src/cli-mod`: 3/3 на 2.1.312 и на 2.1.322;
- синтетическая проба без credentials: loopback fake Messages API и fake
  Bridge UDS transport, интерактивный `claude --plugin-dir` под `script`.
  На обеих версиях: один hello, submit → ack и read receipt с uuid записи,
  turn start/complete, второй submit и abort активного turn (ack, закрытие
  запроса к API, turn complete).

Не выполнено: authenticated live turn с реальной моделью, MCP tool round trip,
SessionStart/Stop hooks, statusline, detach/resume на образе этой ветки и MCP
Tasks при essential-traffic. Сценарий: собрать образ этой ветки, в отдельном
контейнере с выданной для приёмки авторизацией пройти start → turn → MCP tool →
detach → resume → turn и фоновую MCP Task. Это не Windows/CEF-приёмка.

### Client hooks как native http hooks (2.1.322)

Синхронные client command hooks на `PreToolUse` и `PostToolUse` уходят в CLI
как `type: "http"` (`hooks/http-hook-answer.ts`), остальные события и async
hooks остаются на command relay. Bridge опирается на такое поведение 2.1.322:

- header `Bearer $CLAUDE_BRIDGE_HOOK_TOKEN` подставляется только при имени в
  `allowedEnvVars`; значение вида UUID не считается credential;
- loopback URL разрешён; на `SessionStart` и `Setup` http hooks не запускаются;
- non-2xx даёт non-blocking hook error; тело 2xx разбирается как JSON output
  command hook; `permissionDecision: "deny"` и `decision: "block"` дают модели
  тот же текст, что exit 2 у command hook.

Проверка: fake Messages API и эмулятор endpoint в контейнере образа 2.1.322,
для обоих событий сравнивались запросы к модели и stream-json у исходного
command hook и его http-формы: exit 0 с текстом, с JSON и с невалидным JSON,
exit 1, exit 2 со stderr и без него. Совпадают все случаи, кроме префикса
`PostToolUse` block: CLI называет hook по URL вместо команды. Для exit 1 и
других кодов модель тоже получает то же, но строка ошибки в терминале CLI
будет `HTTP 500 from <url>` вместо stderr; stderr остаётся в журнале hooks
Bridge. При обновлении
CLI повторить эту проверку; `KAMIN_HOOK_HTTP=0` возвращает relay для всех hooks.

## Проверка перехода с 2.1.296

Источники: официальный [changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md),
[hooks](https://code.claude.com/docs/en/hooks),
[MCP](https://code.claude.com/docs/en/mcp), npm package `2.1.312`, включая
встроенные исходники Linux x64 binary. Исторические fixtures и свидетельства
для `2.1.296` сохраняют свою исходную версию; они не объявляются новой приёмкой.

| Контракт            | Изменения upstream и решение Bridge                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSONL / resume      | 2.1.300 добавляет записи system prompt/tools/parameters; исправляет запись после torn tail. 2.1.309 исправляет Unicode tool previews; 2.1.311 — порядок print/SDK transcripts; 2.1.312 — потерю первого ответа после resume. Не считать каждую строку видимым сообщением, не переписывать неизвестные записи. Проверять start → turn → detach → resume → turn. Производительность/repair больших файлов остаётся INC-0078.                                                                                          |
| Hooks / permissions | Новая валидация `updatedInput` (2.1.300) и ограничения параллельности prompt/agent hooks (2.1.302/312) не меняют command-hook relay Bridge. `PreModelSwitch` и его `permissionDecision` сохранены. Native `Read` остаётся запрещён через CLI args, исключение из settings deny сохраняется до отдельного доказательства безопасного удаления. Не расширять автоматическое разрешение пользовательских ask/deny.                                                                                                     |
| Model / effort      | 2.1.312 убирает обещание re-read «on your next message» из cache warning. Заголовок, cache identity и целевой `Yes, switch to …` сохранены; matcher Bridge не зависит от изменённого окончания. `CLAUDE_CODE_EFFORT_LEVEL` продолжает переопределять live effort, поэтому Bridge удаляет inherited env и передаёт стартовое значение флагом.                                                                                                                                                                        |
| MCP                 | 2.1.299 включает modern negotiation, 2.1.302 исправляет пропущенные поля modern responses, 2.1.307 ограничивает повторы HTTP calls idempotent/read-only tools. В этом обновлении сохраняется явный legacy fallback `server/discover` → `initialize`; нельзя просто объявить `2026-07-28` на старой реализации. Полная modern discovery и Tasks — отдельная задача F.                                                                                                                                                |
| Environment         | `IS_DEMO`, `CLAUDE_CODE_NO_FLICKER`, resume/idle thresholds и ограничения native background/memory/marketplace сохраняются. `DISABLE_NONESSENTIAL_TRAFFIC=1` выключает fetch flags, необходимый CLI для MCP Tasks; это известная зависимость F, а не доказательство отсутствия Tasks в CLI. `DISABLE_BACKGROUND_TASKS=1` само по себе MCP Tasks не выключает.                                                                                                                                                       |
| Mouse / fullscreen  | `NO_FLICKER=1` по-прежнему выбирает fullscreen/alternate screen. 2.1.311 переносит действие scrollbar click на release. Колесо и mouse modes принадлежат приложению; normal-screen scrollback и выделение модификатором принадлежат отдельному INC-0079. Не добавлять глобальный wheel → PageUp.                                                                                                                                                                                                                    |
| Statusline / limits | Версия извлекается из payload, не сравнивается с фиксированным номером. Structured `rate_limits.five_hour/seven_day`, context/model/effort остаются совместимыми. 2.1.312 переименовывает limit messages в «5-hour limit», но `/usage` всё ещё использует `Current session` / `Current week`; текущий parser остаётся применимым. 2.1.299 исправляет значения свыше 100%; sanitizer Bridge сохраняет свою проверку диапазона. Не экспортировать transcript paths, session id, workspace или cost из raw statusline. |

## Gate обновления

Server: typecheck, lint, полный Vitest; отдельно compatibility fixtures
live-switch, statusline, plan-usage, discovery и resume. В изолированном
временном контейнере из образа этой ветки проверить фактическую версию CLI, новую
сессию, MCP tool round trip,
SessionStart/Stop command hooks, sanitized statusline, detach/resume и следующий
ответ. Сохранять только результаты/счётчики и точные SHA/версии; credentials,
полный профиль и raw transcripts не публиковать. Не считать эти проверки
живой Windows/CEF-приёмкой INC-0079 или закрытием BR-07/BR-11.

Authenticated gate для 2.1.312 пройден в отдельном временном Podman-контейнере:
SessionStart/Stop, ответ новой сессии, MCP round trip, sanitized statusline,
переподключение к живому PTY и cold resume с последующим ответом. Авторизация
предоставлена через существующий auth volume; остальные настройки и данные
сессии изолированы. Этот gate не подтверждает account flag для MCP Tasks.
