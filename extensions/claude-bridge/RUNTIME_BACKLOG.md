# Runtime backlog: что осталось и как продолжать

## KaminADE 1.1.13 / Bridge 6.3.290 delivery — 2027-01-01

Release commit `dff5290bb`, published in [kaminide-v1.1.13](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.13). The candidate started eight times of eight with its chat loaded.

- Closed by this release: [0386](runtime-issues/INC-2026-0386.md), [0387](runtime-issues/INC-2026-0387.md), [0388](runtime-issues/INC-2026-0388.md).
- Published, but a check is missing, named in the card: [0281](runtime-issues/INC-2026-0281.md).
- Repaired without a card: the Claude sign-in from the Bridge terminal failed with a certificate error in 6.3.289 ([#2612](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2612)).
- Found by the live pass and not fixed in it: after the answer to `/btw` the chat says for a moment, or until a running answer ends, that it waits for the person. Owner: opstand2, next: the pull request of the next build.
- Not checked live: Antigravity, which has no sign-in on the test server, a network disk and AMD graphics.

## KaminIDE 1.1.12 / Bridge 6.3.289 delivery — 2026-12-30

Release commit `f55d43f5f`, published in [kaminide-v1.1.12](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.12). The candidate started eight times of eight with its chat loaded. The published server image answers in a Claude chat and a ChatGPT chat.

- Closed by this release: [0382](runtime-issues/INC-2026-0382.md), [0383](runtime-issues/INC-2026-0383.md), [0384](runtime-issues/INC-2026-0384.md), [0385](runtime-issues/INC-2026-0385.md).
- Closed by the live round on its candidate: [0337](runtime-issues/INC-2026-0337.md), [0349](runtime-issues/INC-2026-0349.md).
- Published, but a check is missing, named in the card: [0281](runtime-issues/INC-2026-0281.md).
- Found by the live pass and not fixed yet: a question answered while the page of its chat was hidden can stay open on that page. Owner: opcode2, next: its card together with the fix.
- Not checked live: Antigravity, which has no sign-in on the test server, a restart of the program for an update while an agent works, a network disk and AMD graphics.

## KaminIDE 1.1.11 / Bridge 6.3.288 delivery — 2026-12-29

Release commit `cced23e02`, published in [kaminide-v1.1.11](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.11). The candidate started eight times of eight with its chat loaded.

- Closed by this release: [0365](runtime-issues/INC-2026-0365.md), [0366](runtime-issues/INC-2026-0366.md), [0367](runtime-issues/INC-2026-0367.md), [0368](runtime-issues/INC-2026-0368.md), [0369](runtime-issues/INC-2026-0369.md), [0370](runtime-issues/INC-2026-0370.md), [0371](runtime-issues/INC-2026-0371.md), [0372](runtime-issues/INC-2026-0372.md), [0373](runtime-issues/INC-2026-0373.md), [0374](runtime-issues/INC-2026-0374.md), [0375](runtime-issues/INC-2026-0375.md), [0376](runtime-issues/INC-2026-0376.md), [0377](runtime-issues/INC-2026-0377.md), [0378](runtime-issues/INC-2026-0378.md), [0379](runtime-issues/INC-2026-0379.md), [0380](runtime-issues/INC-2026-0380.md), [0381](runtime-issues/INC-2026-0381.md).
- Published, but a check is missing, named in the card: [0281](runtime-issues/INC-2026-0281.md).
- Found by the live pass and fixed in 1.1.12: a message sent into a sleeping chat while the server stops answering can stay on "Sending…" ([0382](runtime-issues/INC-2026-0382.md)); a chat whose first turn was stopped forgets the picked model after both sides restart ([0384](runtime-issues/INC-2026-0384.md)).
- Not checked live: Antigravity, which has no sign-in on the test server, a network disk and AMD graphics.

## KaminIDE 1.1.10 / Bridge 6.3.287 delivery — 2026-12-28

Release commit `0a744c8c7`, published in [kaminide-v1.1.10](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.10). The candidate started eight times of eight with its chat loaded. The published 1.1.9 updated itself to it on a hosted Windows machine with two unsaved files.

- Closed by this release: [0230](runtime-issues/INC-2026-0230.md), [0298](runtime-issues/INC-2026-0298.md), [0333](runtime-issues/INC-2026-0333.md), [0335](runtime-issues/INC-2026-0335.md), [0352](runtime-issues/INC-2026-0352.md), [0353](runtime-issues/INC-2026-0353.md), [0354](runtime-issues/INC-2026-0354.md), [0355](runtime-issues/INC-2026-0355.md), [0356](runtime-issues/INC-2026-0356.md), [0357](runtime-issues/INC-2026-0357.md), [0360](runtime-issues/INC-2026-0360.md), [0362](runtime-issues/INC-2026-0362.md), [0363](runtime-issues/INC-2026-0363.md), [0364](runtime-issues/INC-2026-0364.md). [0361](runtime-issues/INC-2026-0361.md) is an accepted limit.
- In main for the next release, checked live: [0367](runtime-issues/INC-2026-0367.md), [0368](runtime-issues/INC-2026-0368.md), [0369](runtime-issues/INC-2026-0369.md), [0372](runtime-issues/INC-2026-0372.md), [0374](runtime-issues/INC-2026-0374.md), [0375](runtime-issues/INC-2026-0375.md), [0376](runtime-issues/INC-2026-0376.md), [0377](runtime-issues/INC-2026-0377.md), [0378](runtime-issues/INC-2026-0378.md).
- In main for the next release: [0365](runtime-issues/INC-2026-0365.md), [0366](runtime-issues/INC-2026-0366.md), [0370](runtime-issues/INC-2026-0370.md), [0371](runtime-issues/INC-2026-0371.md), [0373](runtime-issues/INC-2026-0373.md).
- Not checked live: Antigravity, which has no sign-in on the test server, what needs a turn of ChatGPT before 2027-01-03, dragging nodes in a tree of an extension, a network disk and AMD graphics.

## KaminIDE 1.1.9 / Bridge 6.3.286 delivery — 2026-12-28

Release commit `67a8fa9cb`, published in [kaminide-v1.1.9](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.9). The candidate started eight times of eight with its chat loaded.

- Closed by this release: [0253](runtime-issues/INC-2026-0253.md), [0280](runtime-issues/INC-2026-0280.md), [0304](runtime-issues/INC-2026-0304.md), [0318](runtime-issues/INC-2026-0318.md), [0322](runtime-issues/INC-2026-0322.md), [0328](runtime-issues/INC-2026-0328.md), [0334](runtime-issues/INC-2026-0334.md), [0346](runtime-issues/INC-2026-0346.md), [0347](runtime-issues/INC-2026-0347.md), [0348](runtime-issues/INC-2026-0348.md), [0350](runtime-issues/INC-2026-0350.md), [0351](runtime-issues/INC-2026-0351.md), [0358](runtime-issues/INC-2026-0358.md), [0359](runtime-issues/INC-2026-0359.md).
- Published, but a check is missing, named in each card: [0281](runtime-issues/INC-2026-0281.md), [0289](runtime-issues/INC-2026-0289.md), [0323](runtime-issues/INC-2026-0323.md), [0343](runtime-issues/INC-2026-0343.md). [0337](runtime-issues/INC-2026-0337.md) and [0349](runtime-issues/INC-2026-0349.md) passed on the candidate of 1.1.12.
- Accepted for the next release in [#2556](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2556): [0230](runtime-issues/INC-2026-0230.md) (records missed without a mark), [0333](runtime-issues/INC-2026-0333.md), [0335](runtime-issues/INC-2026-0335.md), [0361](runtime-issues/INC-2026-0361.md), [0363](runtime-issues/INC-2026-0363.md), [0352](runtime-issues/INC-2026-0352.md), [0353](runtime-issues/INC-2026-0353.md), [0354](runtime-issues/INC-2026-0354.md), [0356](runtime-issues/INC-2026-0356.md), [0357](runtime-issues/INC-2026-0357.md), [0360](runtime-issues/INC-2026-0360.md), [0298](runtime-issues/INC-2026-0298.md), [0355](runtime-issues/INC-2026-0355.md), [0362](runtime-issues/INC-2026-0362.md).
- Checked live on the candidate of that release: [0230](runtime-issues/INC-2026-0230.md), [0298](runtime-issues/INC-2026-0298.md), [0363](runtime-issues/INC-2026-0363.md).
- New: [0366](runtime-issues/INC-2026-0366.md), a tab character has no width in the editor. The fix comes after 1.1.10; owner: opcode2, next: its pull request.
- Not checked live: Antigravity, which has no sign-in on the test server, and what needs a turn of ChatGPT before 2027-01-03.

## KaminIDE 1.1.8 / Bridge 6.3.285 delivery — 2026-12-28

Release commit `c28988b8f`, published in [kaminide-v1.1.8](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.8). The candidate started eight times of eight with its chat loaded.

- Closed by this release: [0176](runtime-issues/INC-2026-0176.md), [0235](runtime-issues/INC-2026-0235.md), [0236](runtime-issues/INC-2026-0236.md), [0237](runtime-issues/INC-2026-0237.md), [0238](runtime-issues/INC-2026-0238.md), [0239](runtime-issues/INC-2026-0239.md), [0240](runtime-issues/INC-2026-0240.md), [0242](runtime-issues/INC-2026-0242.md), [0243](runtime-issues/INC-2026-0243.md), [0244](runtime-issues/INC-2026-0244.md), [0247](runtime-issues/INC-2026-0247.md), [0248](runtime-issues/INC-2026-0248.md), [0249](runtime-issues/INC-2026-0249.md), [0251](runtime-issues/INC-2026-0251.md), [0252](runtime-issues/INC-2026-0252.md), [0254](runtime-issues/INC-2026-0254.md), [0255](runtime-issues/INC-2026-0255.md), [0256](runtime-issues/INC-2026-0256.md), [0257](runtime-issues/INC-2026-0257.md), [0258](runtime-issues/INC-2026-0258.md), [0259](runtime-issues/INC-2026-0259.md), [0260](runtime-issues/INC-2026-0260.md), [0261](runtime-issues/INC-2026-0261.md), [0262](runtime-issues/INC-2026-0262.md), [0263](runtime-issues/INC-2026-0263.md), [0264](runtime-issues/INC-2026-0264.md), [0265](runtime-issues/INC-2026-0265.md), [0266](runtime-issues/INC-2026-0266.md), [0267](runtime-issues/INC-2026-0267.md), [0268](runtime-issues/INC-2026-0268.md), [0269](runtime-issues/INC-2026-0269.md), [0273](runtime-issues/INC-2026-0273.md), [0274](runtime-issues/INC-2026-0274.md), [0275](runtime-issues/INC-2026-0275.md), [0276](runtime-issues/INC-2026-0276.md), [0277](runtime-issues/INC-2026-0277.md), [0278](runtime-issues/INC-2026-0278.md), [0286](runtime-issues/INC-2026-0286.md), [0287](runtime-issues/INC-2026-0287.md), [0288](runtime-issues/INC-2026-0288.md), [0297](runtime-issues/INC-2026-0297.md), [0299](runtime-issues/INC-2026-0299.md), [0300](runtime-issues/INC-2026-0300.md), [0301](runtime-issues/INC-2026-0301.md), [0302](runtime-issues/INC-2026-0302.md), [0305](runtime-issues/INC-2026-0305.md), [0306](runtime-issues/INC-2026-0306.md), [0307](runtime-issues/INC-2026-0307.md), [0308](runtime-issues/INC-2026-0308.md), [0309](runtime-issues/INC-2026-0309.md), [0310](runtime-issues/INC-2026-0310.md), [0311](runtime-issues/INC-2026-0311.md), [0312](runtime-issues/INC-2026-0312.md), [0313](runtime-issues/INC-2026-0313.md), [0314](runtime-issues/INC-2026-0314.md), [0315](runtime-issues/INC-2026-0315.md), [0316](runtime-issues/INC-2026-0316.md), [0317](runtime-issues/INC-2026-0317.md), [0319](runtime-issues/INC-2026-0319.md), [0320](runtime-issues/INC-2026-0320.md), [0321](runtime-issues/INC-2026-0321.md), [0324](runtime-issues/INC-2026-0324.md), [0325](runtime-issues/INC-2026-0325.md), [0326](runtime-issues/INC-2026-0326.md), [0327](runtime-issues/INC-2026-0327.md), [0329](runtime-issues/INC-2026-0329.md), [0330](runtime-issues/INC-2026-0330.md), [0331](runtime-issues/INC-2026-0331.md), [0332](runtime-issues/INC-2026-0332.md), [0336](runtime-issues/INC-2026-0336.md), [0338](runtime-issues/INC-2026-0338.md), [0340](runtime-issues/INC-2026-0340.md), [0341](runtime-issues/INC-2026-0341.md), [0342](runtime-issues/INC-2026-0342.md), [0344](runtime-issues/INC-2026-0344.md), [0345](runtime-issues/INC-2026-0345.md).
- Published, but a check is missing, named in each card: [0233](runtime-issues/INC-2026-0233.md), [0245](runtime-issues/INC-2026-0245.md), [0246](runtime-issues/INC-2026-0246.md), [0250](runtime-issues/INC-2026-0250.md).
- Closed by the live round on Bridge 6.3.286: [0231](runtime-issues/INC-2026-0231.md), [0232](runtime-issues/INC-2026-0232.md), [0234](runtime-issues/INC-2026-0234.md), [0241](runtime-issues/INC-2026-0241.md).
- Open and named in the release notes: [0280](runtime-issues/INC-2026-0280.md), [0289](runtime-issues/INC-2026-0289.md), [0334](runtime-issues/INC-2026-0334.md), [0337](runtime-issues/INC-2026-0337.md), [0346](runtime-issues/INC-2026-0346.md), [0347](runtime-issues/INC-2026-0347.md). The fixes are in [#2536](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2536), [#2540](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2540) and [#2541](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2541).
- Not checked live: Antigravity, which has no sign-in on the test server, a change of the ChatGPT model in the middle of an answer, a second person in the same chat, a network disk and AMD graphics.

## Draft recovery — 2026-12-27

- [INC-0337](runtime-issues/INC-2026-0337.md) Enter and reload while a refused message or another page’s draft awaits a choice: passed on Windows on 2026-12-30.

- [INC-2026-0340](runtime-issues/INC-2026-0340.md) — Cancel can lose a waiting message during CLI startup. The stand owner will verify draft recovery after a model change.

## ChatGPT verification — 2026-12-27

- [INC-0124](runtime-issues/INC-2026-0124.md) closed after the WebSocket replay check for #1007.
- The stand owner checks recall after compaction for [INC-0127](runtime-issues/INC-2026-0127.md) (#1067), application of a discovered skill for [INC-0146](runtime-issues/INC-2026-0146.md) (#1245), a native folder drop for [INC-0176](runtime-issues/INC-2026-0176.md) (#1793) and recall across engines for [INC-0222](runtime-issues/INC-2026-0222.md) (#2233). The source checks passed.
- [INC-0131](runtime-issues/INC-2026-0131.md) needs a trace on recurrence. #1244 addressed the stale warning only.

## KaminIDE 1.1.7 / Bridge 6.3.284 delivery — 2026-12-26

Release commit `e61eba8b9`, published in [kaminide-v1.1.7](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.7). It ships [#2302](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2302). The candidate started eight times of eight with its chat loaded.

- Closed by this release: the rest of [INC-2026-0229](runtime-issues/INC-2026-0229.md).
- New: [INC-2026-0230](runtime-issues/INC-2026-0230.md), a short loss of the connection loses the reader's place. The fixes are merged in [#2325](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2325) and [#2362](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2362); a loss between the client and its server that hides more than 200 records is fixed in the next release. The same change removes "No messages yet" at the first opening of a disconnected chat.
- New: [INC-2026-0231](runtime-issues/INC-2026-0231.md), after `/branch` the original chat opens as its branch. Merged in [#2334](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2334), checked live, not released yet.
- New: [INC-2026-0232](runtime-issues/INC-2026-0232.md), transcript repair and recovery can lose confirmed messages. Merged in [#2340](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2340), not released yet.
- New: [INC-2026-0234](runtime-issues/INC-2026-0234.md), draft recovery, ownership and unintended sends. Merged in [#2342](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2342), not released yet.
- New: [INC-2026-0233](runtime-issues/INC-2026-0233.md), returning to a prompt can revive a discarded answer or hide its replacement. Merged in [#2344](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2344), not released yet.
- New: [INC-2026-0235](runtime-issues/INC-2026-0235.md), missing messages at archive page boundaries. The fix is merged in [#2348](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2348).
- New: [INC-2026-0236](runtime-issues/INC-2026-0236.md), open files, unsaved text and layout have no owning session in the shell. The fix is merged in [#2358](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2358) and accepted on Windows; it waits for its release.
- New: [INC-2026-0237](runtime-issues/INC-2026-0237.md), a read failure at startup can erase stored state such as the list of projects. The fix is merged in [#2351](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2351) and passed its live checks.
- New: [INC-2026-0238](runtime-issues/INC-2026-0238.md), file operations of extensions can delete or replace unrelated files. The fix is merged in [#2354](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2354) and passed its live check.
- New: [INC-2026-0239](runtime-issues/INC-2026-0239.md), extension storage and saves are not bound to their owners.
- New: [INC-2026-0240](runtime-issues/INC-2026-0240.md), the shell shows an unavailable list of sessions as an empty one.
- New: [INC-2026-0242](runtime-issues/INC-2026-0242.md), a reopened branch can turn into the chat it was made of.
- New: [INC-2026-0241](runtime-issues/INC-2026-0241.md), saving Bridge state can stall unrelated chats.
- New: [INC-2026-0250](runtime-issues/INC-2026-0250.md), an interrupted turn can still show Working after a Bridge server restart.
- New: [INC-2026-0253](runtime-issues/INC-2026-0253.md), losing the workspace connection at Enter can strand or lose a message before host acceptance.
- Still in verify: [INC-2026-0213](runtime-issues/INC-2026-0213.md), [INC-2026-0214](runtime-issues/INC-2026-0214.md) and [INC-2026-0222](runtime-issues/INC-2026-0222.md). Each card names what is missing.
- Not checked live: ChatGPT, whose limit is used up until 27 December, Antigravity, which has no sign-in on the test server, and a second client on the same chats.

## Bridge verification on 2026-12-27

- [INC-0020](runtime-issues/INC-2026-0020.md) needs an attributed renderer failure. [INC-0023](runtime-issues/INC-2026-0023.md) and [INC-0025](runtime-issues/INC-2026-0025.md) need disposable Windows recovery runs after #216. [INC-0156](runtime-issues/INC-2026-0156.md) needs a real focus and keyboard round trip after #1716.
- The reporting owners still need to check resumed hooks for [INC-0081](runtime-issues/INC-2026-0081.md) (#520), the antivirus verdict for [INC-0213](runtime-issues/INC-2026-0213.md) and the previously overfilled chat for [INC-0214](runtime-issues/INC-2026-0214.md) (both #2247).
- The lead owns delivery and live verification of long disconnects for [INC-0230](runtime-issues/INC-2026-0230.md) (#2325 and #2362) and branch identity across restart for [INC-0231](runtime-issues/INC-2026-0231.md) (#2334).

## KaminIDE 1.1.6 / Bridge 6.3.283 delivery — 2026-12-26

Release commit `1d029be15`, published in [kaminide-v1.1.6](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.6). It ships [#2292](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2292), which joins [#2281](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2281), [#2282](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2282), [#2283](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2283), [#2287](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2287), [#2290](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2290), [#2291](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2291) and [#1149](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1149). The candidate started eight times of eight with its chat loaded.

- Extended by this release: [INC-2026-0183](runtime-issues/INC-2026-0183.md) and [INC-2026-0229](runtime-issues/INC-2026-0229.md).
- Found in the live round, for 1.1.7: a false notice after Ctrl+C in the console, no line for a plan that was passed over, Escape inside the card of a question, no word from an update that found nothing newer, and a web client that comes back up to 25 s after its server ([#2302](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2302)).
- Still in verify: [INC-2026-0213](runtime-issues/INC-2026-0213.md), [INC-2026-0214](runtime-issues/INC-2026-0214.md) and [INC-2026-0222](runtime-issues/INC-2026-0222.md). Each card names what is missing.
- Not checked live: ChatGPT, whose limit is used up until 27 December, Antigravity, which has no sign-in on the test server, and a second client on the same chats.

## KaminIDE 1.1.5 / Bridge 6.3.282 delivery — 2026-12-26

Release commit `48b3ea5d2`, published in [kaminide-v1.1.5](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.5). It ships [#2284](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2284), [#2288](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2288) and [#2289](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2289). The candidate started eight times of eight with its chat loaded and its panels drawn.

- Done: [INC-2026-0223](runtime-issues/INC-2026-0223.md), [INC-2026-0224](runtime-issues/INC-2026-0224.md), [INC-2026-0225](runtime-issues/INC-2026-0225.md), [INC-2026-0226](runtime-issues/INC-2026-0226.md), [INC-2026-0227](runtime-issues/INC-2026-0227.md), [INC-2026-0228](runtime-issues/INC-2026-0228.md), [INC-2026-0229](runtime-issues/INC-2026-0229.md).
- Found in the live round, for 1.1.6: Escape does not close a panel of the CLI, and a question of another chat gives no notice ([#2292](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2292)).
- Not checked live: ChatGPT, whose limit is used up until 27 December, Antigravity, which has no sign-in on the test server, a second client on the same chats, and streaming by default on a new profile.

## KaminIDE 1.1.4 / Bridge 6.3.281 delivery — 2026-12-26

Release commit `751e0df2d`, published in [kaminide-v1.1.4](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.4). It ships [#2233](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2233). The candidate started eight times of eight with its chat loaded.

- Done: [INC-2026-0177](runtime-issues/INC-2026-0177.md), [INC-2026-0202](runtime-issues/INC-2026-0202.md), [INC-2026-0208](runtime-issues/INC-2026-0208.md), [INC-2026-0209](runtime-issues/INC-2026-0209.md), [INC-2026-0210](runtime-issues/INC-2026-0210.md), [INC-2026-0211](runtime-issues/INC-2026-0211.md), [INC-2026-0212](runtime-issues/INC-2026-0212.md), [INC-2026-0215](runtime-issues/INC-2026-0215.md), [INC-2026-0217](runtime-issues/INC-2026-0217.md), [INC-2026-0218](runtime-issues/INC-2026-0218.md), [INC-2026-0219](runtime-issues/INC-2026-0219.md), [INC-2026-0220](runtime-issues/INC-2026-0220.md), [INC-2026-0221](runtime-issues/INC-2026-0221.md).
- Delivered and checked on the published 1.1.4: [INC-2026-0216](runtime-issues/INC-2026-0216.md).
- Delivered, in verify: [INC-2026-0222](runtime-issues/INC-2026-0222.md), and still [INC-2026-0213](runtime-issues/INC-2026-0213.md) and [INC-2026-0214](runtime-issues/INC-2026-0214.md). Each card names what is missing.
- Found in the live round, for 1.1.5: questions and plans after an ordinary restart ([#2279](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2279)) and rules for certain files on Claude.
- Not checked live: ChatGPT, whose limit is used up until 27 December, and Antigravity, which has no sign-in on the test server.

## KaminIDE 1.1.3 / Bridge 6.3.280 delivery — 2026-12-25

Release commit `9b50fe87d`, published in [kaminide-v1.1.3](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.3). It ships [#2247](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2247). The installed release started eight times of eight with its chat loaded.

- Delivered, in verify: [INC-2026-0213](runtime-issues/INC-2026-0213.md) and [INC-2026-0214](runtime-issues/INC-2026-0214.md). Each card names what is missing.
- Done after live runs on 6.3.280: [INC-2026-0042](runtime-issues/INC-2026-0042.md), [INC-2026-0087](runtime-issues/INC-2026-0087.md).
- Not checked live: the repair of a stuck chat on ChatGPT and on Antigravity.

## KaminIDE 1.1.2 / Bridge 6.3.279 delivery — 2026-12-25

Release commit `d91605df4`, published in [kaminide-v1.1.2](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.2). It ships [#2205](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2205), [#2206](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2206), [#2207](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2207), [#2211](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2211), [#2212](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2212), [#2213](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2213), [#2214](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2214), [#2215](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2215), [#2216](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2216), [#2217](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2217).

- Done: [INC-2026-0205](runtime-issues/INC-2026-0205.md), [INC-2026-0206](runtime-issues/INC-2026-0206.md), [INC-2026-0207](runtime-issues/INC-2026-0207.md).
- Goes out with 1.1.4: [INC-2026-0208](runtime-issues/INC-2026-0208.md), [INC-2026-0209](runtime-issues/INC-2026-0209.md), [INC-2026-0210](runtime-issues/INC-2026-0210.md).
- Not checked live: answers from ChatGPT and anything on a real Antigravity CLI.

## KaminIDE 1.1.1 / Bridge 6.3.278 delivery — 2026-12-25

Release commit `58a597dce`, published in [kaminide-v1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1). It ships [#2182](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2182), [#2191](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2191), [#2195](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2195), [#2196](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2196), [#2198](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2198), [#2200](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2200), [#2201](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2201).

- Done: BR-16, BR-23, [INC-2026-0047](runtime-issues/INC-2026-0047.md), [INC-2026-0201](runtime-issues/INC-2026-0201.md), [INC-2026-0203](runtime-issues/INC-2026-0203.md), [INC-2026-0204](runtime-issues/INC-2026-0204.md).
- Done after a second live round on 1.1.2: [INC-2026-0042](runtime-issues/INC-2026-0042.md), [INC-2026-0087](runtime-issues/INC-2026-0087.md).
- Passed in part and still open: BR-25, [INC-2026-0177](runtime-issues/INC-2026-0177.md). Each card names what is missing.
- Not checked live: ChatGPT and Antigravity chats. The Antigravity part of the queue change ran with a stand-in CLI only.

## Bridge connectors and Windows setup — 2026-12-22

[KaminIDE 1.0.193 / Bridge 6.3.270](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.193) (`889d6a6b8`, [#2006](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2006)) includes [#1999](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1999) and the Windows package fix [#2005](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2005). [INC-2026-0191](runtime-issues/INC-2026-0191.md) is done. Clean installation and in-app upgrade passed on Windows. See the [acceptance runs](RUNTIME_EXECUTION.md#bridge-1222-connectors-console). The operator will check the live GitHub sign-in and first tool call after deployment with access to the release download.

## Bridge connectors and Customize — 2026-12-21

Snapshot `1266cd5fa`. [INC-2026-0187](runtime-issues/INC-2026-0187.md) (#1943) and [INC-2026-0188](runtime-issues/INC-2026-0188.md) (#1944) passed automated acceptance. Both shipped in [KaminIDE 1.0.189 / Bridge 6.3.266](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.189) (`bef8b619f`). After deployment the reporting operator will check the live GitHub setup and switch back to hidden Customize pages. See [execution details](RUNTIME_EXECUTION.md).

## KaminIDE 1.0.188 / Bridge 6.3.265 delivery — 2026-12-20

Source snapshot: release commit `21efc0c30`. Published in
[kaminide-v1.0.188](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.188).
It ships [#1919](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1919), [#1922](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1922), [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924), [#1926](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1926), [#1927](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1927), [#1928](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1928), [#1929](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1929), [#1931](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1931), [#1932](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1932), [#1933](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1933), [#1934](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1934), [#1935](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1935).

The live gate ran on a candidate image of the release content (main `b0625fd41`),
on Claude. The published image has not had its own post-release check yet; the
details are in
[RUNTIME_EXECUTION.md](RUNTIME_EXECUTION.md#пачка-10188--сверка-после-релиза-2026-12-20).

- [INC-0186](runtime-issues/INC-2026-0186.md): the remaining paths are
  delivered by [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924) and [#1932](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1932). The live gate passed for an app that is
  killed and relaunched; the app that does not come back passed in the previous
  round. The card is done.
- [INC-0176](runtime-issues/INC-2026-0176.md): in verify. A queued row with an
  attachment showed the file's local path in this round; a real folder drop is
  still not run.
## KaminIDE 1.0.187 / Bridge 6.3.264 delivery — 2026-12-19

Source snapshot: release commit `42fd5c989`. Published in
[kaminide-v1.0.187](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.187).
It ships [#1911](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1911), [#1912](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1912), [#1915](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1915), [#1917](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1917), [#1918](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1918), [#1920](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1920) and [#1921](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1921).
The published image passed a post-release check on the stand, on Claude. The
details are in
[RUNTIME_EXECUTION.md](RUNTIME_EXECUTION.md#пачка-10187--сверка-после-релиза-2026-12-19).

- [INC-0186](runtime-issues/INC-2026-0186.md): its implementation [#1911](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1911) is
  delivered, and the live gate passed on the candidate. The card's status is
  updated by [#1924](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1924).
- Found during the round, not yet registered: an app restart while children run
  leaves them RUNNING without a result. It is the same on 6.3.263, so it is not
  a regression of this release.
## KaminIDE 1.0.186 / Bridge 6.3.263 delivery — 2026-12-19

Source snapshot: release commit `659067cec`. Published in
[kaminide-v1.0.186](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.186).
The published image passed a post-release check on the stand, on Claude. The
per-card table, gates and owners are in
[RUNTIME_EXECUTION.md](RUNTIME_EXECUTION.md#пачка-10186--сверка-после-релиза-2026-12-19).

- New, open: [INC-0186](runtime-issues/INC-2026-0186.md) (child agents
  stall after a link cut aborts their tool call; present since at least
  1.0.185). Fix [#1911](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1911)
  is in review. Gate: live Reconnect with children, and a real network cut.
- No open card was delivered in this release.
- Still open: INC-0174, 0175 (gate "Antigravity signed in"), 0176, 0177,
  0180 and 0185.
## KaminIDE 1.0.185 / Bridge 6.3.262 delivery — 2026-12-19

Source snapshot: release commit `2a4329bb1`. Published in
[kaminide-v1.0.185](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.185).
The published image passed a post-release check on the stand, on Claude. The
per-card table, gates and owners are in
[RUNTIME_EXECUTION.md](RUNTIME_EXECUTION.md#пачка-10185--сверка-после-релиза-2026-12-19).

- Accepted live and `done` (lead, 2026-12-19): [INC-0183](runtime-issues/INC-2026-0183.md)
  (a CLI panel holds the chat) and [INC-0184](runtime-issues/INC-2026-0184.md)
  (a left engine's agents stay running after a switch).
- Delivered, `verify`, gate "Antigravity signed in":
  [INC-0175](runtime-issues/INC-2026-0175.md) (#1850).
- Registered, no fix yet: [INC-0185](runtime-issues/INC-2026-0185.md).
- Still open from earlier batches: INC-0174, 0176, 0177 and 0180.
## KaminIDE 1.0.184 / Bridge 6.3.261 delivery — 2026-12-19

Source snapshot: release commit `1003b9eb8`. Published in
[kaminide-v1.0.184](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.184).
The published image passed a post-release check on the stand. The per-card
table, gates and owners are in
[RUNTIME_EXECUTION.md](RUNTIME_EXECUTION.md#пачка-10184--сверка-после-релиза-2026-12-19).

- Accepted live and `done`: [INC-0181](runtime-issues/INC-2026-0181.md) and
  [INC-0182](runtime-issues/INC-2026-0182.md).
- New, `confirmed`, fix merged after the tag:
  [INC-0183](runtime-issues/INC-2026-0183.md) (a CLI panel holds the chat;
  ships in 1.0.185).
- Still open from 1.0.182: INC-0174, 0175, 0176, 0177 and 0180.

## Shell PROJECTS and keyboard audit awaiting acceptance — 2026-12-18

[INC-2026-0166](runtime-issues/INC-2026-0166.md) and
[INC-2026-0173](runtime-issues/INC-2026-0173.md) are prepared in
[PR #1824](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1824), merged with
main 0e040dbc4 and including the focus-test isolation fix in #1836. PROJECTS
layout/pointer regressions and hidden synthetic captures pass; earlier GitHub
checks passed for keyboard and disabled states. The refreshed head requires
GitHub CI under the lead's low-disk instruction. Lead owns merge and deployment
observation.

## KaminIDE 1.0.182 / Bridge 6.3.259 delivery — 2026-12-18

Source snapshot: release commit `9d7fafc33`. Published in
[kaminide-v1.0.182](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.182);
each card's `Published fix` record is checked against the tag. The per-card
table, gates and owners are in
[RUNTIME_EXECUTION.md](RUNTIME_EXECUTION.md#пачка-10182--сверка-после-релиза-2026-12-18).

- Accepted live and `done`: [INC-0160](runtime-issues/INC-2026-0160.md),
  [INC-0168](runtime-issues/INC-2026-0168.md) (held-message remainder in
  [INC-0174](runtime-issues/INC-2026-0174.md)) and
  [INC-0169](runtime-issues/INC-2026-0169.md).
- Delivered, `verify`: INC-0157, 0158, 0159, 0161 (Antigravity remainder in
  [INC-0175](runtime-issues/INC-2026-0175.md)), 0163, 0164, 0165 and 0167.
- New after the release: INC-0174, INC-0175,
  [INC-0176](runtime-issues/INC-2026-0176.md) and
  [INC-0177](runtime-issues/INC-2026-0177.md).

## Bridge CPU implementation awaiting acceptance — 2026-12-16

Published in 1.0.182 on 2026-12-18; the remaining gate is in the 1.0.182
section above.

[INC-2026-0158](runtime-issues/INC-2026-0158.md): shared incremental terminal
screen, command-scoped refusal observation, event-driven journals and bounded
asynchronous recovery, attributed timers and health diagnostics. Isolated
operation-count regressions pass; exact-commit CI mirror and lead-owned live
stand acceptance remain gates. Private evidence is in the worker's
`split-2026-10-06/agents/cxcpu/REPORT.md`; no deployed CPU or memory claim.

## Integration batch source acceptance, 2026-11-26

The following fixes shipped in [kaminide-v1.0.130](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.130). The automated merge gates passed. The deployment owner will check the last column after publication.

| Incident | Merged fix | Verified scenario | Deployment observation |
| --- | --- | --- | --- |
| [INC-0133](runtime-issues/INC-2026-0133.md) | [#1223](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1223) | both switch directions and original answers | switch in both directions in one disposable chat |
| [INC-0134](runtime-issues/INC-2026-0134.md) | [#1222](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1222) | resumed RPC and real 0.170.0 CLI with a mock HTTP provider | compare new and resumed turns at different selected levels |
| [INC-0135](runtime-issues/INC-2026-0135.md) | [#1221](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1221) | first tools/list on create, resume and switch | find a test tool on the first turn |
| [INC-0136](runtime-issues/INC-2026-0136.md) | [#1224](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1224) | real child handshake and repeated connection error control | connect a permitted peer and list its tools |
| [INC-0137](runtime-issues/INC-2026-0137.md) | [#1225](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1225) | filtered catalog, native and legacy Max, rejected change and next turn | compare the picker with model/list and restore the selected effort |
| [INC-0138](runtime-issues/INC-2026-0138.md) | [#1226](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1226) | panel mount, late connection, tab switch and delayed reply | open Customize before connecting and switch between chats |
| [INC-0139](runtime-issues/INC-2026-0139.md) | [#1227](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1227) | local status receipt without a model turn and ordinary text pass-through | send /status in a disposable Codex chat |

## Acceptance on the published server 6.3.206 — 2026-11-26

Acceptance by the release executor `rel129` on the published
`dykamino/open-claude-bridge:6.3.206` image (own container, no network, empty
Codex home, no account or model). The details are in each card's dated
section.

| Card | Result | Remaining |
| --- | --- | --- |
| [INC-0129](runtime-issues/INC-2026-0129.md) | passed: Codex Interactive and Resume start in the browser terminal (`--no-daemon`); they exited with code 1 on 6.3.205 | deployment owner observation |
| [INC-0130](runtime-issues/INC-2026-0130.md) | passed: output written before the PTY exit reaches the client before the exit frame | deployment owner observation |
| [INC-0132](runtime-issues/INC-2026-0132.md) | passed: a Codex virtual PTY (PID 0) reports no metrics instead of the container tree | deployment owner observation |
| [INC-0131](runtime-issues/INC-2026-0131.md) | not applicable: investigation, no fix | fresh capture of one synthetic first turn |

## Acceptance on the published KaminIDE 1.0.127 — 2026-11-26

Acceptance by the release executor `rel128` on the payload of the
`kaminide-v1.0.127` release installer (own hidden copy, empty profile, in-app
probe only). The details are in the card's dated section.

| Card | Result | Remaining |
| --- | --- | --- |
| [INC-0128](runtime-issues/INC-2026-0128.md) | passed: 30 rounds of new session, two files, delete: 272.4 → 273.6 MB from round 10 to 30, 0.04 MB per round | done (accepted 2026-11-26) |

## Acceptance on the published KaminIDE 1.0.121 — 2026-11-20

Acceptance by the executor `kacc26` on a private copy of the installed
`kaminide-v1.0.121` (own profile, hidden desktop) and source tests on the
`kaminide-v1.0.121` tree. Stubs only, no real model. The details are in each
card's dated section. Closing a card as `done` is the maintainer's decision.

| Card | Result | Remaining |
| --- | --- | --- |
| [INC-0122](runtime-issues/INC-2026-0122.md) | passed: WM_CLOSE 10/10 within 0.42 s, close button 10/10 within 0.57 s, CPU under 60 %, relaunch normal | maintainer decision |
| [INC-0089](runtime-issues/INC-2026-0089.md) | passed: automated LSP label tests | Linux Podman run |
| [INC-0090](runtime-issues/INC-2026-0090.md) | passed: automated TabManager tests | Linux Podman run, stdio reproducer |
| [INC-0098](runtime-issues/INC-2026-0098.md) | passed: automated render tests | live session with a real model |
| [INC-0101](runtime-issues/INC-2026-0101.md) | passed: automated queue tests | maintainer decision |
| [INC-0102](runtime-issues/INC-2026-0102.md) | automated part passed | live `/resume` with a real CLI |
| [INC-0125](runtime-issues/INC-2026-0125.md) | automated part passed | live server restart 3/3 |
| [INC-0015](runtime-issues/INC-2026-0015.md) | automated part passed | isolated dashboard runtime |
| [INC-0016](runtime-issues/INC-2026-0016.md) | automated part passed | reconciliation with the acceptance list |
| [INC-0019](runtime-issues/INC-2026-0019.md) | automated part passed | Linux WS and Windows save/progress gates |
| [INC-0051](runtime-issues/INC-2026-0051.md) | automated part passed | Windows link activation |

No card failed in this run.

## Acceptance on the published KaminIDE 1.0.116 / server 6.3.193 — 2026-11-19

Live acceptance by the executor `kacc18` on the installed release
`kaminide-v1.0.116` (`a52709b9`) and the acceptance container on 6.3.193.
The details are in each card's dated section. Closing a card as `done` is the
maintainer's decision after review; this run only records results.

| Card | Result | Remaining |
| --- | --- | --- |
| [INC-0110](runtime-issues/INC-2026-0110.md) | passed: first frame 2.3 s on a cold profile copy, one HTML per view (16/16) | done (accepted 2026-11-19) |
| [INC-0111](runtime-issues/INC-2026-0111.md) | passed: two concurrent profiles, each wrote only its own `globalStorage`, home Bridge files untouched | done (accepted 2026-11-19) |
| [INC-0112](runtime-issues/INC-2026-0112.md) | passed: stdio server via `C:\Program Files\nodejs\node.exe` with spaced script path and argument connected | done (accepted 2026-11-19) |
| [INC-0073](runtime-issues/INC-2026-0073.md) | passed: no `KAMIN_CEF_FORCE_SW`, hardware profile, chat and Console draw | done (accepted 2026-11-19) |
| [INC-0074](runtime-issues/INC-2026-0074.md) | passed: not-found notice, input disabled, no server session, Retry keeps id, Start new creates one | done (accepted 2026-11-19) |
| [INC-0063](runtime-issues/INC-2026-0063.md) | passed: narration between tool groups in chat matches Console | done (accepted 2026-11-19) |
| [INC-0088](runtime-issues/INC-2026-0088.md) | passed: final multi-block reply starts with the same sentence in chat and Console | done (accepted 2026-11-19) |
| [INC-0072](runtime-issues/INC-2026-0072.md) | passed: `project_sessions_list` answered in an ordinary turn | done (accepted 2026-11-19) |
| [INC-0081](runtime-issues/INC-2026-0081.md) | passed on the stand: resumed conversation after container recreation, no hook errors | verify: production observation remains (lead/owner) |
| [INC-0071](runtime-issues/INC-2026-0071.md) | observation: `emptyWindowWithRows` 0 over 17 renders | BR-22 classification |
| [INC-0079](runtime-issues/INC-2026-0079.md) | partial: wheel reaches the alternate-screen CLI | rest of the native gate |

Not checkable on the local stand: INC-0023 and INC-0025 need sleep, RDP and
DPI transitions of the only machine. INC-0041, 0042 (field part), 0044, 0054,
0091, 0092 and 0114 need the deployment owner's environment or production
use. INC-0055 needs IPC fault injection that the release build does not have.
INC-0117 and INC-0078 belong to the lead's engine batch and reconciliation.
Not run in this batch: INC-0015, 0016, 0019, 0053, 0064, 0070, 0089, 0090 and
0093 (the next acceptance run).

## KaminIDE 1.0.104 delivery: large tool results reach the model — 2026-11-15

Delivery reconciliation 2026-11-15, source `origin/main`
`41099983f57815c0963389a5deea129bd6188cb1` (release #945):
[KaminIDE 1.0.104](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.104)
/ server 6.3.181 is published. The ancestry of #943 (`2f7b0c22`) in the tag and the
published Release were checked; the image is
`docker.io/dykamino/open-claude-bridge:6.3.181@sha256:ca75abffe54c10e66b2fa511b4f4e1428d69e1b62f39440560152fb38883fdf1`.
[INC-0121](runtime-issues/INC-2026-0121.md) is resolved for its accepted scope.
The exact-head live run on `7a0c80de` read a 200 KB file inline, got head, tail
and a client path for `seq 1 200000` and read that path back, and saw the Grep
pagination marker ([private evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/201)).
Codex sessions were not exercised live. Publication is not acceptance in the
owner's environment.
## KaminIDE 1.0.103 delivery: message sent during reconnect — 2026-11-15

Delivery reconciliation 2026-11-15, source `origin/main`
`5a7919a3c29ee76b9c340d06592705bd988914be` (release #941):
[KaminIDE 1.0.103](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.103)
/ server 6.3.180 is published. The ancestry of #938 in the tag and the published
Release were checked; the image is
`docker.io/dykamino/open-claude-bridge:6.3.180@sha256:b61ee7b41f76ca18ecc7c19616f0f20869bc8f8e4ef1d42791b8c6917cb8cf2b`.
[INC-0120](runtime-issues/INC-2026-0120.md) is resolved for its accepted scope.
The exact-head gate on `eaa6d51f` showed red on 1.0.102 ("Queued", no answer)
and green on the candidate (text restored to the message box, a single answer
after resend). The release candidate `ba850cbf` repeated it against a server
built from the release commit ([private gate evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/5c9d20d9078b0171cb546fdaffaaea1cf075fba3/incidents/INC-2026-0120/evidence/2026-11-15-pr938-gate-eaa6d51f)).
The browser-workspace part is covered by automated tests only. Publication is
not acceptance in the owner's environment.
## KaminIDE 1.0.102 delivery: first message after a server restart — 2026-11-15

Delivery reconciliation 2026-11-15, source `origin/main`
`92aadd0be167d5180cf670abed741b4894695329` (release #937):
[KaminIDE 1.0.102](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.102)
/ server 6.3.179 is published. The ancestry of #934 in the tag and the published
Release were checked; the image is
`docker.io/dykamino/open-claude-bridge:6.3.179@sha256:0a81327d19735fc70fdf104c9ede2e9a044a7feb63d795d37b3f35cc9612cba5`.
[INC-0119](runtime-issues/INC-2026-0119.md) is resolved for its accepted scope.
The exact-head Windows gate showed a red result on 6.3.178 (clipped in 2 of 2
runs) and a green result on the fix head (intact in 2 of 2 runs, plus a second
request). The release candidate `bd1943e3` and the release commit have the same
tree ([private gate evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/9230a76c5360dc93bb3619d83b46d14b950c93e6/incidents/INC-2026-0119/evidence/2026-11-15-pr934-gate-046d53fa)).
Publication is not acceptance in the owner's environment.

Open: [INC-0120](runtime-issues/INC-2026-0120.md). A message sent while the chat
reconnects is dropped by the extension and stays "Queued"; it is a known issue
of 1.0.102. Fix PR #938 is open. Its first gate was withdrawn because the
committed bundles did not match a build from source. Next artifact: a head with
rebuilt bundles, then a repeated Windows gate by `kacc`.
## KaminIDE 1.0.101 delivery: hook-condition lease recovery — 2026-11-15

Delivery reconciliation 2026-11-15, source `origin/main`
`f89e0db6338767c7cf3bee7a3598725b88243bbc`; release #926
`bfbf43f480098c9687d11ec4244f2d659b5076b4`:
[KaminIDE 1.0.101](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.101)
/ server 6.3.178 is published. Git ancestry of #869, #917 and #923 in the tag
and the published Release were checked. [INC-0118](runtime-issues/INC-2026-0118.md)
and its parent [INC-0107](runtime-issues/INC-2026-0107.md) are resolved for their
accepted scope: the exact-candidate Windows gates already passed, including
lease recovery after forced 5 s and 30 s CLI pauses. The release candidate and
release commit have the same tree ([private gate evidence](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/ccf4e8a19a8db6a47b1221ccf56ef80a323a5a6a/incidents/INC-2026-0118/evidence/2026-11-15-release-1.0.101-gate)).
No remaining gate is claimed completed merely by publication. The original CLI
stall remains unattributed. First-message truncation after a server restart and
the gate script's history-reload/count error are separate investigations owned
by `cxstats`; next artifact: corrected wait-condition regression and a single
prompt replay, with a new incident only if the product defect is confirmed.

The dated sections below preserve their historical delivery snapshots.

## KaminIDE 1.0.100 delivery: native hook conditions and the frame clear — 2026-11-14

Delivery reconciliation 2026-11-14, source `origin/main`
`b8686e74` (release #919):
[KaminIDE 1.0.100](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.100)
/ server 6.3.177 is published. Ancestry of #869, #917 and #905 in
`kaminide-v1.0.100` checked. [INC-0107](runtime-issues/INC-2026-0107.md) is
`verify`: both parts are published, but the gate on the installed release
candidate found [INC-0118](runtime-issues/INC-2026-0118.md) — after a stall of
the CLI longer than 3 s the conditions on prompt, agent and mcp_tool hooks stop
applying for the rest of the session. It is listed in the release's known
issues; the fix [#923](https://github.com/dykamino-coder/gpui-kamin-ide/pull/923) (`6aa64804`) is merged after its Windows gate
and awaits the next release. The candidate gate (silent install over 1.0.99,
start, first frame on Intel Iris Xe without a switch to software rendering, a
send, hooks) is in the [private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/d07ebf4c478c9136fc2dbc38f7b0f88b23678664/incidents/INC-2026-0118/evidence/2026-11-14-release-1.0.100-gate).
The automatic relaunch after an update was not exercised.
[#895](https://github.com/dykamino-coder/gpui-kamin-ide/pull/895) for [INC-0117](runtime-issues/INC-2026-0117.md) is in the tag
but not in the installer (engine code); its exact-RGB run stays with the lead.

## KaminIDE 1.0.99 delivery: hook output and host shutdown — 2026-11-14

Delivery reconciliation 2026-11-14, source `origin/main`
`dc7246fd` (release #911):
[KaminIDE 1.0.99](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.99)
/ server 6.3.176 is published. Ancestry of #908 and #909 in `kaminide-v1.0.99`
checked. BR-18B (#908) is `done` by its automated acceptance. #909 removes the
shutdown regression that #900 shipped in 1.0.98 (BR-18A stays `done`). The gate on
the installed release candidate (silent install over 1.0.98, a send, local and
server hook markers) and the publication checks are in the
[private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/4a6f7c255305d9665b095109714e298865d8c806/incidents/BR-18/evidence/2026-11-14-release-1.0.99-gate).
A live quit inside 5 s of a tab close and the automatic relaunch after an update
were not exercised.

The fixes merged after this release are recorded in the 1.0.100 section above.

## KaminIDE 1.0.98 delivery: window present, host dialogs across reconnects, session-limit reason and local SessionEnd — 2026-11-14

Delivery reconciliation 2026-11-14, source `origin/main`
`3685c3e7` (release #902):
[KaminIDE 1.0.98](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.98)
/ server 6.3.175 is published. Ancestry of #892, #896, #898 and #900 in
`kaminide-v1.0.98` checked. BR-31A (#892), BR-19A (#896), BR-05B (#898) and
BR-18A (#900) were accepted on their candidates before the release and stay
`done`. The engine changes #791, #865, #882 and #893 ship in the same release.
The gate on the installed release candidate (silent install over 1.0.97, a send,
a local `SessionEnd` marker on a tab close) and the publication checks are in the
[private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/tree/954bb533a1af411fea126e35a6b8cf9d7c14d6dc/incidents/BR-18/evidence/2026-11-14-release-1.0.98-gate).
The automatic relaunch after an update was not exercised.

## KaminIDE 1.0.97 delivery: Bridge reconnect, warm pool, session list focus and diag log — 2026-11-14

Delivery reconciliation 2026-11-14, source `origin/main`
`0e3f9ce2` (release #889):
[KaminIDE 1.0.97](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.97)
/ server 6.3.174 is published. Ancestry of #873, #875, #879, #885 and #886 in
`kaminide-v1.0.97` checked. Publication is not acceptance: INC-2026-0100 (#873),
BR-29B (#875) and BR-05A (#885) are done by their automated acceptance; BR-05
(#879) and BR-31 (#886) stay `verify` with the next steps in their rows below.
The gate on the installed release candidate (close tab in the reconnect window,
send after respawn, R6 19/20) is in the
[private package](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/180).

## KaminIDE 1.0.94 delivery: interrupt tree stop, hooks, past segment scroll and embedding API — 2026-11-11

Delivery reconciliation 2026-11-11, source `origin/main`
`b04b4b2d1bb152ae8f3c0ffe8dead522671c957a`:
[KaminIDE 1.0.94](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.94)
/ server 6.3.171 is published (tag commit `8dff4308`, ancestry checked), with
the embedding packages `kaminide-bridge-workspace-host-6.3.171.tgz` and
`kaminide-bridge-browser-client-6.3.171.tgz`. Publication is not acceptance.
Acceptance run 2026-11-11 on the released installer, server image and
packages, Windows only: the five cards below are `done`. Do not reimplement
#738, #743, #745, #747, #748, #749 or #752. This section replaces the earlier
"merged, not published yet" section; the `ready/change` and `verify` states
of these cards in the 1.0.93 and 1.0.92 sections below are history.

- [INC-0096](runtime-issues/INC-2026-0096.md): `done`. Windows client part
  [#738](https://github.com/dykamino-coder/gpui-kamin-ide/pull/738) (`2c5ea735`). Gate 2 passed on the installed 1.0.94: 8
  interrupts in 4 variants (native child, MSYS child, both, PowerShell tool)
  ran under the Job Object runner, the whole tree was gone 36 to 57 ms after
  Stop and nothing was left. Not run: background shells, hooks and plugin
  monitors, which keep the earlier cleanup. No next artifact.
- [INC-0103](runtime-issues/INC-2026-0103.md): `done`. Fix
  [#743](https://github.com/dykamino-coder/gpui-kamin-ide/pull/743) (`83053f75`). On the installed 1.0.94 hooks ran in the tab
  folder, and in the home directory for a tab without a folder or with a
  missing folder, with no hook error line in the chat or the server log. The
  socket cuts and the resumed session were verified on the candidate only and
  were not repeated on the released build. No next artifact.
- [INC-0106](runtime-issues/INC-2026-0106.md): `done`. Fix
  [#747](https://github.com/dykamino-coder/gpui-kamin-ide/pull/747) (`4ecb8cbb`), server only. On image 6.3.171 hooks with the
  matchers `Bash` and `Edit|Write` ran once per matching tool call in three
  tabs and read the native tool name. Not run live: matchers for
  `PostToolUseFailure`, `PermissionRequest` and `PermissionDenied` and
  regular-expression matchers. No next artifact.
- [INC-0104](runtime-issues/INC-2026-0104.md): `done`. Fix
  [#752](https://github.com/dykamino-coder/gpui-kamin-ide/pull/752) (`5a8752ea`), webview only. On the installed 1.0.94 a past
  segment scrolls to its first record with the wheel, End, PageUp and Home, and
  the current conversation follows a streamed reply after the return. Not run
  on the released build: a tab with a working folder, the scrollbar thumb and
  scrolling during a running turn. No next artifact.
- [INC-0105](runtime-issues/INC-2026-0105.md): `done`. Embedding changes
  [#745](https://github.com/dykamino-coder/gpui-kamin-ide/pull/745) (`d42127f0`, close code 4001 on `/bridge`),
  [#748](https://github.com/dykamino-coder/gpui-kamin-ide/pull/748) (`6e5c262a`, `file-tree:create-dir`) and
  [#749](https://github.com/dykamino-coder/gpui-kamin-ide/pull/749) (`7429e318`, HTTP and WebSocket bases). All three passed in
  a real browser from the released packages on Windows; the host dependencies
  and the page scaffolding came from a repository checkout. Not run: a Linux
  host, a webpack or `type: 'module'` remote, a base on another site, CSS and
  image assets. No next artifact.
- Open and not delivered by this release:
  [INC-0107](runtime-issues/INC-2026-0107.md) (`confirmed`; the `if` field
  of a hook written for a native tool never holds; seen again in this run) and
  [INC-0108](runtime-issues/INC-2026-0108.md) (confirmed by source, not run
  live; an external stdio MCP server without a configured directory starts in
  the application directory). Next artifact for each: a Fix PR by its executor.
## KaminIDE 1.0.93 delivery: host tool declaration and client management groups — 2026-11-11

Delivery reconciliation 2026-11-11, source `origin/main`
`a977a737899d6ad5bdad01a03877a9ec1dbc95d4`:
[KaminIDE 1.0.93](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.93)
/ server 6.3.170 is published (tag commit `1fe4cac5`, ancestry checked), with
the embedding packages `kaminide-bridge-workspace-host-6.3.170.tgz` and
`kaminide-bridge-browser-client-6.3.170.tgz`. Publication is not acceptance.
Acceptance run 2026-11-11 on the released image and packages: INC-0097 is
`done`. Do not reimplement #732.

- [INC-0097](runtime-issues/INC-2026-0097.md): the Bridge server serves the
  tools and the wording that the client host declares,
  [#732](https://github.com/dykamino-coder/gpui-kamin-ide/pull/732)
  (`3c323c2c`). `done`: the gate passed on 2026-11-11 on a server from image
  6.3.170 for a Linux workspace host of the same release (no PowerShell, "the
  workspace host (Linux)", an undeclared tool is rejected), for KaminIDE 1.0.93
  on Windows (PowerShell present, "the user's machine (Windows)") and for a
  6.3.169 host without a declaration (full list, earlier texts). No next
  artifact; the table is in the card.
- The typed `mcp`, `skills`, `agents`, `plugins` and `hooks` groups of
  `@kaminide/bridge-browser-client`,
  [#730](https://github.com/dykamino-coder/gpui-kamin-ide/pull/730)
  (`2c8a0eb5`), ship in the same release. They have no runtime card; the
  published package was checked for these types and for version 6.3.170.
  Live check 2026-11-11 from the released client against the 6.3.170 server:
  a read and a write with rollback passed for `mcp` (`servers`, `addServer`,
  `testServer`, `removeServer`), `skills` (`list`, `create`, `read`, `remove`),
  `plugins` (`installed`, `marketplaces`, `addMarketplace`, `browse`,
  `removeMarketplace`) and `hooks` (`list`, `listAll`, `save`, `remove`);
  `agents` has only `list`, which passed. The state after the run equals the
  state before it.
- [INC-0095](runtime-issues/INC-2026-0095.md) (`done`) and
  [INC-0096](runtime-issues/INC-2026-0096.md) (`ready/change`): no new change
  in 1.0.93. Their state was set by the acceptance run on 1.0.92 / 6.3.169 (see
  the section below). The Windows process-tree stop for INC-0096 is not in this
  release.

## KaminIDE 1.0.92 delivery: mod sync and interrupt — 2026-11-11

Delivery reconciliation 2026-11-11, source `origin/main`
`a6c88eaafe7265cac654051a395dd8cb449eb45f`:
[KaminIDE 1.0.92](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.92)
/ server 6.3.169 is published (tag commit `b73bc76d`, ancestry checked). It is
the first release that attaches the embedding packages
`kaminide-bridge-workspace-host-6.3.169.tgz` and
`kaminide-bridge-browser-client-6.3.169.tgz`. Publication is not acceptance.
Acceptance run 2026-11-11 on the released image and packages, reconciled at
`origin/main` `1fe4cac5`: results per card below. Do not reimplement #724 or
#727.

- [INC-0095](runtime-issues/INC-2026-0095.md): `done`. Plugins with a hooks
  module reach the Bridge server's CLI with their file tree,
  [#724](https://github.com/dykamino-coder/gpui-kamin-ide/pull/724)
  (`8ea084b0`). Verified 2026-11-11 on the released image 6.3.169 with the
  released client package: a test mod installed through the client library is
  synced and its hook fires in a new Bridge session. Mod UI has no client
  channel and no fix is planned.
- [INC-0096](runtime-issues/INC-2026-0096.md): `ready/change`. The server fix
  [#727](https://github.com/dykamino-coder/gpui-kamin-ide/pull/727)
  (`54fea075`) is verified: gate 1 passed 10 of 10 on a Linux client host
  (process gone in 16 to 27 ms). Gate 2 failed in KaminIDE 1.0.92 on Windows:
  the tree that `taskkill /T /F` sees exits in 1.38 to 1.65 seconds, and an
  MSYS child (`sleep` from Git Bash) survives in 8 of 8 runs. Next artifact: a
  client Change PR for the Windows tree stop (Job Object is the candidate),
  then a repeat of gate 2. Owner: next maintainer run. Do not reimplement #727.
- [INC-0093](runtime-issues/INC-2026-0093.md): stays `verify`. No new change in
  1.0.92. A stand run on server 6.3.169 (Linux embedding client and KaminIDE
  1.0.92 on Windows, tool calls around `/clear`, a reconnect and in-session
  `/resume`) found no `Session destroyed`. The field observation of production
  sessions by the lead is still not run (see the section below).
- [INC-0094](runtime-issues/INC-2026-0094.md) stays `reported`: the embedding
  packages ship with the single-owner state model; research is the next step.

## Live CLI calls ending in `Session destroyed` — 2026-11-11

[INC-0093](runtime-issues/INC-2026-0093.md): SessionEnd from a running CLI
(`/clear`, `/resume`) finalized the live session, and calls lost with a dead
client socket were never redelivered after reattach. Fix merged in
[#714](https://github.com/dykamino-coder/gpui-kamin-ide/pull/714) (`3aae2d07`).

Delivery reconciliation 2026-11-11, source `origin/main`
`f36b0b75d7c01f3954b669b762f55c995d3a2fcc`: #714 is published in
[KaminIDE 1.0.91](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.91)
/ server 6.3.168 (tag commit `5f91653a`, ancestry checked). Status stays
`verify`: the field observation has not been run. Owner: lead. Gate: on
production sessions upgraded to 6.3.168 or newer, no `Session destroyed` on a
running CLI and no client call hanging after a reconnect. Next artifact: a
verification Diagnostic PR. Do not reimplement #714. Other sections of this
overview keep their own dates and baselines.

## Browser workspace monitor proof follow-up — 2026-11-10

Fresh main `118beaad`: [INC-0087](runtime-issues/INC-2026-0087.md) remains in
progress. Lead merged #693/#694/#696 (MCP behavior, owned PTY disposal and LSP
behavior); #695 authentication/tab persistence is pending lead review. The next
bounded artifact proves six monitor API/channel pairs using the production
browser transport and shared manager with independently traced synthetic
processes, including zero-page forwarding and process cleanup. Claude lead
reviews/merges implementation. Exhaustive execution receipts and the final
composed actual-model acceptance remain open; the owner does not run tests.
Historical evidence and its narrower claims below are retained.

## Browser restart persistence follow-up — 2026-11-10

[INC-0092](runtime-issues/INC-2026-0092.md): confirmed loss of host open tabs and
saved titles on resume after restart; bounded fix and real disk/process/browser
regressions prepared in [#682](https://github.com/dykamino-coder/gpui-kamin-ide/pull/682). Lead reviews and
merges the single Change PR; owner deployment observation belongs to the lead.
The wider INC-0087 parity/acceptance scope remains open.

## Выборочная сверка browser workspace INC-0087 — 2026-11-09

Source `origin/main` `65fa7467`: [INC-0087](runtime-issues/INC-2026-0087.md)
остаётся **in progress**. #639–#646, #648, #650 и #653 слиты; #647/#649/#654
закрыты как covered. #652 обновлён обычным merge до дерева main, его
memory-token source уже включён через #648. Открыты #655 (PREVIEW/HMR) и #657
(восстановление fallback queue receipts после потери страницы).

Реализованы shared client host, тот же browser App, файлы/watches, host PTY,
browser adapters, executable/Podman packaging и source-derived capability gate.
Live subset #653: 15/15 PASS на source tree, совпадающем с main `65fa7467`, включая
title/toast hooks; pending #655/#657 в прогон не входят. Это не финальная приёмка
полного паритета. Текущий
`test:parity` проверяет три declared implemented prerequisites, но не кодирует
оставшиеся host-page/FilePanel state и PREVIEW/HMR. Следующий шаг исполнителей:
добавить эти readiness gates, поведенческое доказательство всех capabilities и
финальный composed Linux Podman прогон; Claude lead принимает/мержит результаты.
Owner не выполняет тестирование. Release/publication не проводились. Другие
исторические строки обзора этим не пересчитаны.

## Выборочная сверка INC-0080 retention — 2026-11-03

Source `origin/main` `d1206b79d2836d028090f16457315d3db14716c7`.
Контракт [#605](https://github.com/dykamino-coder/gpui-kamin-ide/pull/605)
и server fix [#606](https://github.com/dykamino-coder/gpui-kamin-ide/pull/606)
приняты: результаты Task handles сохраняются до TTL, место резервируется до
dispatch, terminal payloads читаются с диска; foreground retention overload
использует bounded ordinary SSE, explicit background отклоняется до исполнения.
Candidate `84c97a09`: required CI/Docker dry run passed; local Docker typecheck,
lint, 651 passed / 6 existing skips. Windows native acceptance не требуется и
не заявлена; deployment observation у владельца после выкладки.

**INC-0080:** retention source contract done; [KaminIDE 1.0.85](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.85) / server 6.3.162 опубликованы. Сам incident остаётся
open для неизвестной причины historical field hangs и точно описанного next
capture. **INC-0082:** не повторять старый admission fix; новый retention contract
заменяет early-eviction policy, а не объявляет безлимитную background очередь.
Следующий шаг — обычная выкладка и наблюдение владельца. Остальные строки и их historical baselines ниже
не выдаются за повторно проверенные; BR-02/03 и native/CEF scope не изменены.

## Выборочная сверка доставки INC-0082 — 2026-10-30

Проверены merged [#537](https://github.com/dykamino-coder/gpui-kamin-ide/pull/537)
(`9ebc9989e8616a5ed1a6580fb31adf976d42f0f8`) и
[#539](https://github.com/dykamino-coder/gpui-kamin-ide/pull/539)
(`2498ffe877b72f99ac0e1b52d68db6fe244ad6aa`), их ancestry в опубликованном
`kaminide-v1.0.82` / server 6.3.159 и сохранение в опубликованном 1.0.83 / 6.3.160.
Source acceptance завершена 2026-10-31 в [#556](https://github.com/dykamino-coder/gpui-kamin-ide/pull/556);
проверки запускались 2026-10-30. Исторические базы, численности и статусы остальных
задач ниже не пересчитаны. Новый release не нужен; close-out текущей пачки —
в [execution registry](RUNTIME_EXECUTION.md#текущая-пачка-rc-2026-10-30-inc82-83--сверка-завершена-2026-10-31).

| INC | Текущее состояние | Следующий owner / artifact |
| --- | --- | --- |
| [INC-0082](runtime-issues/INC-2026-0082.md) | resolved для terminal-count admission; #537/#539 доставлены в .159; source matrix принята после 73 server tests и actual-limit sequence 4,100 / 20 owners + 700 / owner | admission fix повторять не нужно. Maintainer: ready retention/overload decision в [INC-0080](runtime-issues/INC-2026-0080.md#task-result-retention-follow-up--2026-10-30); deployment owner: count-only observation, не проведено |

Текущие лимиты: 400 working на сервер / 8 на MCP owner; хранение — 2048 записей,
256 на owner, 128 MiB. Это не суточная квота выполненных команд. Owner — durable
endpoint, не обязательно одна сессия или человек. Вытеснение может удалить ещё
не прочитанный завершённый результат до TTL; риск явно сохранён в карточке.
Bounded owner isolation/overload и multi-owner sequence проверены отдельно от
merge/release; это не гарантия scheduler fairness или production throughput.
Deployment observation не проведено. Повторная реализация #537/#539 не требуется.

## Выборочная сверка INC-0083 — 2026-10-31

Source snapshot: `origin/main` `09275cda8a5e10e12d106b582705537a1af36279`.
#536 (`a41554a769cbeb6918974362988fd9eb29e48911`) уже опубликован в
1.0.82 / 6.3.159, сохранён в .83/.84. Старые даты/численности общего обзора ниже
не пересчитаны. Это ограниченная source verification и routing, не UI pass.

| INC / связанная задача | Принятый результат / остаток | Следующий owner / artifact |
| --- | --- | --- |
| [INC-0083](runtime-issues/INC-2026-0083.md) | resolved для eager replay на paged clients; 73 server tests и isolated 20-reader / 300-child fixture прошли; историческая причина зависаний не установлена | loading fix не повторять; [BR-02](RUNTIME_RELIABILITY.md#br-02--calibrate-the-long-session-memory-envelope): maintainer с Windows стендом, точный synthetic large-view/control-tab research; BR-03 deferred до измерений. Deployment owner: authenticated CLI compact observation, не проведено |

Для paging нужны client/server 1.0.82 / 6.3.159 или новее; старый клиент .75
сохраняет legacy full replay. Серверный тест не подтверждает Windows memory/input
и не закрывает соседние native, Agents или hook задачи. Шесть исходных proposed
slices — исторические варианты исследования, не шесть обязательных новых багов.

## Выборочная системная сверка — 2026-10-29

Это связанный маршрут для длинных бесед, compact, субагентов и команд;
не полный пересчёт очереди и не расширение текущей execution-пачки. Исторические
численности и базы ниже сохраняют свои даты.

- [INC-0082](runtime-issues/INC-2026-0082.md): первоначальный отдельный P1 — terminal
  MCP Tasks занимали retained admission в .158. На 2026-10-30 #537/#539 уже доставлены
  в .159; source verification принята 2026-10-31, остаток — observation и INC-0080,
  а не повтор capacity fix. Исходный reproducer и private evidence сохранены.
- [INC-0083](runtime-issues/INC-2026-0083.md): исходный eager replay устранён #536
  для paged clients; актуальная verification и конкретный BR-02/03 остаток выше.
  Наблюдение об улучшении после обрезки не доказывает историческую причину.
- [INC-0078](runtime-issues/INC-2026-0078.md): #495/#499/#500 уже merged и доставлены
  в 1.0.81 / 6.3.158. Следующий шаг — сопоставить их evidence исходной приёмке,
  затем выполнять только остаток. Исправление DuckDB maintenance из [#1571](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1571)
  доставлено в 1.0.168 / 6.3.245. После обновления оператор сверяет результат
  дедупликации, число снимков и запас места на рабочем томе.

Новый full-system rewrite не утверждён. Maintainer фиксирует связанный snapshot
через coordination PR, начинает с независимого P1, затем выбирает bounded
server/protocol/client changes. Native CEF/input gates сохраняются там, где
они нужны; source/server work не ждёт нового полевого зависания. WPT/HTML progress
не закрывает эти контракты без production migration и соответствующей приёмки.

**Сверка доставки 2026-10-19:** public `origin/main`
`5790ee05ab3fd2b348db0f9fc7f160ca77f45b4b`; последний опубликованный immutable
release — KaminIDE **1.0.76 / server 6.3.153** (2026-10-19),
[#373](https://github.com/dykamino-coder/gpui-kamin-ide/pull/373).
HTML/WPT/cleanup commits сами по себе не означают миграцию production CEF.
Private evidence здесь не переаудировано целиком: metadata/link audit от
2026-10-12 и его базы сохранены ниже; для INC-0065 сверены merged #347,
immutable acceptance link и merged private #109. INC-0066 отдельно принят по
source/native-CLI контракту #369 и private #110; его доставка в 1.0.76 проверена
по immutable Release, installer provenance и Docker revision/digest.

На этом snapshot: **24 незавершённых BR из 32**, **34 незакрытых INC из 63**.
Приняты **8 BR**, **28 INC resolved** и **1 INC rejected** в своей доказанной области.
58 открытых записей — не 58 независимых багов: связи и prerequisites ниже.
INC-0065 приведён к уже принятому outcome #347; новых UI-прогонов эта сверка не заявляет.
BR-21A–E — планируемые children после decision, а не пять уже зарегистрированных задач.
Private storage IDs INC-0030/0035/0036 не создают дополнительные public задачи.

Это обзор маршрутов, не третий источник статусов и не новая execution-пачка.
Факты/acceptance — в [BR-карточках](RUNTIME_RELIABILITY.md) и
[INC-карточках](runtime-issues/); состояния BR, зависимости и snapshot выполнения —
в [исполняемом реестре](RUNTIME_EXECUTION.md). При следующем coordination/close-out
обновлять затронутые строки этого обзора вместе с canonical карточкой; дата/база
показывают предел актуальности. При расхождении сначала проверить merged PR и evidence.

## Выборочная сверка INC-0075/0076 после 1.0.80 — 2026-10-25

Source: public `origin/main` `03b72b295248ccc78bcf27c1a16c5838e4e4df0b`.
Проверены merged #412/#413, опубликованный immutable `kaminide-v1.0.80`
(релиз #425; server 6.3.157) и ancestry обоих fixes. Это обновление только
двух карточек; даты, source baseline и численность остального обзора
сохраняют исторический scope, полного переаудита нет.

| INC | Текущее состояние | Следующий owner / artifact |
| --- | --- | --- |
| [INC-0075](runtime-issues/INC-2026-0075.md) | resolved; #412 merged `d2847fe7`, Windows gate accepted on `409aa306`; published 1.0.80 | none: update/uninstall сохраняют другую копию, relaunch принят; field observation не требуется. Maintainer только при новой регрессии с evidence на build с fix |
| [INC-0076](runtime-issues/INC-2026-0076.md) | resolved; #413 merged `3e7c53de`, Windows gate accepted on `d6080462`; published 1.0.80 | none: overlap 24/21, card и auto/manual recovery приняты; field observation не требуется. Maintainer только при новой регрессии с evidence на build с fix |

[#425 Verification](https://github.com/dykamino-coder/gpui-kamin-ide/pull/425#verification-and-limitations)
сохраняет ссылки на task-specific acceptance; последующий
[Runtime acceptance comment](https://github.com/dykamino-coder/gpui-kamin-ide/pull/425#issuecomment-6388631189)
подтверждает update-over-1.0.79 и normal startup финального release candidate.
Непроверенные in-app delivery и остатки общей installer-матрицы не объявлены
пройденными. Повторная реализация или новый runtime run для исправления
устаревшего статуса не требуются.

## Уточнение hook/permission handoff — 2026-10-23

Source: `f819b57b`; это дополнение только к BR-07/10/11 и новому INC-0077,
не полный пересчёт backlog и не новая execution-пачка. Числа и остальные строки
сохраняют свои исторические даты.

- [BR-11](RUNTIME_RELIABILITY.md#br-11--inventory-native-cli-only-blocking-states):
  maintainer начинает с [конкретной матрицы](../../docs/HOOK_PERMISSION_ACCEPTANCE.md),
  искусственного hook и существующего private INC-0035 packet; исходный hook
  владельца не prerequisite. Следующий artifact — versioned CLI protocol decision.
- [BR-07](RUNTIME_RELIABILITY.md#br-07--surface-native-claude-attention-in-chat):
  после decision — поддерживаемое отображение/ответ в Chat; баннер Console не
  означает готовые Allow/Deny. BR-10 отдельно проверяет declaration approval.
- [INC-0077](runtime-issues/INC-2026-0077.md): `confirmed`, следующий шаг `change`.
  Синтетически подтверждена ложная причина `User denied permission` при policy
  deny / callback отмены без нажатия. Source fix независим от BR-11; владелец —
  maintainer. Историческая причина пользовательского случая не установлена.

## Выборочная сверка compact — 2026-10-20

Source до решения: `9c965ea8` (включает accepted fix INC-0069/#380); остальные строки
и численность выше относятся к датированному снимку 2026-10-19, а не к новому
полному аудиту. Пачка `RC-2026-10-20-COMPACT` выбрана владельцем только для
INC-0067/0068 и completion/acceptance flow. #380 / INC-0069 принят отдельно
другим мейнтейнером; исходный accepted source сохраняется при интеграции #378.

| INC | Текущее состояние | Следующий owner / artifact |
| --- | --- | --- |
| [INC-0067](runtime-issues/INC-2026-0067.md) | resolved bounded source contract; #377 merged `8f8d3bfa`, accepted CI/tests/builds; field не проверен | Доставлен `kaminide-v1.0.77` / 6.3.154; deployment owner: linked field checklist после rollout |
| [INC-0068](runtime-issues/INC-2026-0068.md) | resolved bounded source contract; #378 merged `84259a44`, accepted CI/dry run/tests; field не проверен | Доставлен `kaminide-v1.0.77` / 6.3.154; deployment owner: linked field checklist; same-identity regrowth remains a limit |

Решение о классе сохраняет историческое требование и непроверенный field
outcome; native BR-25/31 и hook INC-0037 остаются открыты по своим карточкам.
Source outcome проверен в `origin/main` `84259a44`. Публикация #383 проверена:
`kaminide-v1.0.77` / 6.3.154, source `32d0badf`; Published fix записан в обеих
карточках. Owner для оставшегося field observation — оператор развёртывания.
Ранее принятый #380 также доставлен; параллельные INC-0070/0071 из #384 остаются
открытыми исследованиями вне этой пачки. Это не полный пересчёт backlog.

## Как начать следующий проход

Поручение владельца «делай runtime-задачи по RUNTIME_BACKLOG.md и maintainer flow,
без работ над kamin-html/WPT» выбирает конечный свежий snapshot по
[общему запуску](../../docs/MAINTAINER_PR_FLOW.md#general-backlog-run).
Этот документ сам по себе задачи не запускает. `RV-2026-09-29` — прежняя
verification-пачка, не список всей октябрьской работы.

1. Fetch public/private, сверить все открытые BR/INC и PR; зафиксировать новую
   coordination-пачку с ID, current source/CLI versions, зависимостями и gates.
2. У `research` достаточно кода + существующего evidence для первого bounded
   source/synthetic deliverable. Проверить нынешний контракт; не требовать весь
   старый transcript/доступ на production. `verify` начинает с уже merged fix,
   его tests/acceptance и точного текущего кандидата, а не с повторной реализации.
3. Полный historical capture не обещан. Разделять: **можно исследовать сейчас**,
   **можно принять controlled результат**, **можно объяснить старый field incident**.
   Synthetic non-reproduction не закрывает историческую причину. Unknown остаётся
   явно unknown; future capture — только при естественном повторении и по private intake.
4. Если gate недоступен, записать конкретный сценарий/данные, владельца и условие
   продолжения. Это блокирует этот outcome, а не весь backlog. Research других
   независимых ID продолжается. Не заменять required Windows runtime gate CI.
5. После каждого результата/fetch пересмотреть зависимости внутри snapshot.
   В конце оставить по каждому остаточному ID actionable handoff, а не общий
   ответ «не хватает логов». Docs-only reconciliation release не вызывает.

Аудит 2026-10-12 (public `d54de40bfcd5621f155b870ca88b9af7ac74c8c2`,
private `25c6af31ebfc84e7f674330d4a9cdec78ffcddac`) проверил наличие private packages/manifest metadata и доступность 82
ссылок из карточек (80 по локальным Git objects, 2 через GitHub API). Это не
повторная проверка checksum каждого raw файла и не повторная runtime acceptance.
Выбранный evidence packet мейнтейнер проверяет по его provenance/SHA256SUMS.
Для старых INC-0046–0050, INC-0058 и INC-0062 новый private packet не является
предусловием исследования/принятия по их карточкам.

<a id="engine-boundary"></a>

## Runtime и HTML/WPT

На baseline выше shell использует **CEF 154 + GPUI**:
[shell dependencies](../../crates/shell/Cargo.toml),
[CEF lifecycle/delivery](../../crates/shell/src/web/mod.rs).
`kamin-html` объявлен в workspace и используется собственными examples/WPT runner;
production shell пока не зависит от него. [HTML crate](../../crates/html) и WPT
задачи ведутся отдельно. Улучшение CSS/WPT coverage не подтверждает исправление
Chat replay, scroll anchoring, invoke, IPC, hooks или session persistence.

[#216](https://github.com/dykamino-coder/gpui-kamin-ide/pull/216) уже обновил
GPUI/gpui-component и DirectX recovery. Native layout/editor/GPU сценарии сначала
перепроверять на свежей базе; #235 оставил явные Windows recovery gates.
Не переносить старую гипотезу на новый backend без проверки.

Снять задачу как superseded допустимо только после фактического перехода
затронутого production path, ссылки на migration PR и acceptance исходного
пользовательского сценария на новом path. Пока переход только планируется,
задача остаётся открытой; speculative CEF workaround не писать. Если её path
уже изменился, отдельный research outcome объясняет, что сохранилось и что исчезло.

## Открытые INC: маршрут, материал, остаток

Все ссылки ведут на handoff canonical карточки. `research` означает доступный
первый шаг, не готовность неизвестного fix к merge. `observation` требует
указанного владельца deployment/field и не создаёт новое исправление.

| ID | Маршрут | Что уже есть | Что делать / чего не хватает для закрытия |
| --- | --- | --- | --- |
| [INC-0001](runtime-issues/INC-2026-0001.md#maintainer-handoff) | `planned` | a task of the HTML engine and its renderer; it starts after the open KaminIDE and Bridge tasks. The fixes [#187](https://github.com/dykamino-coder/gpui-kamin-ide/pull/187), [#261](https://github.com/dykamino-coder/gpui-kamin-ide/pull/261) passed their Windows gates; the residual CPU cost on a software adapter is not measured again. | The lead starts it with the engine queue; owner: lead |
| [INC-0002](runtime-issues/INC-2026-0002.md#maintainer-handoff) | `verify` | Private reveal baseline; BR-31/#147 merged. | R6: reveal Agents без pointer/forced repaint; строки и invoke reply ≤ 1 с, затем BR-25 completion. **Граница:** Windows CEF R6 artifact на актуальном кандидате. **Owner:** maintainer/test operator. |
| [INC-0015](runtime-issues/INC-2026-0015.md#maintainer-handoff) | `done` | [#170](https://github.com/dykamino-coder/gpui-kamin-ide/pull/170), published in [KaminIDE 1.0.64](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.64). Late, failed and repeated answers of the usage chart no longer replace the newest one. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0016](runtime-issues/INC-2026-0016.md#maintainer-handoff) | `done` | [#169](https://github.com/dykamino-coder/gpui-kamin-ide/pull/169), published in [KaminIDE 1.0.64](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.64). List, count and delete name the same rows through the real routes, authentication and database. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0019](runtime-issues/INC-2026-0019.md#maintainer-handoff) | `done` | [#171](https://github.com/dykamino-coder/gpui-kamin-ide/pull/171), published in [KaminIDE 1.0.64](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.64). A 48 MiB transcript over a real WebSocket with a slow reader arrives byte for byte, and a lost connection keeps the old file. Live on the published [KaminIDE 1.0.197](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.197) and server 6.3.274: 151 MB through the Windows save dialog with progress and an equal SHA-256; Cancel leaves no file. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0020](runtime-issues/INC-2026-0020.md#maintainer-handoff) | `waiting` | the cause of the renderer end after sleep or RDP is unknown. | Needs a disposable Windows machine: the only one here is the owner's, and its sleep and RDP are not to be touched |
| [INC-0023](runtime-issues/INC-2026-0023.md#maintainer-handoff) | `waiting` | the fix [#216](https://github.com/dykamino-coder/gpui-kamin-ide/pull/216) is published in [KaminIDE 1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65); its sleep/RDP gate has not run. | Needs a disposable Windows machine: the only one here is the owner's, and its sleep and RDP are not to be touched |
| [INC-0025](runtime-issues/INC-2026-0025.md#maintainer-handoff) | `waiting` | the fix [#216](https://github.com/dykamino-coder/gpui-kamin-ide/pull/216) is published in [KaminIDE 1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65); its sleep/RDP gate has not run. | Needs a disposable Windows machine: the only one here is the owner's, and its sleep and RDP are not to be touched |
| [INC-0028](runtime-issues/INC-2026-0028.md#maintainer-handoff) | `done` | not reproducible on the current code. With one chat whose start always fails, the other chat keeps sending and never reconnects; retries back off and stop when the chat is closed. The first server error of the field case was not captured. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0029](runtime-issues/INC-2026-0029.md#maintainer-handoff) | `done` | not reproducible. The current list was captured in a wide and a narrow sidebar, with small and large groups collapsed and expanded: every row and heading keeps the same step, with no blank interval between groups. | — |
| [INC-0031](runtime-issues/INC-2026-0031.md#maintainer-handoff) | `done` | not reproducible. Live on the published [KaminIDE 1.0.197](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.197) and server 6.3.274, two equal messages and one of several lines sent during a turn were each taken once; the queue ended empty and nothing stayed pending. A replay after a lost connection was not repeated. | — |
| [INC-0032](runtime-issues/INC-2026-0032.md#maintainer-handoff) | `done` | [#1824](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1824), published in [KaminIDE 1.0.198](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.198): the buttons of a hovered row appear with the first hover, 10 of 10; the list and the buttons keep their place while the wheel scrolls. | — |
| [INC-0033](runtime-issues/INC-2026-0033.md#maintainer-handoff) | `done` | not reproducible on the current code. Prose, nested fences, tables and long paths render right, whole and after every streamed line. A three-backtick fence inside another ends the block early, as Markdown defines. The original message is not available. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0034](runtime-issues/INC-2026-0034.md#maintainer-handoff) | `done` | live on the published [KaminIDE 1.0.197](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.197) and server 6.3.274, /rename in the consoles of two chats at once: both tabs and both rows of Projects had the new names after 2 s. A restart of the IDE was not checked. | — |
| [INC-0037](runtime-issues/INC-2026-0037.md#maintainer-handoff) | `done` | the missing script belongs to a third-party hook. A missing SessionStart script is reported on all three engines, the first prompt is accepted in under 3 s, and other chats are untouched. | — |
| [INC-0038](runtime-issues/INC-2026-0038.md#maintainer-handoff) | `done` | not reproducible. Scrolled to its end, collapsed and expanded, the list stops at the last row with no empty tail. | — |
| [INC-0039](runtime-issues/INC-2026-0039.md#maintainer-handoff) | `done` | not reproducible. Live on the published [KaminIDE 1.0.197](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.197) and server 6.3.274, two reports of one helper in a row each caused exactly one answer of the parent, and no extra turn followed within 30 s. Two parents, an inactive tab and a lost connection were not repeated. | — |
| [INC-0040](runtime-issues/INC-2026-0040.md#maintainer-handoff) | `done` | not reproducible on the current code. Untracked, ignored and installed files survive successful and failed updates; only an explicit removal deletes a checkout. The command that deleted the files was not captured. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0041](runtime-issues/INC-2026-0041.md#maintainer-handoff) | `done` | [#158](https://github.com/dykamino-coder/gpui-kamin-ide/pull/158), published in [KaminIDE 1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61); the Windows runtime acceptance passed on 2026-10-11. | — |
| [INC-0042](runtime-issues/INC-2026-0042.md#maintainer-handoff) | `done` | boundaries (a) and (b) are delivered, see [#302](https://github.com/dykamino-coder/gpui-kamin-ide/pull/302). A plugin update asked for through the client and one that started by itself changed the tool in the same chat (live 2026-12-25). | None |
| [INC-0043](runtime-issues/INC-2026-0043.md#maintainer-handoff) | `done` | not reproducible on the current code. A client killed with messages waiting reads every record once and in order after it returns, on all three engines. The child exit 0xC0000409 stays unattributed: there is no dump. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0044](runtime-issues/INC-2026-0044.md#maintainer-handoff) | `done` | [#198](https://github.com/dykamino-coder/gpui-kamin-ide/pull/198), published in [KaminIDE 1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65); the Windows runtime acceptance passed on the exact head `aef7fdc`. | — |
| [INC-0046](runtime-issues/INC-2026-0046.md#maintainer-handoff) | `done` | not reproducible on the current code. Messages sent before the engine has started are read once and in order on all three engines. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0047](runtime-issues/INC-2026-0047.md#maintainer-handoff) | `done` | [#702](https://github.com/dykamino-coder/gpui-kamin-ide/pull/702) and [#2196](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2196), published in [KaminIDE 1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1); live pass on Claude, see the card. | — |
| [INC-0048](runtime-issues/INC-2026-0048.md#maintainer-handoff) | `done` | not reproducible on the current code. With the start-up plugin update stuck or failed, chats start and answer. The old start error was not captured. The tests are in [#2146](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2146). | — |
| [INC-0049](runtime-issues/INC-2026-0049.md#maintainer-handoff) | `done` | lead decision: the reference is the conversation ID. [#2154](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2154), published in [KaminIDE 1.0.199](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.199), adds "Copy conversation ID" to the menu of a chat; checked live in a hidden window. | — |
| [INC-0050](runtime-issues/INC-2026-0050.md#maintainer-handoff) | `done` | not reproducible. In the built client Tab goes from the chat composer through Send, mode, model, the header menu and buttons and back, twice around; the shell never takes it. In a terminal Tab belongs to its program. | — |
| [INC-0051](runtime-issues/INC-2026-0051.md#maintainer-handoff) | `done` | [#172](https://github.com/dykamino-coder/gpui-kamin-ide/pull/172), published in [KaminIDE 1.0.64](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.64). Emphasis, autolink and punctuation cases produce the right address. Activation of a rendered link in the exact Windows client was shown on a file link in the run of INC-2026-0148; an external address was not clicked, because it opens the browser of the machine. | — |
| [INC-0053](runtime-issues/INC-2026-0053.md#maintainer-handoff) | `done` | live on the published [KaminIDE 1.0.197](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.197) and server 6.3.274: the model was switched between turns and during a turn, the Console was never empty (14 captures), and the chosen model was still in use after a server restart. | — |
| [INC-0054](runtime-issues/INC-2026-0054.md#maintainer-handoff) | `done` | [#159](https://github.com/dykamino-coder/gpui-kamin-ide/pull/159), published in [KaminIDE 1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61); the Windows runtime acceptance passed on 2026-10-11. What deleted the files on the deployment is not established. | — |
| [INC-0055](runtime-issues/INC-2026-0055.md#maintainer-handoff) | `done` | [#168](https://github.com/dykamino-coder/gpui-kamin-ide/pull/168), published in [KaminIDE 1.0.64](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.64), keeps the host alive when its channel closes; [#2153](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2153), published in [KaminIDE 1.0.199](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.199), returns a refused write to the call that sent it, so a page no longer waits for it. Why Windows refused the writes is not established. | — |
| [INC-0062](runtime-issues/INC-2026-0062.md#maintainer-handoff) | `done` | [#233](https://github.com/dykamino-coder/gpui-kamin-ide/pull/233), published in [KaminIDE 1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65); its Podman run covers all four TLS cases: the baseline 502, the default 200, a verified refusal and a verified success with the operator CA. | — |
| [INC-0063](runtime-issues/INC-2026-0063.md#accepted-delivery--2026-10-19-reconciliation) | `observation` | #331 accepted and published in 1.0.73; render-model replay and rebuilt chat bundle. | Owner compares narration between tool groups in Chat/Console on a deployed build containing #331. No missing raw transcript blocks another implementation: the implementation is already accepted. **Owner:** @dykamino-coder. |
| [INC-0064](runtime-issues/INC-2026-0064.md) | `planned` | a task of the HTML engine and its renderer; it starts after the open KaminIDE and Bridge tasks. Partial redraw is delivered in [#954](https://github.com/dykamino-coder/gpui-kamin-ide/pull/954), [#958](https://github.com/dykamino-coder/gpui-kamin-ide/pull/958), [#1043](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1043); the painted area per frame is not measured. | The lead starts it with the engine queue; owner: lead |

## Открытые BR: зависимости и следующий результат

Состояния берутся из исполняемого реестра. Gate владельца не является
причиной запускать новые fixes. Один R6 artifact может быть связан с BR-31,
INC-0002 и completion BR-25; outcome каждого acceptance записать отдельно.

| ID | Маршрут | Следующий результат | Условие закрытия/продолжения |
| --- | --- | --- | --- |
| [BR-02](RUNTIME_RELIABILITY.md#br-02--calibrate-the-long-session-memory-envelope) | `done` | Envelope measured: page heap 6 MB cold, 23 MB while a long history is read; frames of a very long scroll were up to 489 ms before [#2156](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2156). The remaining work is INC-2026-0177. | — |
| [BR-03](RUNTIME_RELIABILITY.md#br-03--long-session-mitigation) | `verify` | [#2156](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2156) (1.0.199) draws old pages over several frames; [#2177](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2177), published in [KaminIDE 1.1.0](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.0), lets go of the history the reader has scrolled through: 56 MB at the top, 15 MB back at the end. | One traversal of about 63 000 records in the published client (INC-2026-0177). Owner: stand operator. |
| [BR-04](RUNTIME_RELIABILITY.md#br-04--recover-webviews-after-extension-host-respawn) | `done` | Respawn on the published 1.0.198 passed for chats, Agents and documents; the page returns by itself. | — |
| [BR-05](RUNTIME_RELIABILITY.md#br-05--rehydrate-authoritative-connection-state) | `done` | #14, #879 merged; on the published 1.0.97 max-sessions and session-not-found passed (priv #182). | — |
| [BR-05B](RUNTIME_RELIABILITY.md#br-05b--tell-the-user-why-the-bridge-server-refused-a-tab) | `done` | #898 merged (`60357f3e`): a tab refused at the session limit says why through every retry. Live check passed (priv #187). Published in 1.0.98. | — |
| [BR-05A](RUNTIME_RELIABILITY.md#br-05a--do-not-grow-the-warm-pool-on-an-extension-host-respawn) | `done` | #885 merged: the warm pool runs only on a cold start, not after a respawn. Published in 1.0.97. | — |
| [BR-06](RUNTIME_RELIABILITY.md#br-06--webview-update-stalls-until-pointer-activity) | `done` | Verification closed 2026-11-14: successful plugin Update, rapid repeats and MCP add/Test/remove on the published 1.0.98 (priv #191), both Chat no-pointer cases on the 1.0.99 candidate (priv #192). No symptom remains; no separate fix. | — |
| [BR-07](RUNTIME_RELIABILITY.md#br-07--surface-native-claude-attention-in-chat) | `done` | The states BR-11 found reach the chat as cards; no separate banner is needed. | — |
| [BR-08](RUNTIME_RELIABILITY.md#br-08--explain-unexpected-automatic-reload-skills) | `done` | #200 telemetry is shipped; no unexpected reload was reported since. A recurrence is a new card. | — |
| [BR-09](RUNTIME_RELIABILITY.md#br-09--make-agent-teams-report-delivery-explicit) | `done` | #15 merged; 2026-11-13 both cases passed on the authenticated stand (CLI 2.1.322): 3/3 reports with tab switch and reconnects, one recovery for a lost report. | None. Closed by lead decision 2026-11-13 (server prompt contract unchanged since `584b5616`; client checked on a `main` build). |
| [BR-10](RUNTIME_RELIABILITY.md#br-10--show-the-effective-hook-in-approval-ui) | `done` | [#2171](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2171), published in [KaminIDE 1.1.0](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.0). Live on Windows: the window takes the focus at the start of the application, Escape works at once, Tab and Shift+Tab stay inside, Enter activates a button, the focus returns to the message box. | — |
| [BR-11](RUNTIME_RELIABILITY.md#br-11--inventory-native-cli-only-blocking-states) | `done` | A hook that asks reaches the person in every mode: [#2164](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2164) (1.0.199). [#2171](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2171), published in [KaminIDE 1.1.0](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.0): a hook allowed or withdrawn takes effect in the Claude chats already open; checked live. | — |
| [BR-12](RUNTIME_RELIABILITY.md#br-12--establish-the-server-and-builtin-skills-baseline) | `observation` | Owner inventory roots/mounts/ownership действующего deployment, без contents. | Deployment-owner report; нельзя подменить local synthetic inventory. |
| [BR-13](RUNTIME_RELIABILITY.md#br-13--retire-the-legacy-bridge-sync-mount-safely) | `observation` | Owner confirms every deployment migrated before legacy cleanup. | Migration proof; до него destructive cleanup запрещён. |
| [BR-15](RUNTIME_RELIABILITY.md#br-15--evaluate-automatic-agent-teams-selection) | `waiting` | Orchestration eval после BR-09 и BR-25 completion. | Live report gate + delivery completion; BR-26/27 уже done. |
| [BR-16](RUNTIME_RELIABILITY.md#br-16--stabilize-upward-history-scroll-anchoring) | `done` | Follow policy [#1066](https://github.com/dykamino-coder/gpui-kamin-ide/pull/1066); the row being read keeps its place, [#2182](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2182), published in [KaminIDE 1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1). Live: 150 wheel steps up with 227 arrivals of older records and 120 steps during an answer, none off by more than 2 px. | Not checked: touchpad, other window sizes. |
| [BR-17](RUNTIME_RELIABILITY.md#br-17--persist-privacy-safe-bridge-server-logs) | `done` | #203 is shipped; the lifecycle log is written on the server of the stand and was used to time the opening of chats. | — |
| [BR-18A](RUNTIME_RELIABILITY.md#br-18a--classify-local-sessionend-execution-on-explicit-end) | `done` | #900 merged (`d8667701`): a local SessionEnd hook runs when a chat is closed. Marker check on the candidate passed 2/2 (priv #189). Published in 1.0.98. Its shutdown regression (host exit delayed up to 5 s) is fixed by #909 (`9b508696`), published in 1.0.99. | — |
| [BR-18B](RUNTIME_RELIABILITY.md#br-18b--collect-a-local-hooks-output-before-reporting-its-result) | `done` | #908 merged (`71ef1196`): a hook's result is built on `close`, on the client and the server; automated acceptance. Published in 1.0.99. | — |
| [BR-19](RUNTIME_RELIABILITY.md#br-19--treat-shell-disconnect-as-lifecycle-cancellation-not-extension-crash) | `done` | #146, #830 merged; reconnect without false crash, the pick dismissed at disconnect and the error after reconnect passed on 1.0.97 (priv #183). | — |
| [BR-19A](RUNTIME_RELIABILITY.md#br-19a--close-host-dialogs-of-a-dropped-connection-and-answer-only-their-own-request) | `done` | #896 merged (`098a7493`): host replies go only to their own connection; Windows gate on the candidate passed (priv #184). Published in 1.0.98. | — |
| [BR-21](RUNTIME_RELIABILITY.md#br-21--define-and-reconcile-dashboard-analytics-semantics) | `waiting` | Contract #810; #818, [#2155](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2155) and [#2159](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2159) are merged; the last two ship in [KaminIDE 1.0.199](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.199). | One real ChatGPT reply counted in the dashboard, after 2026-12-26, when its limit returns. Owner: lead. |
| [BR-22](RUNTIME_RELIABILITY.md#br-22--keep-live-chat-render-window-populated-by-drawable-rows) | `done` | On 1.0.198 / 6.3.275 a question in a chat of 115-124 rows is shown once with the earlier messages, survives leaving the chat and a killed extension process, and does not appear in the neighbour chat. | — |
| [BR-23](RUNTIME_RELIABILITY.md#br-23--make-session-complete-notifications-transient-and-turn-scoped) | `done` | [#834](https://github.com/dykamino-coder/gpui-kamin-ide/pull/834), published in 1.0.95. Live Agent Teams pass on the pages of [KaminIDE 1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1): two background teammates gave one notice for each turn of the main chat; a notice closed by itself after about 8 s, stayed under the mouse, and Open led to the right chat. | — |
| [BR-24](RUNTIME_RELIABILITY.md#br-24--bound-and-reconcile-lost-webview-invoke-replies) | `done` | [#2153](https://github.com/dykamino-coder/gpui-kamin-ide/pull/2153), published in [KaminIDE 1.0.199](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.199): a refused write ends the call that sent it. | — |
| [BR-25](RUNTIME_RELIABILITY.md#br-25--verify-agents-view-delivery-and-rehydration-after-reveal) | `verify` | [#147](https://github.com/dykamino-coder/gpui-kamin-ide/pull/147); live on the pages of [KaminIDE 1.1.1](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.1.1): two teammates started with the panel hidden were both there when it was shown, 2 of 2, without a repaint workaround. | The limit of 1 s, the panel after its page was discarded, a restart of the application, the counts of replay records. Owner: stand operator. |
| [BR-29](RUNTIME_RELIABILITY.md#br-29--make-hover-to-rename-transition-atomic) | `done` | #37, #839 merged; on the published 1.0.97 scroll and session change during the transition and the BR-28 bounds passed (priv #186). | — |
| [BR-29A](RUNTIME_RELIABILITY.md#br-29a--keep-the-keyboard-focus-ring-visible-inside-clipped-containers) | `done` | Registered 2026-11-13 (kmaint2): keyboard focus ring clipped on session rows and tab chips. Fix PR #853 merged (`93dddd3b`); Windows gate on `95ebe50f` passed. Published in 1.0.96; 2026-11-13 the check on the installed 1.0.96 passed. | None. |
| [BR-29B](RUNTIME_RELIABILITY.md#br-29b--scroll-the-session-list-to-the-keyboard-focused-row) | `done` | Registered 2026-11-13 (kmaint2): Tab focus on a session row outside the visible part of the list does not scroll the list. Fix PR #875 merged (`abf6885c`) with the automated acceptance of the card; published in 1.0.97. | None. |
| [BR-31](RUNTIME_RELIABILITY.md#br-31--wake-the-webview-delivery-pump-on-host-posts) | `done` | #147, #886 merged, published in 1.0.97. R6 on the published 1.0.97: 30 of 30 (priv #181). The present layer is BR-31A (#892). | — |
| [BR-31A](RUNTIME_RELIABILITY.md#br-31a--keep-the-ui-thread-out-of-a-blocked-window-present) | `done` | #892 merged (`cb1f1024`): Present never waits; Windows gate R6 60/60 on the candidate (priv #181). Published in 1.0.98. | — |

## Принятые результаты: не реализовывать повторно

Закрытый outcome ограничен acceptance карточки. `Resolved` и `done` не
доказывают устранение всех соседних field симптомов и не заменяют release.
Новая воспроизводимая регрессия требует evidence на build, содержащем fix.

| INC | Принятый результат | Доставка на snapshot |
| --- | --- | --- |
| [INC-0003](runtime-issues/INC-2026-0003.md) | rejected: sibling reflow not reproduced; no fix | N/A (diagnostic) |
| [INC-0004](runtime-issues/INC-2026-0004.md) | resolved; [#184](https://github.com/dykamino-coder/gpui-kamin-ide/pull/184) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0005](runtime-issues/INC-2026-0005.md) | resolved; [#154](https://github.com/dykamino-coder/gpui-kamin-ide/pull/154) | published [1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61) |
| [INC-0006](runtime-issues/INC-2026-0006.md) | resolved; [#155](https://github.com/dykamino-coder/gpui-kamin-ide/pull/155) | published [1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61) |
| [INC-0007](runtime-issues/INC-2026-0007.md) | resolved; [#190](https://github.com/dykamino-coder/gpui-kamin-ide/pull/190) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0008](runtime-issues/INC-2026-0008.md) | resolved; [#191](https://github.com/dykamino-coder/gpui-kamin-ide/pull/191) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0009](runtime-issues/INC-2026-0009.md) | resolved; [#192](https://github.com/dykamino-coder/gpui-kamin-ide/pull/192) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0010](runtime-issues/INC-2026-0010.md) | resolved; [#193](https://github.com/dykamino-coder/gpui-kamin-ide/pull/193) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0011](runtime-issues/INC-2026-0011.md) | resolved; [#153](https://github.com/dykamino-coder/gpui-kamin-ide/pull/153) | published [1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61) |
| [INC-0012](runtime-issues/INC-2026-0012.md) | resolved; [#194](https://github.com/dykamino-coder/gpui-kamin-ide/pull/194) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0013](runtime-issues/INC-2026-0013.md) | resolved; [#195](https://github.com/dykamino-coder/gpui-kamin-ide/pull/195) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0014](runtime-issues/INC-2026-0014.md) | resolved; [#188](https://github.com/dykamino-coder/gpui-kamin-ide/pull/188) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0017](runtime-issues/INC-2026-0017.md) | resolved; [#183](https://github.com/dykamino-coder/gpui-kamin-ide/pull/183) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0018](runtime-issues/INC-2026-0018.md) | resolved; [#196](https://github.com/dykamino-coder/gpui-kamin-ide/pull/196) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0021](runtime-issues/INC-2026-0021.md) | resolved; [#185](https://github.com/dykamino-coder/gpui-kamin-ide/pull/185) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0022](runtime-issues/INC-2026-0022.md) | resolved; [#186](https://github.com/dykamino-coder/gpui-kamin-ide/pull/186) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0024](runtime-issues/INC-2026-0024.md) | resolved; [#182](https://github.com/dykamino-coder/gpui-kamin-ide/pull/182) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0026](runtime-issues/INC-2026-0026.md) | resolved; [#157](https://github.com/dykamino-coder/gpui-kamin-ide/pull/157) | published [1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61) |
| [INC-0027](runtime-issues/INC-2026-0027.md) | resolved; [#156](https://github.com/dykamino-coder/gpui-kamin-ide/pull/156) | published [1.0.61](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.61) |
| [INC-0045](runtime-issues/INC-2026-0045.md) | resolved; [#199](https://github.com/dykamino-coder/gpui-kamin-ide/pull/199) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0052](runtime-issues/INC-2026-0052.md) | resolved; [#117](https://github.com/dykamino-coder/gpui-kamin-ide/pull/117) | published [1.0.56](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.56) |
| [INC-0056](runtime-issues/INC-2026-0056.md) | resolved; [#197](https://github.com/dykamino-coder/gpui-kamin-ide/pull/197) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0057](runtime-issues/INC-2026-0057.md) | resolved; [#189](https://github.com/dykamino-coder/gpui-kamin-ide/pull/189) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0058](runtime-issues/INC-2026-0058.md) | resolved; [#181](https://github.com/dykamino-coder/gpui-kamin-ide/pull/181) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0059](runtime-issues/INC-2026-0059.md) | resolved; [#211](https://github.com/dykamino-coder/gpui-kamin-ide/pull/211) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0060](runtime-issues/INC-2026-0060.md) | resolved; [#212](https://github.com/dykamino-coder/gpui-kamin-ide/pull/212) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0061](runtime-issues/INC-2026-0061.md) | resolved; [#213](https://github.com/dykamino-coder/gpui-kamin-ide/pull/213) | published [1.0.65](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.65) |
| [INC-0065](runtime-issues/INC-2026-0065.md#accepted-outcome--2026-10-19-reconciliation) | resolved; [#347](https://github.com/dykamino-coder/gpui-kamin-ide/pull/347), exact-head 8/8 GPU + 8/8 WARP accepted | published [1.0.75](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.75) |
| [INC-0066](runtime-issues/INC-2026-0066.md#accepted-result--2026-10-19) | resolved; [#369](https://github.com/dykamino-coder/gpui-kamin-ide/pull/369), generated model pin and runtime instructions; automated + isolated native CLI acceptance | published [1.0.76](https://github.com/dykamino-coder/gpui-kamin-ide/releases/tag/kaminide-v1.0.76) |

BR `done`: [BR-01](RUNTIME_RELIABILITY.md#br-01--durable-incident-diagnostics), [BR-14](RUNTIME_RELIABILITY.md#br-14--make-release-artifact-provenance-verifiable), [BR-18](RUNTIME_RELIABILITY.md#br-18--keep-sessionend-relay-available-and-secret-safe-during-teardown), [BR-20](RUNTIME_RELIABILITY.md#br-20--restore-complete-claude-plan-usage-windows), [BR-26](RUNTIME_RELIABILITY.md#br-26--publish-agent-replay-state-atomically), [BR-27](RUNTIME_RELIABILITY.md#br-27--derive-active-and-completed-from-one-lifecycle-partition), [BR-28](RUNTIME_RELIABILITY.md#br-28--measure-sidebar-geometry-during-session-hover), [BR-30](RUNTIME_RELIABILITY.md#br-30--keep-incident-log-records-atomic-across-rotation). Их остаточные observations и соседние child tasks читаются по карточкам; первичный fix не повторять.

## Повторный разбор локальных материалов — 2026-10-12

Public source baseline для этого дополнения: `210af97f`; private база до
supplements: `25c6af31`. Private supplements приняты в
[#102](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/102) и
[#103](https://github.com/dykamino-coder/gpui-kamin-ide-priv-evidence/pull/103);
immutable commits закреплены в карточках. Это уточнение открытых постановок, без новой пачки,
продуктовых fixes, runtime acceptance или release.

| Проверенная область | Что изменилось в handoff |
| --- | --- |
| [INC-0037](runtime-issues/INC-2026-0037.md#recovered-local-context--2026-10-12) | В двух retained transcripts восстановлены семь related compact-hook errors и полный redacted stderr: MODULE_NOT_FOUND для entry script. Не запрашивать этот stderr заново; остаётся declaration/install owner и привязка к старому screenshot. |
| [INC-0020](runtime-issues/INC-2026-0020.md#older-local-generations-recovered--2026-10-12) | Добавлены более ранние cumulative OOM callbacks; два log поколения имеют общий prefix, поэтому не считать их разными событиями. Они не доказывают memory cause или связь с sleep/RDP. |
| [INC-0033](runtime-issues/INC-2026-0033.md#retained-source-countercheck--2026-10-12) / [BR-22](RUNTIME_RELIABILITY.md#br-22--keep-live-chat-render-window-populated-by-drawable-rows) | В проверенных roots не найден original Markdown / paired drawable dump для старых screenshots. Другой transcript не заменяет их. Source/synthetic classification доступен сейчас; historical attribution остаётся ограниченной. |
| [INC-0040](runtime-issues/INC-2026-0040.md#retained-source-countercheck--2026-10-12) | Два original reports уже зарегистрированы; новых deletion/process traces не найдено. Доступен disposable marker matrix текущих destructive/non-destructive entry points. |
| [INC-0043](runtime-issues/INC-2026-0043.md#retained-source-countercheck--2026-10-12) | Re-read оригинального export подтверждает прежнюю границу: отсутствует поздний crash/reopen interval. Нужен synthetic same-time server/replay/mirror/store comparison, а не повторная отправка того же файла. |

Проверены fingerprint/provenance локальных копий и существующие private packets,
включая содержимое выбранных ZIP/gzip. Совпадение checksum означает тот же artifact,
а не новое доказательство причины. Полные transcripts/profile archives могут быть
намеренно исключены ради credentials/privacy; использовать safe structural extracts.
Диагностические folders — не отдельная очередь: их старые TASK-номера сопоставлены
с canonical BR/INC, их локальные статусы не отменяют merged acceptance.

Перед новым fix сверять уже принятый результат: INC-0056/#197 (persistent follow-up),
INC-0057/#189 (MCP result recovery), BR-18 (relay credential/teardown) не повторять
ради соседних неразобранных симптомов. INC-0055/0039, BR-09/15/25 сохраняют свои
отдельные gates. Большой общий transcript сам по себе не доказывает общий дефект.
Новые native panel PR и изменения GPUI проверять от свежего origin, не принимать
параллельную незавершённую работу как закрытие задачи.

Итог следующего research по каждой карточке: source boundary + reproducible
synthetic case либо bounded non-reproduction; затем конкретный остаточный gate,
owner и условие продолжения. Отсутствие старого field artifact не заменять
придуманной причиной, а доступную source работу — общим запросом «нужны логи».

## Существенные пробелы

- **Историческая атрибуция:** INC-0020 (dump/binary), INC-0033 (original Markdown),
  INC-0037 (effective declaration/script owner и exact screenshot linkage; related stderr теперь есть), INC-0040 (deleting operation), BR-22 (paired drawable dumps).
  Имеющееся evidence сохраняется; не просить заново весь архив, не обещать его восстановить.
  Независимые current-source/synthetic исследования перечислены выше.
- **Product input:** INC-0049 — receiving operation, не дополнительные логи.
- **Field/deployment owner:** INC-0001/0041/0044/0054 и BR-08/12/13/17.
  У maintainer нет deployment access; эти observations не выполнять от его имени.
- **Runtime acceptance:** остальные `verify` требуют только конкретного gate карточки.
  Если Windows/test account отсутствует, сохранить ID, exact candidate и непроведённый
  сценарий; продолжить независимый research, не объявлять всю очередь исчерпанной.

Сверкой **2026-10-12** ни одна карточка не закрыта и ни одна гипотеза не объявлена причиной.
Для следующего прохода достаточен стабильный общий prompt выше; новые задачи
регистрируются обычным flow и попадут в следующий finite snapshot без изменения команды.
