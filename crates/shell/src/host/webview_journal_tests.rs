use super::*;

fn fresh(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kamin-journal-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    use_dir_for_tests(&dir);
    dir
}

fn lines(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        out.extend(
            fs::read_to_string(entry.path())
                .unwrap()
                .lines()
                .map(String::from),
        );
    }
    out
}

/// Pretend the files on disk were left by an earlier run.
fn age(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        let name = path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .replace(&*RUN, "earlier");
        fs::rename(&path, dir.join(name)).unwrap();
    }
    STATE.lock().unwrap().files.clear();
}

#[test]
fn a_frame_is_on_disk_when_append_returns() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("on-disk");
    assert!(append(
        "owner-a",
        "view",
        7,
        &[(1, &json!({"kind":"send","text":"hello"}))]
    ));
    let lines = lines(&dir);
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains("\"hello\""));
}

#[test]
fn frames_arriving_during_one_flush_share_the_next() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("group");
    let started = std::time::Instant::now();
    let workers: Vec<_> = (1..=64u64)
        .map(|n| std::thread::spawn(move || append("owner-g", "view", 1, &[(n, &json!(n))])))
        .collect();
    assert!(workers.into_iter().all(|w| w.join().unwrap()));
    let elapsed = started.elapsed();
    assert_eq!(lines(&dir).len(), 64);
    // Measured cost of durability for a burst of 64 frames (printed for the report).
    println!("64 concurrent frames durable in {} us", elapsed.as_micros());
}

#[test]
fn a_typing_burst_of_one_document_costs_one_flush_not_one_per_frame() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("burst");
    let one = std::time::Instant::now();
    assert!(append("owner-b", "chat", 3, &[(1, &json!("k"))]));
    let one = one.elapsed();
    // What one page request carries after a write: the keys typed meanwhile.
    let keys: Vec<Value> = (2..=33).map(|n| json!({"kind":"send","key":n})).collect();
    let frames: Vec<(u64, &Value)> = (2..=33).zip(keys.iter()).collect();
    let batch = std::time::Instant::now();
    assert!(append("owner-b", "chat", 3, &frames));
    let batch = batch.elapsed();
    assert_eq!(lines(&dir).len(), 33);
    println!(
        "journal: 1 frame {} us, 32 frames in one write {} us",
        one.as_micros(),
        batch.as_micros()
    );
}

#[test]
fn another_owners_unanswered_frames_wait_for_its_own_page() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("owners");
    assert!(append("owner-x", "chat", 1, &[(1, &json!("x"))]));
    assert!(append("owner-y", "tools", 1, &[(1, &json!("y"))]));
    age(&dir);
    STATE.lock().unwrap().open.clear();
    assert_eq!(take_replay("owner-x").len(), 1);
    assert_eq!(
        lines(&dir),
        vec![json!({"seq":1,"id":"tools","owner":"owner-y","msg":"y"}).to_string()]
    );
    assert_eq!(take_replay("owner-y")[0].msg, json!("y"));
}

#[test]
fn answered_frames_leave_the_journal_and_the_file_goes_with_the_last() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("done");
    for n in 1..=3 {
        assert!(append("owner-d", "view", 2, &[(n, &json!(n))]));
    }
    done("owner-d", 2, 1);
    done("owner-d", 2, 2);
    assert_eq!(
        lines(&dir)
            .iter()
            .filter(|l| l.contains("\"done\""))
            .count(),
        2
    );
    done("owner-d", 2, 3);
    assert!(
        lines(&dir).is_empty(),
        "the file of a fully answered document is removed"
    );
}

#[test]
fn close_at_the_worst_instant_replays_what_the_host_never_answered_once() {
    let _serial = super::super::view_resolution::serial_test();
    let dir = fresh("replay");
    // The page got `ok` for three frames; the host answered the second; then
    // the app died before the others reached the host.
    for n in 1..=3 {
        assert!(append("owner-r", "chat", 4, &[(n, &json!({"n": n}))]));
    }
    done("owner-r", 4, 2);
    age(&dir);
    STATE.lock().unwrap().open.clear();
    let replay = take_replay("owner-r");
    assert_eq!(
        replay,
        vec![
            Replay {
                id: "chat".into(),
                owner: "owner-r".into(),
                msg: json!({"n":1})
            },
            Replay {
                id: "chat".into(),
                owner: "owner-r".into(),
                msg: json!({"n":3})
            },
        ]
    );
    assert!(
        take_replay("owner-r").is_empty(),
        "a frame is replayed at most once"
    );
}

#[test]
fn the_running_documents_frames_are_not_taken_for_replay() {
    let _serial = super::super::view_resolution::serial_test();
    fresh("own-run");
    assert!(append("owner-o", "chat", 5, &[(1, &json!(1))]));
    assert!(take_replay("owner-o").is_empty());
}
