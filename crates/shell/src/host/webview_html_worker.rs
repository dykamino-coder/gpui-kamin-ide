//! Не более одного ожидающего load/save на id; HTML хранит его владелец.
use super::{Arc, HashMap, HtmlCache, Job, Mutex, mpsc};

pub(super) struct Queue {
    pending: Arc<Mutex<HashMap<(String, bool), Job>>>,
    wake: mpsc::SyncSender<()>,
}

impl Queue {
    pub(super) fn forget(&self, id: &str) {
        self.pending.lock().unwrap().retain(|(key, _), _| key != id);
    }

    pub(super) fn send(&self, job: Job) -> Result<(), String> {
        let key = match &job {
            Job::Load(id, ..) => (id.clone(), false),
            Job::Save(id) => (id.clone(), true),
            #[cfg(test)]
            Job::Pause(..) => (String::new(), false),
        };
        self.pending.lock().unwrap().insert(key, job);
        match self.wake.try_send(()) {
            Ok(()) | Err(mpsc::TrySendError::Full(())) => Ok(()),
            Err(mpsc::TrySendError::Disconnected(())) => {
                Err("[wv:html-worker-stopped] latest HTML retained in memory".into())
            }
        }
    }
}

pub(super) fn start_worker(worker: Arc<HtmlCache>) -> Queue {
    let pending = Arc::new(Mutex::new(HashMap::<(String, bool), Job>::new()));
    let work = pending.clone();
    let (wake, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            let jobs: Vec<_> = work.lock().unwrap().drain().map(|(_, job)| job).collect();
            for job in jobs {
                let result = match job {
                    Job::Load(id, stamp, tx) => worker.load(&id, &stamp, &tx),
                    Job::Save(id) => {
                        let saved = worker.latest.lock().unwrap().get(&id).cloned();
                        saved.map_or(Ok(()), |(provider, html)| {
                            worker.save_latest(&id, &provider, &html)
                        })
                    }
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
