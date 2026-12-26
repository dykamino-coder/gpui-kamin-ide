//! Keep only the requested Grep page, its offset and one lookahead.
//! Timestamp the same open file that matched, before returning to the walk.
use crate::output::OutputBuffer;
use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::path::Path;
use std::sync::Mutex;
use std::time::SystemTime;

struct Entry {
    ms: f64,
    path: String,
}

// Worst first in the heap. Match Node's mtimeMs and JavaScript's UTF-16
// comparison, including when an emoji sorts before a BMP character.
fn compare(ms: f64, path: &str, other: &Entry) -> Ordering {
    other.ms.total_cmp(&ms).then_with(|| {
        if path.is_ascii() && other.path.is_ascii() {
            path.cmp(&other.path)
        } else {
            path.encode_utf16().cmp(other.path.encode_utf16())
        }
    })
}

impl Ord for Entry {
    fn cmp(&self, other: &Self) -> Ordering {
        compare(self.ms, &self.path, other)
    }
}

impl PartialOrd for Entry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Entry {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Entry {}

pub(crate) struct Newest {
    limit: usize,
    entries: Mutex<BinaryHeap<Entry>>,
}

impl Newest {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            limit,
            entries: Mutex::new(BinaryHeap::new()),
        }
    }

    pub(crate) fn add(&self, path: &Path, modified: SystemTime) {
        let ms = match modified.duration_since(SystemTime::UNIX_EPOCH) {
            Ok(d) => d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6,
            Err(e) => -e.duration().as_secs_f64() * 1000.0,
        };
        let path = path.to_string_lossy();
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if entries.len() < self.limit {
            entries.push(Entry {
                ms,
                path: path.into_owned(),
            });
        } else if let Some(mut worst) = entries.peek_mut()
            && compare(ms, &path, &worst).is_lt()
        {
            worst.ms = ms;
            worst.path.clear();
            worst.path.push_str(&path);
        }
    }

    pub(crate) fn write(self, output: &mut OutputBuffer) {
        let entries = self.entries.into_inner().unwrap_or_else(|e| e.into_inner());
        for entry in entries.into_sorted_vec() {
            if output.append(entry.path.as_bytes()) < entry.path.len() || output.append(b"\0") == 0
            {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn ties_use_utf16_and_late_newer_entries_displace_the_oldest() {
        let newest = Newest::new(3);
        for (name, tick) in [
            ("z", 1),
            ("a", 0),
            ("\u{e000}", 2),
            ("🦀", 2),
            ("late", 3),
            ("older", 0),
        ] {
            newest.add(
                Path::new(name),
                SystemTime::UNIX_EPOCH + Duration::from_millis(tick),
            );
        }
        let mut output = OutputBuffer::new(256, 0, 0);
        newest.write(&mut output);
        assert_eq!(
            output.take(),
            ("late\0🦀\0\u{e000}\0".as_bytes().to_vec(), false)
        );
    }
}
