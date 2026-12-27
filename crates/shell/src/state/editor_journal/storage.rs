//! Hold the writer lock before inspecting an interrupted publication.
use super::*;
use std::time::Duration;
pub(super) fn try_acquire(path: &Path) -> io::Result<fs::File> {
    fs::create_dir_all(path.parent().unwrap())?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .read(true)
        .open(path.with_extension("lock"))?;
    lock.try_lock()?;
    match fs::remove_file(path.with_extension("staging")) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    Ok(lock)
}
pub(super) fn decode(path: &Path) -> io::Result<Option<Books>> {
    let file = match fs::File::open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if file.metadata()?.len() > LIMIT as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Recovery journal exceeds 32 MiB",
        ));
    }
    let entries: HashMap<String, Sheet> = serde_json::from_reader(io::BufReader::new(file))
        .map_err(|e| {
            if e.is_io() {
                io::Error::from(e)
            } else {
                io::Error::new(io::ErrorKind::InvalidData, e)
            }
        })?;
    Ok(Some(
        entries.into_iter().map(|(k, v)| (k, Arc::new(v))).collect(),
    ))
}

pub(super) fn acquire(path: &Path) -> io::Result<fs::File> {
    for _ in 0..50 {
        match try_acquire(path) {
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100))
            }
            result => return result,
        }
    }
    try_acquire(path)
}

// Reserve a second name for the original file without replacing a previous backup.
pub(super) fn read(path: &Path) -> io::Result<Option<Books>> {
    let error = match decode(path) {
        Err(e) if e.kind() == io::ErrorKind::InvalidData => e,
        result => return result,
    };
    for index in 1u64.. {
        let backup = path.with_extension(format!("damaged-{index}.json"));
        match fs::hard_link(path, &backup) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            other => other?,
        }
        fs::remove_file(path)?;
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "The unreadable recovery journal was preserved at {} ({error}). Starting a new journal.",
                backup.display()
            ),
        ));
    }
    unreachable!()
}
