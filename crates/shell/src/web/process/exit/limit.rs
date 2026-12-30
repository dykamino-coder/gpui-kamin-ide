//! The steps of the exit have their own limits, together about 20 s. This one
//! is for a window loop or a step that does not come to its end at all.
use std::sync::Once;
use std::time::Duration;

const EXIT: Duration = Duration::from_secs(30);

/// From now on this process has `EXIT` to live. A test process has no end.
pub(crate) fn limit_exit() {
    static ONCE: Once = Once::new();
    if cfg!(test) {
        return;
    }
    ONCE.call_once(|| {
        let ends = std::thread::Builder::new().name("exit-limit".into());
        let spawned = ends.spawn(|| {
            std::thread::sleep(EXIT);
            crate::web::startup_log(format!("[exit] not over after {EXIT:?}, ends here"));
            crate::web::flush_startup_log(Duration::from_millis(100));
            super::hurry::end_now();
        });
        if let Err(error) = spawned {
            crate::web::startup_log(format!("[exit] no thread to limit the exit: {error}"));
        }
    });
}
