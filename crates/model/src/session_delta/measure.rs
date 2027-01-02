//! Разбор полезной нагрузки на потоке окна после декодирования WebSocket.
//! Значения JSON готовятся до каждого замера, как в фоновом потоке транспорта.
use super::*;
use serde_json::{Value, json};
use std::{hint::black_box, time::Instant};

#[test]
#[ignore = "manual timing, run optimized with --ignored --nocapture"]
#[allow(clippy::print_stderr, reason = "manual timing report")]
fn session_decode() {
    for count in [30, 150, 1500] {
        let row = |i: usize| {
            json!({
                "id": format!("session-{i:028}"), "projectId":"p", "name":"Example",
                "open":true, "lastOpened":1782129605949u64, "createdAt":1782129605949u64,
                "pinned": false, "webUrl":"https://example.org",
                "editorState":{"openFiles":[{"path":"C:/work/a.ts","pinned":true}],"activeFile":"C:/work/a.ts"},
                "metadata":{"bridge":{"conversationId":format!("session-{i:028}")},"note":"x".repeat(500)}
            })
        };
        let full = json!({
            "sessions": (0..count).map(row).collect::<Vec<_>>(),
            "projects":[{"id":"p","createdAt":1,"folderPath":null}],
            "activeSessionId":row(count-1)["id"], "activeRevision":2, "shellChoice":1
        });
        let delta = json!({
            "sequence":2, "activeRevision":2, "shellChoice":1,
            "activeSessionId":full["activeSessionId"],
            "delta":{"id":full["activeSessionId"],"index":count-1,
                     "row":row(count-1),"project":full["projects"][0]}
        });
        let mut list: SessionsSnapshot = serde_json::from_value(full.clone()).unwrap();
        let mut times = [vec![], vec![], vec![]];
        for i in 0..110 {
            let mut run = |kind: usize, input: Value| {
                let start = Instant::now();
                if kind == 0 {
                    let snap: SessionsSnapshot = serde_json::from_value(input).unwrap();
                    black_box(&snap);
                    if i >= 10 {
                        times[kind].push(start.elapsed().as_nanos());
                    }
                } else {
                    let frame: SessionDelta = serde_json::from_value(input).unwrap();
                    black_box(&frame);
                    if kind == 2 {
                        black_box(frame.apply(&mut list, Some(1)).unwrap());
                    }
                    if i >= 10 {
                        times[kind].push(start.elapsed().as_nanos());
                    }
                }
            };
            if i % 2 == 0 {
                run(0, full.clone());
            }
            run(1, delta.clone());
            run(2, delta.clone());
            if i % 2 != 0 {
                run(0, full.clone());
            }
        }
        for (label, mut ns) in ["full", "delta", "delta + apply"].into_iter().zip(times) {
            ns.sort_unstable();
            eprintln!("{count} {label} median {} ns p95 {} ns", ns[50], ns[94]);
        }
    }
}
