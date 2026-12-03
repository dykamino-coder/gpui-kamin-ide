//! Один таймер обслуживает сроки ввода всех панелей, не задерживая UI/CEF.
use std::sync::{OnceLock, mpsc};
use std::time::Instant;

type Job = (Instant, Box<dyn FnOnce() + Send>);

pub(super) fn schedule(deadline: Instant, expire: impl FnOnce() + Send + 'static) {
    static TIMER: OnceLock<mpsc::Sender<Job>> = OnceLock::new();
    let timer = TIMER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        std::thread::spawn(move || {
            let mut pending: Vec<Job> = Vec::new();
            loop {
                let received = if let Some(next) = pending.iter().map(|job| job.0).min() {
                    rx.recv_timeout(next.saturating_duration_since(Instant::now()))
                } else {
                    rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
                };
                match received {
                    Ok(job) => pending.push(job),
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
                let now = Instant::now();
                let mut index = 0;
                while index < pending.len() {
                    if pending[index].0 <= now {
                        let (_, expire) = pending.swap_remove(index);
                        expire();
                    } else {
                        index += 1;
                    }
                }
            }
        });
        tx
    });
    let _ = timer.send((deadline, Box::new(expire)));
}
