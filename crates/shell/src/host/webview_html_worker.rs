//! Один работник сохраняет порядок барьеров и повторяет неудачные записи.
use super::{Arc, HtmlCache, Job, Mutex, mpsc};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub(super) struct Queue {
    pending: Arc<Mutex<Vec<Job>>>,
    wake: mpsc::SyncSender<()>,
    stopping: Arc<AtomicBool>,
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl Queue {
    pub(super) fn forget(&self, id: &str, provider: &str) {
        if let Err(error) = self.send(Job::Forget(id.into(), provider.into())) {
            crate::web::startup_log(error);
        }
    }

    pub(super) fn send(&self, job: Job) -> Result<(), String> {
        let mut pending = self.pending.lock().unwrap();
        if self.stopping.load(Ordering::Acquire) {
            return Err("[wv:html-worker-stopped] HTML queue is closing".into());
        }
        pending.retain(|old| match (&job, old) {
            (Job::Forget(id, _), Job::Load(key, ..) | Job::Save(key)) => id != key,
            (Job::Load(id, ..), Job::Load(key, ..)) | (Job::Save(id), Job::Save(key)) => id != key,
            _ => true,
        });
        pending.push(job);
        drop(pending);
        match self.wake.try_send(()) {
            Ok(()) | Err(mpsc::TrySendError::Full(())) => Ok(()),
            Err(mpsc::TrySendError::Disconnected(())) => {
                Err("[wv:html-worker-stopped] latest HTML retained in memory".into())
            }
        }
    }

    pub(super) fn shutdown(&self) {
        // Приём и закрытие сериализованы: уже принятое задание попадёт в drain.
        let pending = self.pending.lock().unwrap();
        self.stopping.store(true, Ordering::Release);
        drop(pending);
        let _ = self.wake.try_send(());
        if let Some(thread) = self.thread.lock().unwrap().take() {
            if thread.join().is_err() {
                crate::web::startup_log(
                    "[wv:html-worker-panicked] pending HTML not flushed".to_owned(),
                );
            }
        }
    }
}

impl Drop for Queue {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn execute(worker: &HtmlCache, job: &Job) -> Result<(), String> {
    match job {
        Job::Load(id, stamp, tx) => worker.load(id, stamp, tx),
        Job::Save(id) => {
            let saved = worker.latest.lock().unwrap().get(id).cloned();
            saved.map_or(Ok(()), |(provider, html)| {
                worker.save_latest(id, &provider, &html)
            })
        }
        Job::Forget(id, provider) => worker.delete_snapshot(id, provider),
        #[cfg(test)]
        Job::Pause(entered, resume) => {
            let _ = entered.send(());
            let _ = resume.recv();
            Ok(())
        }
    }
}

pub(super) fn start_worker(worker: Arc<HtmlCache>) -> Queue {
    let pending = Arc::new(Mutex::new(Vec::<Job>::new()));
    let work = pending.clone();
    let stopping = Arc::new(AtomicBool::new(false));
    let stop = stopping.clone();
    let (wake, rx) = mpsc::sync_channel(1);
    let thread = std::thread::spawn(move || {
        let mut deadline = None;
        while rx.recv().is_ok() {
            let jobs = std::mem::take(&mut *work.lock().unwrap());
            for job in jobs {
                loop {
                    if stop.load(Ordering::Acquire) {
                        deadline.get_or_insert_with(|| Instant::now() + Duration::from_secs(5));
                    }
                    match execute(&worker, &job) {
                        Ok(()) => break,
                        Err(error) => crate::web::startup_log(format!("[wv:html-cache] {error}")),
                    }
                    if matches!(job, Job::Load(..)) {
                        break;
                    }
                    if deadline.is_some_and(|end| Instant::now() >= end) {
                        crate::web::startup_log(
                            "[wv:html-flush-failed] disk unavailable after shutdown retries; pending HTML not flushed".to_owned(),
                        );
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
            if stop.load(Ordering::Acquire) && work.lock().unwrap().is_empty() {
                return;
            }
        }
    });
    Queue {
        pending,
        wake,
        stopping,
        thread: Mutex::new(Some(thread)),
    }
}
