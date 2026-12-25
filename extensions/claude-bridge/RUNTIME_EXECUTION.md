# Исполняемый реестр Claude Bridge runtime

Этот файл отвечает только за маршрутизацию работ из
[`RUNTIME_RELIABILITY.md`](RUNTIME_RELIABILITY.md) и отдельных карточек
[`runtime-issues/INC-*.md`](runtime-issues/). Подробные факты, причины,
ограничения и acceptance остаются в исходных карточках и здесь не дублируются.

Сверка доставки на 2026-10-19 и handoff каждого остатка:
[RUNTIME_BACKLOG.md](RUNTIME_BACKLOG.md). Сводка не начинает новую пачку,
не принимает runtime outcomes и не меняет историю прежних запусков. Новые
incidents после её source snapshot остаются входными данными следующей сверки.

Полный принятый runtime backlog в `origin/main` состоит из BR-реестра ниже и
всех незакрытых INC-карточек, включая ещё не выбранные в пачку. Автор задачи
сам завершает её [регистрацию](../../CONTRIBUTING.md#task-registration) через
merge Diagnostic PR. Отсутствие PR реализации или строки INC в текущей пачке
не означает отсутствие задачи. Открытый PR только с постановкой — ещё не
завершённая автором регистрация; он не заменяет карточку в `main`.

Общее поручение `делай задачи` запускает выбор из всего принятого backlog и
открытых PR результатов по
[maintainer flow](../../docs/MAINTAINER_PR_FLOW.md#general-backlog-run).
Мейнтейнер сам оформляет новую пачку coordination PR, сохраняя историю,
ограничения и остатки прежней. Команда `Выполни текущую runtime-пачку по
правилам репозитория` выбирает только текущий раздел ниже; `продолжай`
возобновляет ранее порученный snapshot. Изменение правил запуска не продвигает
задачи и не меняет состав или статус существующих пачек.

## bridge-1222-connectors-console

[KaminIDE 1.0.193 / Bridge 6.3.270](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.193) (`889d6a6b8`, [#2006](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2006)) includes the changes from [#1999](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1999) for proxy settings, connectors, hooks and the Codex console. The [main build](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/51172136992) and [publication](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/51178295024) passed. The operator owns deployment and the live GitHub access check.

[INC-2026-0191](runtime-issues/INC-2026-0191.md) — done in [#2005](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2005) (`64c05e1c5`). The [package validation](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/51157268883) included the CEF libraries and locales. On candidate `cd7a82dffd2f6bb888d005a337a28c5d243f9ced` from [#2006](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2006), the [clean install](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/51171471153) launched with the packaged CEF files. The [upgrade test](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/51171400765) installed 1.0.191 and the published 1.0.192, then used the running client to update and restart. Both profiles showed 1.0.193 in the UI, version file and registry. Explorer registration and the installation log passed.

### Original prerequisite at `a93732aa2`

Source `a93732aa2`. [INC-2026-0191](runtime-issues/INC-2026-0191.md) blocked
[#2003](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2003).
The original plan was to check the Cargo output layout, fail packaging on missing
CEF files and verify both a clean installation and an upgrade from a running
1.0.192. Automated packaging checks precede release-candidate Windows acceptance.
No other backlog items enter this batch.

## Значения полей

- `ready` — следующий artifact можно делать от свежего `origin/main`;
- `waiting` — сначала должен завершиться указанный prerequisite;
- `blocked` — нужен внешний evidence или решение владельца;
- `deferred` — работа намеренно не начинается до условия из BR-карточки;
- `done` — результат находится в `main` и обязательная приёмка подтверждена
  (для Diagnostic task допустим доказанный outcome без fix); отдельное production
  observation не возвращает задачу в очередь реализации. Пропущенный Windows
  merge gate остаётся `verify`, даже если functional код уже merged.

Тип результата:

- `change` — один bounded Change/Fix PR с кодом и tests;
- `verify` — Diagnostic PR с воспроизводимым runtime artifact; произвольный fix
  до результата запрещён;
- `research` — Diagnostic/decision PR, который фиксирует контракт или данные;
- `observation` — только заранее определённая полевая проверка;
- `none` — новых PR по задаче сейчас не требуется.

## Chat delivery acceptance — 2026-12-23

Batch bridge-1223. The snapshot below records the original plan. The accepted scope now includes these two changes.

- [INC-2026-0192](runtime-issues/INC-2026-0192.md) · done for hidden chat recovery · [#2007](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2007) · 21cf97f746df591bd737afa108f33e29db31309a
- [INC-2026-0193](runtime-issues/INC-2026-0193.md) · done for chat replay and delivery · [#2008](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2008) · 10a5e2fb2e5dfdb639fb1323a0d0f22f8da11818

The maintainer owns the coordinated release and installer check. Deployment and provider connectivity remain with the operator.

## Chat and Bridge delivery — 2026-12-23

Batch bridge-1223, requested by the owner after 1.0.192. Source snapshot `a93732aa2`. One coordinated release follows the accepted changes. The pending 1.0.193 release and installer work belong to a separate batch.

- [INC-2026-0192](runtime-issues/INC-2026-0192.md) covers hidden CEF recovery. The maintainer owns the Windows gate and automated checks. Independent of the Bridge client bundle.
- The remaining local changes cover chat history and activity, shared client delivery, engine handoff and workspace tools. Check them against the open activity and long-message changes before integration. Register independent runtime findings with their change. No authority over unrelated pull requests.

## Chat diagnostics — 2026-12-22

Addendum to the Bridge memory and shared-client review at `b1dc04c0f`. [INC-2026-0190](runtime-issues/INC-2026-0190.md) is an independent change in [#1964](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1964). Duplicate delivery revealed retained message bodies and previews shared across tabs. The maintainer will check isolation, bounded retention, tab reuse and the JSON saved after a focus change. No dependency on the long-message delivery branch. Earlier batch scope stays unchanged.

## Bridge chat continuity — 2026-12-23

Addendum to bridge-1223, source `64c05e1c5`. [INC-2026-0193](runtime-issues/INC-2026-0193.md) covers the shared session contract, server delivery, chat view and browser adapter. The maintainer owns the native archive check, workspace MCP checks, packaged clients and Windows and Linux regression coverage. The native check uses the shell from [#2007](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2007). Merge after the shell and before the coordinated release. The live account and network checks on the reporting deployment stay with its operator.

This change adapts the long-message transport from [#1969](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1969) and the live turn display explored in [#1988](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1988). Compare those branches before any later merge to avoid reintroducing an older version. Neither branch is changed by this registration.

## Bridge client and engine fixes — 2026-12-21

Batch bridge-1221, source snapshot `8a2a17150`. The owner requested integration of five local patches and one coordinated release after passing CI. All five source heads and the combined tree passed CI. Merged through [#1953](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1953) with separate commits in main. No dependency on unrelated open work.

All five changes shipped in [KaminIDE 1.0.190 / Bridge 6.3.267](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.190) (`a54308efa`, [#1955](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1955)). The [Windows candidate](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/50862990160) upgraded from 1.0.189 and restarted. The [main build](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/50863374931) and [publication](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/50868989065) passed. [Virtual chat scrolling](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1956) merged after this release.

- [Search](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1948) — compare explicitly named small binary files with ripgrep.
- [Network Check](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1949) — report Antigravity environment precedence.
- [Claude plugin hooks](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1950) — refresh approved client-side result handlers.
- [Customize](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1951) — confirm completed writes inline and support retry.
- [INC-2026-0189](runtime-issues/INC-2026-0189.md) — done in [#1953](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1953) (`4848a5cd1`), from [#1952](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1952). Tests cover account observation, ordinary documentation URLs and startup refusal. The operator will check an open client after sign-in on deployment.

## Bridge connectors and Customize — 2026-12-21

Source snapshot `1266cd5fa`. Standalone owner request. Both fixes passed their automated gates in main.

- [INC-2026-0187](runtime-issues/INC-2026-0187.md) — done in [#1943](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1943) (`2b483c3c9`). Catalog routing, managed recovery, archive checks and form payloads for both GitHub access modes passed. The Windows Edge form check used a synthetic host. After rollout the reporting operator will verify the live download, GitHub consent and a first tool call on a network that allows release downloads.
- [INC-2026-0188](runtime-issues/INC-2026-0188.md) — done in [#1944](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1944) (`1266cd5fa`). Provider visibility, disposal and the host catch-up regression passed. A hidden view does not consume retries. After rollout the reporting operator will return to Settings and MCP after chatting with each page hidden and record the time of any further warning.

Both fixes shipped in [KaminIDE 1.0.189 / Bridge 6.3.266](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.189) (`bef8b619f`). The [Windows candidate check](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/50791782870) passed the upgrade from 1.0.188. The [publication run](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/50796331840) verified the production image, health endpoint and installer checksum.

Image digest `sha256:22eec926cc604a342fa91d1c72e1be6d6b987f552348573f1d6741b1849df34f`. Operator rollout and the two observations above remain open.

## Пачка 1.0.188 — сверка после релиза, 2026-12-20

Published in [kaminide-v1.0.188](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.188) and Bridge server 6.3.265 (release commit `21efc0c30`, [#1939](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1939)). Every PR below is an ancestor of the tag:
[#1919](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1919), [#1922](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1922), [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924), [#1926](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1926), [#1927](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1927), [#1928](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1928), [#1929](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1929), [#1931](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1931), [#1932](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1932), [#1933](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1933), [#1934](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1934), [#1935](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1935).

Live acceptance by opsdk on a candidate of main `b0625fd41`, on Claude only (ChatGPT is at its limit until 22.12; Antigravity is signed out). The first round on main `26e2cf95a` failed and its causes were fixed by [#1932](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1932), [#1933](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1933), [#1934](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1934) and [#1935](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1935) before the release. The published image 6.3.265 has not been put on the stand yet: the stand still runs the candidate.

| Card | In kaminide-v1.0.188 | Status | Remaining gate | Owner | Next artifact |
| --- | --- | --- | --- | --- | --- |
| 0186 | [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924), [#1932](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1932) | done | live gate passed: with two children on a shell command the app was killed and relaunched, both calls were answered with the stated reason, no child stayed running and each command ran once; a read-only search was sent once to the new instance and answered. The app that does not come back within the hold passed in the first round | — | — |
| 0176 | — | verify | a real folder drop is not run; a queued row with an image showed its local path | lead | a fix PR for the queue row, then the live drop |
| — (plugin MCP start report) | [#1919](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1919), [#1933](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1933), [#1934](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1934) | delivered | live: a working server gets no false failure line, a server with no tools is named once, a missing program is named with its stage. Open: the working server was seen disconnected until the plugin's hooks were approved; the cause is not established | lead | an investigation result |
| — (plugin hook approval) | [#1935](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1935) | delivered | not checked live in the view. After an approval the hook runs in a new chat, which the approval notice says; the notice itself was not seen in the round | lead | a live check of the notice and the view |
| — (compatibility view) | [#1927](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1927), [#1929](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1929) | delivered | not opened in the installed app | lead | a live check with screenshots |
| — (plugin formats, role tool limit, hook operations) | [#1928](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1928), [#1926](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1926), [#1922](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1922) | delivered | tests only; the ChatGPT rows wait for the stand's account | lead | live rows after 22.12 |
| — (attachment without text) | [#1931](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1931) | delivered | live: an image with no text was delivered into a running turn. Other entry paths are not checked live | lead | live rows for a document and a folder |

Notes:
- The release PR's Windows Rust tests failed once on a random seed of the search differential test (seed `962195201`: an explicit file that holds a NUL byte, ripgrep prints "binary file matches" and exits 0, kamin-search prints nothing and exits 1) and passed on a re-run. The cause is not established.
## Пачка 1.0.187 — сверка после релиза, 2026-12-19

Published in [kaminide-v1.0.187](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.187) and Bridge server 6.3.264 (release commit `42fd5c989`, [#1923](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1923)). Every PR below is an ancestor of the tag:

- [#1911](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1911): ends an agent with the engine process that spawned it.
- [#1912](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1912): keeps an Antigravity child's model.
- [#1915](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1915): one hook decision for every engine.
- [#1917](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1917): post hooks of Bridge tools run on the client.
- [#1918](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1918): the Agents panel stays still on an unchanged index.
- [#1920](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1920): the compact web view keeps its panel per tab.
- [#1921](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1921): post hooks also run on the client for background task calls and for `once` hooks.

Live acceptance by opsdk, on Claude only (ChatGPT is at its limit until 22.12; Antigravity is signed out):

- **Candidate image of main `d7f5ebeb9`:**
  - every row passed except one;
  - two rows were not run as written: a required hook that is withheld (on Claude a user hook is optional; only plugin hooks are required) and the 320 px web check (the web image was older).
- **The one FAIL:** the app was restarted while children ran. Both children stay RUNNING without a result. The same steps on published 6.3.263 with the 1.0.186 client give the same result, so this is not a regression of this release.
- **Published image `docker.io/dykamino/open-claude-bridge:6.3.264` with the 1.0.187 client:** passed version, one turn, a masking PostToolUse hook on Read (0 marker hits in the session's server journal), Disconnect/Reconnect with one child (STOPPED with the reason) and the admin pages.

| Card | In kaminide-v1.0.187 | Status | Remaining gate | Owner | Next artifact |
| --- | --- | --- | --- | --- | --- |
| 0186 | [#1911](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1911) | the card is updated by [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924) | live gate passed: Reconnect with running children ends them with a reason, and a real 8 s network cut keeps the in-flight call (candidate `d7f5ebeb9`; Reconnect also on 6.3.264) | lead | merge of [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924) |
| — (new, unregistered) | — | not a regression (same on 6.3.263) | an app restart leaves the children RUNNING: their client-side tool calls never get a result | lead (registration) | an INC card |

Notes:
- PP-1 ([#1917](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1917), [#1921](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1921)) was accepted live on Claude for Read, Bash, background Bash with its output read, and a `once` hook:
  - the model saw only the masked text;
  - the marker had 0 hits in the server journals, `/app/logs` and `/app/data`;
  - each hook ran exactly once per call.
- The regression rows of PP-2 ([#1915](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1915)) passed: a PreToolUse deny with its reason, and a PostToolUse `additionalContext`.
- [#1918](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1918) passed: a child selected in the panel stayed selected for 30 s while two children ran.
## Пачка 1.0.186 — сверка после релиза, 2026-12-19

Published in [kaminide-v1.0.186](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.186) and Bridge server 6.3.263 (release commit `659067cec`, [#1910](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1910)). Every merge commit below is an ancestor of the tag.

Live acceptance by lead acceptor opsdk, on Claude only (ChatGPT is at its limit until 22.12; Antigravity is signed out):
- 2026-12-19: the candidate image of main `7f572cdb8`, following the 1.0.186 checklist.
- 2026-12-19: the published image `docker.io/dykamino/open-claude-bridge:6.3.263` with the 1.0.186 client. Passed: one turn; a shell turn with its first tool at 2.8 s and no ToolSearch step; cut-in; two agents stopped with the reason on a switch to ChatGPT; "no data" on a new chat; the admin pages.

| Card | In kaminide-v1.0.186 | Status | Remaining gate | Owner | Next artifact |
| --- | --- | --- | --- | --- | --- |
| 0186 (new) | diagnostic [#1909](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1909) only | investigation; fix in review | live: Reconnect with running children, and a real network cut; children continue or end with a stated reason, and the panel and chat state agree | lead (review of [#1911](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1911)), then opsdk (live gate) | merge of #1911, then the live check on its release |

Notes:
- The other changes in 1.0.186 have no card. Of these, the following were accepted live on the candidate:
  - the child-agent tree for nested calls and for several children from one call ([#1901](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1901), [#1902](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1902)): the compare tool ([#1907](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1907)) matched 4/4 children;
  - lazy + core tool schemas by default ([#1893](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1893), [#1896](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1896)): 8 tools up front, first request about 16.8K tokens, as in [#1898](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1898);
  - the catalog counters ([#1895](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1895), [#1903](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1903)): no announce on a reattach with an unchanged catalog;
  - "no data" in place of $0.00 ([#1906](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1906));
  - two identical sends, a child with the same text, and a cut during a send. The cut keeps an Unconfirmed row with Retry and Cancel, which the lead accepted.
- Per session, at 1, 5 and 10 sessions on the candidate: client +1 TCP connection and about +2.6 MB; server +6.6 sockets. Everything returned to the baseline after the sessions closed.
- Not live: stopping one child mid-run (Claude in Bridge has no per-child stop); the same session in a second web client; the eager re-runs.
## Пачка 1.0.185 — сверка после релиза, 2026-12-19

Published in [kaminide-v1.0.185](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.185) and Bridge server 6.3.262 (release commit `2a4329bb1`, [#1891](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1891)). Every merge commit below is an ancestor of the tag.

Live acceptance by lead acceptor opsdk, on Claude only (ChatGPT is at its limit until 22.12; Antigravity is signed out):
- 2026-12-19: a regression round on a candidate image of the release tree, main `a7cc6a2f1`.
- 2026-12-19: the published image `docker.io/dykamino/open-claude-bridge:6.3.262`. Passed: one Claude turn, a message into the running turn, two background agents ending on a switch to ChatGPT and back, `/cost` with Close panel, and the admin pages.

| Card | In kaminide-v1.0.185 | Status | Remaining gate | Owner | Next artifact |
| --- | --- | --- | --- | --- | --- |
| 0183 | [#1875](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1875) | done (lead, 2026-12-19) | none: `/cost` notice and Close panel passed on Claude on the tree and on published 6.3.262 | none | none |
| 0184 | [#1888](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1888) | done (lead, 2026-12-19) | none on Claude: agents end on a switch, after the switch back, and after a reopen; the ChatGPT-to-Claude and Antigravity pairs were not run | none | none |
| 0175 | [#1850](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1850) | verify | Send now on Antigravity during the first tool turn of 3 fresh chats; Antigravity must be signed in on the stand | lead (sign-in decision), then a live acceptor | live check on 6.3.262 |

Notes:
- The other changes in 1.0.185 have no card. Of these, the following were accepted live on the release tree:
  - the cancelled-task cause for an agent stop ([#1848](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1848));
  - the move of the MCP tool definitions ([#1884](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1884)): 30 tools listed, and the file, LSP, session and shell tools were called;
  - the move of the usage snapshot and compaction policy ([#1886](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1886)): cost, context and usage chips shown, compaction environment applied;
  - the channel sends ([#1880](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1880)): cut-in 3/3, engine switch and back.
- Merged, not live: the ChatGPT "Interrupt and send" answers ([#1874](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1874)), because of the ChatGPT limit; the stateless MCP revision in KaminIDE's client ([#1849](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1849)), covered by targeted tests only.
- INC-2026-0185 (Antigravity Stop with child agents) is registered; no fix is in this release.
## Пачка 1.0.184 — сверка после релиза, 2026-12-19

Published in [kaminide-v1.0.184](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.184) and Bridge server 6.3.261 (release commit `1003b9eb8`, [#1873](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1873)). Every merge commit below is an ancestor of the tag.

Live acceptance by lead acceptor opsdk:
- 2026-12-18: candidate image of `1b7216013`.
- 2026-12-19: the release build.
- 2026-12-19: the published image `docker.io/dykamino/open-claude-bridge:6.3.261`. Passed: one Claude turn, a message into the running turn, a switch to ChatGPT and back, the admin pages and the shell.

| Card | In kaminide-v1.0.184 | Status | Remaining gate | Owner | Next artifact |
| --- | --- | --- | --- | --- | --- |
| 0181 | [#1851](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1851) | done | none (0 false cards in 29 switches; forced card and both Retry stages through the debug hook [#1877](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1877)); the owner's "domino across all tabs" was never reproduced, a new report reopens it | — | — |
| 0182 | [#1855](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1855) | done | none (the Claude figure, $3.61, unchanged over a 941-entry chat through 2 engine round trips, every history page and a restart on 6.3.261) | — | — |
| 0183 (new) | diagnostic [#1872](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1872) only | confirmed | fix [#1875](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1875) merged after the tag; ships in 1.0.185 | opsdk | live check on the 1.0.185 image |

Notes:
- The other changes shipped in 1.0.184 have no card. Of these, the following were accepted live on the candidate:
  - message cut-in ([#1858](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1858)), 3/3;
  - engine switch ([#1861](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1861), [#1862](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1862), [#1863](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1863));
  - error view ([#1860](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1860));
  - compaction ([#1859](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1859));
  - server shell ([#1865](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1865));
  - console network environment ([#1864](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1864));
  - proxy CA ([#1871](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1871)).
- [#1860](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1860) stops toasting tool failures, which overlaps INC-0165. Its status is unchanged here; the closing decision for 0165 stays with the lead.
- INC-0183 as merged by #1872 described "Interrupt and send". This reconciliation replaces that text with the confirmed cause, a CLI panel opened by a slash command. The ChatGPT "Interrupt and send" answers are [#1874](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1874), still open.

## Пачка 1.0.182 — сверка после релиза, 2026-12-18

Published in [kaminide-v1.0.182](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.182) and Bridge server 6.3.259 (release commit `9d7fafc33`, [#1832](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1832)). Every merge commit below is an ancestor of the tag. Live acceptance: lead acceptors oplive7 (batch candidate, 2026-12-17) and opsdk (candidates 2dfb0ef8e and a9925c352, 2026-12-18). `done` only where that acceptance confirmed the card.

| Card | In kaminide-v1.0.182 | Status | Remaining gate | Owner | Next artifact |
| --- | --- | --- | --- | --- | --- |
| 0157 | [#1745](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1745) | verify | E1 passed on the batch candidate before #1806/#1817; accept it or repeat on installed 1.0.182 | lead | closing decision |
| 0158 | [#1753](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1753) | verify | idle CPU and memory on the stand with published 6.3.259 | lead | stand measurement |
| 0159 | [#1770](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1770) | verify | automated acceptance only; card defines no live gate | lead | closing decision |
| 0160 | [#1786](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1786), [#1803](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1803) | done | none (5/5 model switches with outages, effort kept) | — | — |
| 0161 | [#1815](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1815) | verify | Claude and Codex accepted; Antigravity remainder in 0175 | cxwave3 | 0175 fix |
| 0163, 0164, 0165 | [#1806](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1806) | verify | menus at minimum height; hover/focus pause; failing PowerShell text, on installed 1.0.182 | lead | live check |
| 0167 | [#1817](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1817) | verify | test-only; 50 local runs and Windows jobs | lead | closing decision |
| 0168 | [#1829](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1829) | done | lease recovery 3/3; held message moved to 0174 | — | — |
| 0169 | [#1829](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1829) | done | none (MCP answer while down: Codex 2/2, Claude and Antigravity 1/1) | — | — |
| 0174 (new) | — | confirmed | message sent during a lease lapse delivered 2/6 | cxwave3 | bounded fix PR |
| 0175 (new) | — | investigation | Antigravity offers no Send now | cxwave3 | root cause |
| 0176 (new) | — | confirmed | dropped folder sends raw paths (pre-existing) | lead to assign | bounded fix PR |
| 0177 (new) | — | investigation | long-history page memory and frame time | cxflaky | PR for `perf/bridge-feed-large-transcript` |

Chat titles (#1814, [#1830](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1830)) have no card; they were accepted live on a9925c352 on all three engines. INC-0077 received only a clarification (finding F-B) and keeps its status.

## Целевая пачка `RC-2026-11-27-BRIDGE-INTEGRATION`

Опубликованы [KaminIDE 1.0.132 и Bridge 6.3.209](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.132). Сборка клиента и OCI-образ сверены с release commit [`6ec09fff3da0`](https://github.com/dykamino-coder/gpui-kamin-ide/commit/6ec09fff3da0742e01c6d39fa4e78ef9f05b7df9). Прогоны установленного клиента и результаты сверки указаны в [release PR #1270](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1270). Полевую приёмку проводит оператор.

Исходный срез после 1.0.131 / 6.3.208 зафиксирован в [#1244](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1244) на `c239fbfccb58901d5101c2014a40c59c7e1d1aab`. Пачка охватывает запуск инструментов, изоляцию настроек по чатам и приёмку клиента. Исполнитель ведёт один согласованный выпуск клиента и Bridge. HTML и GPUI performance остаются в очереди их авторов.

| Задачи | В составе main | Результат и остаток |
| --- | --- | --- |
| 0131, 0146, 0147 | [#1244](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1244) (`9103ce340`), [#1245](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1245) (`00e0e7638`), [#1251](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1251) (`6ba062ae4`) | Тесты переключения движка, каталога навыков и запуска клиентских MCP при подключении. Выбор конкретного навыка моделью и установленные у оператора компоненты ожидают полевой проверки. |
| 0144 | [#1243](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1243) (`94babc033`), [#1268](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1268) (`8be773bcb`) | Windows с временным профилем прошла штатное обновление ранее выпущенной 1.0.130 до 1.0.131, запуск GPUI, CEF и Extension Host и ход на loopback Bridge. Отдельный прогон установщика текущего кандидата относится к release PR. [Протокол проверки](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/185a6f8c3503a83467f747fe053bff4b3fd1fba6/incidents/INC-2026-0144). |
| 0145 | [#1253](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1253) (`47e3c0009`) | Проверены запуск разрешённой команды в Windows, отклонение вызова, обработка ошибки и разграничение чатов. Установленный защитный hook проверяет оператор. |
| 0148 | [#1252](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1252) (`f347f3844`) | В Windows CEF клик по ссылке в чате открыл ожидаемый файл нативного редактора на строке 4, столбце 2. [Протокол проверки](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/2f52b3237bbac187ec2bdb2d8e48665faa6aa8b2/incidents/INC-2026-0148). |
| 0149, 0150, 0151 | [#1254](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1254) (`36b4ec56d`), [#1255](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1255) (`377c6b5b7`), [#1256](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1256) (`7ae498d2b`), [#1264](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1264) (`05786348a`) | Проверены завершение хода, разные транспортные ошибки WebFetch, сохранение результата discovery и закрытие stdin у работающего дочернего процесса. |
| 0141, 0152 | [#1258](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1258) (`3160fb765`), [#1259](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1259) (`ff6714411`) | Проверены поздний отказ авторизации и выбор квот основного аккаунта при наличии нескольких окон. Реальные окна и время сброса проверяет оператор. |
| 0143 | [#1257](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1257) (`1f1c7a9de`), [#1262](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1262) (`a6557c318`), [#1263](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1263) (`344ffd5da`) | Проверены контракт режимов Claude и Codex, независимая политика инструментов хоста, переключение в обе стороны и запрос фокуса для активного чата. Нативный Windows-клиент принял Shift+Tab в xterm как при первом раскрытии, так и при повторном. [Протокол проверки](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/773b741a3b7951e8cd1ff3651237c99161a4dd56/incidents/INC-2026-0143). |
| 0139 | [#1265](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1265) (`d66e1975c`) | Два protocol E2E для первой локальной команды /status. |
| Проектные инструкции | [#1261](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1261) (`b2e020775`) | Проверены фактические инструкции двух одновременных проектов при запуске, смене движка и восстановлении. |
| 0079, 0037, 0129–0132 | Ранее опубликованные изменения | Windows normal buffer прошёл проверку колесом и перетаскиванием scrollbar в 1.0.131. Остатки INC-0079 и полевые критерии остальных карточек остаются открытыми. |

Оператор принимает сценарии, которым нужны настройки корпоративного клиента, подписки и рабочий сетевой маршрут.


## Целевая пачка `RC-2026-11-26-BRIDGE-INTEGRATION`

Published in [kaminide-v1.0.130](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.130). Deployment observations remain with the owner.

Срез `9add363b0e8957d63488f8af09905700a5757305`, релиз 1.0.129 / 6.3.206.
Владелец поручил автору регистрации подготовить исправления интеграции и один релиз. Рендеринг и прежние пачки ведутся отдельно. В момент сверки открытые публичные PR касались HTML, GPUI и производительности. У приватных PR #141, #147 и #150 другой scope.

| Очерёдность | Artifact | Приёмка |
| --- | --- | --- |
| INC-0133, [#1223](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1223) merged | Engine switch history preserves authorship | both switch directions and original answers. Deployment owner to switch in both directions in one disposable chat. |
| INC-0134, [#1222](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1222) merged | Console and JSONL show requested Codex turn effort | resumed RPC and real 0.170.0 CLI with a mock HTTP provider. Deployment owner to compare new and resumed turns at different selected levels. |
| INC-0135, [#1221](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1221) merged | First discovery includes available client MCP tools | first tools/list on create, resume and switch. Deployment owner to find a test tool on the first turn. |
| INC-0136, [#1224](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1224) merged | Informational stderr no longer stops a healthy stdio peer | real child handshake and repeated connection error control. Deployment owner to connect a permitted peer and list its tools. |
| INC-0137, [#1225](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1225) merged | Codex effort selection follows the model catalog | filtered catalog, native and legacy Max, rejected change and next turn. Deployment owner to compare the picker with model/list and restore the selected effort. |
| INC-0138, [#1226](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1226) merged | Active Hooks follows the selected connected chat | panel mount, late connection, tab switch and delayed reply. Deployment owner to open Customize before connecting and switch between chats. |
| INC-0139, [#1227](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1227) merged | Codex chat handles /status locally | local status receipt without a model turn and ordinary text pass-through. Deployment owner to send /status in a disposable Codex chat. |
| INC-0037, 0079, 0124, 0129–0132 и остальные наблюдения интеграции | Сопоставить старые результаты с опубликованной версией, сохранить действующие gates | Владелец стенда подтверждает сценарии, требующие Windows, провайдера или рабочего сетевого маршрута |

Сначала принимается регистрация. Изменения общих путей запуска и тестовых сценариев сливаются последовательно. После доступных исправлений автор сверяет карточки, выполняет release flow, передаёт номер релиза и критерии проверки владельцу. У прежней пачки сохраняются её исполнители и остаточные gates.

## Текущая пачка `RC-2026-11-13-KAMIN-BRIDGE`

**Status:** in progress. **Snapshot:** public `origin/main`
`5624a330a3cf1976d24431b2caf649feae74d5c9` (2026-11-13), последний immutable
release `kaminide-v1.0.94` / server 6.3.171; private evidence: открыт только
#141 (engine geometry, вне пачки).

**Поручение владельца 2026-11-13:** «надо все добить по камину и бриджу задачи» —
общий запуск по [maintainer flow](../../docs/MAINTAINER_PR_FLOW.md#general-backlog-run)
только для KaminIDE/Bridge. Разрешены commit/push/PR/merge и один batch release.
Работа движка (`crates/html`, бенчи) и hardening/security не входят. Роль автора
этой записи — maintainer `kmaint`, единственный writer общего реестра.

**Completion target:** каждый ID пачки получает принятый outcome в `main`
(`done` с evidence, `verify` с конкретным непроведённым gate или `blocked` с
owner/условием); один проверенный release 1.0.95 после последнего
release-relevant PR; close-out реестра, обзора и INC-карточек.

### Исполнители и scope

| Исполнитель | ID / PR | Result | Gate |
| --- | --- | --- | --- |
| kfix | [INC-0108](runtime-issues/INC-2026-0108.md) | change | automated stdio transport test |
| kfix | [INC-0107](runtime-issues/INC-2026-0107.md) | research → change | automated + live Windows gate |
| kfix | [INC-0109](runtime-issues/INC-2026-0109.md) | research | repeated-frame harness / tolerance decision |
| kfix | [#697](https://github.com/dykamino-coder/gpui-kamin-ide/pull/697) (`783c7d02`) | change, accept | его CI и browser lifecycle proofs |
| kresearch | BR-11 → (BR-07 позже) | research | versioned CLI blocker inventory |
| kresearch | BR-21 | research | metric-contract decision; BR-21A–E только после merge |
| kresearch | BR-22 → BR-16 | research → change | classification; BR-16 с CEF displacement gate |
| kresearch | BR-23 | change | fake-clock + Windows native toast gate |
| kresearch | BR-24 | change | ждёт BR-31 R6 ниже |
| kresearch | BR-02 | research | Windows envelope artifact; BR-03 deferred до решения |
| kdeps | Codex CLI 0.160.1 → 0.167.2, Claude Code CLI pin (2.1.322), npm/base image/CEF/toolchain | change | CI + применимые smoke |
| duckspeed | ускорение страницы статистики пользователей админки (DuckDB ~5 ГБ; на production timeout у большинства из 34 карточек) | change | CI + замер на копии данных; **обязательная часть 1.0.95** |
| kmaint | BR-31 R6 (+ [INC-0002](runtime-issues/INC-2026-0002.md), BR-25 completion) | done | Windows CEF reveal без pointer, rows и invoke ≤ 1 с |
| kmaint | BR-06, BR-19, BR-04, BR-29, BR-10 | verify | живой Windows gate каждой карточки |
| kmaint | BR-05, BR-09, BR-18A | verify | Windows + isolated authenticated Linux server (Podman) |
| kmaint | BR-17, BR-08 | observation | локальный стенд как дополнение; production — deployment owner |

### Порядок и зависимости

1. Этот coordination PR (snapshot) — до merge любых результатов пачки.
2. kmaint verify track последовательно: BR-31 R6 → BR-25 completion / INC-0002 →
   BR-06 → BR-19 → BR-04 → BR-29 → BR-10 → BR-05 → BR-09 → BR-18A → BR-17/08.
   Каждый ID — отдельный Diagnostic PR с exact candidate и evidence.
3. BR-24 change ждёт принятого BR-31 R6; BR-16 ждёт BR-22; BR-07 ждёт BR-11;
   BR-15 ждёт BR-09 live gate и BR-25 completion; BR-03 ждёт BR-02.
4. Fix PR kfix/kresearch/kdeps принимаются по одному через общую merge-очередь,
   с fetch, base/head SHA и зелёными required checks; живой gate — по карточке.
5. До release лид подтверждает merge или исключение #797, #804 и PR учёта Codex
   в админке (codexstats); kdeps PR — тоже до release либо явное исключение.
   Обязательны и без них release 1.0.95 не выпускается: PR duckspeed и второй
   PR codexstats (таблица активных PTY-сессий: живые счётчики User/Asst/Context/Total,
   группировка сессий по пользователю).
6. Reconciliation PR → один release 1.0.95 → проверка GitHub Release, Docker
   image и ancestry → close-out.

### BR-12/13: что нужно от владельца deployment

BR-12 и BR-13 остаются `blocked`; у maintainer нет доступа к production deployment.

- BR-12: снять inventory новой сессии на действующем deployment — имена skills и источник каждого (deployment, CLI builtin, user, project, plugin), без содержимого.
- BR-12: сообщить image tag/digest и версию Claude Code этого deployment.
- BR-12: перечислить skills roots и mounts с владельцем (uid/gid), только пути и ownership.
- BR-13: для каждого deployment сделать backup legacy volume `bridge-sync`.
- BR-13: подтвердить migration marker и count/hash в `/app/data/bridge-sync`.
- BR-13: выполнить два restart после миграции и один rollback probe, сообщить результат.
- BR-13: подтвердить, что legacy mount больше не читается, и разрешить cleanup PR.

### Дополнение snapshot 2026-11-13: все открытые INC

Владелец уточнил «добить всё» по KaminIDE/Bridge, поэтому открытые INC из
исходного snapshot включены в пачку. Это дополнение того же snapshot
`5624a330`; входящие после него карточки остаются следующему запуску. Триаж —
по fresh `main` и GitHub-состоянию указанных PR. Класс не меняет статус
карточки: `done`/`resolved` ставится только после принятого результата.

| Класс | INC | Owner | Следующий artifact |
| --- | --- | --- | --- |
| fix merged, Windows live verify | 0002, 0023, 0025, 0051, 0053, 0055 | kmaint | Diagnostic PR с exact candidate и сценарием карточки |
| fix merged, Podman/Linux verify | 0015, 0019, 0062 | kmaint | isolated server/dashboard run; 0019 также Windows save/progress |
| fix merged, сверка по существующему evidence | 0016, 0078, 0079, 0084, 0088, 0089, 0090 | kmaint | reconciliation PR; повторять только непокрытые случаи |
| fix merged, только deployment observation | 0001, 0041, 0044, 0054, 0063, 0069, 0070, 0071, 0072, 0073, 0074, 0080, 0081, 0091, 0092, 0093 | владелец/лид (0001 — @ToToshka45) | наблюдение после выкладки 1.0.95; maintainer не выполняет |
| нужен fix: hooks/MCP, marketplace, Agent Teams | 0042 (change), 0077 (change), 0037, 0039, 0040, 0048 (research) | khooks | research → bounded Fix PR |
| нужен fix: webview/чат | 0031 + 0101 (общий механизм очереди), 0033, 0046, 0100 (research) | kchat | research → bounded Fix PR |
| нужен fix: sessions/resume | 0028, 0043, 0047, 0099, 0102 (research) | kses | research → bounded Fix PR |
| нужен fix: native sidebar, CEF/render, browser workspace | 0029, 0032, 0034, 0038, 0020, 0050, 0087, 0094 (research/change); 0064 только design | knative | research → bounded Fix PR; реализация 0064 после WPT по решению владельца |
| blocked: решение владельца | 0049 (receiving consumer), 0098 (render-only или CLI display mode) | лид спрашивает владельца | продолжение после решения |
| вне пачки: движок | 0085 (глубина стека float) | engine | не входит в Kamin/Bridge scope |

Дубликатов или неактуальных карточек триаж не нашёл. Карточки 0079, 0081, 0084,
0087–0092 и строка INC-0042 в обзоре отстают от уже смерженных PR; их приводит в
соответствие reconciliation PR kmaint без нового fix.

### Приёмка на 1.0.116 — 2026-11-19 (#1045)

Живая приёмка kacc18 на установленном KaminIDE 1.0.116 / server 6.3.193
смержена в #1045 (`5407578d`); мейнтейнер (teamops28) выборочно сверил
private evidence (0074, 0110, 0112). Закрыты как `done`: 0063, 0072, 0073,
0074, 0088, 0110, 0111, 0112. 0081 остаётся `verify`: стенд PASS 19.11,
остаток — наблюдение в развёртывании владельца (лид/владелец). Записи #1045
по 0071 и 0079 их статус не меняют.

### Смена исполнителей 2026-11-13

Таблицы выше сохраняют исходное распределение. Для снижения нагрузки на машину
лид сократил параллельных исполнителей. Состав пачки и gates не меняются.

- Активны:
  - Claude: kmaint (verify, реестр, merge, release) и duckspeed;
  - Codex через драйвер: cxstats (учёт Codex в админке и таблица PTY-сессий,
    вместо codexstats), cxinc (INC-0108, INC-0107, INC-0042) и cxdeps
    ([#814](https://github.com/dykamino-coder/gpui-kamin-ide/pull/814):
    Codex CLI 0.167.2 и npm minor);
  - relayout10 работает на движке, вне пачки.
- Остановлены: kfix, kresearch, khooks, kchat, kses, knative, kdeps, toolspeed.
  Их незакоммиченные черновики остаются в своих seats.
- Неназначенные ID ждут свободного Codex-слота, очередь ведёт kmaint. Это
  остатки kfix/kresearch/khooks/kchat/kses/knative из таблиц выше.
  - Уже приняты: BR-21 decision
    ([#810](https://github.com/dykamino-coder/gpui-kamin-ide/pull/810)) и
    INC-0064 design
    ([#812](https://github.com/dykamino-coder/gpui-kamin-ide/pull/812)).
  - INC-0094 research — в
    [#813](https://github.com/dykamino-coder/gpui-kamin-ide/pull/813).
  - #797 и #804 ведёт лид.

### Дополнение 2026-11-14: слитые после 1.0.99 fixes

Сверка 2026-11-15: принятые `kmaint2` fixes #869/#917 опубликованы в 1.0.100,
#923 — в 1.0.101 (#926, `bfbf43f4`); ancestry и GitHub Release проверены.
Ранее записанное ожидание следующего релиза для этих задач завершено.

| ID | PR | Статус | Остаточный gate / следующий шаг |
| --- | --- | --- | --- |
| [INC-0107](runtime-issues/INC-2026-0107.md) | [#869](https://github.com/dykamino-coder/gpui-kamin-ide/pull/869) (`ce1e7954`), [#917](https://github.com/dykamino-coder/gpui-kamin-ide/pull/917) (`410fd289`) | done: #869/#917 опубликованы в 1.0.100 после своих Windows gates; follow-up #923 — в 1.0.101 | нет остаточного gate принятой области; исторические ограничения — в карточке |
| [INC-0118](runtime-issues/INC-2026-0118.md) | [#923](https://github.com/dykamino-coder/gpui-kamin-ide/pull/923) (`6aa64804`) | done: #923 опубликован в 1.0.101 / server 6.3.178; Windows gate на `ebf11d7e` и релизном кандидате пройден (priv #196, #197) | нет остаточного gate lease recovery; причина первоначальной паузы CLI неизвестна |
| [INC-0119](runtime-issues/INC-2026-0119.md) | [#934](https://github.com/dykamino-coder/gpui-kamin-ide/pull/934) (`30010bc9`) | done: #934 опубликован в 1.0.102 / server 6.3.179 (#937); Windows gate на точной голове `046d53fa`: 6.3.178 обрезал 2 из 2, кандидат целый 2 из 2 (priv #198) | нет остаточного gate принятой области; публикация не равна приёмке у владельца |
| [INC-0120](runtime-issues/INC-2026-0120.md) | [#938](https://github.com/dykamino-coder/gpui-kamin-ide/pull/938) (`bb48a933`) | done: #938 опубликован в 1.0.103 / server 6.3.180 (#941); Windows gate на точной голове `eaa6d51f`: 1.0.102 «Queued» без ответа, кандидат вернул текст в composer (priv #200) | нет остаточного gate принятой области; браузерная часть только автотесты; публикация не равна приёмке у владельца |
| [INC-0121](runtime-issues/INC-2026-0121.md) | [#943](https://github.com/dykamino-coder/gpui-kamin-ide/pull/943) (`2f7b0c22`) | done: #943 опубликован в 1.0.104 / server 6.3.181 (#945); живой прогон на точной голове `7a0c80de`: Read 200 KB inline, head/tail/путь для `seq 1 200000`, маркер Grep (priv #201) | нет остаточного gate принятой области; Codex вживую не проверен (лимит до 17.11); публикация не равна приёмке у владельца |
| [INC-0117](runtime-issues/INC-2026-0117.md) | [#895](https://github.com/dykamino-coder/gpui-kamin-ide/pull/895) (`5458767b`) | verify: fix слит, CI зелёный на объединённой голове | exact-RGB на `main` в пачке после merge — лид; чистый прогон закрывает карточку |

### Вне пачки (backlog следующего запуска)

- INC-0085 — owner engine (см. выше).
- Engine PR (#712, #773, #791, #794, #798–#800, #807) и private #141 — работа движка.
- #797 и #804 ведёт лид; в пачку входят только как release prerequisite (шаг 5).

## Выборочная сверка после 1.0.80 — 2026-10-25

Scope: только INC-2026-0075/0076; source `origin/main`
`03b72b295248ccc78bcf27c1a16c5838e4e4df0b`. Это docs coordination после
merge/release, не новая runtime-пачка; прежние snapshot и gates сохраняются.

| ID / merged PR | State / artifact | Приёмка и следующий результат |
| --- | --- | --- |
| [INC-0075](runtime-issues/INC-2026-0075.md) / #412 | done / none | Merge `d2847fe7`; Windows candidate `409aa306`: update/uninstall только выбранной установки, foreign copy survives, relaunch. Доставлен `kaminide-v1.0.80`; обязательных gates и field observation по карточке не осталось |
| [INC-0076](runtime-issues/INC-2026-0076.md) / #413 | done / none | Merge `3e7c53de`; Windows candidate `d6080462`: normal start, overlap 24/21, recovery card, auto/manual relaunch. Доставлен `kaminide-v1.0.80`; обязательных gates и field observation по карточке не осталось |

Принятые implementation gates перечислены в
[#425 Verification](https://github.com/dykamino-coder/gpui-kamin-ide/pull/425#verification-and-limitations);
[Runtime acceptance](https://github.com/dykamino-coder/gpui-kamin-ide/pull/425#issuecomment-6388631189)
фиксирует smoke финального candidate `d4ca86b2` с деревом release commit выше.
[Immutable release](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.80)
проверен вместе с ancestry обоих merge SHA. Остатки общей installer-матрицы
и in-app published-update delivery из #425 не объявлены пройденными; они не
заменяют и не отменяют принятую task-specific приёмку. Следующий owner при
новой регрессии — maintainer с evidence на версии, содержащей fix.

## Завершённая пачка `RC-2026-11-03-MCP-RETENTION`

**Status:** complete. Публикация проверена, наблюдение после выкладки у владельца.

**Snapshot:** `origin/main` `f386ec9a952a87fc08b2abc0b9f59ae5ca34b33e`;
открытых PR на момент сверки нет. **Scope:** только server-only retention/overload
остаток INC-0080. Поручение владельца 2026-11-03 разрешает самому реализовать,
проверить, смержить и выпустить один coordinated release; deployment observation
выполнит владелец. Роль — maintainer. Соседние native/CEF, BR-02/03, HTML/WPT и
историческая атрибуция зависаний в snapshot не входят.

**Completion target:** решение о контракте → отдельный server fix с automated
acceptance → сверка → один проверенный release. Живой Windows smoke не заявляется;
обязательные CI и сборка installer сохраняются. История прежних пачек ниже неизменна.

| Deliverable | State / artifact | Gate и следующий шаг |
| --- | --- | --- |
| INC-0080 retention decision / #605 | done / none | [Контракт](server/MCP_TASK_RETENTION.md) принят в `b68458fa`: TTL, reservation, bounded ordinary fallback |
| INC-0080 server fix / #606 | done / none для retention source contract | Merge `d1206b79d2836d028090f16457315d3db14716c7`; candidate `84c97a095aef6ded7cef56ba20fa974f34779d87`: required CI, server/extension checks и Docker dry run passed. Local Docker: typecheck/lint и 651 tests passed / 6 existing skips; actual store/HTTP + delivery regressions. Клиент не меняется; native gate не требуется |
| Reconciliation / one release | done / none | [KaminIDE 1.0.85](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.85) / server 6.3.162, source `43d2bb31cda8c783dade905ee2d55e2cd9a4c42d`. Exact candidate, main quality и [publication](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/41629495504) прошли. Installer, provenance и Docker tags проверены |

**Остаток:** Task retention fix опубликован. Registry digest для `6.3.162` и
`latest` на момент проверки —
`sha256:626dca70d73c38bbffb8b5044bca6aa38dbe17a649fd8c84f33e055a31be33b8`.
Background retention остаётся конечным budget; при его заполнении
новая explicit background задача отклоняется до запуска, ordinary foreground
продолжает работать через bounded SSE path. Это не повтор старого глобального
admission outage. Windows UI и deployment не проверялись; владелец проверит
обычную работу после выкладки по checklist в INC-0080. Историческая причина
field hangs, native/CEF и BR-02/03 не закрыты этим результатом.

## История `RC-2026-10-30-INC82-83` — сверка завершена 2026-10-31

**Status:** complete — bounded source verification, public/private reconciliation
and handoff delivered; no new product fix or release required.
**Original snapshot:** public `origin/main`
`22b2b00b9f8b57ee441cbe8d6e2ba971dfac3c65`, coordination
[#553](https://github.com/dykamino-coder/gpui-kamin-ide/pull/553).
**Close-out source:** fresh public `origin/main`
`4867b416b43fc3e214eed075b2942ab7bb88ccb0`;
private `origin/main` `0975d4553b268353cbbd8c62f1562e21bbfc7dea`.

**Поручение 2026-10-30, продолжено 2026-10-31:** самому сверить INC-0082/0083
после параллельной работы, выполнить доступные серверные проверки, закрыть
только доказанный результат и оставить конкретный остаток/owner. Роль: maintainer
в этом scope. Windows и deployment не запускались. Отчёт о прежней native
приёмке #536 прочитан; author-local screenshot files независимо не проверены и
новым Windows pass не объявлены. Чужие ветки, PR и release не изменялись.

| Deliverable / merged PR | State / artifact | Принятый результат и оставшийся owner |
| --- | --- | --- |
| INC-0082 / #556; private #138 | done / none для terminal-count admission | #537/#539 доставлены в 1.0.82 / .159; 73 server tests, actual-limit 4,100 / 20 owners + 700 / owner, published .83 store repeat, restart/isolation/overload. Нет нового admission fix; INC-0080 ready decision по unread-result/TTL, deployment observation отдельно |
| INC-0083 / #564; private #139 | done / none для eager-history source contract | #536 опубликован в 1.0.82 / .159; paging/cursor/lazy/scanner tests, isolated 20-reader / 300-child workload. Exact Windows memory/response/queue research остаётся BR-02, BR-03 deferred; authenticated CLI compact observation у deployment owner |
| Concurrent delivery handoff / #555 | done / none | Read-only CI guard проверяет merged PR из явно заданной implementation branch против текущего Fix PR; 7 contract tests. Документация требует fresh-main reconciliation. Guard не определяет semantic ownership, не закрывает карточки и не подтверждает Windows |
| Batch close-out | done / coordination | Public/private PR merged; fetched main содержит проверенные карточки и пакеты, SHA-256/private backlinks сверены. Исходные evidence и старые snapshot/gates сохранены |

### Остаток: можно начинать без новых полевых логов

- **INC-0080 — ready / research-decision**, maintainer: определить peer-visible
  retention/overload contract по готовому pressure probe. При 257 terminal tasks
  одного owner непрочитанный результат может исчезнуть раньше advertised TTL.
  Это не прежняя блокировка admission. Первый artifact — server/CLI contract
  decision и матрица HTTP/store; fix только при обоснованном gap, без повторного
  исполнения side effects. В [карточке](runtime-issues/INC-2026-0080.md#task-result-retention-follow-up--2026-10-30)
  есть исходник, результат, варианты и acceptance; Windows для начала не нужен.
- **BR-02 — ready / research**, maintainer с Windows стендом: portable synthetic
  generator, compacted prefixes, large view + small control tab, 1/50/150/300
  children, pointer idle, switch/scroll/Console/reconnect; measured native/CEF/
  host memory, queue bytes/age и latency. Методика/thresholds до прогона;
  рабочий диапазон или лучший predictor вместо произвольного лимита MB.
  [Точный handoff](runtime-issues/INC-2026-0083.md#exact-remaining-artifact-not-another-field-log-request).
  **BR-03 deferred** до этих измерений, остальные native gates не сняты.
- **Deployment observations — not run**, deployment owner: обычная работа выше
  прежнего count threshold на .159+ и natural authenticated CLI compact с
  переходом index/current tail. Только versioned count/byte/stage metadata;
  без forced restart, удаления task files или обрезки canonical history.

Ни один остаток не требует снова реализовать #536/#537/#539 или ждать нового
исторического зависания для source/synthetic work. Исходная причина field crashes
и production capacity не установлены. Полный rewrite системы и шесть исходных
proposed slices не приняты как шесть обязательных багов. Related-task routing
не закрывает соседние incidents и не расширяет будущий snapshot автоматически.

### Доставка и свежесть

Первый опубликованный исправленный pair: **1.0.82 / server 6.3.159**;
последний проверенный immutable release на 2026-10-31: **1.0.84 / 6.3.161**.
Все восемь audited server modules совпадают по hash с tested source после новых
HTML/GPU/CI merge. Это source continuity, не Windows или production pass.
Пять собственных Docker test containers завершились exit 0 без OOM и удалены
по точным именам, без force/prune; owner resources не затронуты.
Diagnostic/process/CI changes этой пачки не требуют нового app/server release.

## История `RC-2026-10-20-COMPACT` — полный цикл двух source fixes

**Status:** complete — both bounded source fixes accepted, one publication verified; field observation is not run and belongs to the deployment owner. **Snapshot:** public `origin/main` `9c965ea8c7403c8a1d526ef53884c0812c8f1fd6`.
**Поручение 2026-10-20:** владелец поручил самому завершить fixes со скриншотов,
прояснить future completion/acceptance flow, выпустить один release и отдельно
проверить поведение после выкладки. Роль текущего агента — мейнтейнер; разрешены
commit/push/review/merge и один coordinated release. Доступа к deployment нет.

**Completion target:** оба ограниченных source-контракта приняты и находятся в
`main`; одна публикация проверена; карточки/обзор согласованы; field observation
имеет конкретный checklist, владельца и критерий переоткрытия. Публикация не
означает, что неизвестная причина исходного field события установлена.

| ID / PR snapshot | State / artifact | Gate и следующий результат |
| --- | --- | --- |
| INC-0067 / #377 | done / none | Source acceptance: candidate `a6bf138d`, merge `8f8d3bfa`; required CI, 175 host + 288 webview tests/builds. Deployment observation отдельно ниже |
| INC-0068 / #378 | done / none | Source acceptance: candidate `fbf7b270`, merge `84259a44`; required CI/dry run, 362 server tests + 5 skips, combined probe; same-inode regrowth limit сохраняется |
| Completion/acceptance documentation / #381 | done / none | Merge `3b7f27cf`: цель/полномочия/класс приёмки; исходные unperformed gates сохранены, CI не ослаблен |
| Один release / #383 | done / none | `kaminide-v1.0.77` / server 6.3.154; source `32d0badf`; exact candidate принят, main quality и publication прошли, installer/provenance/image/latest проверены |
| Field UX observation | ready / observation | Deployment owner после обычной выкладки обоих компонентов по [checklist](../../docs/COMPACT_RELEASE_OBSERVATION.md); `not run`, не новая очередь реализации |

Выполнен порядок: decision/coordination #381 → #377 → повторный fetch → #378 →
source close-out #382 → один release #383. Входящие чужие PR не включаются
автоматически. #380 (INC-0069,
retired subagent watcher) принят другим мейнтейнером в `9c965ea8` до этой
coordination: это уже исходный accepted source, а не новая задача этой пачки.
Пересечение с #378 по server watcher интегрировано без `ours`/`theirs`;
применимые tests повторены, фактическая доставка отмечена в release notes.
#302 и HTML/WPT не входят в поручение. Старый RV snapshot ниже
сохраняет исходные состав, ограничения и незакрытые Windows gates.

Доставка проверена: [quality run](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/39338087219),
[publication run](https://github.com/dykamino-coder/gpui-kamin-ide/actions/runs/39341597788),
[immutable release](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.77).
Source: `32d0badf496d5507809387fc2c0b66200fcfb5f0`; Docker 6.3.154/latest:
`sha256:31f1d2cb2fc61e15464bebc5df33baeb51f5bb4e2e311aa9a20cf3a77cfcc69e`. #380 доставлен как ранее
принятый source. При обновлении release branch сохранена параллельная регистрация
#384 / INC-0070/0071: это открытые исследования, не fixes этой пачки.
INC-0037, native BR-25/31 и исторические непройденные gates не закрыты.

## История `RV-2026-09-29` — остаток прежнего snapshot, приёмка открыта

На 2026-10-12 это последний **зафиксированный здесь** execution snapshot,
а не состав всей текущей очереди и не утверждение, что более поздних PR не было.
Октябрьские merged результаты и незакрытые INC учитываются в обзоре выше;
общий новый запуск оформляет новую coordination-пачку, сохраняя эту в истории.

**Status:** verification pending. **Snapshot:** `origin/main` `53439c554b5f979bfbddbf9a857c0342a6353fac`
(релиз KaminIDE 1.0.59 / server 6.3.136). Открытых PR на момент snapshot нет.
**Запуск:** владелец поручил обновить версию приложения, слить очередь PR и
заняться проблемами, описанными в репозитории — общий запуск по
[maintainer flow](../../docs/MAINTAINER_PR_FLOW.md#general-backlog-run).
Ограничений `review only`, `без merge`, `без release` владелец не ставил.

Выбор сделан из принятого backlog: 32 BR-карточки и 51 карточка
`runtime-issues/INC-*.md`, из которых 48 без PR решения. В пачку взяты только
задачи со статусом `ready`. Исходная запись ошибочно приравняла Windows CI job
к обязательному Windows runtime gate: job собирает и тестирует код, но не
выполняет сценарии в живом интерфейсе.

1. **BR-19** — `change`: разрыв shell-соединения обрабатывается как отмена
   жизненного цикла, а не как падение расширения. Типизированная отмена с
   областью поколения вместо `failAll` + классификация post-boot unhandled
   rejection.
2. **BR-31** — `change`: пробуждение насоса доставки webview на посты хоста.
   Строгий prerequisite для завершения BR-25.
3. **BR-04** — `change`: восстановление webview после respawn extension-host —
   обработчик `kamin:exthost:respawned` и повторный посев provider/state.

Порядок последовательный: BR-19 и BR-04 пересекаются по `src/kamin-host/`,
BR-31 — по доставке в webview. После каждого merge выполняется новый `fetch` и
проверка следующей ветки на overlap с обновлённым `main`.

**Отложено с причинами (остаётся в backlog, не в этой пачке):**

- **BR-18A**, **BR-20** — acceptance требует isolated authenticated Linux
  server/browser, у мейнтейнера такого контура нет; шаг помечен как
  owner-only post-merge observation.
- **BR-02**, **BR-17** — research/operational PR вне поручения этой пачки.
- **На исходном snapshot:** INC-2026-0011, -0020, -0025, -0043, -0054 (P1 без PR решения) и 42
  карточки P2 — остаются принятым backlog. Каждая требует собственного
  research или evidence, не покрытого automated-гейтами этой пачки; включение
  их в пачку без этого дало бы speculative fix, что запрещено разделом
  «Snapshot runtime-пачки».

**Implementation and release:** BR-19 — PR #146, BR-31 — PR #147, BR-04 —
PR #148. Единственный release исходного snapshot опубликован через PR #150
(KaminIDE 1.0.60 / server 6.3.137). Поздний ограниченный остаток BR-04
(повторный посев открытых документов) слит отдельным PR #152 и вошёл в
release PR #163 (1.0.61); его включение в новый coordination snapshot не
зафиксировано. Это не меняет задним числом состав исходной пачки.

**Открытая приёмка:** для BR-19 нужен живой Windows-разрыв и восстановление
shell-соединения без ложного `Extension crashed`; для BR-31 — R6 из
INC-2026-0002 (reveal Agents без pointer → строки и invoke reply ≤ 1 с);
для BR-04 — принудительный respawn ребёнка на Windows с возвратом Chat,
Console, соседней вью и состояния документов. CI этих сценариев не выполнял.
Реализация в `main` не означает `done`; до task-specific evidence эти ID
остаются `verify`. Непокрытые active editor, selection и LSP state BR-04
требуют отдельного bounded child после уточнения контрактов. Новый release
не следует из этой незакрытой verification-пачки автоматически.

## История `RV-2026-09-06` — приёмка уже смерженного кода

**Status:** проход окончен; остатки перенесены в backlog. Windows UI и
authenticated live gates по BR-05/09/10/29 не выполнены и завершёнными не
объявляются: они ждут доступного контура у владельца.
**Snapshot:** `origin/main` `686cc92b6c935e8ffb2416cf7b3b6f22c6f19ba2`, после
merge и повторной проверки BR-30/#47. **Запуск:** владелец поручил закрыть
остатки уже реализованных задач без новых functional fixes. Аудит и команды:
[`runtime-closeout-2026-09-06.md`](../../docs/runtime-closeout-2026-09-06.md).

1. **BR-30** — done: Windows filesystem tests 12/12 на PR candidate и на `main`;
   PR #47 merged, close-out основан на post-merge run 34030247540.
2. **BR-05** — verify: send после recovery, close tab при reconnect,
   max-sessions/session-not-found на server из проверяемого `main`.
3. **BR-09** — verify: 3/3 reports без recovery и отдельный один bounded
   recovery, при tab switch/reconnect.
4. **BR-10** — verify: Windows focus/keyboard containment и соседние controls.
5. **BR-29** — verify: фактический focus/typing и keyboard/hitbox rename paths.

Владелец шагов 2–5 — maintainer с доступным Windows UI test environment и,
где требуется, isolated authenticated Linux server. Эта macOS-ревизия не
запускала и не запрашивала Computer Use на машине владельца. Доступные CLI/CI
проверки не выдаются за native UI acceptance.

Каждый остаток получает отдельный verification PR с exact SHA, versions,
scenario/outcome и sanitized evidence по исходной карточке. Исходный код уже
merged; до получения evidence состояния `done` для BR-05/09/10/29 сняты.
Если gate обнаруживает дефект, сохранить task открытой, связать существующий
BR или завести bounded child. В этой пачке разрешены tests и описания;
новые functional fixes и release не входят в поручение. Недоступный gate
фиксируется в карточке и не останавливает независимые проверки.

## История `RB-2026-09-A` — проход окончен 2026-09-03

**Status:** execution pass ended; full acceptance не завершена: BR-25 completion
перенесён, BR-29 verification восстановлена аудитом 2026-09-06.
**Base:** `origin/main` с PR #27; snapshot maintainer agent
зафиксирован на `8a1e6f9`. **Запуск:** владелец написал `Выполни текущую
runtime-пачку по правилам репозитория`.

Результат по шагам:

1. **BR-30** — done: Change/Fix PR #31 (record-aware incident-log writer).
2. **BR-25, baseline** — done: Diagnostic PR #33, private INC-2026-0002.
   Потеря локализована в shell delivery pump (новый child **BR-31**, `ready`),
   не в host cache/fan-out/parser.
3. **BR-27** — done: Change/Fix PR #34 (единая partition + parser fix для
   строковых `<teammate-message>`/`<task-notification>`), Windows gate пройден.
4. **BR-26** — done: Change/Fix PR #36 (generation-scoped replay staging),
   Windows gate пройден.
5. **BR-25, completion** — waiting: gate без pointer невозможен до BR-31;
   повторяется первым шагом следующей пачки вместе с BR-31.
6. **BR-28** — done: Diagnostic PR #35, private INC-2026-0003 — sibling reflow
   не воспроизводится в проверенной матрице; diagnostic task закрыта.
7. **BR-29** — implementation merged: Change/Fix PR #37 (atomic hover→rename, id-scoped якорь pill),
   Windows GPUI probe gate выполнен; focus/keyboard остаток теперь в `RV-2026-09-06`.
   Merge стал возможен после PR #40, который сделал
   job «Rust checks on Windows» зелёным на `main`.

**Release.** Release PR #38 `chore(release): KaminIDE 1.0.55 / server 6.3.132`
влит (`main` d9321a1) после зелёного CI. Installer
`KaminIDE_1.0.55_x64-setup.exe` собран из HEAD c599cae, проверен тихой
установкой поверх 1.0.54 и опубликован в GitHub Release `kaminide-latest`;
образ `dykamino/open-claude-bridge:6.3.132` (+ `latest`) опубликован вручную
через podman: действовавший в тот момент `docker.yml` падал на login без
секретов Docker Hub. CI Rust-gate починен отдельным PR #40 (fmt, clippy,
корпуса тестов, pin toolchain 1.96.0), после чего BR-29 (#37) влит. Новый
fail-closed release flow находится в `main` после PR #43–#44; его первый
production-run требует repository secrets и отдельный следующий Release PR.

Планируемая пачка реализации не начиналась в том запуске и не входит в
текущую verification-пачку. Первыми кандидатами
для неё остаются BR-31 (delivery pump wake) + BR-25 completion, затем BR-15
(зависит от BR-09 live acceptance и BR-25/27/26). Наблюдавшиеся во время пачки общие CI/release blockers
устранены PR #40 и PR #43–#44 и не считаются открытыми runtime-задачами.

## Реестр задач

| ID | State | Result | Track | Строгий prerequisite | Следующий artifact |
| --- | --- | --- | --- | --- | --- |
| [BR-01](RUNTIME_RELIABILITY.md#br-01--durable-incident-diagnostics) | done | observation | diagnostics | none | Только следующий реальный incident bundle |
| [BR-02](RUNTIME_RELIABILITY.md#br-02--calibrate-the-long-session-memory-envelope) | done | none | long session | Envelope measured: page heap 6 MB cold, 23 MB while a long history is read; frames of a very long scroll were up to 489 ms before [#2156](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2156). The remaining work is INC-2026-0177. | — |
| [BR-03](RUNTIME_RELIABILITY.md#br-03--long-session-mitigation) | ready | verify | long session | [#2156](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2156) (1.0.199) draws old pages over several frames; [#2177](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2177), published in [KaminIDE 1.1.0](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.0), lets go of the history the reader has scrolled through: 56 MB at the top, 15 MB back at the end. | One traversal of about 63 000 records in the published client (INC-2026-0177). Owner: stand operator. |
| [BR-04](RUNTIME_RELIABILITY.md#br-04--recover-webviews-after-extension-host-respawn) | done | none | exthost recovery | Respawn on the published 1.0.198 passed for chats, Agents and documents; the page returns by itself. | — |
| [BR-05](RUNTIME_RELIABILITY.md#br-05--rehydrate-authoritative-connection-state) | done | none | connection | none | #14, #879 merged; 2026-11-14 на опубликованном 1.0.97: max-sessions и session-not-found passed (priv #182); причина отказа — BR-05B | — |
| [BR-05B](RUNTIME_RELIABILITY.md#br-05b--tell-the-user-why-the-bridge-server-refused-a-tab) | done | none | connection | none | Fix #898 merged 2026-11-14 (`60357f3e`); live check на 1.0.97 + бандл кандидата passed (priv #187); опубликовано в 1.0.98 | — |
| [BR-05A](RUNTIME_RELIABILITY.md#br-05a--do-not-grow-the-warm-pool-on-an-extension-host-respawn) | done | none | connection | none | Fix PR #885 merged 2026-11-14; automated acceptance: respawn test fails on the old code, passes on main; опубликовано в 1.0.97, на установленном кандидате респаун не добавил вкладок | — |
| [BR-06](RUNTIME_RELIABILITY.md#br-06--webview-update-stalls-until-pointer-activity) | done | none | rendering/connection | none | 2026-11-14: остаточный гейт пройден без pointer/focus/resize — успешный plugin Update 5/5, rapid repeats, MCP add/Test/remove на опубликованном 1.0.98 (priv #191); оба Chat-сценария 3/3 на кандидате 1.0.99 (priv #192); отдельный fix не понадобился | — |
| [BR-07](RUNTIME_RELIABILITY.md#br-07--surface-native-claude-attention-in-chat) | done | none | native attention | The states BR-11 found reach the chat as cards; no separate banner is needed. | — |
| [BR-08](RUNTIME_RELIABILITY.md#br-08--explain-unexpected-automatic-reload-skills) | done | none | skills sync | #200 telemetry is shipped; no unexpected reload was reported since. A recurrence is a new card. | — |
| [BR-09](RUNTIME_RELIABILITY.md#br-09--make-agent-teams-report-delivery-explicit) | done | none | Agent Teams | код PR #15 merged; 2026-11-13 оба случая passed на authenticated стенде (CLI 2.1.322, сервер 584b5616) | Закрыто решением lead 2026-11-13: серверный prompt contract не менялся с 584b5616 до `main`, клиент проверен на main-сборке |
| [BR-10](RUNTIME_RELIABILITY.md#br-10--show-the-effective-hook-in-approval-ui) | done | none | hooks | [#2171](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2171), published in [KaminIDE 1.1.0](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.0). Live on Windows: the window takes the focus at the start of the application, Escape works at once, Tab and Shift+Tab stay inside, Enter activates a button, the focus returns to the message box. | — |
| [BR-11](RUNTIME_RELIABILITY.md#br-11--inventory-native-cli-only-blocking-states) | done | none | native attention | A hook that asks reaches the person in every mode: [#2164](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2164) (1.0.199). [#2171](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2171), published in [KaminIDE 1.1.0](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.0): a hook allowed or withdrawn takes effect in the Claude chats already open; checked live. | — |
| [BR-12](RUNTIME_RELIABILITY.md#br-12--establish-the-server-and-builtin-skills-baseline) | blocked | verify | deployment skills | owner inventory действующего deployment | Versioned roots/mounts/ownership без contents |
| [BR-13](RUNTIME_RELIABILITY.md#br-13--retire-the-legacy-bridge-sync-mount-safely) | blocked | observation | deployment | owner confirms every deployment migration | Migration proof до cleanup PR |
| [BR-14](RUNTIME_RELIABILITY.md#br-14--make-release-artifact-provenance-verifiable) | done | observation | release | none | PR #43–#44 в `main`; первый автоматический release после добавления secrets |
| [BR-15](RUNTIME_RELIABILITY.md#br-15--evaluate-automatic-agent-teams-selection) | waiting | research | Agent Teams | BR-09 live gate + BR-25 completion; BR-27/26 done | Versioned orchestration eval |
| [BR-16](RUNTIME_RELIABILITY.md#br-16--stabilize-upward-history-scroll-anchoring) | done | — | chat history | — | Политика следования принята: #1066 merged (`562383e6`), живой Windows CEF gate на `e215f4b4` passed (прокрутка вверх в нижней полосе больше не притягивает вниз). Якорная часть: #2182, живой Windows CEF замер 25.12.2026 против 1.0.199: внутри длинного ответа сдвиг больше 2 px на 0 шагах из 90 вместо 82, при подгрузке истории на 0 из 150 вместо 119 из 130, худший 1,1 px. Опубликовано в 1.1.1 |
| [BR-17](RUNTIME_RELIABILITY.md#br-17--persist-privacy-safe-bridge-server-logs) | done | none | server operations | #203 is shipped; the lifecycle log is written on the server of the stand and was used to time the opening of chats. | — |
| [BR-18](RUNTIME_RELIABILITY.md#br-18--keep-sessionend-relay-available-and-secret-safe-during-teardown) | done | observation | teardown | BR-17 для остаточной причины | PR #20 в `main`; trigger классифицируется по новым logs |
| [BR-18A](RUNTIME_RELIABILITY.md#br-18a--classify-local-sessionend-execution-on-explicit-end) | done | none | local hooks | BR-18 relay fix merged | Fix #900 merged 2026-11-14 (`d8667701`): сокет закрытой вкладки живёт до закрытия сервером или 5 с; marker на кандидате: local SessionEnd выполнен 2/2 (priv #189); опубликовано в 1.0.98. Регрессия 1.0.98 (выход хоста до +5 с после закрытия вкладки) исправлена #909 (`9b508696`), опубликовано в 1.0.99 | — |
| [BR-18B](RUNTIME_RELIABILITY.md#br-18b--collect-a-local-hooks-output-before-reporting-its-result) | done | none | local hooks | none | Fix #908 merged 2026-11-14 (`71ef1196`): результат хука собирается на `close` (клиент и server dispatcher), окно 1 с после `exit`; автоматическая приёмка: тесты падают на старом коде; опубликовано в 1.0.99 | — |
| [BR-19](RUNTIME_RELIABILITY.md#br-19--treat-shell-disconnect-as-lifecycle-cancellation-not-extension-crash) | done | none | lifecycle RPC | none | #146, #830 merged; 2026-11-14 на опубликованном 1.0.97: отмена pick при разрыве и ошибка после reconnect passed (priv #183); устаревший QuickPick — BR-19A | — |
| [BR-19A](RUNTIME_RELIABILITY.md#br-19a--close-host-dialogs-of-a-dropped-connection-and-answer-only-their-own-request) | done | none | lifecycle RPC | none | Fix #896 merged 2026-11-14 (`098a7493`); Windows gate на кандидате passed (priv #184); опубликовано в 1.0.98 | — |
| [BR-20](RUNTIME_RELIABILITY.md#br-20--restore-complete-claude-plan-usage-windows) | done | none | account usage | none | PR #202 in `main`; authenticated Podman CLI/dashboard/Account gate passed on exact head; follow-up #307 in `main` reuses BR-20 `parseStatusline` for the chat input limits row (no change to BR-20 scope or status) |
| [BR-21](RUNTIME_RELIABILITY.md#br-21--define-and-reconcile-dashboard-analytics-semantics) | waiting | verify | analytics | Contract #810; #818, [#2155](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2155) and [#2159](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2159) are merged; the last two ship in [KaminIDE 1.0.199](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.199). | One real ChatGPT reply counted in the dashboard, after 2026-12-26, when its limit returns. Owner: lead. |
| [BR-22](RUNTIME_RELIABILITY.md#br-22--keep-live-chat-render-window-populated-by-drawable-rows) | done | none | chat history | On 1.0.198 / 6.3.275 a question in a chat of 115-124 rows is shown once with the earlier messages, survives leaving the chat and a killed extension process, and does not appear in the neighbour chat. | — |
| [BR-23](RUNTIME_RELIABILITY.md#br-23--make-session-complete-notifications-transient-and-turn-scoped) | done | — | notifications | Change PR #834 merged (`5d95419f`); Windows gate 2026-11-13 на `94ebd71c` passed: countdown 8 s, автозакрытие, hover pause/resume, Open; реальное завершение в фоне тоже показывает transient notice (INC-2026-0113 закрыт как ошибка измерения); опубликовано в 1.0.95 | Live Agent Teams пройден 25.12.2026 на страницах 1.1.1: одно уведомление на ход главного чата |
| [BR-24](RUNTIME_RELIABILITY.md#br-24--bound-and-reconcile-lost-webview-invoke-replies) | done | none | invoke transport | [#2153](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2153), published in [KaminIDE 1.0.199](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.199): a refused write ends the call that sent it. | — |
| [BR-25](RUNTIME_RELIABILITY.md#br-25--verify-agents-view-delivery-and-rehydration-after-reveal) | ready | verify | Agent Teams UI | BR-31 R6 passed на 1.0.97; baseline + BR-27 + BR-26 done | Completion gate без repaint workaround (BR-31 done) |
| [BR-26](RUNTIME_RELIABILITY.md#br-26--publish-agent-replay-state-atomically) | done | none | Agent Teams UI | none | Generation-scoped replay staging в `main`; BR-25 completion ждёт BR-31 |
| [BR-27](RUNTIME_RELIABILITY.md#br-27--derive-active-and-completed-from-one-lifecycle-partition) | done | none | Agent Teams UI | none | Partition + parser fix в `main`; BR-26 также done |
| [BR-28](RUNTIME_RELIABILITY.md#br-28--measure-sidebar-geometry-during-session-hover) | done | none | native sidebar | none | Paired artifact INC-2026-0003: sibling reflow не воспроизводится |
| [BR-29](RUNTIME_RELIABILITY.md#br-29--make-hover-to-rename-transition-atomic) | done | none | native sidebar | none | #37, #839 merged; 2026-11-14 на опубликованном 1.0.97: scroll и смена session во время перехода, bounds BR-28 passed (priv #186) | — |
| [BR-29A](RUNTIME_RELIABILITY.md#br-29a--keep-the-keyboard-focus-ring-visible-inside-clipped-containers) | done | none | native sidebar | none | Fix PR #853 merged (`93dddd3b`), Windows gate на `95ebe50f` passed; опубликовано в 1.0.96; 2026-11-13 проверка на установленном 1.0.96 passed (все chips и первая/четвёртая/последняя строка) |
| [BR-29B](RUNTIME_RELIABILITY.md#br-29b--scroll-the-session-list-to-the-keyboard-focused-row) | done | none | native sidebar | none | Fix PR #875 merged (`abf6885c`), автоматическая приёмка карточки (тест падает на старом коде); опубликовано в 1.0.97 | — |
| [BR-30](RUNTIME_RELIABILITY.md#br-30--keep-incident-log-records-atomic-across-rotation) | done | none | diagnostics | none | PR #31 + #47; Windows 12/12 на main 686cc92; BR-02 разблокирован |
| [BR-31](RUNTIME_RELIABILITY.md#br-31--wake-the-webview-delivery-pump-on-host-posts) | done | none | CEF/webview delivery | none | #147, #886 merged; R6 на опубликованном 1.0.97 30/30 (priv #181); слой Present — BR-31A #892 | — |
| [BR-31A](RUNTIME_RELIABILITY.md#br-31a--keep-the-ui-thread-out-of-a-blocked-window-present) | done | none | CEF/webview delivery | none | Fix #892 merged 2026-11-14 (`cb1f1024`); Windows gate на кандидате: R6 60/60 (priv #181); опубликовано в 1.0.98 | — |

## Зарегистрированные incidents вне BR-реестра

Очередь определяется файлами `runtime-issues/INC-*.md` в `origin/main` с
незакрытым статусом (`reported`, `confirmed`, `investigation` или `blocked`).
Автор сам проверяет и мержит регистрацию своей открытой карточки. Создание или
уточнение карточки не требует правки этого файла: один Diagnostic PR меняет
один уникальный incident path; merge регистраций выполняется последовательно.
Неизвестная причина остаётся задачей на research; готовое решение получает
отдельный связанный PR и проходит maintainer acceptance.

Этот файл меняется отдельным coordination PR только при продвижении выбранных
ID в текущую или планируемую пачку. Maintainer фиксирует snapshot ID в начале
запуска; входящие карточки после snapshot остаются в backlog до следующего
запуска. Собственный новый child внутри порученного scope можно включить
отдельным coordination PR по
[maintainer flow](../../docs/MAINTAINER_PR_FLOW.md#задача-обнаруженная-мейнтейнером).
Ограничения текущей verification-пачки при этом сохраняются.
`INC-2026-0001` уже продвинут в планируемую пачку C ниже.

## Декомпозиция BR-21

BR-21 не является одним Change/Fix PR. Первый decision PR утверждает значения
метрик, identity, time range и freshness. Только после его merge создаются
последовательно проверяемые child tasks:

1. `BR-21A` — canonical assistant-turn relation, parent attribution и token UUID;
2. `BR-21B` — range/timezone filters и compact payload consumption;
3. `BR-21C` — freshness/invalidation и live top-card counters;
4. `BR-21D` — model aliases и versioned price provenance;
5. `BR-21E` — labels/tooltips для quota, context и throughput semantics.

Каждый child получает отдельный PR и fixtures из acceptance BR-21. Нельзя
начинать их до decision PR или объединять BR-20 quota compatibility с локальной
JSONL analytics.

## Следующие планируемые пачки

Ниже сохранены исторические направления выбора, **не актуальный список
неисправленного кода**. #146/#147/#148/#152/#200/#201/#202/#203 уже merged;
их текущий outcome — в реестре и обзоре. При общем запуске выбирать по ним,
а не повторять старые implementation/diagnostic PR из направлений ниже.

Они не входят в verification snapshot `RV-2026-09-06` и не запускаются автоматически:

- **B — Agent Teams completion + independent fixes:** BR-31 → BR-25 completion
  → BR-15 (после live gate BR-09); затем BR-19 → BR-17 → BR-20 → BR-23 → BR-04;
- **C — contracts and diagnostics:** INC-2026-0001, BR-21 decision, BR-24
  diagnostics, BR-18A, BR-11, BR-08, BR-06 (после BR-31) и BR-02;
- **conditional:** BR-21A–E, BR-07, BR-16, BR-03 и любой child из
  BR-22/BR-24/BR-28 только после их prerequisites;
- **owner-blocked:** BR-12 deployment inventory, BR-13 migration proof;
  historical BR-22 evidence collection не блокирует independent source research.

Перед продвижением следующей пачки maintainer повторно сверяет её с актуальным
`origin/main`, открытыми PR и новыми incidents. Продвижение оформляется
docs/process PR, чтобы новый snapshot был принят до выполнения его deliverables.
