//! Один писатель для layout.json. Flush прерывает debounce и подтверждает запись.
use kamin_model::merge_shallow;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{
    Mutex,
    mpsc::{self, Receiver, Sender},
};
use std::time::{Duration, Instant};
use std::{fs, io};

enum Command {
    Patch(Value),
    Flush(Sender<bool>),
}

static SAVER: Mutex<Option<Sender<Command>>> = Mutex::new(None);

pub(crate) fn save_patch(patch: Value) {
    let mut guard = SAVER.lock().unwrap_or_else(|e| e.into_inner());
    let tx = guard.get_or_insert_with(|| {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("kamin-layout-save".into())
            .spawn(move || work(rx, &super::layout_path()))
            .expect("spawn layout saver");
        tx
    });
    let _ = tx.send(Command::Patch(patch));
}

fn work(rx: Receiver<Command>, path: &Path) {
    let mut pending = None;
    while let Ok(mut command) = rx.recv() {
        let deadline = Instant::now() + Duration::from_secs(1);
        let reply = loop {
            match command {
                Command::Flush(tx) => break Some(tx),
                Command::Patch(patch) => match &mut pending {
                    Some(base) => merge_shallow(base, &patch),
                    None => pending = Some(patch),
                },
            }
            let wait = deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(250));
            if wait.is_zero() {
                break None;
            }
            let Ok(next) = rx.recv_timeout(wait) else {
                break None;
            };
            command = next;
        };
        // После сбоя сохраняем патч до следующего изменения или явного Flush.
        if let Some(patch) = &pending {
            match write_merged(path, patch) {
                Ok(()) => pending = None,
                Err(error) => eprintln!("[layout] {}: {error}", path.display()),
            }
        }
        if let Some(tx) = reply {
            let _ = tx.send(pending.is_none());
        }
    }
}

#[cfg(test)]
thread_local! {
    // Isolate one pending flush without delaying unrelated tests or changing SAVER.
    static NEXT_WRITER: std::cell::RefCell<Option<Sender<Command>>> = const { std::cell::RefCell::new(None) };
}

fn request_flush() -> Option<Receiver<bool>> {
    #[cfg(test)]
    if let Some(writer) = NEXT_WRITER.take() {
        return Some(ask_writer(&writer));
    }
    let guard = SAVER.lock().unwrap_or_else(|e| e.into_inner());
    Some(ask_writer(guard.as_ref()?))
}

fn ask_writer(writer: &Sender<Command>) -> Receiver<bool> {
    let (tx, rx) = mpsc::channel();
    let _ = writer.send(Command::Flush(tx));
    rx
}

/// `pause` is the caller's timer: a task of the window may be woken only by its own executor.
pub(crate) async fn flush_before(deadline: Instant, pause: &impl AsyncFn(Duration)) -> bool {
    let Some(rx) = request_flush() else {
        return true;
    };
    loop {
        match rx.try_recv() {
            Ok(saved) => return saved,
            Err(mpsc::TryRecvError::Disconnected) => return false,
            Err(_) if Instant::now() >= deadline => return false,
            Err(_) => {
                pause(Duration::from_millis(5)).await;
            }
        }
    }
}

/// Для probe и завершающего сброса после остановки цикла GPUI.
pub(crate) fn flush_now() {
    if let Some(rx) = request_flush() {
        let _ = rx.recv_timeout(Duration::from_millis(1500));
    }
}

fn write_merged(path: &Path, patch: &Value) -> io::Result<()> {
    if !patch.is_object() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let stored: Option<Value> = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).ok(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(json!({})),
        Err(e) => return Err(e),
    };
    let mut base = match stored.filter(Value::is_object) {
        Some(base) => base,
        // Повреждённый файл останавливал все следующие записи, и раскладка
        // молча терялась при каждом запуске.
        None => {
            crate::atomic_file::set_aside(path)?;
            json!({})
        }
    };
    merge_shallow(&mut base, patch);
    crate::atomic_file::replace(path, &serde_json::to_vec_pretty(&base)?)
}

#[cfg(test)]
mod tests {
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
                work(commands, &path);
            }
        });
        write.send(Command::Patch(json!({"width":11}))).unwrap();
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
            scope.spawn(|| work(rx, &path));
            // На месте файла папка: запись не удаётся, патч ждёт.
            fs::create_dir_all(&path).unwrap();
            tx.send(Command::Patch(json!({"width":11,"tree":["a"]})))
                .unwrap();
            assert!(!flush(&tx));
            fs::remove_dir(&path).unwrap();
            fs::write(&path, r#"{"unknown":42}"#).unwrap();
            tx.send(Command::Patch(json!({"width":22}))).unwrap();
            assert!(flush(&tx));
            drop(tx);
            let result: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(result, json!({"unknown":42,"width":22,"tree":["a"]}));
        });
    }
}
