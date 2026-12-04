//! Load/save коалесцируются до барьера forget; диск выполняет их в этом порядке.
use super::{Arc, HtmlCache, Job, Mutex, mpsc};

pub(super) struct Queue {
    pending: Arc<Mutex<Vec<Job>>>,
    wake: mpsc::SyncSender<()>,
}

impl Queue {
    pub(super) fn forget(&self, id: &str, provider: &str) {
        if let Err(error) = self.send(Job::Forget(id.into(), provider.into())) {
            crate::web::startup_log(error);
        }
    }

    pub(super) fn send(&self, job: Job) -> Result<(), String> {
        let mut pending = self.pending.lock().unwrap();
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
}

pub(super) fn start_worker(worker: Arc<HtmlCache>) -> Queue {
    let pending = Arc::new(Mutex::new(Vec::<Job>::new()));
    let work = pending.clone();
    let (wake, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            let jobs = std::mem::take(&mut *work.lock().unwrap());
            for job in jobs {
                let result = match job {
                    Job::Load(id, stamp, tx) => worker.load(&id, &stamp, &tx),
                    Job::Save(id) => {
                        let saved = worker.latest.lock().unwrap().get(&id).cloned();
                        saved.map_or(Ok(()), |(provider, html)| {
                            worker.save_latest(&id, &provider, &html)
                        })
                    }
                    Job::Forget(id, provider) => worker.delete_snapshot(&id, &provider),
                    #[cfg(test)]
                    Job::Pause(entered, resume) => {
                        let _ = entered.send(());
                        let _ = resume.recv();
                        Ok(())
                    }
                };
                if let Err(error) = result {
                    crate::web::startup_log(format!("[wv:html-cache] {error}"));
                }
            }
        }
    });
    Queue { pending, wake }
}
