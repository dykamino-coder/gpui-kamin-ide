use super::*;

#[gpui::test]
fn executor_timer_quit_can_outlive_a_busy_layout_writer(cx: &mut gpui::TestAppContext) {
    use crate::state::model::RootView;
    use gpui::AppContext as _;

    let _serial = crate::host::view_resolution::serial_test();
    cx.update(gpui_component::init);
    let clock = cx.background_executor.clone();
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    let path = crate::test_temp::dir("pending-layout").join("layout.json");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let (write, commands) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        if paused.recv().is_ok() {
            work(commands);
        }
    });
    write
        .send(change(&path, merge(json!({"width":11}))))
        .unwrap();
    NEXT_WRITER.set(Some(write));
    view.update(cx, |root, cx| root.save_and_quit(false, cx));
    clock.run_until_parked();
    assert!(
        NEXT_WRITER.take().is_none(),
        "quit must request a layout flush"
    );
    resume.send(()).unwrap();
    worker.join().unwrap();
    // The reply is ready. Leave the poll pending at teardown. Only virtual
    // time may wake it, even if a real clock tick arrives on another thread.
    clock.run_until_parked();
    view.update(cx, |root, _| assert!(root.saving_for_quit.is_some()));
}

fn change(path: &Path, change: Change) -> Command {
    Command::Change(Pending {
        path: path.into(),
        change,
        keep: Keep::UntilWritten,
    })
}

fn merge(patch: Value) -> Change {
    Change::Merge(patch)
}

fn text(body: &str) -> Change {
    Change::Replace {
        body: body.into(),
        readable: |_| true,
    }
}

fn flush(tx: &Sender<Command>) -> bool {
    let (reply, rx) = mpsc::channel();
    tx.send(Command::Flush(reply)).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap()
}

#[test]
fn a_damaged_file_is_set_aside_and_saving_goes_on() {
    let dir = crate::test_temp::dir("layout-damaged");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("layout.json");
    for broken in ["{broken", "[]"] {
        fs::write(&path, broken).unwrap();
        write_merged(&path, &json!({"width":11})).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved, json!({"width":11}));
        let aside = path.with_extension("json.damaged");
        assert_eq!(fs::read_to_string(aside).unwrap(), broken);
    }
}

#[test]
fn failed_patch_survives_until_flush_and_preserves_unknown_keys() {
    let path = crate::test_temp::dir("layout-retry").join("layout.json");
    let (tx, rx) = mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| work(rx));
        // На месте файла папка: запись не удаётся, патч ждёт.
        fs::create_dir_all(&path).unwrap();
        tx.send(change(&path, merge(json!({"width":11,"tree":["a"]}))))
            .unwrap();
        assert!(!flush(&tx));
        fs::remove_dir(&path).unwrap();
        fs::write(&path, r#"{"unknown":42}"#).unwrap();
        tx.send(change(&path, merge(json!({"width":22})))).unwrap();
        assert!(flush(&tx));
        drop(tx);
        let result: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(result, json!({"unknown":42,"width":22,"tree":["a"]}));
    });
}

#[test]
fn the_last_change_of_a_path_wins_and_its_changes_keep_their_order() {
    let dir = crate::test_temp::dir("file-writer-order");
    let (theme, gone, both) = (dir.join("theme"), dir.join("gone"), dir.join("both"));
    let (tx, rx) = mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| work(rx));
        for (path, what) in [
            (&theme, text("one")),
            (&gone, text("kept?")),
            (&theme, Change::Remove),
            (&gone, Change::Remove),
            (&theme, text("two")),
            (&both, text(r#"{"a":1}"#)),
            (&both, merge(json!({"b":2}))),
        ] {
            tx.send(change(path, what)).unwrap();
        }
        assert!(flush(&tx));
        drop(tx);
    });
    assert_eq!(fs::read(&theme).unwrap(), b"two");
    assert!(!gone.exists());
    let both: Value = serde_json::from_slice(&fs::read(&both).unwrap()).unwrap();
    assert_eq!(both, json!({"a":1,"b":2}));
}

#[test]
fn clearing_a_busy_cache_retries_on_flush_without_blocking_quit() {
    let path = crate::test_temp::dir("retry-cache").join("cache");
    fs::create_dir_all(&path).unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| work(rx));
        tx.send(Command::Change(Pending {
            path: path.clone(),
            change: Change::Remove,
            keep: Keep::RetryOnce,
        }))
        .unwrap();
        assert!(flush(&tx));
        fs::remove_dir(&path).unwrap();
        write(&path, &Change::ReplaceCache(b"temporary".to_vec())).unwrap();
        assert!(flush(&tx));
        assert!(!path.exists());
        drop(tx);
    });
}

#[test]
fn a_failure_of_what_can_be_made_again_does_not_hold_the_quit() {
    let dir = crate::test_temp::dir("file-writer-once");
    let blocked = dir.join("cache");
    fs::create_dir_all(blocked.join("a folder in its place")).unwrap();
    for (keep, saved) in [(Keep::Once, true), (Keep::UntilWritten, false)] {
        let (tx, rx) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| work(rx));
            tx.send(Command::Change(Pending {
                path: blocked.clone(),
                change: text("theme"),
                keep,
            }))
            .unwrap();
            assert_eq!(flush(&tx), saved);
            drop(tx);
        });
    }
}

/// A theme chosen, a layout saved and one removed while each operation of the
/// disk takes two seconds: the window thread goes on at once.
#[test]
fn the_window_thread_does_not_wait_for_a_slow_disk() {
    let _serial = crate::host::view_resolution::serial_test();
    let theme = crate::theme_sync::theme_cache_path();
    let slow = crate::disk::slow(theme.parent().unwrap(), Duration::from_secs(2));
    let presets = crate::host_link::data_dirs().0;
    let slow_too = crate::disk::slow(&presets, Duration::from_secs(2));
    let started = Instant::now();
    for name in ["Slow one", "Slow two"] {
        assert!(crate::theme_sync::cache_contributed(&json!({"name": name})));
        assert!(!crate::theme_sync::cache_contributed(
            &json!({"name": name})
        ));
        crate::layout_store::save_presets(&[]);
    }
    crate::theme_sync::forget_cached();
    let waited = started.elapsed();
    drop((slow, slow_too));
    flush_now();
    assert!(
        waited < Duration::from_millis(500),
        "the window thread waited {waited:?}"
    );
}
