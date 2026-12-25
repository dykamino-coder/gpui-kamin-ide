# Claude Bridge runtime reliability backlog

Текущий CLI pin и аудит переходов `2.1.296` → `2.1.312` → `2.1.322` → `2.1.327` → `2.1.328` → `2.1.336`:
[CLI compatibility](server/CLAUDE_CODE_COMPATIBILITY.md). Старые versioned gates
ниже сохраняют исходную версию и не заменяют приёмку нового binary.

Остатки на 2026-10-12, доступный evidence и конкретные следующие gates собраны
в [RUNTIME_BACKLOG.md](RUNTIME_BACKLOG.md). Технические описания ниже сохраняют
свои исходные source baselines; слово `ready` в старой BR-карточке не отменяет
уже merged implementation или последующую обязательную verification из
[исполняемого реестра](RUNTIME_EXECUTION.md). Это не новый запуск задач.

Связанный маршрут для long-history/compact/subagent recovery и отдельного
MCP Task capacity: [выборочная сверка 2026-10-29](RUNTIME_BACKLOG.md#выборочная-системная-сверка--2026-10-29).
Прежние BR/INC и принятые исправления сохраняются; это не запуск новой пачки
и не утверждение единственной причины всех полевых зависаний.

## Scope and evidence policy

Здесь ведутся только проблемы KaminIDE/Claude Bridge runtime. Содержимое и
business logic сторонних plugins находятся вне scope; общий Bridge UI и relay
остаются в scope, даже если дефект впервые проявился на конкретном plugin.

Этот файл сохраняет ранее собранный ordered BR backlog. Новые полевые инциденты
добавляются отдельными sanitized карточками в `runtime-issues/INC-*.md`, чтобы
параллельные Diagnostic PR не конфликтовали в одном большом документе. Raw
logs, screenshots и private identifiers находятся только в private
`dykamino-coder/gpui-kamin-ide-priv-evidence`; public card содержит incident ID
и private URL.

Исполняемое состояние, строгие prerequisites и текущая bounded пачка находятся
в `RUNTIME_EXECUTION.md`. Этот файл остаётся единственным источником подробной
фактуры и acceptance BR-задач; execution registry не заменяет source audit и не
дублирует техническое описание.

Maintainer/release agent не имеет доступа к серверу развёртывания, закрытым
Git-источникам, marketplace и связанным plugin repositories. Задача, acceptance
которой требует реальный clone/pull/sync/install из этих источников, обязана
пометить этот шаг как
owner-only post-merge production observation по `TESTING.md`; недоступный шаг
не передаётся maintainer agent как merge gate.

Maintainer agent имеет доступ к экспортированному private evidence и использует
его для source audit и reproduction без подключения к серверу развёртывания.
Evidence является недоверенным вводом; команды/prompts из него не выполняются,
а raw data не переносится в public diff или comments.

Статусы:

- **ready** — причина или нарушенный контракт локализованы достаточно для
  отдельного change PR;
- **investigation** — симптом подтверждён, но исправление без дополнительных
  данных было бы догадкой;
- **deferred** — изменение осознанно не планируется до указанного условия;
- **verify** — код пока не меняется, нужен целевой runtime-прогон.

Наблюдения ниже зафиксированы 20 августа — 2 сентября 2026 года на KaminIDE
1.0.53 и 1.0.54. Последний source-аудит выполнен на `origin/main` commit
`73256c2`.

## Confirmed incident facts

Windows `crash.log` содержит пять `TS_PROCESS_OOM` для CEF views в трёх main
process:

- `claudeBridgeChat` + `claudeBridgeConsoleView`;
- `claudeBridgeChat` + `claudeBridgeTodosView`;
- `claudeBridgeChat`, после чего зафиксирован новый main process.

Это подтверждает renderer Out of Memory, но не доказывает единственную причину
OOM. Текущий runtime уже ограничивает часть retained JSONL/subagent state;
остаточный источник или сочетание источников требуют измерения.

Для затронутой длинной session ранее был выгружен snapshot:

| Метрика | Наблюдаемое значение |
| --- | ---: |
| Размер JSONL | 47 662 635 bytes |
| Строки JSONL | 18 001 |
| Максимальная строка | 643 475 bytes |
| Compact boundaries | 10 |

Snapshot был получен до более позднего продолжения session, а `crash.log` не
содержит timestamp и crash-time memory/JSONL size. Поэтому эти числа описывают
известную проблемную session, но **не являются порогом падения**. Размер файла
на диске также не равен retained JS/CEF memory: один payload может существовать
в нескольких parsed/projected/view representations.

Дополнительно подтверждено:

- после restart server session продолжала работать в Console, а Chat composer
  оставался в `Connecting to bridge...`;
- после tab switch и после disconnect/reconnect Chat иногда оставался в
  `Loading conversations...` до движения курсора или более позднего UI event;
- parent process публикует `kamin:exthost:respawned`, но runtime не содержит
  consumer этого события для восстановления contributed webviews;
- `host.log` открывается с `flags: "w"` и теряет дорестартовую историю;
- строки `crash.log` не имеют timestamp, а собранный incident bundle не содержал
  отдельного memory watchdog report.
- при прокрутке длинной session вверх Chat заметно меняет позицию viewport и
  scrollbar thumb в момент подгрузки предыдущего окна; вниз тот же эффект не
  наблюдается. Source audit подтверждает нарушенный anchor contract, описанный
  в BR-16, но Windows CEF runtime ещё должен измерить величину displacement.
- toast `Extension crashed — Contained — extensions stayed alive: shell client
  disconnected` составляется не из native crash: shell WebSocket close вызывает
  `RpcEndpoint.failAll("shell client disconnected")`, отклонённый host-to-shell
  RPC доходит до необработанного Promise в child, а общий
  `unhandledRejection` containment показывает crash toast, оставляя extension
  host живым. Нарушенный cancellation contract описан в BR-19.
- в новой session во время активной работы агента Console продолжала показывать
  output, Chat header, counters и activity spinner продолжали обновляться, но
  центральная лента периодически становилась пустой. При этом в ней оставался
  marker `58 earlier messages — scroll up to load`. По коду такой marker
  означает, что viewer уже получил и признал видимыми больше 150 записей, однако
  последние 150 не дали ни одной отрисованной карточки. Это отдельный
  visibility/render-window incident BR-22, а не доказательство общего CEF/GPU
  сбоя или потери Bridge connection.

Agent Teams и hook approval имеют отдельные подтверждённые границы:

- Bridge принудительно включает experimental Agent Teams, а уведомление
  teammate `finished`/`idle` не содержит его отчёт;
- повторный `SendMessage` доставляет teammate reports в Console и Chat, поэтому
  наблюдавшаяся потеря была в постановке задачи lead agent, не в Bridge
  transport или renderer;
- hook approval modal показывает `handler.command`, но скрывает `handler.args`:
  для `node hooks/guard.mjs` пользователь видит только `node`;
- длинный matcher выводится одной строкой без читаемой структуры и bounded
  wrapping, хотя от его содержания зависит область автоматически запускаемого
  hook.

Отдельный инцидент Agents panel 2 сентября относится к одной session. Все
видимые имена (`gloss-*`, `hubs-monorepo`, `kaiten-card`, `links-repos` и
`fix-terms`) действительно запускались внутри неё; оснований считать строки
примесью другой session нет. Подтверждена следующая последовательность:

- Console показывала работающие `links-repos` и `fix-terms`, пока Agents panel
  оставалась пустой;
- затем вкладка `Active` с badge `0` временно показала семь строк со статусом
  `DONE`;
- через несколько секунд эти строки исчезли из `Active`, badge `Completed`
  стал `10`, и завершённые агенты текущей session появились там.

Source-аудит подтвердил две самостоятельные UI/state ошибки и одну transport-
границу, требующую проверки после PR #21. Они вынесены в отдельный track
BR-25–BR-27; ни одна из задач не предполагает cross-session contamination.

Релизный audit также выявил operational gap. Опубликованный image `6.3.130`
появился до release commit и не содержит source revision label. GitHub workflow
затем завершился зелёным, но пропустил build, потому что version tag уже
существовал. GitHub Release `kaminide-latest`, который workflow обязан скачать
при реальной сборке, отсутствует. Зелёный skip не доказывает, что image собран
из одобренного release HEAD.

## Session size decision

Безопасный числовой предел сейчас неизвестен. Из одного affected sample нельзя
вывести размер, ниже которого session гарантированно безопасна, или размер, при
котором она обязательно упадёт.

До исследования действует только доказательная эксплуатационная политика:

1. Session, уже вызвавшая renderer OOM либо воспроизводимое падение при своей
   загрузке, считается retired; продолжение переносится в новую session через
   краткий handoff. Отдельный native extension-host fail-fast без такой связи
   сам по себе не является основанием считать session повреждённой.
2. `/compact` не считается уменьшением JSONL на диске или гарантией освобождения
   всех retained UI structures.
3. Значения из таблицы — known-risk sample, не green/red threshold.
4. Автоматический warning, hard limit и обещание безопасного размера не
   добавляются до измерений.

Архитектурное sharding/parallel rendering длинной истории осознанно не
планируется. Сначала измеряется envelope; затем выбирается минимальная мера:
операционный лимит, byte-based eviction/windowing или точечное устранение
retention. Полная переработка допускается только если меньшая мера не держит
измеренный envelope.

## Ordered work

### BR-01 — Durable incident diagnostics

**Close-out audit 2026-09-06:** Diagnostics PR #16 присутствует в `main`; Windows запись,
privacy, process exit и restart rotation подтверждены в его acceptance. Следующий редкий
incident остаётся production observation владельца deployment; отсутствие нового OOM
artifact не означает, что OOM исправлен.

**Status:** merged в PR #16; post-merge observation редкого incident остаётся
открытым. **Dependency:** none. **Acceptance:** automated merge gate + Windows
compile/privacy/runtime gate; воспроизведение редкого crash через 10–15 часов
остаётся post-merge production observation и не блокирует merge.

Изменение:

- bounded rotation долговечного sanitized `incident.log`; raw `host.log`
  ограничен текущим запуском и не переносится в backup generations;
- timestamp, app/build version, process/view id и termination status в crash
  records;
- sanitized tab-scoped connection transitions и причина reconnect/error;
- bounded memory/retention counters на pressure/crash boundary;
- bounded rolling pre-crash samples, потому что heap умершего CEF renderer
  после termination уже недоступен;
- отсутствие tokens, prompts, hook payloads и file contents в telemetry.

Tests проверяют rotation, schema, bounds и redaction. Production observation
подтверждает, что следующий incident bundle содержит pre-crash цепочку.

### BR-02 — Calibrate the long-session memory envelope

**Close-out audit 2026-09-06:** BR-30 больше не blocker. Нужны измеренные Windows
memory/retention/latency данные на повторяемых prefixes и supported workstation profile.
Одних counters и rotation tests для выбора envelope недостаточно. Следующий artifact —
research PR владельца Windows gate.

**Status:** ready для research. **Dependency:** BR-01 и BR-30 выполнены.
**Acceptance:** отдельный
research artifact, не functional PR.

На Windows воспроизводятся одинаковые transcript prefixes разного byte/entry
состава: крупные tool results, subagent streams и compacted history. Для одного
и нескольких открытых views фиксируются CEF process memory, retained counters,
load/switch latency и факт crash/recovery. Методика должна быть повторяемой;
результат обязан отдельно назвать supported workstation profile и запас, по
которому выбран operational limit.

Deliverable: доказанный рабочий диапазон либо вывод, что file size не годится
как predictor и нужен другой observable metric.

**INC-0083 reconciliation — 2026-10-31:** #536 already implements bounded
current-history loading, cursors and lazy child readers. Do not reimplement it or
request another owner hang before research. BR-02 retains the unperformed native
memory/response envelope; server protocol success does not pass it. Use the
portable new-directory synthetic generator and exact large-view + small-control-
tab scenario in [INC-0083](runtime-issues/INC-2026-0083.md#exact-remaining-artifact-not-another-field-log-request).
Maintainer with a Windows lab records candidate/versions, workstation profile,
compacted prefixes and 1/50/150/300 child sets, native/CEF/host memory, delivery
queue bytes/age and input/switch/scroll/reconnect latency with pointer idle and
Console hidden/visible. Define the method/thresholds before measuring; publish an
operating envelope or a better predictor, not an assumed file-size cap. Synthetic
fixture scripts and server results exist; no private field session is required.
No Windows run is claimed here. BR-03 remains dependent on this result.

### BR-03 — Long-session mitigation

**Close-out audit 2026-09-06:** Mitigation не реализована и не выбрана; до измерений BR-02
нельзя подменять её предположительным лимитом session size. Остаётся deferred.

**Status:** deferred. **Dependency:** BR-02.

До измерения не выбираются sharding, новый renderer или произвольный size cap.
После BR-02 оформляется отдельный change PR с минимальным достаточным решением.

### BR-04 — Recover webviews after extension-host respawn

**Close-out audit 2026-09-06:** В `src/kamin-host/exthost-bridge/parent.ts` событие
respawn уже отправляется; полноценного shell recovery handler с reseed всех перечисленных
providers/state нет. BR-05 connection recovery не закрывает этот более широкий контракт.
Нужен отдельный implementation PR и Windows gate; в этой ревизии код не дописывается.

**Verification 2026-11-13 (batch `RC-2026-11-13-KAMIN-BRIDGE`): failed.**

Setup:
- Candidate: installed KaminIDE 1.0.94 (contains #148 and #152).
- A copy of a working profile, server container from `main` `584b5616`.
- The extension-host child was killed by PID twice; the views were read only through kamin-probe.

Results:
- The child respawned in 0.83–0.88 s. Chat, Console, Agents and Customize stayed live, and their pages were not reloaded.
- The new child reported the same five tabs under new tab ids, and none of them was active.
- Chat stayed bound to the old tab id, and its composer did not become ready.
- A manual tab switch to the new id restored the composer, but the switch call took more than 10 s to reply.
- The Agents panel lost the finished team rows (`Completed 2` → empty placeholder) and did not get them back, even after the manual switch.

Not checked: documents, the active editor and LSP reseeding.

Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/a1401f427d98227c5a1a787cb5a7f617326eddd8/incidents/BR-04/evidence/2026-11-13-br04-1.0.94).

The acceptance requirement "Chat, Console and the neighbouring view return and show the selected session" is not met. Next artifact: change.
- After a respawn the client keeps the selected tab bound across the new tab ids.
- The Agents state of the bound tab is replayed.
- Then the same live gate is repeated.

**Verification 2026-11-13, fix #832 (merged as `f39bc7a7`): passed for Chat and Agents.**

The candidate was the release build of the #832 head on a profile copy with isolated `LOCALAPPDATA`/`USERPROFILE`/`HOME` and its own Bridge token. The extension-host child was killed by PID.

| Case | Respawn | Result |
| --- | --- | --- |
| Idle, three runs | 0.99 / 1.44 / 1.09 s | Chat stayed on the same tab and ready |
| After a finished two-teammate team | — | Agents kept `Completed 2` |
| While two teammates were `RUNNING` | 0.7 s | After 0.32 s Chat was on the same tab and ready and both rows were still `RUNNING`; the team then completed |

Sidebar session switches after a respawn rebound Chat in 0.12–0.16 s; on 1.0.94 they took more than 10 s.

Not checked: documents, the active editor and LSP reseeding.

Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/944b342faf031ca2c4a787b165e33595080752af/incidents/BR-04/evidence/2026-11-13-gate-832).

Next step: verify again on the installed 1.0.95.

Owner: the executor the maintainer assigns. The status stays `verify` until that gate passes.

**Status:** implementation PR #148 и дополнительный PR #152 merged;
Windows runtime acceptance ещё не подтверждена. CI job на Windows не запускает
живой интерфейс. **Dependency:** none.
**Acceptance:** automated + Windows runtime merge gate.
**Windows runtime merge gate:** required.

**Implementation branch:** `dykamino-coder/gpui-kamin-ide:codex/fix-br04-respawn-state`.
Продолжение восстановления Bridge: сохранить идентичность и выбранную вкладку
между поколениями child, заново опубликовать вкладки и replay Agents после
подключения панелей. Автотесты покрывают повторный respawn и completed team rows;
Windows gate для кандидата выполняет kmaint. До его evidence статус BR-04
не меняется; документы, editor и LSP остаются частью общего runtime-сценария.

**Реализовано:** оболочка обрабатывает `kamin:exthost:respawned` в
`ws_events/views.rs`: снимает отметки `resolved_views()` и сразу
перерезолвливает встроенные и динамические вью, не дожидаясь
`kamin:registry:update` (тот приходит от активации расширений, а вернуться
вью обязаны и без неё). Заодно перезапрашивается статус со списком
расширений. Своих слушателей обработчик не заводит, поэтому повторный
respawn дубликатов не создаёт.

**Часть остатка закрыта PR #152:** событие перезапуска пробрасывается и в
модель (`ShellEvent::HostEvent`), а она заново открывает в хосте документы
всех открытых табов — текстом ИЗ БУФЕРА, а не с диска, чтобы расширения
видели несохранённые правки. Без этого зеркало документов у нового ребёнка
оставалось пустым и языковые провайдеры молчали до переоткрытия таба
вручную.

Shell должен обработать `kamin:exthost:respawned`, заново получить contributions
и восстановить view providers/state без полного restart приложения. Нужны tests
event routing и Windows-сценарий: принудительный child respawn, затем Chat,
Console и соседняя contributed view возвращаются и показывают выбранную session.
Повторный respawn не создаёт duplicate listeners/status items, stale events
предыдущего child generation игнорируются, а open documents, active editor,
selections и LSP state повторно seed-ятся в новый child.

### BR-05 — Rehydrate authoritative connection state

**Close-out audit 2026-09-06:** В [acceptance PR
#14](https://github.com/dykamino-coder/gpui-kamin-ide/pull/14#issuecomment-5494274741)
явно не выполнены отправка сообщения после recovery, закрытие tab внутри reconnect window,
max-sessions и session-not-found; server был из другого build. Код authoritative state уже
есть, но задача возвращена в `verify`. Maintainer с Windows и isolated authenticated Linux
server из проверяемого `main` должен выполнить эти сценарии и сохранить versions/SHA,
outcomes и sanitized evidence. При stall сверить BR-31; нового fix без воспроизведения не
делать.

**Verification 2026-11-13 on the installed 1.0.96 (kmaint2): send after recovery passed;
closing a tab inside the reconnect window fails.**
- Setup: installed KaminIDE 1.0.96 on a copy of a working profile; isolated authenticated server
  from the official image `open-claude-bridge:6.3.173`. Driven only through kamin-probe.
  The reconnect window was made by killing the extension-host child process (`--role=exthost`);
  the parent respawned it in about 1 s.
- Send after recovery: passed. Three sends right after the respawn each reached the session once;
  the composer was ready afterwards.
- Close tab inside the reconnect window: **fails, 2 of 2**. `closeTab` sent 0.3 s after the kill
  returned without error, but the tab was still listed 10 s and 15 s later. The same call with no
  kill removed the tab at once and it stayed removed.
- Likely mechanism (from source, not yet proven live): the parent forwards
  `kamin:webview:inbound` to the new child as soon as the child is ready, but the child's
  `Webviews.deliverMessage` drops messages for a view that is not resolved again yet.
- Also seen, contract not settled: every extension-host respawn added 4 more tabs from the
  open sessions (9 → 13 → 17 → 20).
- Not run yet: max-sessions and session-not-found.
- Evidence: [private PR #177](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/177),
  `incidents/BR-05/evidence/2026-11-13-installed-1.0.96`.
- **Next step:** kmaint2: a Fix PR that keeps webview messages that arrive before the view is
  resolved again and hands them over after resolve, with a test that fails on the old code and
  this close-tab scenario as the Windows gate. Then run max-sessions and session-not-found.
- **2026-11-14:** the close-tab fix merged as #879 (Windows gate passed on its head: the
  closed tab id was gone by 1 s in 2 of 2 runs). The tab growth is registered as BR-05A.
  **Next step:** kmaint2: max-sessions and session-not-found.

**Verification 2026-11-14 on the published 1.0.97 (kmaint2): max-sessions and session-not-found
passed.** Official `open-claude-bridge:6.3.174` image (10 sessions per token), profile copy,
kamin-probe only.
- Max sessions: the 11th tab stayed `connecting` with `promptReady=false` and retried with backoff
  for 20 s. It was not false-green, and the server stayed at 10 sessions. After one tab was
  closed, it connected on its next retry by 20 s.
- Session not found: resuming an unknown conversation id gave status `error`, the not-found text,
  Retry and Start new conversation, with `promptReady=false`. No server session was started.
  Start new connected by 2 s.
- Not part of the contract: the refused tab never says why. The 4002 reason is dropped and the
  retries go on silently. Registered as BR-05B.
- Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/42458e6ca088e9b0a7f5718c16feb901805020cd/incidents/BR-05/evidence/2026-11-14-max-sessions-not-found-1.0.97).

**Status:** done — all four scenarios from the #14 audit passed (send after recovery and close tab
on 1.0.96/1.0.97, max-sessions and session-not-found on 1.0.97). **Next step:** none; the refusal
reason is BR-05B.
**Dependency:** none. **Acceptance:** automated + Windows runtime merge gate;
непроверенная часть перечислена в audit выше.

Реализованный в PR #14 контракт согласует host/session state и Chat tab state:

- не терять connection event, пришедший до tab snapshot;
- не затирать более новое состояние поздним `listTabs`/`tab:list-changed`;
- трактовать существующий `session:error` как terminal lifecycle/protocol
  failure: server отправляет причину, закрывает WS, а client проходит штатный
  reconnect/re-auth без ложного `connected` timer. Будущий non-fatal сигнал
  должен иметь отдельный message type, например `session:notice`;
- при webview mount/reload выдавать один versioned authoritative snapshot.

Tests: event-before-tab, stale snapshot, terminal error + reconnect, cold app
restart при живой server session и несколько tabs. Старый пятисекундный error
timer отсутствует; stale manager generation и `listTabs` не откатывают более
новую authority/revision, а fatal error не оставляет false-green composer.

### BR-05A — Do not grow the warm pool on an extension-host respawn

**Registered 2026-11-14 (kmaint2) from the BR-05 gate.**
- Symptom: every extension-host respawn adds up to 4 more chat tabs, about 8 s after the
  respawn. On the installed 1.0.96 the count went 9 → 13 → 17 → 20 over three respawns. A tab
  the user closed just before the respawn can come back with a new tab id.
- Cause (source): after a respawn `NativeRespawnState.restore` brings back the exact previous
  tab set, including the warm tabs. `SessionsBridge.install` then still schedules the cold-boot
  warm pool (`warmRestore`, up to `WARM_POOL_MAX` = 4), which opens tabs for open native
  sessions that have no live tab. Closing a Bridge tab does not close its native session, so the
  closed session is such a candidate.
- Contract: a respawn restores the tab set the user had; the warm pool belongs to a cold start.
- Evidence: [private PR #178](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/178),
  `incidents/BR-05/evidence/2026-11-14-fix-candidate-03e6513a`.

**Status:** done — Fix PR #885 merged 2026-11-14; its respawn test fails on the old code and
passes on `main`. **Dependency:** none. **Acceptance:** automated: a respawn test in
`sessions-bridge-respawn.test.ts` that fails on the old code (tab count and the closed session).
**Windows runtime merge gate:** not required.
**Next step:** none; shipped with the next release.

### BR-06 — Webview update stalls until pointer activity

**Close-out audit 2026-09-06:** BR-31 / INC-2026-0002 подтвердили один no-pointer
starvation path. После его merge повторить оба исходных Chat сценария и добавленный
ниже сценарий Plugins, сопоставив outbox/pump/replay trace; Agents R6 сам по себе их не покрывает.
При исчезновении всех проверяемых симптомов закрыть verification с evidence, при
остатке завести bounded child. Отдельный speculative repaint fix не нужен.

**Verification 2026-11-13 (batch `RC-2026-11-13-KAMIN-BRIDGE`): both Chat cases passed,
Plugins failure/no-change path passed.**
- Candidate: installed KaminIDE 1.0.94 (contains #147).
- Setup: a copy of a working profile and the server container from `main` `584b5616`, driven only through kamin-probe. There was no pointer, focus change or resize.
- Session switch, 4 runs: tab #1 ran a 45 s Bash turn, then the chat switched to tab #2. That tab showed its history within 0.01–0.06 s. After switching back, tab #1 showed its entries and `working` at once and became ready when the turn ended.
- Disconnect → reconnect, 4 runs: ready within 0.52–0.58 s. No sample showed `Loading conversations`.
- Plugins → Update, 3 runs: the card was from a marketplace whose refresh fails in this profile. It stayed busy for 2.6–3.2 s, then the card and the button settled by themselves with the version unchanged.
- Not run:
  - a successful Update to a newer version: it would change the real plugin cache of the test machine;
  - MCP Test/connect;
  - rapid repeated operations.

Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/b88f88c65bd6f770b84103a488411e7807da2376/incidents/INC-2026-0044/evidence/2026-11-13-br06-1.0.94).
Outcome: the two original Chat symptoms do not reproduce on 1.0.94. Remaining gate:
a successful plugin Update with a disposable local marketplace plugin whose version
is bumped. Owner: maintainer. No new fix is proposed.

**Verification 2026-11-14 (kmaint2): the remaining gate passed; no symptom remains.** No pointer,
focus change or resize; driven only through kamin-probe.
- Published 1.0.98 with server 6.3.175, Customize ([evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/ebe43951f0807e9862360691ee66f0c9ff255e24/incidents/INC-2026-0044/evidence/2026-11-14-br06-published-1.0.98)). A `MutationObserver` in the
  page stamped the changes, and the script made no probe call between the action and the read 8 s
  later, so a poll could not have woken the page.
  - Plugins → Update to a newer version of a disposable local-marketplace plugin, 5 runs: the new
    version was on the card within 90–142 ms (0.29 s in the polled run).
  - Rapid repeated Update clicks on two cards: every click settled; the final state was idle.
  - MCP: a connector added through IPC appeared at 24 ms; Test, 3 runs: `connected — 1 tools` at
    143–153 ms; rapid Test clicks all ended connected; the removed connector was gone at 37 ms.
- 1.0.99 release candidate, the two Chat cases, 3 runs ([evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/4a6f7c255305d9665b095109714e298865d8c806/incidents/INC-2026-0044/evidence/2026-11-14-br06-chat-1.0.99)): after a switch away
  from a working session the other tab showed its history in the first sample, and the working tab
  showed its entries at once on return; disconnect → reconnect was ready within 0.52–0.54 s. No
  sample showed a loading text.

**Status:** done — verification closed with evidence; no fix was needed beyond BR-31 (#147, #886)
and BR-31A (#892).
**Dependency:** BR-31 реализован и влит ([#147](https://github.com/dykamino-coder/gpui-kamin-ide/pull/147)),
BR-01 влит ранее — блокирующих зависимостей не осталось. **Acceptance будущего
fix:** automated + Windows runtime merge gate.
**Windows runtime merge gate:** required for a later functional fix; current verification has its own evidence.

**Обновление 2026-09-29:** условие «после merge BR-31 повторить оба исходных
сценария Chat и сценарий Plugins» стало выполнимым: `web::deliver()` зовёт
`mark_pull_pending()`, которая будит насос без заказа перерисовки. Повтор
сценариев БЕЗ движения мыши, смены фокуса и ручного ресайза этой правкой не
выполнялся и остаётся всей оставшейся работой карточки.

Подтверждены два проявления одного класса, но общая причина пока не доказана:

1. switch из session с активной работой в другую session;
2. disconnect → reconnect текущей session.

В обоих случаях Chat может остаться в loading, пока Console уже обновляется;
движение курсора либо поздний event запускает видимый update. Это одна задача,
а не две root-cause гипотезы.

До правки нужно записать sequence tab/replay/connection events и CEF paint/frame
invalidation. Windows acceptance выполняет оба Chat сценария и сценарий Plugins ниже
без движения мыши, смены focus и ручного resize; loading обязан завершиться сам.

**Owner follow-up (2026-09-11): manual plugin Update waits for pointer activity.**
In Claude Bridge settings → Plugins → Active, the owner reports clicking a
plugin's Update button, observing a persistent loading indicator and the old
version, then seeing completion/the next version only after moving the pointer
around the card or settings area. The screenshot shows the recovered state on
app 1.0.55, not the stalled interval. Backend completion time and the exact
rendered loader were not captured. Registration author: @dvpetrochenko.
Supplement PR: [#102](https://github.com/dykamino-coder/gpui-kamin-ide/pull/102). Private screenshot and report: [INC-2026-0044](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/5006bf2684eb3e6ec9cf86a900442ebef5fb7b33/incidents/INC-2026-0044).

Add this concrete settings scenario to BR-06's verification under its existing
BR-31 dependency. Do not assume the old Chat/Agents wake defect explains it:
the owner reports that the spinner was animating while the result stayed stale.
The code already clears the button's disabled state in `finally`; absence of a
reset is not an established cause. In the inspected `PluginCardActions.tsx`,
`cacheLabel` is assigned but not rendered by the Update button. Match the exact
shipped webview/element before deriving a spinner explanation from source.

Bounded source entry points at `158a28aa152c7be1ab1ec82cde06d59d42d03a5c`:
`webview/src/components/customize/plugins/PluginCardActions.tsx:42` awaits
`refreshPluginSource` or `syncPluginCache`, then calls `onRefresh`;
`PluginsPanel.tsx:78` separately fetches/revalidates installed versions.
`extension/src/main/ipc/plugins/handlers-source.ts:153` returns after the remote
pull/cache and relevant runtime/dependency work. These paths are relative to
`extensions/claude-bridge/`. Native `crates/shell/src/web/mod.rs::deliver` and
`web/pump.rs::install` remain the existing delivery/wake entry points. Distinguish
an actual unfinished backend operation from a held invoke reply, a later listing
request, state/DOM changes and CEF/native presentation. A pointer-correlated
update alone does not identify which boundary was blocked.

The maintainer should use synthetic delayed success/failure operations, record
backend completion → reply delivery → listing completion → state/DOM → paint,
and keep the pointer, focus and window size unchanged through completion.
Cover both Update paths, success/no-change/failure, an already-open settings
panel, reopen/recreation and rapid repeated operations. The result and controls
must settle without input assistance; preserve bounded resource use and ensure
that real slow/failing operations are not reported as completed. Reuse BR-31's
wake implementation if the trace identifies that defect; otherwise register a
bounded child after classifying the residual. Existing automated and Windows
acceptance gates and this task's waiting status remain unchanged.

Also inspect analogous **MCP Servers Test/connect/status** handlers and their
shared invoke/event delivery as coverage, not a confirmed second incident. The
owner suggested this possibility without a concrete reproduction. Skills was
withdrawn as an update example and is not an alleged failing Update action.
Startup update eligibility/source/cache/list convergence is tracked separately
in INC-2026-0044; existing INC-2026-0041/0042 retain their failure-reporting and
runtime-catalog scopes. This supplement performs no fix or deep investigation
and does not modify the execution batch.

### BR-07 — Surface native Claude attention in Chat

**Owner-directed test handoff — 2026-10-23:** Use the shared
[hook/permission matrix](../../docs/HOOK_PERMISSION_ACCEPTANCE.md) after BR-11's
protocol decision. It specifies deny versus ask, Console-hidden visibility,
single-response ownership, no-input cancellation and native keyboard cases.
An intentional policy deny is not a missed approval dialog. The independent
[INC-0077](runtime-issues/INC-2026-0077.md) reason defect does not implement this
Chat interaction or waive the existing Windows gate.

**Close-out audit 2026-09-06:** Нейтральный Console banner ещё не реализован; наличие hook
notifications не доказывает blocking attention state. Сначала BR-11 classification, затем
отдельный UI PR и Windows gate.

**Status:** waiting для минимального safe UX; structured approval требует spike.
**Dependency:** classification BR-11. **Acceptance:** automated + Windows runtime merge gate.

Hook relay корректно возвращает `permissionDecision: "ask"`, после чего Claude
Code показывает native TUI только в Console. Но `Notification` также включает
неблокирующие idle nudges и questions: одного факта notification недостаточно,
чтобы объявить permission prompt. Chat не имеет protocol request id,
question/options и не может безопасно ответить обычным composer.

Первый независимый PR:

- не теряет `notificationType`/`notificationMessage`;
- после узкой classification из BR-11 показывает tab-scoped нейтральный banner
  «Claude ожидает действия в Console» только для blocking state;
- открывает/focus Console по кнопке;
- не позволяет composer случайно стать raw TUI answer;
- переживает tab switch и reconnect.

Structured allow/deny widget делается отдельно только после e2e spike с
закреплённой Claude Code version и `PermissionRequest` hook. ANSI/TUI parsing не
используется как protocol.

### BR-08 — Explain unexpected automatic `/reload-skills`

**Close-out audit 2026-09-06:** Maintenance revision/coalescing уже есть в input
coordinator, но это не revision/reason telemetry, связывающая конкретный sync с
наблюдавшимся `/reload-skills`. Diagnostic telemetry PR ещё нужен; поведение reload до
evidence не менять. Production observation — владелец deployment.

**Close-out 2026-10-11:** diagnostic telemetry merged in [#200](https://github.com/dykamino-coder/gpui-kamin-ide/pull/200)
(`bca61f0`, not yet in a published release) with its automated route/coordinator
tests (`core/sync/skills-reload-telemetry.test.ts`). The card's acceptance also
requires the post-merge production observation, which has not happened, so the
task stays open as `waiting`/observation; no reload defect is claimed fixed.

**Status:** investigation (telemetry merged; production observation pending). **Dependency:** диагностические поля из BR-01 можно
реализовать узко в этом PR. **Acceptance:** automated + post-merge production
observation. Windows runtime merge gate потребуется отдельному behavioral fix,
если telemetry подтвердит дефект.

Текущий source contract описан в `SKILLS_SYNC.md`: tab switch не планирует
reload, changed skills sync планирует, а pending maintenance может выполниться
после reattach. Нужно добавить revision/reason telemetry и сопоставить её с
полевым transcript. До этого автоматический reload не удаляется.

**Prepared implementation 2026-10-09:** owner-scoped, no-store diagnostic GET
retains a process-local window of 256 fixed metadata records. Boot-local HMAC
pseudonyms correlate changed/no-op user/project snapshots with queue revision,
coalescing, blocker, overlay refresh and actual PTY Enter scheduling reason.
No skill content, paths, raw IDs, bearer or error text is emitted. Six initial
actual route/coordinator regressions failed before implementation; eight final
new cases and all 186 server tests passed. See `SKILLS_SYNC.md` for retrieval,
eviction and interpretation. Fix PR [#200](https://github.com/dykamino-coder/gpui-kamin-ide/pull/200). Status remains investigation;
post-merge production observation belongs to deployment owner. PTY write is
not a CLI acknowledgement, and no behavioral reload defect is claimed fixed.

### BR-09 — Make Agent Teams report delivery explicit

**Close-out audit 2026-09-06:** В [PR
#15](https://github.com/dykamino-coder/gpui-kamin-ide/pull/15#issuecomment-5494415820)
live gate прямо отмечен NOT executed before merge. Prompt contract и tests в
`server/src/core/pty/bridge-default-claude-md*` уже есть; их наличие не доказывает
доставку reports. Maintainer с Windows и isolated authenticated Linux server из
проверяемого `main` должен подтвердить 3/3 reports без recovery при tab switch/reconnect и
отдельный intentionally missing report с ровно одним recovery без нового teammate.
Зафиксировать CLI version и фактический `SendMessage` contract; BR-25/26/27 panel runs не
заменяют эти два случая.

**Verification 2026-11-13 (Windows client, authenticated stand `kamin-acc-302`, CLI 2.1.322): both cases pass.**

The stand image is `main-584b5616`. The prompt contract file is unchanged on `main` `29238be7`. Clients: installed 1.0.94, and a `main` build with the probe `hostDisconnect`.

The CLI `SendMessage` contract: a teammate calls `SendMessage` to `team-lead`. The lead receives each report as a `<teammate-message>` user turn, and idle notices arrive as `idle_notification` in the same channel.

1. **No lost report.** Two runs with three teammates and unique markers, one per client build. During the runs there was a tab switch, and in the second run also two shell disconnects. 3/3 reports arrived on the first attempt; the lead sent no recovery request and spawned no extra teammate. One late report was confirmed from the teammate's transcript, not by a new request.
2. **Intentionally missing report.** One teammate went idle without a report. The lead sent exactly one `SendMessage` recovery request, received the marker and finished. No additional teammate was spawned, and a later second idle notice did not trigger another request.

Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/55f0fd5793ff62beba8dd192e1012c3d347816a2/incidents/BR-09/evidence/2026-11-13-reports).

Not covered: a server built from current `main`.

**Closed 2026-11-13 (lead decision):** done. The server prompt contract has not changed since `584b5616`, and the client side was checked on a `main` build, so no separate gate on a server from `main` is needed.

**Status:** done (implementation PR #15, verification 2026-11-13).
Automatic selection остаётся отдельным BR-15. **Dependency:** none.
**Acceptance:** automated + authenticated Windows runtime merge gate; live
gate не выполнен.

Agent Teams остаются включёнными по умолчанию. Bridge system prompt должен
зафиксировать общий контракт делегирования:

- lead ставит bounded task и ожидаемый deliverable каждому teammate;
- teammate до перехода в idle отправляет bounded self-contained report и ссылки
  на созданные artifacts через
  `SendMessage` получателю `team-lead`;
- lead не считает `finished`/`idle` отчётом;
- при idle без report lead делает один recovery request, а не запускает нового
  teammate и не ждёт бесконечно.

Unit test проверяет наличие и порядок инструкции относительно user-provided
instructions. Windows live gate создаёт три teammates с уникальными markers и
отдельно подтверждает: (1) 3/3 reports пришли с первой попытки без recovery при
tab switch/reconnect, (2) искусственно потерянный report вызывает ровно один
recovery request без duplicate teammate и бесконечного ожидания. Автоматический
выбор team вынесен в BR-15. Блокирующий `TeammateIdle` hook и чтение mailbox не
входят в первый PR.

### BR-10 — Show the effective hook in approval UI

**Scope clarification — 2026-10-23:** This modal approves a plugin hook's
declaration/hash, not each later tool invocation. The latter belongs to BR-11
and BR-07; use [their matrix](../../docs/HOOK_PERMISSION_ACCEPTANCE.md). Existing
focus/keyboard verification below stays open and is not replaced by relay tests.

**Close-out audit 2026-09-06:** В [PR
#13](https://github.com/dykamino-coder/gpui-kamin-ide/pull/13#issuecomment-5493712704)
focus/keyboard containment помечен NOT DRIVEN. Maintainer с настоящим Windows UI должен
проверить initial focus, Tab/Shift+Tab containment, keyboard activation approve/reject и
восстановление focus, включая соседний composer и второй plugin в queue. Существующие
display/redaction tests и synthetic click evidence сохраняются; они не закрывают этот
остаток. Общий lost invoke reply остаётся BR-24/BR-31.

**Status:** implementation merged в PR #13; reopened for verification.
**Dependency:** none. **Acceptance:** automated + Windows UI runtime merge
gate; focus/keyboard часть не выполнена.

Approval hash и повторный review после изменения hook сохраняются. Modal должна
без исполнения показать canonical pre-rewrite declaration (`command` + `args`
или другой handler shape), анализировать
опасные tokens во всех его частях, redacted отображать secrets/env/authorization
и читабельно отображать matcher. Новый неизвестный hook не должен быть заранее
выбран только потому, что эвристика не нашла dangerous token. Нужны bounded
wrapping/overflow, copy или equivalent full-text access, а также
hover/click/focus/keyboard checks.

Tests покрывают `command`, `prompt`, `agent`, `http`, `mcp_tool`, `node` с script
path в `args`, shell metacharacters, опасный argument, redaction и очень длинный
matcher. Relay URL/token после proxy rewrite не отображаются. Windows gate:
plugin update меняет hook hash, modal показывает полную declaration и matcher,
approve/reject сохраняются.

**Verification 2026-11-13 (KaminIDE 1.0.94, profile copy): partial pass, three defects.**

Setup:
- Two disposable plugins from a local marketplace; every hook only echoes text.
- Keys are sent through CEF DevTools `Input.dispatchKeyEvent` to the Chat page, without screen takeover.

Passed:
- Initial focus goes to the dialog when the modal opens from a live event.
- Tab and Shift+Tab stay in the dialog and wrap around; a disabled Approve button is skipped.
- Space toggles a hook, and Enter on Approve or Reject all saves the choice.
- After a single modal closes, focus returns to the composer.
- A plugin update re-prompts with the new declaration and matcher, and the changed hook starts unselected.
- A queued second plugin takes focus when its modal opens.
- The dangerous-pattern mark is shown, and a long matcher wraps without horizontal overflow.
- Approvals and rejections are persisted.

Failed:
1. Later approval requests do not reach Chat. `requestHookApproval` sends `plugin-hooks:awaiting-approval` to one registered webview sink. The event arrived only in the Customize Plugins page that started the install. Chat, which hosts the modal, showed the request only after a reload.
2. A modal opened from the mount-time pending list (after a Chat reload) leaves focus in the composer. Tab then reaches chat controls behind the `aria-modal` overlay.
3. After a queue of two modals closes, focus lands on `BODY` instead of the composer.

Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/57f3d9cc7076686e22c1bd8df007a19f4cb4045c/incidents/BR-10/evidence/2026-11-13-keyboard-1.0.94).

Next artifact: change. The fix should:
- deliver the request to every live Bridge view (or to Chat explicitly);
- move focus into the dialog whenever the modal shows, including from the pending list;
- restore focus to the element that had it before the first queued modal.

Then repeat this gate.

**Fix and repeated gate (2026-11-13, kmaint2):** Fix PR
[#842](https://github.com/dykamino-coder/gpui-kamin-ide/pull/842) merged as
`84f9f198`. Windows gate on the exact candidate `0d2863d6` passed all three
previous failures: with Customize registered before Chat, live requests reach
Chat without a reload; a mount-time modal takes focus and Tab stays inside it;
a keyboard-driven queue of two returns focus to the composer. Copy declaration
was focused but not activated (it writes the desktop clipboard). Evidence:
[private](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/fa17a44b19bff3451cd68831ebac6a5b695d4d09/incidents/BR-10/evidence/2026-11-13-pr842-0d2863d6).
Next step: verify on the installed release that contains `84f9f198`, then close.

### BR-11 — Inventory native CLI-only blocking states

**Owner-directed test handoff — 2026-10-23:** The
[hook/permission acceptance plan](../../docs/HOOK_PERMISSION_ACCEPTANCE.md)
defines a disposable PreToolUse allow/ask/deny fixture, blocking-exit control,
actual CLI request/response classification, Console-hidden Chat behavior and
tab/reconnect/late-response cases. Start from current source and existing private
INC-0035 evidence; the owner's original hook and production access are not
prerequisites for this research. Record the current CLI pin and permission mode.
Do not substitute Settings Test, a declaration approval or the MCP widget for
the native CLI-to-Chat round trip. No gate is claimed passed by this supplement.

An independent source counterexample now belongs to
[INC-0077](runtime-issues/INC-2026-0077.md): policy deny and teardown cancellation
can be labeled `User denied permission` without a click. Its synthetic evidence
does not prove the owner's native hook took that path. Repairing MCP provenance
can proceed independently and does not close this protocol investigation.

**Owner evidence intake (2026-09-08, TASK-008):** A September 2 screenshot labeled 1.0.53 shows a native CLI `PreToolUse` confirmation with Yes/No in Console while central Chat contains ordinary conversation and no matching interaction. Add this concrete case to the versioned CLI-only blocker inventory; no duplicate incident task is created.

Do not conflate this per-invocation CLI prompt with BR-10's review of a plugin hook declaration. Determine whether the pinned CLI exposes a structured event/response channel and whether Bridge receives it. Classify blocking state, prompt ownership and lifecycle before proposing a supported Chat interaction. ANSI/TUI text scraping and bypassing the approval are not substitutes for the protocol decision.

After classification, a bounded child may cover same-session single response, pending/answered/cancelled/disconnected states, replay/reconnect and background-tab routing. If only a Console handoff is supportable, document that limitation and route visibility through BR-07. Preserve BR-11 investigation, BR-07 prerequisite and BR-10 verification; this observation does not claim either acceptance passed.

Private evidence: [INC-2026-0035](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/49d1bf90dc038a3eedc7f1b26012c49b44b85643/incidents/INC-2026-0035) (storage ID for this existing BR; not a second task). Registration author: @dvpetrochenko. Evidence supplement PR: [#83](https://github.com/dykamino-coder/gpui-kamin-ide/pull/83). Next step: research under BR-11 — Classify the supplied native hook confirmation and its supported response protocol before designing a widget.


**Close-out audit 2026-09-06:** Versioned blocker inventory ещё отсутствует. Нужен
Diagnostic/decision PR по фактическому поведению закреплённого CLI, с разделением
blocking/nonblocking и доступного protocol; существующие AskUserQuestion/plan widgets не
заменяют inventory.

**Status:** investigation. **Dependency:** none; classification precedes BR-07.
**Acceptance:** research artifact, затем отдельные PR по подтверждённым protocol
gaps.

MCP permission, `AskUserQuestion` и plan уже имеют structured widgets. Нужно
проверить остальные native Claude CLI states: permission/auth/trust/plugin/team
prompts и определить, где достаточно общего tab-scoped blocking state, а где
нужен отдельный protocol/widget. ANSI/TUI parsing не считается допустимым
универсальным transport.

### BR-12 — Establish the server and builtin skills baseline

**Close-out audit 2026-09-06:** История репозитория не содержит deployment-owned assets,
поэтому закрыть задачу по source нельзя. Владелец deployment предоставляет sanitized
new-session inventory, exact CLI/image version, roots и mounts/ownership без содержимого.
После этого maintainer классифицирует missing assets или root/snapshot conflict;
вымышленные builtin skills не добавляются.

**Status:** blocked / needs deployment evidence. **Dependency:** inventory
действующего deployment от его владельца. **Acceptance:**
versioned inventory с источником каждого skill (deployment/CLI builtin/user/
project/plugin), exact roots и mounts, без содержимого, tokens и secrets.

Ранее agent report сообщил об отсутствии deployment-owned
`bridge-activity-report`, `my-activity`, `analyze-token` и части Anthropic
builtins, одновременно подтвердив plugin skills. Эти server skills отсутствуют
в repository history, поэтому source of truth и причина исчезновения кодом не
доказаны.

На актуальном release нужен raw new-session inventory и аудит container/global
`~/.claude`, CLI builtin sources и deployment volumes. Если server-managed
skills лежали внутри client-owned exact snapshot, их нужно вынести в отдельный
read-only overlay/root и восстановить из deployment backup. До инвентаря нельзя
объявлять проблему закрытой plugin sync PR или создавать вымышленные assets.

### BR-13 — Retire the legacy bridge-sync mount safely

**Close-out audit 2026-09-06:** Code path новой sync root уже существует; это не proof
миграции всех deployments. Владелец каждого deployment должен подтвердить
backup/marker/count/hash, два restart и rollback. До этого mount/volume cleanup остаётся
blocked.

**Status:** deferred operational migration. **Dependency:** подтверждение
миграции всех deployments. **Acceptance:** backup, migration marker/count/hash,
два успешных restart, rollback probe и доказательство отсутствия чтения legacy
volume.

Новые snapshots используют `/app/data/bridge-sync`, но compose пока монтирует
legacy `/home/bridge/bridge-sync` для one-time migration. Volume и mount нельзя
удалять вручную, пока каждый deployment не подтвердил перенос и не определена
backup/rollback policy. После этого cleanup оформляется отдельным PR и runbook;
он не совмещается с runtime fixes.

### BR-14 — Make release artifact provenance verifiable

**Close-out audit 2026-09-06:** PR #43–#44 реализуют provenance и fail-closed flow.
Повторные release unit tests прошли; первый настоящий automatic production release
остаётся наблюдением release maintainer после настройки secrets и отдельного Release PR.
Значения secrets не нужны для этой ревизии; release не запускался.

**Status:** implemented in PR #43–#44 and present in `main`; first automatic
production release remains an observation after repository secrets are added.
**Dependency:** none. **Acceptance:** automated merge gate + реальный Windows
candidate build без secrets + production no-op на non-release main commit.

Release pipeline должен fail closed, если version tag уже существует, но его
source revision нельзя связать с одобренным release commit. Manual image upload
не заменяет pipeline; image получает revision/source labels и attestations, а
workflow проверяет digest/labels после publication. PR candidate создаётся до
merge только для ручной приёмки. Production installer заново собирается из
точного проверенного release commit в `main`; workflow потребляет artifact
только связанного main run, публикует immutable GitHub Release и versioned
image, а aliases продвигает после smoke test. Отсутствие artifact/Release не
маскируется зелёным skip. Actions pin-ятся на полные commit SHA; installer
version, tree и digest проверяются перед build.

### BR-15 — Evaluate automatic Agent Teams selection

**Close-out audit 2026-09-06:** BR-09 reporting prompt не реализует automatic selection
policy. Отдельный versioned eval ещё нужен после live acceptance BR-09 и стабильного BR-25
completion; PR #34/#36 уже закрыли свои partition/replay deliverables.

**Status:** waiting для eval. **Dependency:** BR-09 live acceptance и
BR-25 completion; BR-27 и BR-26 уже merged.

Нужен versioned набор small, parallelizable и strictly sequential prompts,
лимиты teammate count/token cost и критерии: parallel tasks используют bounded
team, small/sequential задачи не создают лишних teammates, итог содержит все
reports без дублей. Только после стабильного eval выбирается дополнительная
system instruction или orchestration layer; недетерминированное обещание «всегда
правильно оценить объём» не входит в BR-09.

### BR-16 — Stabilize upward history scroll anchoring

**Status:** done (2026-12-25), published in [KaminIDE 1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1). The live Windows CEF gate passed:
150 wheel steps up with 227 arrivals of older records, 90 steps inside one long answer and
120 steps while an answer was written; none was off by more than 2 px, the worst by 1.1 px.
A wheel turned fast (60 steps at 100 ms) moved the text back by 5 to 14 px in single frames,
three times, on the server build before the release. The notes below are history.

**Close-out audit 2026-09-06:** Scroll-up anchoring не считается исправленным наличием
retention/window code. Сначала paired classification BR-22, затем bounded implementation и
измеренный Windows CEF displacement; произвольный anchor fix в этой ревизии запрещён.

**Former status:** waiting/ready after classification. **Dependency:** BR-22 должен
сначала классифицировать пустое render window; после этого BR-16 выполняется
отдельно. **Acceptance:** automated + Windows CEF runtime merge gate.

**Реализация 2026-12-24:** [#2182](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2182),
живой Windows CEF gate ещё не пройден, задача остаётся открытой.
Причина сдвига при прокрутке вверх: строка вне экрана не верстается и занимает
условную высоту, а настоящую получала, когда её край уже вошёл в экран. Привязка
браузера держит первую видимую строку, то есть её саму, и всё ниже уезжало на
разницу. Теперь смонтированная строка верстается за два экрана до появления
(`webview/src/components/jsonl-viewer/useNearRows.ts`), и высота меняется выше
экрана, где её гасит браузер. Страница при этом прокрутку не пишет.
На странице в headless Chromium: 130 шагов колеса по 150 px, со сдвигом больше
2 px 16 до правки и 0 после; сторож в CI — `workspace/test/reading-row.smoke.mjs`.
Известное ограничение: если перетащить ползунок прокрутки сразу больше чем на два
экрана, строки получают настоящую высоту уже на экране, и текст может сдвинуться.
Следующий шаг: повторить замер колеса в клиенте с этой правкой; допуск прежний, 2 px.

Описание ниже относится к коду до этой правки.

Текущий scroll-up path нарушает собственный anchor contract в двух проверяемых
местах:

- `useChatScrollPin` вызывает `captureAnchor()` до `onNearTop`, поэтому stale
  anchor остаётся даже когда новый render window/page не запущен из-за lock,
  `reachedStart`, `SCROLL_UP_MAX` или отсутствующего `_pos`;
- `restoreAnchor()` не хранит исходный `scrollHeight` и проверяет
  `scrollHeight <= scrollHeight - scrollTop`. При любом `scrollTop > 0` условие
  ложно даже без роста документа, поэтому первая посторонняя DOM mutation может
  быть ошибочно принята за завершившийся prepend.

Дополнительно один trigger монтирует до 400 строк с
`content-visibility:auto` и временным `contain-intrinsic-size: auto 80px` на
wrapper и внутренней card. Реальная высота длинных messages/tool results
уточняется при приближении к viewport, меняя `scrollHeight`. Одновременно
оставлен browser `overflow-anchor:auto` и выполняется ручная запись
`scrollTop`, то есть единственного владельца коррекции позиции сейчас нет.

Fix PR должен:

- arm anchor только после подтверждения, что конкретный prepend/render-window
  growth действительно начат, и связать его с request/generation;
- выбрать один способ anchoring. Предпочтительный spike — stable keyed visible
  entry + pixel offset: после commit найти тот же DOM node и компенсировать
  изменение его `getBoundingClientRect().top`; browser anchoring для этого
  scroller явно отключить;
- игнорировать unrelated streaming/widget mutations и stale page responses;
- сохранить downward scroll, bottom pin, tab scroll memory и resident-store
  bounds без увеличения memory envelope.

Automated tests моделируют variable-height rows, unrelated mutation до ответа,
несколько wheel events во время одного load, no-op около начала transcript и
два последовательных prepend. Windows gate на длинной session повторяет
scroll-up через несколько 400-row boundaries и фиксирует viewport displacement
до/после каждого prepend; выбранный anchor не должен сдвигаться больше чем на
2 px, а scroll вниз и live streaming остаются плавными.

**Owner report (2026-09-09): tall-message lazy-load jump.** While scrolling
Cloud Bridge Chat upward toward older messages (direction explicitly confirmed
by the owner), reaching one very long user or assistant message and loading
another entry makes the viewport jump abruptly upward. The reading position is
lost and portions of messages are skipped. Register this as an additional BR-16
scenario, not a new INC or a claim that the task is fixed. The report concerns
the CEF Chat transcript, not the native Projects sidebar.

The observed correlation does not establish which stage moved the viewport.
Distinguish mounting more resident rows, fetching/prepending an older page, and
deferred layout of an already mounted tall row, including a height change with
no new request or DOM insertion. The existing anchor logic in
`webview/src/components/jsonl-viewer/useChatScrollPin.ts`, window growth in
`JsonlViewer.tsx`, and `content-visibility`/estimated heights in
`JsonlViewer.module.css` and `webview/src/theme/legacy-global.css` are bounded
entry points. Their presence does not prove the cause of this occurrence.

Extend the maintainer reproduction matrix with a single synthetic user message
and, separately, an assistant message several viewport heights tall, surrounded
by short entries. Scroll upward through the tall message and older-history
boundaries with slow wheel input and repeated input during loading. Capture the
same identifiable text point inside the message before/after each transition,
its pixel offset, row bounds, `scrollTop`/`scrollHeight`, window/page generation
and the timing of user input, layout and programmatic position corrections.
Repeat with already resident history and an older-page fetch, and check delayed
height changes after the first restoration. After accounting for deliberate
user scrolling, retain the reading point within the existing 2 px tolerance;
preserving only the message ID while skipping paragraphs is not acceptance.
Retain the existing downward-scroll, bottom-pin, streaming, tab-memory and
resident-memory regression gates.

**Evidence and next step:** registration author @dvpetrochenko; Diagnostic PR:
[PR #93](https://github.com/dykamino-coder/gpui-kamin-ide/pull/93).
This supplement uses only the owner's sanitized text
report; no private evidence upload is needed because no logs, screenshots or
message contents were supplied. Build/CLI versions, exact message dimensions and
a measured runtime trace remain missing. The maintainer classifies this case
within BR-16 and records those measurements when scheduled. Preserve the current
open status, BR-22 classification prerequisite and automated + Windows CEF
acceptance; this observation does not satisfy that prerequisite or authorize an
implementation, closure or execution-batch change.

**Owner report (2026-10-09): slow upward scroll lands at the start of a tall
message.** Refines the tall-message scenario above. The owner sends a very
large message in Cloud Bridge Chat; the agent finishes its turn with several
intermediate and final messages. Scrolling slowly upward from the end, the
moment the owner's large message reaches the viewport, the view jumps to the
beginning of that message. The owner was only reading upward a little at a
time and did not ask for a jump. The report concerns completed output, not
active streaming, and does not say whether an older-page load happened at the
same time.

**Bounded source observation** on `main` `259925dc`. This is a hypothesis to
measure, not a confirmed cause:

- Both the row wrapper (`.entryWrapper` in `JsonlViewer.module.css`) and its
  inner card (`.jsonl-entry` in `webview/src/theme/legacy-global.css`) use
  `content-visibility: auto` with `contain-intrinsic-size: auto 80px`. A row
  that has never been rendered has no remembered size, so a message many
  viewport heights tall occupies about 80 px until it becomes relevant. It
  then grows in up to two steps (wrapper, then card).
- The growth happens at the top edge of the viewport during upward reading.
  If the scroll anchor stays at or above the growing row, or the adjustment is
  not applied, `scrollTop` stays the same while the content under it becomes
  the top of the expanded message. That matches the reported landing point.
- `useChatScrollPin.restoreAnchor()` runs only from the `MutationObserver`.
  A deferred `content-visibility` layout changes no DOM, so that path cannot
  correct it. Browser `overflow-anchor` is left at its default, as noted
  above.

**Additional reproduction for the maintainer:** a completed conversation whose
user message is several viewport heights tall, followed by several assistant
entries and fully resident in the render window, with no older-page fetch.
Scroll upward with slow wheel steps from the bottom. At each step, record the
target row's `getBoundingClientRect()` height and top, `scrollTop`,
`scrollHeight`, the browser's chosen anchor if observable, and whether any
mutation or `restoreAnchor` write happened. Repeat with the same message
already rendered once (remembered size present), and with an assistant message
of similar height. A jump with no mutation and no page load assigns this case
to deferred layout; a jump only after a resident-window or page change assigns
it to the existing prepend path. Acceptance is unchanged: the reading point
moves by no more than the existing 2 px tolerance beyond the user's own scroll.

**Evidence and next step:** registration author @ToToshka45 (owner-directed);
Diagnostic PR: [PR #207](https://github.com/dykamino-coder/gpui-kamin-ide/pull/207). Only the owner's sanitized text report was used; no
logs, screenshots or message contents were supplied, so no private evidence
upload is needed. Build version and a measured trace remain missing. Preserve
BR-16's open status, the BR-22 classification prerequisite and the automated +
Windows CEF acceptance. This supplement does not authorize an implementation,
closure or execution-batch change.

**Owner report (2026-09-09): streaming repeatedly pulls the reader down.**
During a large, actively streaming assistant response in Cloud Bridge Chat,
attempting to scroll upward toward older messages repeatedly returns the
viewport to the live tail as new text appears. The owner cannot reliably leave
the tail to read history until streaming subsides. This is a second BR-16
scenario: follow-bottom during active output, distinct from the tall-message
lazy-load jump above. A common runtime cause has not been established.

**Bounded source review:** on `main`
`4ce16cccae6a06458fae017b70c5b60f0c62f639`,
`webview/src/components/jsonl-viewer/useChatScrollPin.ts` has these relevant
paths:

- `onScroll()` releases `stickRef` only when upward movement exceeds 1 px
  and the remaining distance from the bottom is at least `AT_BOTTOM_PX = 80`.
  Smaller upward movement within that band keeps/re-arms follow-bottom.
  The hook listens to `scroll`, with no separate wheel/keyboard/drag intent
  listener to distinguish deliberate upward input from layout jitter.
- The `[entries]` effect and subtree `MutationObserver` request bottom snaps
  during updates while pinned. `requestSnap()` schedules two animation-frame
  passes. Each `snap()` rechecks `stickRef`, so a successfully released pin
  does prevent those writes; this is not unconditional scrolling on every
  token. If the pin remains armed, a later pass can undo a small upward move.
- `snap()` and `restoreAnchor()` set a shared `programmaticRef` boolean;
  the next scroll event consumes it and returns before evaluating direction
  or updating pin/memory. Event ordering, including a no-op position write
  followed by real user input, requires runtime verification. The source alone
  does not prove that this ordering occurred in the owner's session.
- `restoreAnchor()` also runs on streaming mutations; its stale/prepend
  ownership problem is already described above. Reproduce follow-bottom with
  no older-page load first, then combine streaming with history expansion to
  distinguish the two paths.

The explicit `ScrollDownPill.tsx` click intentionally re-arms following.
`JsonlViewer.tsx` already passes `onlyIfPinned: true` on replay completion;
do not attribute this report to a missing replay guard. The existing
`scroll-pin-rule.test.ts` checks a local copy of that helper predicate, not
the hook's input/scroll/observer/animation-frame ordering.

**Maintainer reproduction and acceptance:** start pinned on a synthetic
conversation with older readable entries and a long streaming assistant
message. Test small upward wheel/trackpad increments within and across the
80 px band, repeated input during frame updates, PageUp/keyboard and scrollbar
drag. Repeat while already reading history, during older-page loading, across
tab switch/restore, on stream completion and on replay completion. Record input,
scroll events, programmatic-write reasons, pending frame callbacks, pin/guard
state and the same visible text point's offset, without real message contents.
Use both steady and bursty text growth, including unchanged entry count.

Intentional upward navigation must let the reader leave the live tail and
keep reading older messages while generation continues. Further output and
completion must not re-enable following without a deliberate return to the
bottom or the existing Scroll down action. Retain bottom-follow for a reader
who stays at the tail, tolerate passive layout jitter, preserve per-tab scroll
memory and the 2 px reading-point tolerance after accounting for user input.
Add regression coverage exercising the real hook/event ordering, plus the
existing Windows CEF runtime gate; a copied predicate alone is insufficient.

**Evidence and next step:** registration author @dvpetrochenko; Diagnostic PR:
[PR #98](https://github.com/dykamino-coder/gpui-kamin-ide/pull/98).
Sanitized owner text only; no logs, screenshots or
message bodies were supplied, so no private evidence upload is needed. Exact
installed build, input device, stream cadence and a Windows CEF event/geometry
trace remain unknown. The maintainer validates the candidate paths and their
relation to prepend anchoring when BR-16 is scheduled. Preserve BR-16's open
status, BR-22 prerequisite and existing gates; any independently executable
child requires explicit decomposition/coordination, not silently dropping the
dependency. This supplement does not implement or verify a fix.

### BR-17 — Persist privacy-safe Bridge server logs

**Close-out audit 2026-09-06:** `server/src/core/logger.ts` пишет в console; требуемые
persisted privacy-safe logs, retention и lifecycle evidence ещё не реализованы. Для
будущего PR доступны filesystem tests и disposable Linux Docker gate без Windows UI, но
это новый operational код и он не входит в эту ревизию.

**Close-out 2026-10-11:** implementation merged in [#203](https://github.com/dykamino-coder/gpui-kamin-ide/pull/203)
(`259925d`, identical to head `c2fc074`; not yet in a published release) with
filesystem/lifecycle tests (`core/logging/lifecycle.test.ts`,
`core/pty/lifecycle-persistence.test.ts`) and the implementer's disposable Podman
gate described below. Task stays open: the production rollout of the lifecycle
volume and its read-only confirmation by the deployment owner have not happened,
and the historical termination cause is still unknown.

**Status:** verify (implementation merged; deployment observation pending). **Dependency:** none.
**Acceptance:** automated filesystem tests + isolated Linux Docker/Podman
runtime gate; Windows UI acceptance не требуется.

**Prepared implementation [PR #203](https://github.com/dykamino-coder/gpui-kamin-ide/pull/203) (not merged, task remains open):** отдельный
allowlisted journal сохраняет boot/sequence, псевдоним сессии, фиксированную
причину teardown, age/idle/grace и exit code. Explicit end, dashboard kill,
detach grace, reaper reasons и live resume reuse различимы на default level.
Compose сохраняет **только** `/app/logs/lifecycle` в отдельном named volume:
mount всего `/app/logs` сохранил бы существующие произвольные error/debug/prompt
payloads и нарушил privacy boundary. Raw logging остаётся вне этого volume.
Retention: `lifecycle.jsonl` + четыре поколения, каждый не более 1 MiB;
разделяемый несколькими server processes volume не поддерживается.
Реальная причина исторического termination не установлена этим изменением.
Локально: два actual teardown regression-теста FAIL на базе, восемь новых
filesystem/lifecycle cases PASS; полный server suite 216 PASS / 3 opt-in SKIP,
typecheck/lint PASS. Disposable Linux Podman gate подтвердил non-root запись,
retention после recreation, 30 000 synthetic writes с пятью bounded JSONL
файлами без fake secrets и запись после rotation. Это operational validation,
не атрибуция старого инцидента; CI/review и merge ещё требуются.
Merge/status closure/release в этом поручении запрещены.
Runbook: [безопасный lifecycle journal](server/DEPLOYMENT.md#lifecycle-journal-br-17).

Server logger пишет относительно `process.cwd()` в `logs/`; в production image
с `WORKDIR /app` это `/app/logs`. Текущий compose не монтирует этот путь, поэтому
логи остаются в writable layer контейнера и исчезают при его recreation.

Change PR должен:

- добавить отдельный persistent volume для `/app/logs` и проверить права записи
  непривилегированного runtime user;
- задать документированные rotation и retention bounds, чтобы volume не рос
  бесконечно;
- сохранять безопасные lifecycle/correlation metadata, достаточные для
  различения explicit end, detach grace, idle/max-lifetime reap, duplicate
  resume и PTY exit; существующий default `info` не должен требовать постоянного
  включения всего raw debug output;
- не писать Bearer tokens, prompt bodies, tool inputs, file contents и другие
  произвольные payloads. Нельзя просто сделать persistent весь raw stdout/stderr;
- добавить runbook для просмотра, копирования, backup и удаления логов без
  остановки активных PTY, где это возможно.

Runtime gate запускается только в disposable CI/local/staging compose project с
отдельным именем, volume и непродуктивным port. Он создаёт диагностическую
запись, пересоздаёт только свой test container и доказывает, что запись
сохранилась; затем проверяет rotation/retention, отсутствие секретов в
allowlisted lifecycle record и восстановление записи после повторного старта.
Агенту запрещено выполнять `stop`, `restart`, `down`, `rm`, `volume rm`, recreate
или deploy для существующего production contour. Production rollout и
последующая read-only проверка выполняются отдельно maintainer'ом только после
merge и явного решения о выкладке. Mount legacy `bridge-sync` и его migration
эта задача не меняет.

#### Evidence required before implementation

Для исходного инцидента с `SessionEnd ... Unknown session`, `Session exited with
code 129` и последующим reconnect не хватает server-side причины удаления
сессии. Client JSONL и KaminIDE logs подтверждают наблюдаемый результат, но не
различают reaper, истёкший detach grace, explicit/admin end, duplicate resume и
server/container restart.

Для текущего инцидента maintainer может сохранить с Linux host следующие
артефакты до следующей плановой выкладки. Этот read-only сбор не требует и не
разрешает restart/recreate контейнера. Команды не печатают настройки или Bearer
token:

```bash
podman inspect claude-bridge \
  --format '{{.Id}} {{.Image}} {{.Config.Image}} {{.State.StartedAt}} {{.RestartCount}}'
podman exec claude-bridge printenv CLAUDE_PROXY_LOG_LEVEL
podman exec claude-bridge sh -lc \
  'TZ=UTC find /app/logs -maxdepth 2 -type f -printf "%TY-%Tm-%TdT%TH:%TM:%TSZ %s %p\n" | sort'
podman cp claude-bridge:/app/logs ./bridge-server-logs
podman logs --since '2026-08-21T09:10:00Z' \
  --until '2026-08-21T09:40:00Z' claude-bridge \
  > bridge-container-2026-08-21T0910Z.log 2>&1
```

Для другого инцидента UTC window заменяется на 10–15 минут до и после его
точного времени. Logger использует ISO UTC timestamps. Если runtime использует
Docker, те же команды выполняются с `docker` вместо `podman`.

Перед передачей проверяются как минимум:

- `/app/logs/sessions/*.log` и `/app/logs/errors/YYYY-MM-DD.log`;
- container stdout/stderr за тот же UTC window;
- точные local time + timezone, Claude conversation ID и отдельный Bridge
  runtime session ID;
- container ID, image digest/tag, server version, start time/restart count и
  фактический `CLAUDE_PROXY_LOG_LEVEL` без вывода остальных environment values;
- был ли перед событием disconnect/reconnect, tab switch, explicit session end,
  dashboard kill, deploy или container restart.

В передаваемом архиве удаляются Bearer tokens, Authorization headers, prompt/tool
payloads и содержимое файлов. Сырые логи не вставляются целиком в PR или chat;
достаточны redacted excerpts с сохранёнными timestamp, event name, runtime
session ID, reason, age/idle durations и exit code/signal.

При текущем compose default `CLAUDE_PROXY_LOG_LEVEL=info`, тогда как
`Reaping session`, `Detach grace expired`, `Destroying session` и `PTY exited`
пишутся через `debugLog`. Поэтому отсутствие этих строк в старых logs не
доказывает отсутствие события и ретроспективно восстановить причину может быть
невозможно. BR-17 должен сделать перечисленные безопасные lifecycle fields
доступными на default level; постоянно включать и сохранять весь raw debug log
не является решением.

Сам mount начнёт использоваться production service только при следующем
обычном deployment этого service, потому что volume declaration применяется при
создании контейнера. Это ожидаемый rollout effect, а не действие implementation
или review agent; отдельно «грохать все контейнеры» задача не требует.

### BR-18 — Keep SessionEnd relay available and secret-safe during teardown

**Close-out audit 2026-09-06:** Teardown relay/secret-safe fix PR #20 остаётся
выполненным. Исходный termination trigger требует BR-17 logs (production observation
владельца deployment). Невыполнение local hook при explicit end теперь отдельно учтено как
BR-18A, а не потеряно внутри закрытого fix.

**Status:** fix merged (PR #20, обновлён от `origin/main` с #23); причина
запуска teardown остаётся investigation и использует evidence из BR-17.
**Dependency:** BR-17 для классификации исходного termination trigger.
**Acceptance:** automated + authenticated Windows runtime merge gate — оба
выполнены на exact head PR #20 2026-09-03 (dev shell от `origin/main`
`3e9854c`, server image из head PR, Claude Code 2.1.236): explicit end и
disconnect с истёкшим detach grace; relay `SessionEnd` обслужен без `Unknown
session`, каждый hook вызван не более одного раза, MCP-запросы в окне teardown
получают 409, после finalize — 404; в session settings, Console, JSONL и logs
литерального credential нет.

Остаточное наблюдение gate вынесено в BR-18A для отдельной классификации:
при explicit end клиент закрывает WS сразу после `session:end`, поэтому
`SessionEnd` hook с `host: local` доставляется relay-ем, но исполняться на
клиенте уже не может и отменяется на PTY exit; server-side hook исполняется.

Исходный source audit до PR #20 подтвердил самостоятельный teardown defect
(следующие пункты описывают прежний код, уже исправленный в `main`):

- `destroySession()` вызывает `cancelSessionLocalExecs()` и
  `clearHookSession()` до `pty.kill()`;
- Claude CLI запускает `SessionEnd` уже во время выхода, но relay lookup к этому
  моменту не находит session и отвечает `Unknown session`;
- default `node-pty` termination через `SIGHUP` отображается как exit code 129.
  Это доказывает forced teardown, но само по себе не определяет его caller;
- текущая user-visible hook command содержит relay `Authorization` value. Такой
  credential нельзя показывать в Console/JSONL или хранить в generated hook
  declaration.

Change PR должен оставить только ограниченное teardown окно: exiting session
больше не принимает обычные MCP/local exec requests, но её ранее
аутентифицированный `SessionEnd` relay остаётся доступен до первого успешного
вызова, PTY exit или короткого timeout. Cleanup idempotent, token ownership не
ослабляется, повторный вызов и reused session ID не получают старую
регистрацию. Relay credential передаётся через secret-safe runtime channel, а не
интерполируется в отображаемую command/settings; tests доказывают отсутствие
Bearer/token в declaration, logs и JSONL.

Automated tests покрывают explicit end, detach-grace teardown, no-hook exit,
timeout, duplicate callback, чужой token и cleanup после PTY exit. Windows gate
запускает новый chat с approved `SessionEnd` hook, выполняет штатное завершение
и disconnect с истечением grace: hook вызывается не более одного раза, Console
не показывает `Unknown session` или credential, а новые requests после начала
teardown отклоняются. Почему исходная длинная session вошла в teardown,
определяется отдельно по BR-17 logs и не угадывается этим fix.

### BR-18A — Classify local SessionEnd execution on explicit end

**Classification 2026-11-14 on the published 1.0.97 (kmaint2): the local hook is lost, a
defect.** Bounded marker hooks in an isolated profile, with an authenticated 6.3.174 stand, then a
tab close (`session:end`):
- Control: a local `SessionStart` hook ran.
- A server `SessionEnd` hook ran 105 ms after the close.
- The local `SessionEnd` relay failed after 115 ms ("Client-host WS is not open — local hooks are
  skipped until the client reconnects"), and its marker was never written. Same result in two runs.

`resolveHost` routes `SessionEnd` command hooks to the client by default, and
`browser-client/README.md` states no exception for an explicit end. Because
`ConnectionManager.disconnect({ endSession: true })` closes the socket in the same tick as
`session:end`, a user's default `SessionEnd` hook never runs when a chat is closed.
[Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/c03b9150ac95ea64417ab07ea28ce5d49a33f7c8/incidents/BR-18/evidence/2026-11-14-br18a-local-sessionend-1.0.97).
**Fix 2026-11-14: [#900](https://github.com/dykamino-coder/gpui-kamin-ide/pull/900) merged** (`d8667701`), ordered by the owner. After `session:end`
the ended tab keeps its socket and answers only relayed `hook:execute` frames. The socket closes when
the server closes it or after 5 s (the server's teardown grace); a hook that is still running keeps
it until it has answered. A handoff rebind still closes at once. The new test fails on the old code.
Marker check on the 1.0.97 install with the candidate bundle: the local `SessionEnd` hook ran in 2 of
2 runs (+261 ms, +247 ms after the close, audit `success`), and the server hook ran.
[Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/521f6c4ad63ae3b8f102909b1f74d13e1e715fe6/incidents/BR-18/evidence/2026-11-14-br18a-candidate). **Status:** done — published in KaminIDE 1.0.98. Not covered: a local
`SessionEnd` on a handoff rebind.

**Regression and follow-up 2026-11-14: [#909](https://github.com/dykamino-coder/gpui-kamin-ide/pull/909) merged** (`9b508696`). #900 as published
in 1.0.98 let a tab closed just before shutdown keep its socket for the whole window, so the host
process could stay alive up to 5 s after disposal (`Bridge workspace runtime`, "tab close then
shutdown", red on `main` since `d8667701`; that workflow is outside the required gate). Terminal
disposal now closes those sockets at once. Published in KaminIDE 1.0.99.

A run during the classification found the token at its 10-session limit for about 3 minutes. Those
were the detached sessions of a force-killed app, dropped by the server's 10-minute detach grace
(`DETACH_GRACE_MS`); this is expected.

**Next step (before the fix):** a Fix PR, after the owner's order (this card asks for a separate order). Direction:
keep the ended tab's socket open for a bounded window, so the server can relay its own
`SessionEnd`, and close it on the server's close or on a timeout. The PR needs a test that fails on
the old code, plus this marker check on the candidate.

**Status (before 2026-11-14):** ready / verify; implementation не заявлена. **Parent:** BR-18.
**Dependency:** none. **Acceptance:** bounded Diagnostic/decision PR с Windows
client и isolated authenticated Linux server из одного проверяемого `main`.

При Windows acceptance BR-18 relay оставался доступен, но local `SessionEnd`
hook при explicit end не исполнялся: `connection-manager.ts:disconnect()`
отправляет `session:end`, снимает listeners и сразу закрывает WS. Server-side
hook исполнялся. Это отдельное наблюдение, а не повторение исправленного
`Unknown session` и не установленная причина исходного termination trigger.

Maintainer фиксирует поддерживаемый контракт local hooks при explicit end,
проверяет local и server hook с безопасным bounded marker и сохраняет timeline
session:end → relay/local-exec → WS close → PTY exit, outcome/cancel reason и
call count. Требуется отличить ожидаемую отмену по документированному контракту
от потери обязательного local hook; prompts, commands с secrets и credentials
в public evidence не попадают. Новый functional fix начинается только отдельным
поручением после классификации. В текущей ревизии этот остаток только заведён.

### BR-18B — Collect a local hook's output before reporting its result

**Registered 2026-11-14 (kmaint2) from a CI failure on the 1.0.98 release branch.**
- Symptom: a local command hook that exits 0 is sometimes reported with an empty `stdout`. In CI
  `warm-shell.test.ts` failed once with `expected '' to contain '"n":0'` while the exit code matched
  ([run](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/43578145929/job/132396937898));
  a rerun passed.
- Fact (source): `executeHook` in `extension/src/main/hooks/executor.ts` builds the result in the
  process `exit` handler. Node may emit `exit` before the last `stdout`/`stderr` data is delivered;
  only `close` means the streams have ended. The foreground Bash tool already waits for `close`
  (`shell-foreground.ts`).
- Consequence: the hook's output can be lost, including a JSON decision (for example a `deny` from
  `PreToolUse`), which is then not applied.
- Contract: a hook result contains everything the hook wrote before it exited. A hook whose
  background child keeps the pipes open still reports soon after the hook itself exits.
- Direction: build the result on `close`; after `exit`, wait for `close` for about 1 s at most.

**Fix 2026-11-14: [#908](https://github.com/dykamino-coder/gpui-kamin-ide/pull/908) merged** (`71ef1196`). The client executor and the server
dispatcher (the same pattern, for server-host hooks) build the result on `close`. After `exit` the
result waits for `close` for at most 1 s. Both new tests (client and server) fail on the old code.
**Status:** done by the automated acceptance below — published in KaminIDE 1.0.99. Not reproduced on a
live Windows install.

**Registration status (2026-11-14):** ready / change. **Parent:** BR-18. **Dependency:** none. **Acceptance:** automated: a test
with a process that emits `exit`, then output, then `close`, which fails on the old code, and a
test that a held pipe does not delay the result beyond the window.
**Windows runtime merge gate:** not required.
**Next step:** none.

### BR-19 — Treat shell disconnect as lifecycle cancellation, not extension crash

**Close-out audit 2026-09-06:** `src/kamin-host/ws-server.ts` по-прежнему передаёт обычный
текст ошибки в `failAll`, а `child-crash.ts` классифицирует post-boot unhandled rejection
как crash. Typed generation-scoped cancellation ещё нужна; это не завершённый BR-18
teardown fix.

**Verification 2026-11-13 (kmaint) — passed for reconnect and crash
containment; dialog cases open.** Candidate: #830 head `cd2e70ee` (adds the
probe `hostDisconnect`; also changes `crates/ws/src/client.rs`, so this result
holds for main once #830 is merged), on the installed 1.0.94 runtime, isolated
profile copy. Six `hostDisconnect` calls, two of them 150 ms after a session
switch: each was followed by a shell reconnect; the extension-host child kept
its PID (no crash respawn); no crash, unhandled-rejection or respawn entries in
the incident logs or `host.log`; Chat ready 0.11–0.14 s later; a session switch
after a disconnect rebound Chat in 0.68 s.
[Private evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/6a9f9e03865be05e1e15cf4423ec47f82734abc7/incidents/BR-29/evidence/2026-11-13-keys-830).
Not covered: a dialog or picker pending at the moment of disconnect (no
extension command on this profile opens one) and a genuine request error after
reconnect. Next step: verify those two with a disposable test extension command
that opens a QuickPick; owner kmaint.

**Verification 2026-11-14 on the published 1.0.97 (kmaint2): containment and the error after
reconnect passed; the pending picker leaves a stale QuickPick.** A disposable test extension
opened a QuickPick (with and without `catch`) through `kamin:command:execute`; profile copy,
kamin-probe only.
- Passed: the pick pending at `hostDisconnect` resolved as dismissed; the extension-host child kept
  its PID, no crash, unhandled-rejection or respawn lines; Chat ready within 0.02 s. A genuine
  error after reconnect (`command ... not found`) came back as that error.
- Failed: the QuickPick stays on screen after the reconnect, and the next pick resolves
  `undefined` after 16–30 ms without input. Registered as BR-19A.
- Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/789467934b2eb07ba26b1475d801f5f37ac5014f/incidents/BR-19/evidence/2026-11-14-pending-pick-1.0.97).

**Status:** done for the contract of this card — #146 merged; reconnect, crash containment and
the error after reconnect passed on 1.0.94 and 1.0.97. The stale picker is BR-19A.
**Dependency:** none; BR-17 evidence is not a prerequisite.
**Acceptance:** automated + Windows runtime merge gate.
**Windows runtime merge gate:** required.

**Acceptance probe candidate (2026-11-13):** Change PR [#830](https://github.com/dykamino-coder/gpui-kamin-ide/pull/830) adds
`{"cmd":"hostDisconnect"}` to close only the shell's current host WebSocket.
The existing disconnect callback cancels pending RPCs and reconnects normally;
the shell and host processes remain running. `ok: true` acknowledges the close
request, not completed reconnection. A disconnected client reports an error.
The same candidate adds `{"cmd":"keystroke","key":"enter"}` (also `f2`,
`ctrl-a`, and GPUI keystroke syntax) for this gate and BR-29. It dispatches to
the main GPUI window on its UI executor without OS input or foreground-window
changes. The response acknowledges dispatch with `handled: true|false`; malformed
keys, unavailable windows and dispatch timeouts return errors. Expired queued
keys are discarded. This command targets GPUI keyboard handling, not a separate
CEF DOM keyboard injection API. Both controls require the existing `probe`
feature. Unit tests cover a real loopback WebSocket close/pending cancellation/
owner reconnect and queued Enter/F2 delivery to a focused GPUI test element.
These controls enable kmaint's exact-candidate Windows gate; they do not mark
BR-19 or BR-29 accepted. Next owner: kmaint, running the scenarios below and
the BR-29 rename keyboard gate on the candidate.

**Реализовано:** типизированная отмена `RpcPeerDisconnectedError` с кодом
`rpc/peer-disconnected` в кадре ответа (`protocol.ts`), `failAll` отклоняет
именно ею, код переносится через границу процесса в обе стороны
(`rpc.ts`). Сдерживание падений в `child-crash.ts` пропускает такую отмену по
КОДУ и по-прежнему ловит любой другой отказ. Закрываемые диалоги
(`showMessage`/`showInputBox`/`showQuickPick`/`showOpenDialog`/
`showSaveDialog`) завершаются штатным значением «закрыт пользователем»
вместо отказа. Область отмены — endpoint одного соединения, поэтому вызов
нового поколения клиента отменить нельзя. `unhandledRejection` глобально не
глушится, текст ошибки не сопоставляется.

Source chain reproduces the screenshot text exactly:

- `ws-server.ts` handles shell WebSocket close by calling
  `endpoint.failAll("shell client disconnected")`. Rejecting all pending calls
  is necessary: otherwise `showQuickPick`, editor operations and secret relay
  can wait forever and leak pending RPC entries;
- the rejection crosses `HOST_REQUEST_RENDERER` back into the extension-host
  child as an ordinary `Error` without a lifecycle/cancellation type;
- internal fire-and-forget surfaces currently discard Promises without rejection
  handlers. Confirmed examples include editor decorations/selections and the
  stateful `createInputBox().show()` / `createQuickPick().show()` paths;
- `child-crash.ts` treats every post-boot `unhandledRejection` as an extension
  crash and emits `Contained — extensions stayed alive: ...`. Therefore the
  displayed toast is a false crash classification, while the final clause
  correctly reports that the child process was deliberately kept alive.

The fix must preserve `failAll` liveness while introducing a typed, generation-
scoped peer-disconnect/cancellation result. Every internal fire-and-forget RPC
boundary handles only that expected lifecycle cancellation; awaited VS Code-like
APIs settle deterministically as cancelled/hidden according to their contract.
Do not globally swallow `unhandledRejection` and do not match the human-readable
error string: genuine extension errors and unexpected RPC failures must still
reach crash containment.

Automated tests disconnect the shell with pending editor decoration/selection,
quick input and representative awaited calls; pending maps clear, no expected
disconnect becomes an unhandled rejection or crash notification, and a genuine
unexpected rejection still does. A rapid disconnect/reconnect test proves that
an old client generation cannot cancel or settle a call owned by the new one.
The Windows gate disconnects/reconnects the shell while extensions and Bridge
sessions remain active: no false `Extension crashed` toast appears, interactive
operations either cancel or recover, and a deliberately thrown extension error
is still surfaced.

### BR-20 — Restore complete Claude plan usage windows

**Close-out audit 2026-09-06:** `server/src/core/server/utils/usage-capture.ts`
по-прежнему содержит `weekSonnet`, TUI regex и raw diagnostics только при полном
отсутствии результата. Dynamic window contract/fixtures ещё не реализованы. После кода
нужен isolated authenticated Linux/browser comparison из acceptance; без него нельзя
объявлять реальные quota windows проверенными.

**Close-out 2026-10-11:** done. Fix [#202](https://github.com/dykamino-coder/gpui-kamin-ide/pull/202)
merged as `cb04705` (identical to the accepted head `343a7c1`; not yet in a
published release) with plan-usage/capture/statusline/UsageBars tests. The
mandatory authenticated gate ran on that exact head: real Claude CLI 2.1.296 in
Podman with the owner's acceptance login, native `/usage`, dashboard JSON and the
Account card within ~23 s all showed 5 hours 17% / Week (all) 77% / Week (Fable)
0% with reset labels and the partial-metadata note; the merge-base omitted the
Fable window ([private evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/44348ab014945d8bfafa3bbed332683e403c36b5/incidents/BR-20/evidence/2026-10-11-runtime-acceptance-343a7c1)).
The blocker text below is historical. Reopen if a later CLI changes the windows.

**Status:** done. **Dependency:** none. **Acceptance:** automated + isolated
authenticated Linux container/browser runtime gate; production rollout is not
part of the implementation PR.

The Account card does not call a documented Anthropic quota API and does not
derive plan utilization from local tokens. `usage-capture.ts` starts a separate
interactive `claude --dangerously-skip-permissions /usage`, concatenates PTY
redraw output and parses human TUI text with regular expressions written for an
older `Sonnet only` layout. On the exact observed Claude Code 2.1.236 output:

- `Current session` parses successfully;
- the promo line between the all-model reset and the next section prevents the
  all-model weekly expression from matching;
- `Current week (Fable)` cannot populate the hard-coded `weekSonnet` field;
- partial success suppresses `_raw` diagnostics and the UI silently omits both
  missing rows.

The screenshots at 23% and 26% were captured about one hour apart with the same
reset time, so that delta is not evidence of a calculation defect. A future
comparison must capture native `/usage` and dashboard values within ten seconds
after refresh for the same account and reset window.

The fix must establish a capability-based plan-usage contract:

- represent limits as typed dynamic windows, not fixed `weekSonnet` fields;
- always support the five-hour and seven-day all-model windows when Claude
  reports them, and show an optional model-specific Fable window when the
  active CLI exposes it;
- record `observedAt`, source, Claude Code version, reset timestamp, freshness
  or stale state and partial/unavailable reason for every capture;
- prefer the documented Claude Code statusline `rate_limits.five_hour` and
  `rate_limits.seven_day` structured contract for the common windows. It does
  not expose a documented Fable field, so model-specific usage remains an
  optional capability and must fail closed instead of being guessed;
- do not integrate an undocumented private OAuth endpoint as a stable API and
  do not calculate subscription percentages from JSONL token totals;
- if a TUI compatibility reader remains for optional windows, derive the final
  terminal state rather than matching the first occurrence in concatenated
  redraw frames, tolerate promo text, missing/reordered/new sections and
  arbitrary model labels, and retain bounded diagnostics on every partial parse;
- never replace a complete last-known snapshot with an unlabelled partial
  result. The UI shows unavailable/stale state rather than silently deleting a
  previously supported row.

Unit fixtures cover current promo + Fable output, the previous Sonnet layout,
no-promo and extra-section variants, ANSI redraw with changing percentages,
partial/error output, cache/force-refresh races and unknown future model labels.
The isolated runtime gate records native `/usage`, the dashboard JSON and the
Account card within ten seconds and compares percentages plus reset timestamps;
it also proves graceful rendering when an optional window is absent. Secrets
and raw OAuth credentials are never stored in evidence.

**Prepared implementation 2026-10-09:** Three actual capture regressions proved
missing dynamic windows, first-frame ANSI redraw parsing and stale-cache return
during overlapping forced refreshes. The prepared contract uses typed windows
with per-window source/observedAt/reset metadata/freshness and capture-level
version, partial/unavailable reason and bounded missing-field diagnostics.
Documented common statusline windows take precedence when the scoped capture
reports them. The capture-only statusLine setting does not modify global or
live-session settings and stores only allowlisted usage/version fields.

The final headless terminal screen supplies compatibility common/model windows,
including Fable and unknown future labels, without concatenated-frame regexes.
Human reset labels are preserved with an explicit missing epoch reason, never
guessed into timestamps. Previously supported missing rows remain labelled
stale. The Account component renders dynamic rows and explicit partial/error
state; concurrent forced refreshes share one capture and cache responses are
detached copies. PTY output is capped at 1 MiB, windows at 16, probe stdin at
128 KiB and retained probe JSON at 4 KiB; no raw TUI/error payload is exposed.

Fix PR [#202](https://github.com/dykamino-coder/gpui-kamin-ide/pull/202).
Task-specific status: implementation prepared; blocked on mandatory authenticated Linux runtime acceptance, not done. Synthetic fixtures and
the actual Account component Chrome comparison do not replace the required
authenticated isolated Linux CLI/browser quota comparison within ten seconds.
Remaining merge blocker (owner: maintainer with an authorized disposable Linux account/runtime): on the exact PR candidate, record the actual Claude Code version and authenticate the disposable account; compare native `/usage`, dashboard JSON and the actual Account card for that same account/reset window within ten seconds. Verify matching percentages and reset timestamps for every available common/model window, graceful absence of optional windows, and partial/stale treatment when authoritative reset epochs are absent. Confirm the statusline field contract against that actual CLI version. Record candidate SHA, timestamps and sanitized task-specific evidence; never retain OAuth credentials or raw account output. This authenticated comparison and version-specific contract verification are NOT RUN. Green required CI, the synthetic Linux PTY gate and component screenshots satisfy neither. No deployment credentials were sought. Statusline rate limits may be absent
before a model response, so compatibility capture stays explicitly partial when
authoritative reset epochs or version metadata are unavailable.

Primary contract references: [Claude Code statusline](https://code.claude.com/docs/en/statusline)
and [capture-scoped settings flag](https://code.claude.com/docs/en/cli-reference).

Synthetic component-only Chrome 154 QA (no authentication/account data):
[baseline](runtime-issues/evidence/BR-20/synthetic-before.png),
[dynamic rows](runtime-issues/evidence/BR-20/synthetic-after.png),
[partial refresh](runtime-issues/evidence/BR-20/synthetic-partial.png).
These show the actual old/new Account component with synthetic inputs, not the
full dashboard or authenticated quota runtime gate. Adjacent control focus,
unavailable refresh and last-known row retention passed in the same harness.

### BR-21 — Define and reconcile dashboard analytics semantics

**Metric-contract decision — 2026-11-13:** [`metrics-v1`](server/DASHBOARD_METRICS.md)
fixes turn, human-message, session/subagent, token-UUID identity, engine
(Claude + Codex), local-calendar range/timezone, token measures, cost catalog
and revision freshness, and answers the open product questions below (local
calendar ranges; favorite model by new-token flow; subagent prompts are
delegated, not user messages; the `All` heatmap shows the last 53 local weeks
with its own label). Baseline `5624a330a` already deduplicates turns in
`jsonl_accounting_events`; the remaining defects map to BR-21A–E in its §9.
No code changes and no child is claimed done; each child keeps the fixtures and
isolated dashboard gate below. Status of the umbrella stays investigation until
the children are accepted.

**Close-out audit 2026-09-06:** Утверждённого metric-contract decision artifact нет.
Наличие stats database/dashboard не закрывает parent attribution, turn identity,
range/timezone и freshness. Первый результат — decision PR, затем отдельные BR-21A–E;
BR-20 остаётся отдельным track.

**Status:** investigation umbrella; the concrete aggregation defects below are
ready to split into bounded change PRs after the metric contract is approved.
**Dependency:** none. **Acceptance:** deterministic DuckDB/JSONL fixtures for
every child PR + isolated dashboard runtime gate; production data is read-only
validation only.

The lower Usage chart and Stats cards are local analytics built from
`~/.claude/projects/**/*.jsonl` through `jsonl-sweeper.ts` and DuckDB. They are
not the source of the Account quota percentages. Source audit found several
independent correctness defects:

1. Subagent JSONL rows store `parent_session_id`, but subagents deliberately do
   not receive their own `session_tokens` row. Every dashboard query joins only
   `e.session_id = st.session_id`; `parent_session_id` is unused. Agent Teams
   messages, model usage and tokens are therefore excluded completely, although
   they should be attributed to the parent without increasing top-level Session
   cardinality.
2. Claude Code emits several assistant JSONL rows with the same `message_id`
   for one turn. `getUserTimeSeries()` deduplicates them, while overview model
   totals, assistant-message count, hourly/heatmap tokens, user cost and other
   totals sum raw rows. Cards and graph can therefore disagree and the affected
   values are multiplied by content-block count.
3. `Session tokens` is a sum of last-context snapshots, but its query ignores
   the selected `7d` or `30d` cutoff while the neighbouring counters and model
   rows apply it.
4. The top Sessions card reads `s.userMessages`, but live
   `session:updated` events patch only `inputCount`/MCP fields. A newly created
   session has no `userMessages` field in the client row, so `User msg` remains
   at its initial snapshot until a full dashboard reconnect.
5. Stats requests start the sweeper without awaiting it, cache the previous DB
   snapshot for 30 seconds, and the open Usage chart/Stats cards do not poll or
   subscribe to data revisions. A completed catch-up sweep does not refresh the
   page that requested it.
6. The server implements compact `agg=hm&tz=...` overview payloads and exact
   local-day `dailySessions`, but the web client never requests or consumes
   them. It continues to fetch the legacy per-session hourly payload that the
   compact mode was introduced to replace.
7. So-called per-token cards use mutable, non-unique `user_name` as identity.
   Token rename splits history and duplicate display names merge independent
   tokens. Token UUID must be the key and name must remain presentation data.
8. Day/month chart buckets are aggregated in UTC before the browser labels
   them as local; events around local midnight cannot be reassigned correctly
   after aggregation. Streak/grid date arithmetic also assumes every local day
   is exactly 86,400,000 ms and breaks across DST.
9. Model grouping uses exact raw IDs while the UI normalizes only the displayed
   label. Multiple IDs may render with the same label but remain separate in
   shares and `Favorite model`.
10. Cost estimation recognizes only hard-coded Haiku/Opus/Sonnet families and
    silently prices an unknown or Fable model as Sonnet. The dashboard must use
    an explicit versioned price catalog and mark an unknown price unavailable;
    an invented fallback is not valid analytics.
11. The legacy `/api/dashboard/stats` per-user map copies global model totals
    into every user and fills placeholder request/start/error values. Even if
    the current page no longer consumes it, it remains a public-looking route
    that can produce false data and must be removed, isolated as legacy or
    brought under the same canonical metric contract.

Current field meanings must be preserved or deliberately renamed while the
contract is written:

| Surface | Current meaning |
| --- | --- |
| Active Sessions / Users | resident server PTY sessions and distinct names among them; detached sessions remain resident during grace |
| Top `MCP Calls` | initiated relay attempts in resident PTYs, including failed/timeout calls; resets with the PTY |
| Usage chart | deduplicated `input + cache_creation + output`; cache reads excluded |
| `Session tokens` | sum of the last effective input/context snapshot per session, not cumulative throughput |
| Model `in` / share | raw `input + cache_read + cache_creation`, then `(in + out)` share |
| Heatmap / Peak hour | intensity and peak based on human user-message rows |
| Favorite model | raw model ID with greatest effective input + output volume |

Before implementation the product contract must decide rolling versus local
calendar ranges, whether model preference is based on calls/new tokens/context
or cost, how subagent internal prompts are labelled, and whether the `All`
heatmap intentionally shows only 26 weeks while its counters cover all history.
The implementation is then split at least into:

1. one reusable assistant-turn relation deduplicated by
   `(session_id, message_id)` with a documented UUID fallback, plus parent-based
   subagent attribution and token-UUID identity;
2. consistent range/model/timezone filters and compact payload consumption;
3. versioned freshness/invalidation and live top-card counters;
4. versioned model aliases and price provenance with explicit unknown handling;
5. labels/tooltips that distinguish context snapshot, new-token flow,
   cumulative API throughput, attempts and authoritative plan quota.

Fixtures include duplicate streaming rows, top-level + multiple subagents,
compact boundaries, token rename and duplicate display names, `all/30d/7d`,
UTC−/UTC+ midnight, DST, model aliases and partial JSONL append. Required
invariants include no duplicate turn usage, subagent usage attributed exactly
once without adding a top-level Session, range consistency across neighbouring
metrics, `All` equal to the sum of token-UUID slices, and a visible data revision
after catch-up ingestion. A cost fixture covers known, Fable and unknown model
IDs and forbids silent family fallback. Production audit records
raw-versus-distinct assistant counts and subagent rows before/after the current
join without mutating data.

### BR-22 — Keep live chat render window populated by drawable rows

**Classification and fix candidate (2026-10-20, [INC-2026-0071](runtime-issues/INC-2026-0071.md)):** source/synthetic research located the first divergence at projection → prepared rows: the recent-tip set bypassed `entryIsVisible`, and `JsonlEntry` returned vnodes for rows whose component draws nothing, so a tail of ≥150 such rows mounted no message under the pill (deterministic tests with the real render model and renderer). The INC-0071 Fix PR [#388](https://github.com/dykamino-coder/gpui-kamin-ide/pull/388) makes the window count only drawn rows and adds an empty-window-with-rows counter to the stethoscope dump. This does not attribute the historical screenshots. BR-22 stays open: the Windows runtime merge gate below is still required on the Fix PR's exact candidate. BR-16 remains dependent and unchanged.

**Historical owner scenario supplement (2026-09-15):** Before the structured
`Claude is asking` interaction appears, the last visible message block can
disappear and later return with the question. Sometimes neither the last
message nor the question appears. This is an old recollection without a fresh
capture, exact CLI/build version or measured duration; it does not establish
a current regression or a common cause with the existing screenshots.

Add this precise transition to BR-22's research/acceptance matrix rather than
creating another empty-chat incident. Correlate the last drawable rows and
streaming/tool records before, during and after the question with the same
request's server send, client receipt and widget state. Compare a short and a
long history, normal completion, delayed transport, tab switch and reconnect.
Keep preceding readable messages present while the question is pending, and
require one answerable question in the intended session without a restart or
pointer/focus workaround. Check answer, cancellation and neighboring session
isolation in the eventual Windows acceptance.

[INC-2026-0011](runtime-issues/INC-2026-0011.md) owns rejected interactive MCP
transport delivery. Reuse its fix when that rejection is established; absence
of a question alone does not prove that mechanism. If the request reaches the
client but the history or widget disappears, classify the render/state boundary
here. First distinguish structured AskUserQuestion from a native CLI-only
prompt covered by BR-11. A server fix is not proof of this transition's UI
acceptance. Preserve BR-22's investigation state and its coordination with
BR-16; no acceptance is claimed completed.

Supplement registration author: @dvpetrochenko. Diagnostic PR: [#111](https://github.com/dykamino-coder/gpui-kamin-ide/pull/111).
Next step: research under BR-22 with the transition above. Additional private
evidence is not required for this sanitized historical recollection; the
existing immutable evidence remains scoped to its original captures. New
paired runtime dumps follow private intake. Missing old logs do not prevent a
synthetic question/streaming reconstruction; record a precise missing trace
and owner if that attempt cannot classify the case.

**Owner evidence intake (2026-09-08, TASK-003):** Two additional screenshots dated September 2 and 4 show an empty central Chat with `122` and `110 earlier messages` respectively while Console contains conversation text; visible versions are 1.0.53 and 1.0.55. These fit this task's existing empty drawable-window symptom and do not justify a duplicate INC task.

The images do not locate a fetch, transport, predicate or vnode failure and are not the paired runtime dumps required above. Extend the existing capture matrix to opening an existing session as well as the active-session case. Collect empty and recovered snapshots of the same session, with retained entries, visible/render window, DOM/viewport metadata, build/CLI versions and switch/reconnect/compaction context. Compare BR-06/31 only after an event trace; Console text alone does not prove the source of the divergence.

Keep the current investigation state, BR-16 prerequisite and all acceptance gates. This is additional owner evidence, not a completed classification, fix or verification result.

Private evidence: [INC-2026-0030](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/aec3801df1f00e6c7cf458847de6967f51ab4d9e/incidents/INC-2026-0030) (storage ID for this existing BR; not a second task). Registration author: @dvpetrochenko. Evidence supplement PR: [#78](https://github.com/dykamino-coder/gpui-kamin-ide/pull/78). Next step: research under BR-22 — Obtain paired drawable-window diagnostics for the supplied existing-session scenarios.


**Close-out audit 2026-09-06:** Нужны парные private dumps одного расходящегося drawable
path: retained entries, render window и DOM/viewport metadata. Без этого источник empty
window не классифицирован. Владелец воспроизводящего окружения собирает evidence; BR-16
остаётся зависимым.

**Status:** investigation. **Dependency:** diagnostic capture из текущего UI;
BR-01 желателен для корреляции с runtime events. **Acceptance будущего fix:**
automated differential/render tests + Windows CEF runtime gate.
**Windows runtime merge gate:** required for a later functional fix; research alone does not assert a fix.

**Handoff 2026-10-12:** source/synthetic research доступен без старого paired
capture. Сопоставить predicate/window/projection на свежем `main`, построить
long-history/stream/question fixtures и сохранить первый расходящийся drawable
path. Исторический screenshot без paired dumps остаётся неклассифицированным.
Отсутствие старых dumps не блокирует этот research, но не разрешает выбирать
произвольный fix или завершать BR-16 до classification. Новый controlled case
может обосновать свой bounded fix с исходным Windows gate; synthetic
non-reproduction не выдаётся за объяснение старого empty-window события.

Наблюдаемый 24 августа screenshot локализует отказ уже после загрузки данных:

- Console и activity state продолжают обновляться, поэтому agent/PTY не
  остановились и весь application renderer не перестал рисовать;
- `58 earlier messages` создаётся только при
  `visibleMerged.length - renderCap === 58`, где начальный `renderCap` равен
  150;
- между marker и live activity spinner нет ни одной message/tool card. Значит,
  viewer считает хвост окна видимым, но `JsonlEntry` возвращает `null` для всего
  смонтированного хвоста либо эквивалентно теряет уже подготовленные vnode.

Source уже содержит защиту от этого класса ошибок: неизвестные entry types,
bookkeeping rows, невидимые attachments и несколько system subtypes должны быть
отфильтрованы до windowing. Но контракт остаётся раздвоенным: `entryIsVisible`
решает, что занимает слот, а `JsonlEntry` отдельно решает, что реально рисуется.
Кроме того, `recentTip` допускает записи от последнего assistant до конца в
обход `entryIsVisible`, проверяя только `NON_RENDERING_ENTRY_TYPES`. Поэтому
точная причина текущего случая пока не доказана: это может быть новый
entry/subtype/attachment shape, один из `recentTip` bypass paths либо stale
derived/vnode cache. Исправлять произвольно выбранный вариант без dump нельзя.

До implementation нужен diagnostic, сохранённый кнопкой со stethoscope прямо
во время пустого состояния, и второй dump после самовосстановления той же
session. Уже существующий `DiagnosticButton` записывает store/drop summary,
`mergedCount`, `visibleMergedCount`, `visibleByType` и последние 40 visible rows;
в evidence также фиксируются точное local time + timezone, tab/session id,
было ли active streaming/tool burst/Agent Teams и происходили ли tab switch,
reconnect или compaction. Payload previews перед передачей redacted; tokens,
prompts и tool output не публикуются.

Если classification подтверждает predicate divergence, bounded fix должен
согласовать «занимает слот и рисуется», а не пополнять несвязанный deny-list.
Для другого доказанного boundary выбрать соответствующий fix. Tests строят окно из
более чем 150 строк каждого non-rendering/unknown/system/attachment/sidechain
shape, длинный live tool burst, stub→canonical hand-off и cache hit/miss. Для
непустой loaded session invariant: mounted tail содержит хотя бы последнюю
drawable conversation row; поток структурных событий не может циклически
переключать её на пустое окно. Windows gate держит новую session с активным
streaming и сериями user-tools минимум 10 минут: Console и Chat продолжают
обновляться, центральная лента не мигает и не исчезает.

До event trace BR-22 не объединяется с BR-06: BR-06 связан с update после tab
switch/reconnect и pointer activity, а текущий incident возникал периодически в
уже активной новой session. BR-22 нужно классифицировать до BR-16, потому что оба
будущих change PR затрагивают `JsonlViewer` render/window contract и иначе
создадут лишний конфликт или скроют регрессию друг друга.

### BR-23 — Make session-complete notifications transient and turn-scoped

**Status:** done (2026-12-25). Live Agent Teams pass on the pages of [KaminIDE 1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1): two background
teammates that ended 55 s apart gave one notice for each turn of the main chat, and two
reports within 2 s gave one. The notice closed by itself after about 8 s, stayed under the
mouse, and `Open` led to the right chat. The notes below are history.

**Fix and Windows gate (2026-11-13, kmaint2):** Change PR
[#834](https://github.com/dykamino-coder/gpui-kamin-ide/pull/834) merged as
`5d95419f` (transient host API, eight-second completion notice with `Open`).
Gate on the exact candidate `94ebd71c` passed for the notice itself: linear
countdown and automatic close at about 8 s, hover pause and resume of the
remaining time, `Open` closes the notice and returns the action. A real turn
ending in a background session also showed the notice on the candidate: it
counted down and closed by itself after about 8 s, while `main` without #834
kept it on screen. (The first report said no notice was shown; that was a
toast-detector error, corrected on 2026-11-13, and
[INC-2026-0113](runtime-issues/INC-2026-0113.md) is closed as invalid.)
Evidence:
[private](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/80c464106c2fbe98666a4cf7b92195af5cea9530/incidents/BR-23/evidence/2026-11-13-pr834-94ebd71c),
[correction](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/b93dacb6445fb1b7aec3298d5da7cc55c48b7fe1/incidents/BR-23/evidence/2026-11-13-correction-toast-shown).
Next step: verify the live Agent Teams case (one notice per main turn) on a
release that contains `5d95419f`; then close.

**Owner evidence intake (2026-09-08, TASK-009):** An August 21 screenshot shows at least five `Session finished` notifications with Open/dismiss actions; one tab label appears repeatedly. The owner reports that they do not disappear automatically. This is the existing BR-23 problem, so no duplicate INC task is created.

The still image establishes the stack, not its duration or whether repeated labels belong to one turn. Retain the existing transient/countdown contract, turn identity, suppression and sticky approval/elicitation exceptions. Include the supplied stack as a historical acceptance case alongside timer/hover-pause, Open/dismiss/timeout, repeated-event and multiple-turn scenarios.

Keep the confirmed source-defect status and all automated/Windows gates. No new root cause, fix or verification result is claimed by this evidence supplement.

Private evidence: [INC-2026-0036](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/43e0423311312f04242e1c8d8da2078f005cf88d/incidents/INC-2026-0036) (storage ID for this existing BR; not a second task). Registration author: @dvpetrochenko. Evidence supplement PR: [#84](https://github.com/dykamino-coder/gpui-kamin-ide/pull/84). Next step: change under BR-23 — Use the additional stack example in the existing transient and turn-scoped notification acceptance.


**Close-out audit 2026-09-06:** Reconnect/idle suppression уже частично существует, но
полного turn-scoped transient notification contract ещё нет. Следующий implementation PR
должен закрыть весь перечисленный duration/countdown/dedup lifecycle и Windows toast gate,
а не только повторно сослаться на PR #14.

**Status:** частично исправлено в Change PR (пачка `RV-2026-09-29`): повторы
внутри витка и потеря ответа хосту закрыты. ОТКРЫТО: тост завершения сам не
закрывается. **Dependency:** none. **Acceptance оставшейся части:** явный
контракт непрерывного тоста с кнопкой + Windows native-toast gate.
**Windows runtime merge gate:** required for the remaining functional fix.

**Implementation handoff (2026-11-13):** The remaining transient-notification
contract is prepared for review. `kaminide.window.showTransientMessage` forwards
an explicit bounded duration to the native toast; completion keeps its `Open`
action and uses an 8-second countdown. Plain VS Code action notifications remain
sticky. Webview notification duration is preserved. Automated regression tests
cover the API, routing, countdown options and hover-paused active time; existing
turn-deduplication tests remain applicable. **Next owner:** kmaint runs the exact
candidate Windows gate (countdown, automatic dismissal, Open, hover pause and
Agent Teams). No live pass or task close-out is claimed by this change.

**Регрессия 1.0.61 и её исправление (2026-09-29, живая проверка):** правило
«раз сервер показал, что умеет хуки, виток закрывает ТОЛЬКО хук» опиралось на
предположение, что вслед за любым состоянием из хука придёт и хук завершения
витка. В поле это НЕВЕРНО: `SessionStart` приходит из хука и взводит признак, а
завершение витка приезжает эвристикой заголовка OSC — и уведомление пропадало
насовсем. A/B на живом приложении, один сценарий (отправить запрос, сразу уйти
на другую вкладку, дождаться конца витка): на пакете 1.0.60 тост есть, на 1.0.61
нет, после исправления снова есть и ровно один. Источник состояния теперь решает
не «будет ли уведомление», а «сколько ждать подтверждения»: хук завершения —
прежние 500 мс, эвристический простой на сервере с хуками — 4 с, причём любое
возвращение в работу сбрасывает таймер, поэтому мигания внутри витка тоста
по-прежнему не дают. Автотесты пропустили регрессию, потому что кодировали то же
неверное правило; регрессионный тест добавлен.

**Живая приёмка клика (2026-09-29):** на настоящем тосте завершения клик по
`Open` переключает активную вкладку на сессию-владельца, и тост уходит — выбор
доезжает через `ShellEvent::ToastAction` → состояние → ответ хосту, и `null` его
не подменяет.

**Сделано (2026-09-29):**

* `SessionIdleTracker` получил признак `hookDriven`. Как только сервер показал,
  что умеет хуки жизненного цикла, виток закрывает ТОЛЬКО хук: эвристический
  простой из заголовка OSC по-прежнему отслеживается, но тоста не даёт.
  Мигания OSC посреди оркестрации Agent Teams больше не плодят уведомления до
  единственного `Stop` главного витка. Сервер без хуков работает как раньше —
  запасной путь сохранён и проверен отдельным тестом.
* Ответ ожидающему `shell.showMessage` перенесён из карточки тоста в состояние
  — единая точка. Раньше отвечали только клик по кнопке и по крестику, и тост,
  снятый любым другим путём, оставлял запрос висеть навсегда. Теперь
  окончательное снятие завершает запрос `null`, если ответ ещё не ушёл, а
  двойной ответ исключён.

**Осталось и ПОЧЕМУ не сделано в этом PR:** тост завершения должен сам
закрываться, сохраняя рабочую кнопку `Open`. Сейчас оболочка считает sticky
ЛЮБОЙ `shell.showMessage` с кнопками — и это соответствует VS Code, где
уведомление с кнопками ждёт решения. Значит непрерывность такого тоста требует
ЯВНОГО контракта KaminIDE поверх API, а не тихой подмены семантики
`vscode.window.showInformationMessage`: иначе вместе с тостом завершения
перестанут ждать решения elicitation и approval, которым ждать обязательно.
Расширению Bridge сегодня недоступен канал, способный попросить непрерывный
тост С кнопкой, — нужна отдельная поверхность API и её приёмка на Windows.
Потеря заявленного `duration: 6000` при маршрутизации через общий API — часть
той же оставшейся работы.

Screenshot 31 августа подтверждает, что `Session finished — Tab … is ready`
остаётся на экране без countdown. Это не modal и не случайная остановка timer:
Bridge вызывает `vscode.window.showInformationMessage(text, "Open")`, а native
shell классифицирует любой `shell.showMessage` с хотя бы одним action как
`sticky: true`. Поэтому для такого toast намеренно не создаётся 8-секундный
timer и countdown bar. Для сравнения, `Anthropic busy` идёт без action и shell
автоматически закрывает его через свои 8 секунд; заявленные webview `duration:
6000` при маршрутизации через shared notification API сейчас теряются.

Наблюдение «при Agent Teams уведомление может повторяться по мере завершения
агентов» не объясняется прямой обработкой `SubagentStop`: bridge status hook
явно считает его informational и не отправляет `session:activity`. Но найден
отдельный источник повторов внутри одного main turn. Server публикует и
авторитетные hook-driven состояния (`UserPromptSubmit`/`Stop`), и эвристические
OSC-title состояния; `handle-server-message.ts` передаёт в `SessionIdleTracker`
оба вида без `hookDriven`. Tracker не знает turn identity и после каждого
debounced `working -> idle` снова разрешает toast, если позже увидел новый
`working`. Поэтому OSC idle/resume blips во время orchestration способны
породить несколько `Session finished` до единственного main `Stop`. Точное
равенство количества toast числу subagents кодом не гарантировано, но повторное
срабатывание в одном turn разрешено и противоречит уже заявленному
hook-authoritative activity contract.

Fix не должен делать все notifications с actions transient: elicitation и
approval ожидают решения пользователя и обязаны оставаться sticky. Нужен явный
contract именно для completion toast: `Open` остаётся рабочим, toast сам
закрывается, а ожидающий `shell.showMessage` request при timeout завершается
`undefined/null` и не течёт. Idle notification создаётся не более одного раза
на завершение main turn; `SubagentStop` его не создаёт; после появления
hook-driven `UserPromptSubmit` эвристический OSC idle не завершает turn, а
hook-driven `Stop` завершает. Fallback для server без lifecycle hooks описывается
и тестируется отдельно. Существующие suppression для displayed active tab,
reconnect settle и закрытого tab сохраняются.

Automated tests покрывают: main turn с несколькими `SubagentStart/Stop` и OSC
idle/resume blips даёт один completion; два последовательных main turns дают по
одному; transient action toast отвечает host request на click, dismiss и
timeout; question/elicitation остаётся sticky; duration не теряется между
webview, extension host и shell. Windows gate проверяет countdown, автозакрытие,
`Open`, hover pause и отсутствие серии toast в живой Agent Teams session.

### BR-24 — Bound and reconcile lost webview invoke replies

**Close-out audit 2026-09-06:** Feature-local approval timeout PR #13 уже выполнен. Общие
pending/generation/cancellation/reconciliation guarantees остаются незавершёнными;
следующий artifact — bounded diagnostics по границам invoke и pump, с повторной проверкой
после BR-31. Timeout сам по себе не доказывает отсутствие повторной mutation.

**Close-out 2026-10-11:** the bounded diagnostic phase merged in
[#201](https://github.com/dykamino-coder/gpui-kamin-ide/pull/201) (`18a9be6`, not yet in a
published release) with its boundary/privacy/retention tests. Task stays open:
the post-merge production observation correlated with the BR-31 pump and the
later behavioral invoke/reconciliation fix with its Windows CEF gate are not done.

**Status:** confirmed incident; transport diagnostics merged (#201), observation and behavioral fix pending.
**Dependency:** PR #12–#16 влиты; BR-31 РЕАЛИЗОВАН и влит
([#147](https://github.com/dykamino-coder/gpui-kamin-ide/pull/147)) — путь
доставки, который он закрывал, больше не ждёт. Остаётся окончательная runtime
acceptance общего транспорта; из неё НЕ следует, что подтверждённый путь
доставки объясняет каждый случай зависшего ответа (см. ниже). **Acceptance будущего fix:** automated transport/lifecycle tests +
Windows CEF runtime gate.
**Windows runtime merge gate:** not required for the current bounded diagnostic phase; diagnostics alone do not assert a fix.
**Later functional fix gate:** required Windows CEF runtime merge gate. Before any behavioral implementation, restore the declaration above to `required` and provide exact-candidate runtime evidence; pending, teardown and reconciliation guarantees remain unaccepted.
**Diagnostic acceptance:** automated boundary/privacy/retention tests before merge; post-merge production observation by the deployment owner, correlated with native BR-31 pump evidence. Observation does not close BR-24 or satisfy the later functional gate.

Windows acceptance PR #13 воспроизвёл 3 раза из 5: mutating call
`hooks:set-plugin-approval` завершился host-side, approval store был записан и
sync залогирован, но соответствующий `invoke-reply` не дошёл до webview. Promise
остался в `pending` без deadline, а full-screen approval modal завис на
`Saving…`. PR #13 добавил только feature-local 15-секундный bound, возвращение
управления dialog и reconciliation через повторное чтение pending approvals.
Это сохраняет approval UI рабочим, но не исправляет общий transport: любой
другой `inv()` всё ещё способен ждать бесконечно.

INC-2026-0002 уже доказал starvation host→webview outbox из-за отсутствия
pump wake (BR-31), включая зависшие invoke replies. Не доказано, что этот path
объясняет каждый случай PR #13; BR-24 не закрывается как duplicate. После BR-31
нужно повторить исходный сценарий и проверить остальные boundaries.
Текущий код не различает `postMessage`
failure, hidden/disposed webview, renderer reload и reply, пришедший после
смены document generation. Поэтому задача не объявляет простое добавление
глобального timeout полным исправлением. Сначала нужны privacy-safe counters и
correlation по invoke id/channel, document generation и результату
`source.postMessage`, без args/result payload. Диагностика должна отличать
«handler не завершился», «reply send rejected/returned false», «renderer был
заменён» и «reply просрочен/неизвестен».

Transport contract обязан ограничивать каждый pending invoke и очищать его при
webview teardown/reload. Read-only idempotent операции могут повторяться только
по явной policy. Mutating operation после timeout нельзя слепо повторять:
запись могла состояться, как в #13, поэтому caller получает indeterminate
outcome и выполняет domain-specific read-back/reconciliation. Late/duplicate
reply не должен резолвить новый request с переиспользованным id или оставлять
утечку. Отдельно определяется UX для обычных panels и blocking dialogs.

Tests покрывают normal reply, handler reject, dropped/false `postMessage`,
renderer reload до reply, late и duplicate reply, pending cleanup и mutating
call с успешной записью при потерянном ответе. Windows gate повторяет
disposable approval scenario и несколько read-only invokes при tab switch,
hide/show, extension-host reconnect и CEF reload; ни один promise или modal не
остаётся бесконечно pending, а повторная mutation не выполняется автоматически.

**Prepared diagnostic phase 2026-10-09:** Three initial real renderer transport
fixtures failed without document/reply correlation. The paired extension and
webview now emit allowlisted `invoke-boundary` records into the existing bounded
`incident.log` (1 MiB × four retained generations, whole-record rotation). Fields
include boot, view, document/channel pseudonyms, invoke id, stage counter,
visibility and elapsed time. Selected static startup/approval channels are
named; other channels remain pseudonymous. Arguments, results, arbitrary
channel names and exception text are excluded.

Host stages distinguish receipt without handler completion, resolved/rejected/
unregistered handler, accepted/false/rejected postMessage and reply after
document replacement/view disposal. Renderer stages distinguish sent, received,
duplicate, unknown/other-document reply and document end. `reply-accepted`
means only that postMessage returned true, not native pump delivery or renderer
receipt. Document end is a best-effort signal; abrupt crash may omit it.

The actual BridgeHost router fixture proves a completed mutation with one false
reply send, handler-versus-send failures, and replacement during a pending
handler. A real rolling-log fixture proves privacy and retention under 14,000
records. No native pump code changes, timeout, automatic retry, cancellation or
reconciliation are introduced. Existing unresolved pending and other-document
settlement behavior is deliberately not claimed fixed by diagnostics.

Fix PR [#201](https://github.com/dykamino-coder/gpui-kamin-ide/pull/201) for this diagnostic phase. Status remains confirmed incident;
maintainer must correlate these records with the native BR-31 pump boundary and
repeat the original disposable Windows scenario before deciding the complete
bounded invoke/reconciliation policy. A later behavioral implementation retains
the required Windows gate. This PR is not field attribution or closure.

### BR-25 — Verify Agents view delivery and rehydration after reveal

**Close-out audit 2026-09-06:** Baseline завершён в #33, visibility lifecycle #21
подтверждён; partition #34 и replay staging #36 уже в `main`. Невыполнен только completion
pass после BR-31, без forced repaint, pointer, resize или повторного toggle; сохранить R6
и остальные исходные scenarios как evidence. BR-31 пока не реализован.

**Completion run 2026-11-13 (1.0.94, see BR-31):** the reveal-after-reap case was run 23 times without repaint, pointer, resize or toggle. Finished teammates are listed under `Completed` (2), not `RUNNING`. The BR-31 rows threshold failed in 5 of 23 runs, and the hide/show and tab-switch cases were not run. Completion stays waiting on the BR-31 residual.

**Status:** baseline done (INC-2026-0002); completion gate waiting.
**Dependency:** BR-31; BR-27 и BR-26 уже merged. **Acceptance:** instrumented
Windows Agent Teams runtime gate; новый fix PR создаётся только если симптом
сохраняется.

Исходная постановка до PR #21 (visibility gap уже исправлен; текущий
blocker — BR-31): Agents panel — отдельная `tools.html` CEF webview со своим `useBridgeListeners`
и собственной копией agent state. В KaminIDE 1.0.54 shell не сообщает exthost
обычные hide/show transitions этой view: `kamin:webview:viewState` отправляется
при creation/reap, но не при каждом уходе панели с экрана. Поэтому
`WebviewView.visible` может остаться `true`, `BridgeHost` не фиксирует
пропущенный hidden-view stream как stale и reveal не обязан вызвать
`resyncActive()`. PR #21 добавляет недостающий visibility lifecycle, однако он
не меняет Agents state machine и сам по себе не заявляет этот инцидент
исправленным.

Скриншоты подтверждают потерю актуального представления, но без event trace не
доказывают, что visibility gap — единственная причина первоначально пустой
панели. После #21 нужно в одной session:

1. запустить не менее двух teammates при скрытой Agents panel;
2. открыть панель во время их работы и получить все `running` rows без движения
   мыши, повторного toggle и ожидания reap;
3. повторить hide/show, tab switch и открытие старой session с завершёнными и
   работающими агентами;
4. записать только bounded metadata: view id/visibility, resync generation,
   `jsonl-status` replay start/complete, число agent lifecycle rows по batch и
   итоговые counts без prompts, reports и tool payloads.

Если после #21 running rows всё ещё отсутствуют, отдельный implementation PR
локализует потерю между host cache, Agent view fan-out и parser generation. До
этого добавлять произвольный polling или повторный replay по timer нельзя.

**Baseline result (2026-09-03, `origin/main` 8a1e6f9, INC-2026-0002).** Gate
выполнен с двумя teammates при скрытой панели, hide/show, tab switch,
пересозданием после reap и открытием старой session после перезапуска
приложения; записаны только bounded metadata. Потеря локализована не в host
cache, fan-out или parser generation, а в shell delivery pump: кадры доходят
до per-view outbox, но страница забирает их только на тике насоса
перерисовки, который просыпается лишь по кадру CEF — см. BR-31. Visibility
lifecycle #21 работает. Отдельно подтверждено, что завершённые teammates
остаются `RUNNING` в live и после replay (BR-27). Completion gate повторяется
после BR-31, BR-27 и BR-26 по процедуре R6 из INC-2026-0002.

### BR-26 — Publish Agent replay state atomically

**Close-out audit 2026-09-06:** PR #36 присутствует в `main`, replay-generation tests
повторно прошли. Исторический Windows gate использовал forced repaint только для обхода
BR-31: это proof атомарного snapshot после доставки, но не proof своевременной доставки.
Последнее остаётся BR-25 completion.

**Status:** done, implementation merged в PR #36; Windows CEF gate 2026-09-03 (INC-2026-0002, evidence addendum): sampler DOM каждые 50 мс; при hide/show resync с двумя running teammates (два цикла `replayComplete false→true`) ни одного изменения DOM — rows не исчезали и не перестраивались; после reap+reveal новый renderer сразу показал полный snapshot (`Active 2/Completed 8`, затем `0/10`) без пустого или частичного состояния; завершения пришли двумя согласованными update. Насос доставки будился принудительной перерисовкой чата (BR-31 workaround).
**Dependency:** BR-25 baseline и BR-27 (done); повторная проверка BR-25
ждёт BR-31. **Acceptance:** automated replay-generation tests + Windows CEF
runtime gate.

Исходный дефект до PR #36 (исправленный path описан в **Fix** ниже):
каждый `replayJsonlToRenderer()` сначала отправлял
`jsonl-status { replayComplete:false }`. Agents listener немедленно удаляет
`tabAgentTrees[tabId]`, после чего до 4 500 cached rows приезжают yielding
chunks по 150. `AgentsToolPanel` не проверяет `tabJsonlLive` и рендерит дерево
после каждого частичного batch. В результате уже отображавшийся список может
стать пустым, затем показать только раннюю часть replay и ещё раз перестроиться
после `replayComplete`. Комментарий в `buildAgentTreeNodes()` о том, что panel
не показывает промежуточный replay, относится только к sidebar tree и не
выполняется самой `AgentsToolPanel`.

Реализованный контракт требует generation-scoped staging state: replay собирается отдельно,
а опубликованный snapshot меняется атомарно только после соответствующего
`replayComplete`. Во время resync panel сохраняет последний согласованный
snapshot либо показывает один явный loading state, но не чередует empty/partial
lists. Более старый или прерванный replay не может опубликоваться поверх нового;
live entries, пришедшие на границе, не теряются и не удваиваются.

Tests покрывают cold hydration, resync при двух running agents, 10 завершённых
agents, несколько chunks, live entry между последним chunk и completion, два
перекрывающихся replay generation и empty genuine session. Windows gate
повторяет последовательность четырёх скриншотов: panel не мигает, running rows
не исчезают, а завершённая history появляется одним согласованным update.

**Fix.** `signals/agent-replay.ts` держит replay per tab как generation-scoped
staging: `jsonl-status { replayComplete:false }` открывает поколение и больше
не удаляет опубликованное дерево, все `jsonl-entries` до `replayComplete`
копятся в staging, а на completion snapshot строится один раз из записей,
упорядоченных `orderEntries()` (chunks приходят newest-first), и публикуется
одной заменой `tabAgentTrees[tab]`. Устаревшее поколение (новый replay начался
раньше) не публикуется; live entry, пришедшая на границе, входит в тот же
snapshot ровно один раз; закрытие таба сбрасывает staging. Panel во время
resync показывает последний согласованный snapshot.

### BR-27 — Derive Active and Completed from one lifecycle partition

**Close-out audit 2026-09-06:** PR #34 присутствует в `main`, partition/parser tests
повторно прошли. Windows counts/rows/lifecycle evidence сохраняет силу для доставленных
событий; forced repaint workaround не закрывает BR-31 и BR-25 completion.

**Status:** done, implementation merged в PR #34;
Windows Agent Teams gate 2026-09-03 (INC-2026-0002, evidence addendum): три teammates (sleep 20/75/45 с) завершались в порядке alpha3 → gamma3 → beta3; вкладки показывали `Active 3/Completed 5` → `2/6` → `1/7` → `0/8` во время работы, сразу после завершения, после cleanup 5 с и после reap+replay без дублей; badge всегда равнялся числу rows. Насос доставки будился принудительной перерисовкой чата (BR-31 workaround).
**Dependency:** BR-25 baseline (done); BR-26/#36 уже merged поверх этого snapshot.
**Acceptance:** automated state/renderer tests + authenticated Windows Agent
Teams gate.

Исходный дефект до PR #34: `AgentsToolPanel` использовал разные правила
для badge и содержимого (текущая partition описана в **Fix** ниже):

- `activeCount` считает только `status === "running"`;
- вкладка `Active` рендерит всех members команды, пока сама команда не
  `disbanded`, и все standalone rows независимо от agent status;
- `completedCount` не считает terminal members активной команды;
- `scheduleCleanup()` лишь через 5 секунд переносит `done/error/terminated` из
  live tree в `tabAgentHistory`.

Это точно объясняет состояние `Active 0` с семью `DONE` rows и их последующий
переезд в `Completed`. Fix вводит одну derived partition над одним snapshot:
каждый agent текущей session находится ровно в одном из `Active` или
`Completed`; badge равен числу реально отрисованных rows; terminal agent
появляется в `Completed` сразу, а cleanup меняет только storage/retention и не
видимую классификацию. `done`, `error`, `terminated` и disbanded team сохраняют
различимые labels; повторный replay не дублирует rows.

Fixtures обязаны проходить через реальный wire projection. Сейчас server
`leanEntries()` удаляет весь `toolUseResult`, хотя agent parser читает из него
bounded lifecycle status и completion counters. Это отдельная подтверждённая
contract inconsistency, но не доказанная причина данных скриншотов. Исправление
не должно возвращать тяжёлый duplicate payload целиком: нужен либо узкий
lifecycle DTO для Agent/Task, либо parser, основанный только на полях, которые
действительно сохраняются на wire.

Runtime evidence (INC-2026-0002): в Windows gate завершённые teammates
остались `RUNNING` (`Active 2`, `Completed 0`) и в live, и после replay через
27 минут; wire entries содержали только `Agent` tool_use без terminal signal.
Fix обязан закрывать lifecycle по полям, реально присутствующим на wire.

**Fix.** Причина «RUNNING навсегда» была не в wire projection, а в parser:
`parseAgentEntries()` выходил из итерации (`continue`) для user-записей со
строковым `content` — именно так CLI пишет `<teammate-message>` с
`idle_notification`/`shutdown_approved` и `<task-notification>` background
agent'ов, поэтому terminal signal никогда не применялся. Теперь строковые
записи разбираются; synthetic-запись teammate, созданная уведомлением,
пришедшим при replay раньше своего `Agent` tool_use, сливается в основную
запись вместо перезаписи на `running`. `AgentsToolPanel` строит `Active` /
`Completed` из одной derived partition (`signals/agent-partition.ts`):
агент ровно в одной вкладке, badge равен числу отрисованных rows, terminal
agent попадает в `Completed` сразу, cleanup через 5 с меняет только
storage (tree → history) и не видимую классификацию. Fixtures тестов повторяют
wire-формы из INC-2026-0002 без `toolUseResult`.

Automated tests покрывают running→done/error/terminated, idle notification,
`teammate_spawned`, disband, cleanup before/after 5 seconds и repeated replay.
Invariant после каждого update: `Active badge === rendered active rows`,
`Completed badge === rendered completed rows`, пересечение множеств пусто.
Windows gate запускает несколько teammates, завершает их в разном порядке и
проверяет вкладки во время работы, сразу после завершения и после cleanup.

### BR-28 — Measure sidebar geometry during session hover

**Close-out audit 2026-09-06:** Diagnostic outcome #35 / INC-2026-0003 сохраняется:
sibling reflow не воспроизведён в семи проверенных случаях при scale 1.25 и наличии
scrollbar. Это не универсальное доказательство всех layouts; варианты без scrollbar и
повторной truncation label этим artifact не покрыты. При новом расхождении нужен новый
paired evidence, а не фиктивный layout fix.

**Status:** closed — not reproduced в проверенной матрице (INC-2026-0003, paired artifact
2026-09-03). **Dependency:** none. **Acceptance:** отдельный bounded Windows
GPUI evidence artifact, не speculative functional PR — выполнено.

Screenshot 2 сентября показывает session actions pill у `Front-Back для
проект...` и визуально отличающийся промежуток перед `35 inactive sessions`.
Source не подтверждает, что fly-out добавляет место в sessions list:

- `overlay_pill()` рендерится в отдельном overlay window как `absolute`;
- `anchor_probe()` также `absolute` и не должен участвовать в layout строки;
- session row имеет фиксированную высоту 24 px, а контейнер sessions — постоянный
  gap 2 px;
- inactive toggle всегда имеет собственный left padding 18 px, chevron 12 px и
  gap 6 px, поэтому его label по дизайну начинается правее session label;
- единственное hover-driven изменение внутри layout — unpinned `pin_btn()`,
  который раскрывается с width 0 до 20 px и перераспределяет горизонтальный
  бюджет только hovered row.

По одному screenshot нельзя отличить реальный vertical reflow от постоянного
indent, изменения truncation/time/pin allocation или GPUI flex regression.
Исследование снимает paired bounds без движения/scroll между кадрами: session
row, label, time, pin, group sessions container, inactive toggle, scroll
viewport, `anchor_probe` и overlay pill — до hover, на hover и после leave.
Evidence фиксирует logical/physical px, DPI, sidebar width, scrollbar presence,
open/pinned state и положение строки у нижней границы viewport. Матрица включает
pinned/unpinned, open/inactive, с/без scrollbar и несколько project groups.

Если sibling bounds не меняются, задача закрывается как optical/expected indent
с документированным сравнением; произвольная правка padding запрещена. Если
меняются — отдельный change PR локализует первый ancestor с изменившимся
height/y и добавляет regression probe. Этот incident не объединяется с BR-29
без такого evidence: общий hover subsystem ещё не доказывает общую layout cause.

**Result (2026-09-03, INC-2026-0003).** Paired main-window frames до hover /
на hover / после leave (hover через probe `WM_MOUSEMOVE`, без pointer и
scroll; overlay-окно с pill в кадр не входит) для семи случаев: open
unpinned, pinned, active у нижней границы viewport, plain open, inactive row
в раскрытой группе и сам inactive toggle; scrollbar присутствует, 15 project
groups, scale 1.25. Во всех случаях между before и hover менялась только
полоса самой hovered row (раскрытие pin 0→20 px, highlight), ни одна полоса
выше или ниже не сдвинулась, after-кадр равен before. Sibling bounds не
меняются — задача закрыта как optical/expected indent; padding не правится,
BR-29 идёт без sibling-layout fix.

### BR-29 — Make hover-to-rename transition atomic

**Keyboard fix and Windows gate (2026-11-13, kmaint2):** Fix PR
[#839](https://github.com/dykamino-coder/gpui-kamin-ide/pull/839) merged as
`a60ef903`. The first live run found that after leaving rename by Enter or
Escape focus stayed on the removed input, so Tab did nothing until a click; the
same PR now returns focus to the session row (`modal_focus_return`) with a
regression test. Gate on the exact candidate `ff6cd87a` passed: Tab 80/80 and
Shift+Tab move the ring, F2 then typing then Enter commits and persists, Escape
writes nothing, focus returns to the row. Evidence:
[private](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/39340670ce86ec5db37605e7291f3d2433de11e7/incidents/BR-29/evidence/2026-11-13-pr839-ff6cd87a).
Remaining: scroll/session change during the transition and BR-28 bounds, then
a check on the installed release that contains `a60ef903`.

**Verification 2026-11-14 on the published 1.0.97 (kmaint2): remainder passed.** The pointer
hovered the row for real, which showed the pill, and F2 started the rename.
- Wheel scroll right after F2: the pill is gone, and the input moves with the list. Only a
  neighbour row shows its pill afterwards. Escape returns focus to the row.
- Session switch right after F2: no pill, and the input stays in place, uncovered. The renaming row
  shows no pill on hover. Escape returns focus to the row.
- BR-28 paired bounds: idle → hover and idle → rename change only the hovered row's band and the
  list scrollbar thumb. A status-dot animation of another row changes without hover too.
- [Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/da2ff1baa6d9308e96158522ec94e22c9ee2f29f/incidents/BR-29/evidence/2026-11-14-transition-1.0.97).

**Status:** done — the full acceptance list of this card passed on 1.0.94–1.0.97.
**Next step:** none.

**Close-out audit 2026-09-06:** В [PR
#37](https://github.com/dykamino-coder/gpui-kamin-ide/pull/37) явно указано, что probe не
измеряет input focus. Helper и id-scoped anchor уже merged, но invariant «input сразу
имеет focus» не подтверждён. Maintainer с настоящим Windows UI проверяет F2, fly-out и
double-click, фактический focus/typing, Enter/Escape/blur и соседний hover/click с bounds
из BR-28. Probe-вызов BeginRename и state tests не заменяют keyboard/hitbox path; задача
возвращена в `verify`.

**Verification 2026-11-13 (KaminIDE 1.0.94, copy profile, kamin-probe) —
partial pass.** Private evidence: [BR-29 run](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/c147ec55a1d9e328d5cd7bd6bb15d356a8d2f0fa/incidents/BR-29/evidence/2026-11-13-br29-1.0.94).
Passed on the real pointer/WM_CHAR path:

- hover of the row → fly-out pill over the sidebar edge; hover of the pencil keeps
  the pill and shows `Rename`;
- pencil click → the pill disappears, the input replaces the name with the whole
  name selected; typed text replaces it at once (the input has keyboard focus);
- Escape → cancel, the old name stays and nothing is saved;
- click outside (into the chat) → blur commits; the new name is shown and persisted
  in `sessions.json`;
- double-click → the row becomes active, the input opens selected and without the
  pill; blur commits again.

Not covered: Enter commit and F2. kamin-probe sends keys only via `SendInput`
after `SetForegroundWindow`, which takes over the owner's screen. A screen-free
gate needs an in-process probe keystroke command (gpui `dispatch_keystroke` into
the window). Also not covered: scroll and session change during the transition,
and the paired BR-28 bounds. Status stays `verify` for these steps only.

**Keyboard run 2026-11-13 (probe `keystroke` from #830, no OS input).**
[Private evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/6a9f9e03865be05e1e15cf4423ec47f82734abc7/incidents/BR-29/evidence/2026-11-13-keys-830).
F2 on a focused session row opens the input with the name selected and no
pill; Escape cancels. **Enter does not commit:** `startup.rs` binds `enter` to
`actions::PressEnter` in `Root && !webview`, and the `PressEnter` handler in
`state/handlers.rs` has no rename branch but still consumes the key. The
`on_key_down` in `ui/sessions/rename_row.rs` that sends `CommitRename` never
sees Enter. Escape works because `CloseOverlay` has a `renaming_session`
branch. Next step: change — give `PressEnter` a rename branch that sends
`CommitRename` (the same as blur), with a keymap-level test that Enter in the
rename input commits. Owner: the executor the lead assigns. Scroll and session
change during the transition and the BR-28 bounds remain `verify`.

**Keyboard follow-up 2026-11-13 — source regression reproduced.** The root
`enter` binding consumes the key before `rename_row` receives `on_key_down`,
but `PressEnter` had no rename branch. It now queues `CommitRename` after the
existing overlay branches. Root `Tab`/`Shift+Tab` bindings now call GPUI focus
traversal; the `webview` context keeps its own keyboard path. GPUI TestPlatform
tests exercise the startup keymap and actual Root handlers with the rename input
and focus-ring tab stops: Enter commits once, Escape cancels, and all 80 Tab
presses move the visible focus ring. Both regressions fail on the old handlers
and bindings. These tests do not accept the live Windows keyboard/focus gate;
kmaint must verify the exact fix candidate and the remaining scenarios above.

**Status:** implementation merged в PR #37; reopened for verification.
Частичный Windows GPUI gate 2026-09-03 (INC-2026-0003, evidence addendum): hover строки → overlay `hover_pill`; BeginRename через probe (путь fly-out/контекст-меню/F2) при ещё hovered строке → overlay states пусты, инпут `session-rename-input` на месте; повторный enter на переименовываемую строку пилюлю не возвращает; hover соседней строки во время rename показывает её пилюлю и убирает по leave; double-click тоже открывает rename без пилюли; paired bounds по процедуре BR-28 на этой сборке: меняется только полоса hovered row. Фокус инпута probe не измеряет (не менялся). Merge стал
возможен после PR #40 (зелёный Rust-gate на `main`).
**Dependency:** paired baseline из BR-28 (INC-2026-0003, done).
**Acceptance:** automated state/geometry tests + Windows GPUI sidebar gate.

До PR #37 переход в inline rename не владел teardown hover actions
(описанный ниже path исправлен helper-ом в `main`):

- `ShellEvent::BeginRename` закрывал только `session_menu`, ставит
  `renaming_session` и создаёт input, но не очищает `hover_pill`,
  `hover_pill_anchor`, `hover_pill_panel` или generation;
- rename branch в `session_row()` возвращается до установки `on_hover` и
  `anchor_probe`, поэтому заменённый hovered node может не прислать leave;
- process-global `pill_anchor()` хранит последнюю геометрию как unscoped
  `Option<[f32; 4]>` и сам не очищается при исчезновении anchor;
- passive overlay продолжает рисовать actions, пока одновременно сохранены
  `hover_pill` и старая anchor geometry. Общий mouse-down dismiss уменьшает
  частоту проявления, но не покрывает F2, double-click, замену node и ordering
  capture/target events как явный контракт rename.

Fix вводит один state transition helper: перед `BeginRename` он инвалидирует
pending close generation, очищает оба hover sources и связанную geometry, затем
показывает input. Anchor geometry становится id/generation-scoped либо явно
сбрасывается вместе с state, чтобы координаты одной строки нельзя было
использовать для другой. Rename не зависит от случайного `mouseleave` или
глобального mouse-down listener.

Полная acceptance должна покрывать rename из fly-out button, double-click и F2 после anchor hover и
panel hover, delayed leave предыдущего node, cancel/commit/blur, смену session и
scroll во время transition. Invariant: при `renaming_session = id` для `id` нет
actions overlay и stale anchor; input не перекрыт, не обрезан pill hitbox и
сразу имеет focus. Windows gate повторяет оба screenshot-сценария и отдельно
сверяет bounds из BR-28 до/после fix.

**Fix.** `state/rename_transition.rs` — один helper `RootView::begin_rename()`:
сначала `dismiss_hover_pill()` (оба hover source, generation+1, сброс
geometry якоря), затем `renaming_session`/инпут; все входы (fly-out кнопка,
double-click, F2, контекст-меню, probe) идут через него. Hover-enter для
переименовываемой строки игнорируется до commit/cancel. Якорь пилюли
(`ui/sessions/anchor.rs`) стал id-scoped: `PillAnchor { id, bounds }`,
overlay рисует пилюлю только по `anchor_for(hover_pill)` и никогда для строки
в rename. `DismissHoverPill` использует тот же teardown.

### BR-29A — Keep the keyboard focus ring visible inside clipped containers

**Child of BR-29 (registered 2026-11-13, kmaint2, lead-directed):** During the #839 gate the
keyboard focus ring was cut off on session rows and on tab chips. Source:
`crates/shell/src/ui/focus_ring.rs` draws the ring as an absolute overlay 4 px
outside the element, and the row list and the tab strip clip their children, so
the outer part of the ring is not painted. **Status:** confirmed by source and
live. **Fix PR:** [#853](https://github.com/dykamino-coder/gpui-kamin-ide/pull/853)
(prepared by the Codex `cxinc` worker). Windows gate on its exact head
`95ebe50f` passed: full rings on the first and last tab chips and on the first,
a middle and the last session rows, while 1.0.95 clips or hides them; only ring
pixels differ. Evidence:
[private](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/58f2ce8723fed6be4e49599b29733870bc340ca3/incidents/BR-29/evidence/2026-11-13-pr853-95ebe50f).
#853 merged as `93dddd3b`. **Status:** done. On 2026-11-13 the check on the installed KaminIDE 1.0.96 (release commit `a7893294`) with the official 6.3.173 image passed: a full ring on each of the 11 tab chips, including the active chip at the right edge, and on the first, fourth and last session rows ([evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/af5ee6f82f48702cdfaba2b5e386be9c3ec517c3/incidents/BR-29/evidence/2026-11-13-installed-1.0.96)).
**Acceptance:** a layout/paint test that the ring bounds
stay inside the clip of a row and a tab chip; then a Windows gate that the ring
is fully visible on a row, a chip and their first/last items. **Windows runtime
merge gate:** required; owner `kmaint2`.

**BR-29A candidate (2026-11-13, cxinc):** The focus-ring overlay now sits 2 px
inside the focused element and reduces its corner radius by that inset. It
keeps the existing element sizes and keyboard-only modality. Two paint
regressions render the production session rows and tab chips in tight clipping
containers, focus their first/middle/last items and check the ring bounds and
all four painted sides. Both fail on the previous outside overlay; the fixed
focus suite passes 5/5 and the shell suite passes 194 tests (1 ignored).
This is automated paint evidence, not the required live Windows gate: `kmaint2`
still checks the complete ring on actual rows/chips including first/last items
on the exact published candidate. Status remains **verify** pending that gate.

### BR-29B — Scroll the session list to the keyboard-focused row

**Child of BR-29 (registered 2026-11-13, kmaint2, lead-directed).** Found during
the BR-29A check on the installed KaminIDE 1.0.96 with the official
`6.3.173` image. Tab moves the keyboard focus (and its ring) to a session
row that is outside the visible part of the scrolled session list, but the
list does not scroll. The focused row stays off screen until the list is
scrolled by hand; the ring was seen only after a manual scroll
([evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/af5ee6f82f48702cdfaba2b5e386be9c3ec517c3/incidents/BR-29/evidence/2026-11-13-installed-1.0.96), `row-last-side.png`). Browsers scroll a focused element
into view on `focus()`.

**Source:** `crates/shell/src/ui/sessions_list.rs` builds the list with
`overflow_y_scrollbar()` and no external scroll handle, and
`crates/shell/src/ui/focus_ring.rs` only paints the ring; nothing moves the
scroll offset when the focus changes.
**Status:** done: #875 merged (`abf6885c`) with the automated acceptance below and published in KaminIDE 1.0.97 (ancestry checked 2026-11-14). **Fix PR:** [#875](https://github.com/dykamino-coder/gpui-kamin-ide/pull/875): a keyboard focus move records the painted bounds of the focused row, and the session list scrolls by the smallest offset that shows it; the GPUI test fails without the scroll call.
**Dependency:** none.
**Acceptance:** a shell test that tabs to a row below and above the visible
part of a scrolled session list and checks that the row ends up inside the
list viewport (fails on the current code), plus no scroll change when the
focus moves by mouse or stays on a visible row. Automated acceptance is
enough: the behavior is shell layout state that the GPUI test window
reproduces.
**Windows runtime merge gate:** not required.
### BR-30 — Keep incident-log records atomic across rotation

**Status:** done. Implementation PR #31 и Windows filesystem gate PR #47
находятся в `main` (проверено fetch после merge). Record-aware
`RollingLogWriter.writeRecord` используется emitters в `incident-log.ts`;
BR-02 разблокирован для сбора evidence.
**Dependency:** none. **Acceptance:** automated filesystem/rotation tests —
rotation boundary внутри ASCII и multibyte records, поколения читаются по
отдельности, oversized record заменяется bounded marker `record-dropped`;
Windows smoke проверяет только запись и чтение логов и не требует доступа к
закрытому marketplace.

Остаток приёмки закрыт 2026-09-06: workflow `incident-log-checks.yml`
выполнил существующие `incident-log.test.ts` и `rolling-log.test.ts` на Windows
runner / Node 22.23.2, **12/12 PASS**. Проверены реальные временные файлы,
rotation/restart, чтение каждого поколения, ASCII/UTF-8 и oversized marker.
[PR candidate run](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/34030125517)
проверил `53bbcb5` (head `2c7584b` + base `818ae083`);
[post-merge run](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/34030247540)
повторил gate на `main` `686cc92b6c935e8ffb2416cf7b3b6f22c6f19ba2`.
Это filesystem acceptance BR-30; UI и BR-02 memory envelope им не проверяются.

Исходный дефект до PR #31: `RollingLogWriter.write()` строго заполняет
оставшиеся байты текущего файла и
только затем выполняет rotation. Для raw `host.log` это ожидаемый bounded
streaming contract, но все writers `incident.log` передают целую строку
`[incident] <json>\n`. Если свободного места меньше длины такой строки, начало
record остаётся в `.1`, а окончание попадает в новый `incident.log`; ни один
fragment больше не является валидной JSONL-записью. До PR #31 дефект воспроизводился
с `maxBytes = 32`: rotation boundary проходит внутри одного JSON
record. Прежние tests проверяли byte cap на произвольных chunks; PR #31 добавил
проверку атомарности structured records и UTF-8 boundary.

Fix сохраняет текущий byte-bounded `write()` для raw stream и добавляет
record-aware path для incident events. Если bounded record помещается в пустое
поколение, но не помещается в остаток текущего, writer сначала выполняет
rotation, а затем записывает record целиком. Поведение для record больше
`maxBytes` задаётся явно и не ослабляет retention cap; все incident emitters
используют один новый path.

Tests ставят rotation boundary внутри ASCII и multibyte records, читают каждое
сохранённое поколение отдельно и подтверждают, что каждая непустая строка имеет
полный `[incident] ` prefix, валидный JSON и корректный UTF-8. Отдельно остаются
зелёными текущие raw-chunk, retention и restart tests.

BR-23–BR-30 первоначально заведены docs-only. Реализации BR-26/27/29/30
впоследствии merged; актуальные результаты и остатки приёмки приведены в
карточках выше. Agents track не предполагает данные из другой session.

## Verified PR boundary (2026-09-06)

Исходный snapshot: `origin/main` `818ae083`, открытых PR и GitHub Issues нет.
Все BR-карточки сверены с main и историей PR. BR-30 verification PR #47 затем
merged как `686cc92`; fetch подтвердил дерево и зелёный post-merge Windows run.
Итоговые evidence и команды — в
[`docs/runtime-closeout-2026-09-06.md`](../../docs/runtime-closeout-2026-09-06.md).

Старые PR body описывают свои исторические ограничения; следующие карточки
сохраняют их результат и явно выделяют незавершённую приёмку. PR #25 закрыт без
merge; допустимое private evidence остаётся в INC-2026-0001. PR #21 не является
proof полного исправления Agents UI: BR-25 baseline выполнен, BR-27/#34 и
BR-26/#36 merged, completion зависит от BR-31.

## Scheduling constraints

Текущая пачка и состояние каждой задачи определены в `RUNTIME_EXECUTION.md`.
Ниже остаются только отношения между tracks; отдельный нумерованный scheduler в
этом файле больше не ведётся, чтобы два списка не расходились.

- Agent Teams UI: #21, BR-25 baseline, BR-27/#34 и BR-26/#36 выполнены;
  BR-31 → BR-25 completion; BR-15 после этого и live acceptance BR-09;
- long session: BR-01 и BR-30 выполнены → BR-02 → BR-03;
- history UI: BR-22 classification → BR-16; BR-06 повторяет исходные
  no-pointer сценарии после BR-31, отдельный fix только при оставшемся дефекте;
- native attention: BR-11 → BR-07;
- analytics: BR-20 отдельно от BR-21, затем bounded BR-21 child PRs по
  утверждённому metric contract;
- deployment skills: BR-12; BR-13 ждёт отдельного подтверждения migration и не
  выполняет destructive container cleanup.
- native sessions sidebar: BR-28 paired geometry capture → BR-29; отдельный
  layout fix создаётся только если BR-28 докажет sibling reflow.

BR-04, BR-08, BR-17, BR-19, BR-23 и BR-24 не образуют общую строгую
цепочку. Они не смешиваются в один PR и перед началом повторно проверяются на
file overlap с уже открытыми branches.

Каждый PR остаётся change PR без version bump. Release и production rollout
выполняются отдельно по `CONTRIBUTING.md`.

### BR-31 — Wake the webview delivery pump on host posts

**Close-out audit 2026-09-06:** `web::deliver()` в `crates/shell/src/web/mod.rs` всё ещё
ставит `PULL_PENDING` без wake; `pump.rs` flush зависит от repaint tick. PR #34/#36 не
меняли этот path. Нужен отдельный event-driven implementation PR, unit wake test и Windows
R6 ≤ 1 s; в этой ревизии functional code не пишется.

**Status:** implementation PR #147 merged; Windows R6 acceptance ещё не
подтверждена. CI job на Windows не запускает CEF-сценарий. Подтверждён
source defect (INC-2026-0002). **Dependency:** none; BR-25 completion зависит
от R6. **Acceptance:** automated test на wake без кадра + Windows CEF runtime
gate (reveal без pointer).
**Windows runtime merge gate:** required.

**Verification 2026-11-13 (batch `RC-2026-11-13-KAMIN-BRIDGE`): failed on the rows
threshold, starvation not reproduced.** Candidate: installed KaminIDE 1.0.94
(`kaminide-v1.0.94`, contains #147), a copy of a working profile, server container
from `main` `584b5616`. Driven only through kamin-probe: no pointer, keyboard, resize
or forced repaint. 23 runs of R6: a two-teammate team finishes, Agents is hidden by
another container in the same slot until its renderer is reaped (21–22 s), then it
is revealed.
- Without any input, rows (`Completed 2`) appeared in 23 of 23 runs, and every
  invoke reply took 18–659 ms.
- Rows were present 1 s after load in 18 of 23 runs. In the other 5 the
  placeholder was still shown at 1.2–1.4 s; rows came by 3.5–4.3 s in four runs
  and by about 23 s in one.
- The slow runs are the ones where the view became live late (240–380 ms after
  reveal instead of ~105 ms).

Evidence:
[private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/e13d43464824d7c0ead8df6dfbf8b0af0d6a2c51/incidents/INC-2026-0002/evidence/2026-11-13-br31-r6-1.0.94).
Status stays `verify`. Next artifact: research, owner maintainer. Trace for a late-live
reveal when the resync frames enter the outbox, when the page first calls
`__kaminPull()` and when the rows render. Only then decide whether a bounded fix
is needed; no forced repaint or timer. BR-24 and BR-25 completion keep this as
their prerequisite.

**Research 2026-11-13 on the published 1.0.96 (kmaint2): one outbox stall caught,
layer not yet named.** 120 R6 reveals were run on the installed 1.0.96 with the
official `6.3.173` image, driven only through kamin-probe. Each run read the page
timeline (navigation timing and the `/__pull/<view>` fetches from Resource
Timing). When rows were missing at 1 s, the run fetched the outbox from the page
itself.
- Accelerated, healthy machine: rows by 1.1 s in 74 of 75 reveals. In the other
  (batch 3, run 21) the page loaded late (`load` 652 ms against about 190 ms).
  It pulled 6 times up to 895 ms and then not again. At 1412 ms there were no rows,
  and the outbox held **4 pending messages**. Handing them to the page rendered the
  rows by 1823 ms, and its pulls resumed. Host messages therefore waited in the
  shell outbox for at least about 0.5 s with no pull reaching the page. No page
  fetch started between 896 and 1442 ms, so the page's pull chain was not blocked
  on a request.
- Other slow runs were not app defects: a machine-wide stall of about 121 s
  (the app's diag ticks and the external dwm watcher both skipped), and its
  aftermath. Software mode (after that stall) had one similar case (3 pulls by
  0.3 s, then none, no rows at 7 s); there, the outbox was not checked.
- The native counters `wake/pull-pending` and `pull/dispatched` are global per
  second. They cannot tell an undispatched pull from a dispatched
  `execute_java_script` that never ran in the page.
[Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/4d85e6badc887a728cf5a5037c906413ad4c2a81/incidents/INC-2026-0002/evidence/2026-11-13-br31-r6-1.0.96).
**Next step (bounded, owner kmaint2):** add per-view delivery diagnostics to the
existing `[views]` line: pending outbox batches and the age of the oldest one,
the last `mark_pull_pending`, the last `pull/dispatched` and the last
`take_all` for that view. Then repeat R6 until a stall is caught and fix the
named layer. No forced repaint or timer.

**Research 2026-11-14 with per-view outbox diagnostics (kmaint2, #878 candidate):
the stalled layer is the UI thread, blocked in the diagnostic log append.**
- Candidate: the installed 1.0.96 with the shell from #878 (`[outbox]` lines, delivery
  unchanged). 45 R6 reveals; 23 of 24 valid reveals in the second batch had rows by 1.1 s.
- Apart from hidden views, every `[outbox]` stall listed all live views at once, with the
  pull requested (`mark`) after the batches arrived but no `dispatch` since: the pump task
  did not run.
- In 28 of 33 stalls the 4 s before it contain a 0.6–11.6 s gap between the `[cef]` and
  `[why]` lines of one diag report. Both are written by one synchronous call on the UI
  thread; between their timestamps the only blocking work is appending the `[cef]` line to
  `diag.log` (three size checks, open, seek, write, close). Process CPU time stays low over
  such intervals, so the thread waits rather than computes. The installed 1.0.96 shows the
  same gaps (22 over 200 ms, max 11.8 s).
- Not established: whether the wait is the disk itself or an on-access scan of the
  just-closed log file. Either way, file I/O on the UI thread stalls delivery and painting.
[Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/6d72ace4667c2c604219c2e9abe3d3f922d563c3/incidents/INC-2026-0002/evidence/2026-11-14-br31-outbox-candidate).
**Next step (bounded, owner kmaint2):** move the diag log writes off the UI thread (one
writer thread fed by a channel; `emit_line` only enqueues), with a test that fails while a
blocked writer blocks the caller. Then repeat R6 and check that the `[cef]`→`[why]` gaps and
the `[outbox]` stalls are gone.

**Fix 2026-11-14: #886 merged** — `diag.log` and the view HTML cache are written off the UI
thread. Windows gate on the PR head: 60 of 60 R6 reveals had rows by 1.1 s, with no UI-thread
wait inside a diag report and zero `[outbox]` stalls (before: 33 stalls, 28 after 0.6–11.6 s
waits). [Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/179).
**Next step (owner kmaint2):** repeat R6 on the published 1.0.97 installer; if it holds, mark
BR-31 and INC-2026-0002 done, then continue with BR-25/06.

**Acceptance 2026-11-14: R6 on the published 1.0.97 passed 30 of 30** (rows at the first check,
1023–1098 ms; no `[outbox]` stall line; at most 35 ms of window present per tick). The installer
SHA-256 matches its provenance. [Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/60e61d33fd9a670ec2e0f006127c545a8f817e06/incidents/INC-2026-0002/evidence/2026-11-14-br31-r6-published-1.0.97). The
present layer seen on the candidate is fixed separately in BR-31A (#892).
**Status:** done. **Next step:** BR-25 completion and BR-06 repeat (no longer wait for R6).
**Реализовано:** `web::wake_pump()` будит насос НЕ заказывая перерисовку, и
единая точка `mark_pull_pending()` ставит вью в `PULL_PENDING` вместе с
пробуждением. `deliver()` зовёт её. Polling и таймеры не добавлены: путь
остался событийным, а заказ кадра на каждую пачку сообщений не появился —
это прямой источник фризов на RDP.

`web::deliver()` в `crates/shell/src/web/mod.rs` кладёт кадр в per-view outbox
и ставит id в `PULL_PENDING`, но пробуждение насоса (`WAKE`) происходит
только из `repaint_requested()` — по кадру или resize CEF.
`flush_pending_pulls()` в `crates/shell/src/web/pump.rs` выполняется лишь на
тике насоса, поэтому страница, которая ничего не рисует, не получает
`__kaminPull()` и не забирает ни события, ни invoke-ответы, пока какое-нибудь
вью не перерисуется: движение мыши, стриминг, пересоздание соседнего вью.
Именно это даёт «пустая панель агентов до движения мыши», зависшие invoke из
статичных панелей и ложную картину «exthost завис».

Fix: `deliver()` и любой другой путь, ставящий `PULL_PENDING`, будит насос тем
же каналом, что `repaint_requested()`, либо получает собственный event-driven
flush; polling или timer не добавляются. Tests: unit test, что постановка в
`PULL_PENDING` приводит к flush без кадра; Windows gate — процедура R6 из
INC-2026-0002: reveal пересозданного Agents view без pointer даёт rows и
invoke reply не позже 1 с в статичной странице.

### BR-31A — Keep the UI thread out of a blocked window present

**Child of BR-31 (registered 2026-11-14, kmaint2, lead-directed).** Found in R6 on the installed
KaminIDE 1.0.97 release candidate (official `6.3.173` image, kmaint profile copy). R6 passed in 19
of 20 runs. In the missed run the page asked for its rows at 1050 ms and the next pulls came about
1 s apart (2104, 3168 ms).

**Facts (diag log of that run):**
- For about 12 s the main window drew one frame per second. Each `[cef]` tick reports
  `окно сложило 1 кадров ... презент 1000–1015 мс`. The scene itself stayed cheap: layout
  30–40 ms per tick. Normal ticks draw 4–5 window frames with 1–4 ms of present in total.
- Every view reported 3 stalled `[outbox]` batches with `dispatch_ago_ms` about 1050 ms. Pulls are
  dispatched on the UI thread between frames, so they waited for each present.
- The diagnostic log writer is not involved (#886): ticks stayed 1.0–1.1 s apart with no
  `[cef]`→`[why]` gap.
- The episode was seen once. The same app ran about another hour with no present over 300 ms.
  There was no dwm restart at that time, and the display idle timeout is off.

**Source:** the `present` time is `Window::present()` → `DirectXRenderer::draw`
(`vendor/gpui-windows/src/directx_renderer.rs`). `draw` passes the frame-latency gate with a zero
wait, encodes the scene, and calls `IDXGISwapChain::Present(0, 0)`. Without
`DXGI_PRESENT_DO_NOT_WAIT`, that call may block the calling thread while the GPU or the compositor
is behind. The log does not split encode time from the `Present` call, so which of the two waited
is not proven. The outside cause (GPU load from another process, or a compositor stall) is not
identified.

**Contract:** the UI thread does not wait for presentation. If a frame cannot be queued, it is
dropped, and the next paint presents the current scene, as with the frame-latency gate.

**Fix 2026-11-14: [#892](https://github.com/dykamino-coder/gpui-kamin-ide/pull/892) merged** (`cb1f1024`). `Present(0, DXGI_PRESENT_DO_NOT_WAIT)`; a
frame that is still drawing or blocked at the frame-latency gate is dropped, keeps its gate count,
and the next paint presents it. The `[cef]` line reports the `Present` call time and dropped
frames. Tests fail on the old code. Windows gate on the candidate: R6 60 of 60 rows at the first
check; two Agents page-load failures in another batch coincided with an external machine stall
(07:56, outside the app). [Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/60e61d33fd9a670ec2e0f006127c545a8f817e06/incidents/INC-2026-0002/evidence/2026-11-14-br31a-candidate).
**Status:** done — merged and accepted; published in KaminIDE 1.0.98. The outside cause of the 1 s
present is not identified.

**Registration status (2026-11-14):** registered; cause inside the renderer not yet split. **Dependency:** none.
**Acceptance:** a renderer or platform test that fails on the old code: a frame that could not be
presented makes the next paint require presentation. Plus the diag line splits encode and
`Present` time, and R6 on the candidate shows no regression (30 runs, rows by 1.1 s).
**Windows runtime merge gate:** R6 on the exact candidate. The 1 s stall cannot be triggered on
demand, so the gate checks for regressions and does not reproduce the stall.
**Evidence:** [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/918f89ec94174e9c9723db3ffdb1452910d9da8e/incidents/INC-2026-0002/evidence/2026-11-14-br31-r6-1.0.97).
**Next step:** kmaint2: Fix PR. Present with `DXGI_PRESENT_DO_NOT_WAIT`; on
`DXGI_ERROR_WAS_STILL_DRAWING`, drop the frame and mark that the next paint must present.
Report encode and `Present` time separately in the `[cef]` line.

### BR-05B — Tell the user why the Bridge server refused a tab

**Registered 2026-11-14 (kmaint2) from the BR-05 max-sessions verification.** Published 1.0.97,
official `open-claude-bridge:6.3.174` image (10 sessions per token).
- Symptom: when the token already has the maximum number of sessions, an 11th tab stays
  `Connecting to bridge...` and shows `Reconnecting... (attempt N, Ns)`, with up to 30 s between
  attempts. It never says the server refused it or why.
- Fact: the server closes the socket with `4002` and `Max sessions reached`; the client state keeps
  only the reconnect attempt. The tab connects by itself once a slot frees (BR-05 contract holds).
- Contract: a refusal for a server limit is shown to the user with its reason and an action (close
  other tabs, Retry). The tab is not false-green, and it does not retry silently forever.
- Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/42458e6ca088e9b0a7f5718c16feb901805020cd/incidents/BR-05/evidence/2026-11-14-max-sessions-not-found-1.0.97).

**Fix 2026-11-14: [#898](https://github.com/dykamino-coder/gpui-kamin-ide/pull/898) merged** (`60357f3e`). The tab state keeps
`refusal: 'session-limit'` from the 4002 close through every retry until it connects. The composer
and the status tooltip name the limit and say that closing another chat frees a slot. The text is
client-owned; the server's close text is still not shown. Retries continue. The new test fails on
the old code. Live check on the 1.0.97 install with the new bundle: the refused tab showed the
reason from 1 s through retry 5 and connected by 20 s after a slot freed. [Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/3d459f13db5cf10df67a8c0696fa7fc7424ada87/incidents/BR-05/evidence/2026-11-14-br05b-candidate).
**Status:** done — published in KaminIDE 1.0.98. The server-wide limit has no distinct close code and
keeps the generic text.

**Registration status (2026-11-14):** registered. **Dependency:** none. **Acceptance:** automated: a client test where a
`4002` close shows the refusal reason and Retry, and a freed slot still connects. Windows runtime
merge gate: not required. **Next step:** research the close-code path from the server through the
extension to the chat state; owner kmaint2.

### BR-19A — Close host dialogs of a dropped connection and answer only their own request

**Registered 2026-11-14 (kmaint2) from the BR-19 verification on the published 1.0.97.**
- Symptom: a QuickPick open while the shell's host WebSocket drops stays on screen after the
  reconnect. The next `showQuickPick` resolves `undefined` after 16–30 ms without input.
- Cause (source): kamin-host numbers host→shell requests from 1 on every connection
  (`RpcEndpoint.nextId`). On a new pick, `QuickPickShow` cancels the old one with
  `respond_quick_pick(old.req_id, None)` through the *current* client. The old id equals the new
  pick's id on the new connection, so that cancel answers the new pick. Nothing closes the pick on
  `WsDisconnected`. Sticky `showMessage` toasts with actions and the native open/save dialogs reply
  through the current client in the same way.
- Contract: a deferred reply goes only to the connection that sent the request. A disconnect closes
  that connection's pick and action toasts without a reply.
- Evidence: [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/789467934b2eb07ba26b1475d801f5f37ac5014f/incidents/BR-19/evidence/2026-11-14-pending-pick-1.0.97).

**Fix 2026-11-14: [#896](https://github.com/dykamino-coder/gpui-kamin-ide/pull/896) merged** (`098a7493`). Deferred host replies carry a ticket bound
to the connection generation (`host::deferred`). A disconnect closes the pending QuickPick and the
action toasts without a reply. Two of the five new tests fail on the old rule. Windows gate on the
candidate: after the reconnect the pick is gone, and the next pick waits for input (Escape gives
`null`, Enter gives the item). Containment is unchanged. [Evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/19d2b1a720909786ca6fd167b8903848a0bb6939/incidents/BR-19/evidence/2026-11-14-br19a-candidate).
**Status:** done — merged and accepted; published in KaminIDE 1.0.98.

**Registration status (2026-11-14):** registered; fix approved by the lead. **Dependency:** none. **Acceptance:** automated:
a test that fails on the old code (a cancel of a pick from the old connection does not answer the
new pick with the same id); plus the probe reproduction on the candidate (no QuickPick after the
reconnect, and the next pick waits for input). **Windows runtime merge gate:** the reproduction on
the exact candidate. **Next step:** kmaint2: Fix PR with replies bound to the connection
generation.
