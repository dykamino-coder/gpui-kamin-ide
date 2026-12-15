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
        if let Some(patch) = &pending
            && write_merged(path, patch).is_ok()
        {
            pending = None;
        }
        if let Some(tx) = reply {
            let _ = tx.send(pending.is_none());
        }
    }
}

fn request_flush() -> Option<Receiver<bool>> {
    let guard = SAVER.lock().unwrap_or_else(|e| e.into_inner());
    let writer = guard.as_ref()?;
    let (tx, rx) = mpsc::channel();
    let _ = writer.send(Command::Flush(tx));
    Some(rx)
}

pub(crate) async fn flush_before(deadline: Instant) -> bool {
    let Some(rx) = request_flush() else {
        return true;
    };
    loop {
        match rx.try_recv() {
            Ok(saved) => return saved,
            Err(mpsc::TryRecvError::Disconnected) => return false,
            Err(_) if Instant::now() >= deadline => return false,
            Err(_) => {
                smol::Timer::after(Duration::from_millis(5)).await;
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
    let mut base: Value = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e),
    };
    if !base.is_object() || !patch.is_object() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    merge_shallow(&mut base, patch);
    let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
    replace(path, &tmp, &serde_json::to_vec_pretty(&base)?)
}

pub(super) fn replace(path: &Path, tmp: &Path, bytes: &[u8]) -> io::Result<()> {
    let result = fs::write(tmp, bytes).and_then(|_| fs::rename(tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flush(tx: &Sender<Command>) -> bool {
        let (reply, rx) = mpsc::channel();
        tx.send(Command::Flush(reply)).unwrap();
        rx.recv_timeout(Duration::from_secs(2)).unwrap()
    }

    #[test]
    fn failed_patch_survives_until_flush_and_preserves_unknown_keys() {
        let path =
            std::env::temp_dir().join(format!("kamin-layout-test-{}.json", std::process::id()));
        let (tx, rx) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| work(rx, &path));
            fs::write(&path, "{broken").unwrap();
            tx.send(Command::Patch(json!({"width":11,"tree":["a"]})))
                .unwrap();
            assert!(!flush(&tx));
            assert_eq!(fs::read_to_string(&path).unwrap(), "{broken");
            fs::write(&path, r#"{"unknown":42}"#).unwrap();
            tx.send(Command::Patch(json!({"width":22}))).unwrap();
            assert!(flush(&tx));
            drop(tx);
            let result: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            fs::remove_file(&path).unwrap();
            assert_eq!(result, json!({"unknown":42,"width":22,"tree":["a"]}));
        });
    }
}
