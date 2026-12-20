//! Один работник сохраняет порядок барьеров и повторяет неудачные записи.
use super::{Arc, HtmlCache, Job, Mutex, mpsc};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

fn key(job: &Job) -> Option<&str> {
    match job {
        Job::Load(id, ..) | Job::Save(id) | Job::Forget(id, _) => Some(id),
        Job::ForgetOwner(_) | Job::FlushStates => None,
        #[cfg(test)]
        Job::Pause(..) => None,
    }
}

fn cancels(new: &Job, old: &Job) -> bool {
    match new {
        Job::Forget(id, _) => key(old) == Some(id.as_str()),
        Job::ForgetOwner(owner) => match old {
            Job::ForgetOwner(other) => owner.same_owner(other),
            _ => key(old)
                .and_then(super::super::webview_owner::ViewOwnerKey::parse)
                .is_some_and(|other| owner.same_owner(&other)),
        },
        _ => false,
    }
}

fn enqueue(pending: &mut Vec<Job>, job: Job) {
    pending.retain(|old| {
        !cancels(&job, old)
            && match (&job, old) {
                (Job::Load(id, ..), Job::Load(key, ..)) | (Job::Save(id), Job::Save(key)) => {
                    id != key
                }
                _ => true,
            }
    });
    pending.push(job);
}

fn blocks(failed: &Job, next: &Job) -> bool {
    if let Job::ForgetOwner(owner) = failed {
        return match next {
            Job::ForgetOwner(other) => owner.same_owner(other),
            _ => key(next)
                .and_then(super::super::webview_owner::ViewOwnerKey::parse)
                .is_some_and(|other| owner.same_owner(&other)),
        };
    }
    key(failed).is_some_and(|id| key(next) == Some(id))
        || matches!(next, Job::ForgetOwner(_)) && cancels(next, failed)
}

pub(super) struct Queue {
    pending: Arc<Mutex<Vec<Job>>>,
    wake: mpsc::SyncSender<()>,
    stopping: Arc<AtomicBool>,
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
    completed: Mutex<mpsc::Receiver<()>>,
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
        enqueue(&mut pending, job);
        drop(pending);
        match self.wake.try_send(()) {
            Ok(()) | Err(mpsc::TrySendError::Full(())) => Ok(()),
            Err(mpsc::TrySendError::Disconnected(())) => {
                Err("[wv:html-worker-stopped] latest HTML retained in memory".into())
            }
        }
    }

    pub(super) fn shutdown(&self) {
        self.shutdown_with_timeout(Duration::from_secs(5));
    }

    fn shutdown_with_timeout(&self, timeout: Duration) {
        // Приём и закрытие сериализованы: уже принятое задание попадёт в drain.
        let mut pending = self.pending.lock().unwrap();
        if !self.stopping.swap(true, Ordering::AcqRel) {
            enqueue(&mut pending, Job::FlushStates);
        }
        drop(pending);
        let _ = self.wake.try_send(());
        if let Some(thread) = self.thread.lock().unwrap().take() {
            if self.completed.lock().unwrap().recv_timeout(timeout)
                == Err(mpsc::RecvTimeoutError::Timeout)
            {
                crate::web::startup_log(
                    "[wv:html-flush-timeout] worker detached; pending HTML may not be saved".into(),
                );
                return;
            }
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
                worker.save_latest(id, &provider.provider, &html)
            })
        }
        Job::Forget(id, provider) => worker.delete_snapshot(id, provider),
        Job::ForgetOwner(owner) => worker.delete_owner(owner),
        Job::FlushStates => {
            let local = super::super::webview_state::storage::flush(&worker.root);
            let remote = crate::host_link::client().map_or(Ok(()), |client| {
                match client.request("kamin:webview:flushState", vec![]) {
                    Ok(serde_json::Value::Bool(true)) => Ok(()),
                    Ok(_) => Err("[wv:state-flush-not-accepted] retrying child archive".into()),
                    Err(error) => Err(format!("[wv:state-flush-failed] {error}")),
                }
            });
            local.and(remote)
        }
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
    let (done, completed) = mpsc::channel::<()>();
    let thread = std::thread::spawn(move || {
        // Disconnect also signals panic/early return; shutdown never waits on a blocked syscall.
        let _completed = done;
        let mut deadline = None;
        loop {
            // Простой — сон до задания: только повторы и закрытие ждут по
            // таймеру. Прежде работник просыпался каждые 200 мс и обходил
            // историю страниц даже без работы (перепроверка 7, Б3).
            let idle = work.lock().unwrap().is_empty() && !stop.load(Ordering::Acquire);
            if idle {
                if rx.recv().is_err() {
                    return;
                }
            } else if let Err(mpsc::RecvTimeoutError::Disconnected) =
                rx.recv_timeout(Duration::from_millis(200))
            {
                return;
            }
            if stop.load(Ordering::Acquire) {
                deadline.get_or_insert_with(|| Instant::now() + Duration::from_secs(5));
            }
            let jobs = std::mem::take(&mut *work.lock().unwrap());
            // История меняется публикациями и заданиями: обрезка до пачки (её
            // задания уже принесли страницы) и после неё (загрузки добавляют).
            let worked = !jobs.is_empty();
            if worked {
                worker.trim();
            }
            let mut retries = Vec::new();
            for job in jobs {
                if retries.iter().any(|failed| blocks(failed, &job)) {
                    retries.push(job);
                    continue;
                }
                if let Err(error) = execute(&worker, &job) {
                    crate::web::startup_log(format!("[wv:html-cache] {error}"));
                    if !matches!(job, Job::Load(..)) {
                        retries.push(job);
                    }
                }
            }
            if worked {
                worker.trim();
            }
            let mut pending = work.lock().unwrap();
            // Новый Forget отменяет и ещё не выполненный retry того же полного key.
            for job in std::mem::take(&mut *pending) {
                enqueue(&mut retries, job);
            }
            *pending = retries;
            if stop.load(Ordering::Acquire) {
                if pending.is_empty() {
                    return;
                }
                if deadline.is_some_and(|end| Instant::now() >= end) {
                    crate::web::startup_log(format!(
                        "[wv:html-flush-failed] {} pending jobs after shutdown retries",
                        pending.len()
                    ));
                    return;
                }
            }
        }
    });
    Queue {
        pending,
        wake,
        stopping,
        thread: Mutex::new(Some(thread)),
        completed: Mutex::new(completed),
    }
}

#[cfg(test)]
#[path = "webview_html_worker_tests.rs"]
mod tests;
