//! Source timestamps travel with messages, independently of GUI scheduling.

use crate::origin::{ActionStart, Origin, Source};
use std::future::Future;

pub struct Received<T> {
    pub start: ActionStart,
    pub value: T,
}

impl<T> Received<T> {
    pub fn new(source: Source, value: T) -> Self {
        let start = ActionStart::new(Origin::Autonomous(source));
        #[cfg(test)]
        if let Some((expected, sender)) = PROBE.lock().unwrap().as_ref() {
            if *expected == source {
                let _ = sender.send(start.at);
            }
        }
        Self { start, value }
    }

    pub fn map<U>(self, map: impl FnOnce(T) -> U) -> Received<U> {
        Received {
            start: self.start,
            value: map(self.value),
        }
    }
}

#[cfg(test)]
pub static PROBE: std::sync::Mutex<Option<(Source, std::sync::mpsc::Sender<std::time::Instant>)>> =
    std::sync::Mutex::new(None);

/// Poll on the source executor, never on the GUI executor.
pub async fn receive<T>(source: Source, event: impl Future<Output = T>) -> Received<T> {
    Received::new(source, event.await)
}

#[cfg(any(feature = "why-profiler", test))]
pub fn timer(
    executor: &gpui::BackgroundExecutor,
    duration: std::time::Duration,
) -> gpui::Task<Received<()>> {
    executor.spawn(receive(Source::Timer, executor.timer(duration)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[gpui::test]
    fn background_timer_and_prompt_deliver_their_start_through_task_channels(
        cx: &mut gpui::TestAppContext,
    ) {
        #[cfg(feature = "why-profiler")]
        let _one = crate::hud::record::JOURNAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let executor = cx.executor();
        let timer = timer(&executor, Duration::from_millis(1));
        let (selected, prompt) = futures::channel::oneshot::channel::<()>();
        let prompt = executor.spawn(receive(Source::Navigation, prompt));
        selected.send(()).unwrap();
        executor.advance_clock(Duration::from_millis(2));
        executor.run_until_parked();
        // Both background tasks have enqueued their result, but GUI consumption waits.
        let busy = Instant::now();
        std::thread::sleep(Duration::from_millis(20));
        let timer = futures::executor::block_on(timer);
        let prompt = futures::executor::block_on(prompt);
        let responded = Instant::now();
        for start in [timer.start, prompt.start] {
            assert!(start.at <= busy);
            assert!(responded.duration_since(start.at) >= responded.duration_since(busy));
        }
    }

    #[test]
    fn every_async_source_includes_real_channel_queue_delay() {
        #[cfg(feature = "why-profiler")]
        let _one = crate::hud::record::JOURNAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for source in [Source::FileWatcher, Source::Timer, Source::Navigation] {
            let (input, received) = futures::channel::oneshot::channel();
            let (output, gui) = std::sync::mpsc::channel();
            let (queued, ready) = std::sync::mpsc::channel();
            let producer = std::thread::spawn(move || {
                output
                    .send(futures::executor::block_on(receive(source, received)))
                    .unwrap();
                queued.send(()).unwrap();
            });
            input.send(()).unwrap();
            ready.recv_timeout(Duration::from_secs(2)).unwrap();
            // Leave the actual event in the channel while its GUI consumer is busy.
            let busy = Instant::now();
            std::thread::sleep(Duration::from_millis(20));
            let message = gui.recv().unwrap();
            let responded = Instant::now();
            assert!(message.start.at <= busy);
            assert!(responded.duration_since(message.start.at) >= responded.duration_since(busy));
            producer.join().unwrap();
        }
    }
}
