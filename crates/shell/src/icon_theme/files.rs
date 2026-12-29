//! The icons of a theme that an extension brings are files. The window draws
//! many of them in one frame and never waits for the disk: one thread reads
//! them, and the window is drawn again once they are there.
use gpui::RenderImage;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, mpsc};

struct Ask {
    key: String,
    path: PathBuf,
    light: bool,
}

static READER: LazyLock<Option<mpsc::Sender<Ask>>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::channel();
    let started = std::thread::Builder::new()
        .name("kamin-icons".into())
        .spawn(move || read(&rx));
    started.ok().map(|_| tx)
});
static ASKED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// The picture of the file; `None` inside when it has none. `None`: it is not
/// read yet, and the window will be told.
pub(super) fn picture(path: &Path, light: bool) -> Option<Option<Arc<RenderImage>>> {
    let key = format!("{}#{}", path.to_string_lossy(), u8::from(light));
    let known = crate::icon_raster::known(&key);
    if known.is_none()
        && let Some(reader) = &*READER
        && ASKED.lock().unwrap().insert(key.clone())
    {
        let path = path.to_path_buf();
        let _ = reader.send(Ask { key, path, light });
    }
    known
}

fn read(asks: &mpsc::Receiver<Ask>) {
    while let Ok(first) = asks.recv() {
        for Ask { key, path, light } in std::iter::once(first).chain(asks.try_iter()) {
            crate::icon_raster::raster_svg(&key, light, || crate::disk::read(&path).ok());
            ASKED.lock().unwrap().remove(&key);
        }
        // The panels keep what they drew until the look changes.
        kamin_theme::bump_generation();
        crate::web::repaint_requested();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn a_slow_disk_does_not_hold_the_window_for_an_icon() {
        let dir = crate::test_temp::dir("icon-files");
        std::fs::create_dir_all(&dir).unwrap();
        let (good, broken) = (dir.join("good.svg"), dir.join("broken.svg"));
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path fill="#f00" d="M0 0h16v16H0z"/></svg>"##;
        std::fs::write(&good, svg).unwrap();
        std::fs::write(&broken, "no picture").unwrap();
        let slow = crate::disk::slow(&dir, Duration::from_millis(400));
        let started = Instant::now();
        assert!(picture(&good, false).is_none());
        assert!(picture(&broken, false).is_none());
        assert!(picture(&good, false).is_none(), "asked once");
        assert!(started.elapsed() < Duration::from_millis(200));
        drop(slow);
        let generation = kamin_theme::generation();
        while picture(&broken, false).is_none() {
            assert!(started.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(picture(&good, false).unwrap().is_some());
        assert!(picture(&broken, false).unwrap().is_none());
        while kamin_theme::generation() == generation {
            assert!(started.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
