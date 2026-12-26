//! Download of an update installer: checked, resumable, never endless.
//!
//! The file is written next to its final name and gets it only when complete
//! and equal to the manifest's SHA-256, so a half file can never be started.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{RecvTimeoutError, sync_channel};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::updater::UpdateInfo;

pub(crate) struct Limits {
    /// The longest silence of an open connection.
    pub(crate) stall: Duration,
    /// Tries in a row that brought no data.
    pub(crate) attempts: u32,
    pub(crate) pause: Duration,
}

pub(crate) const LIMITS: Limits = Limits {
    stall: Duration::from_secs(60),
    attempts: 5,
    pause: Duration::from_secs(3),
};

const CONNECT: Duration = Duration::from_secs(15);
const RESPONSE: Duration = Duration::from_secs(30);

enum Fault {
    /// The network failed: worth another try from the same byte.
    Network(String),
    Fatal(String),
}

struct Partial {
    file: File,
    hash: Sha256,
    done: u64,
    total: Option<u64>,
}

/// Download `info` into `dir`; `progress` gets (received, total).
pub(crate) fn download(
    info: &UpdateInfo,
    dir: &Path,
    limits: &Limits,
    mut progress: impl FnMut(u64, Option<u64>),
) -> Result<PathBuf, String> {
    let path = dir.join(file_name(&info.url));
    let part = path.with_extension("exe.part");
    let result = fetch(info, &part, limits, &mut progress)
        .and_then(|()| std::fs::rename(&part, &path).map_err(|e| e.to_string()));
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result.map(|()| path)
}

/// Windows starts only a file named `.exe`; a URL may end with anything.
fn file_name(url: &str) -> &str {
    url.rsplit('/')
        .next()
        .map(|n| n.split(['?', '#']).next().unwrap_or(n))
        .filter(|n| n.to_ascii_lowercase().ends_with(".exe"))
        .unwrap_or("KaminIDE-setup.exe")
}

fn fetch(
    info: &UpdateInfo,
    part: &Path,
    limits: &Limits,
    progress: &mut impl FnMut(u64, Option<u64>),
) -> Result<(), String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT))
        .timeout_recv_response(Some(RESPONSE))
        .build()
        .into();
    let mut got = Partial {
        file: File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(part)
            .map_err(|e| e.to_string())?,
        hash: Sha256::new(),
        done: 0,
        total: info.size,
    };
    let mut failed = 0;
    loop {
        let before = got.done;
        match pull(&agent, info, &mut got, limits, progress) {
            Ok(()) => break,
            Err(Fault::Fatal(e)) => return Err(e),
            Err(Fault::Network(e)) => {
                failed = if got.done > before { 1 } else { failed + 1 };
                if failed >= limits.attempts {
                    return Err(e);
                }
                std::thread::sleep(limits.pause);
            }
        }
    }
    got.file.sync_all().map_err(|e| e.to_string())?;
    verify(info, got)
}

fn verify(info: &UpdateInfo, mut got: Partial) -> Result<(), String> {
    if let Some(want) = &info.sha256 {
        let have: String = got
            .hash
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        return if have == *want {
            Ok(())
        } else {
            Err("the downloaded installer does not match its checksum".into())
        };
    }
    // Older servers publish no checksum; at least it must be a program.
    let mut head = [0; 2];
    got.file
        .seek(SeekFrom::Start(0))
        .and_then(|_| got.file.read_exact(&mut head))
        .map_err(|e| e.to_string())?;
    if &head == b"MZ" {
        Ok(())
    } else {
        Err("the server did not send an installer".into())
    }
}

/// One connection: from the first missing byte to the end of the file.
fn pull(
    agent: &ureq::Agent,
    info: &UpdateInfo,
    got: &mut Partial,
    limits: &Limits,
    progress: &mut impl FnMut(u64, Option<u64>),
) -> Result<(), Fault> {
    let mut request = agent.get(&info.url);
    if got.done > 0 {
        request = request.header("Range", format!("bytes={}-", got.done));
    }
    let response = request.call().map_err(|e| match e {
        ureq::Error::StatusCode(code) if code < 500 => Fault::Fatal(format!("HTTP {code}")),
        e => Fault::Network(e.to_string()),
    })?;
    let header = |name: &str| response.headers().get(name)?.to_str().ok();
    let from = format!("bytes {}-", got.done);
    let resumed = response.status() == 206
        && header("content-range").is_some_and(|range| range.starts_with(&from));
    let length: Option<u64> = header("content-length").and_then(|v| v.parse().ok());
    if !resumed && got.done > 0 {
        // This server cannot continue: the file starts over.
        got.file
            .set_len(0)
            .and_then(|()| got.file.seek(SeekFrom::Start(0)))
            .map_err(|e| Fault::Fatal(e.to_string()))?;
        got.hash = Sha256::new();
        got.done = 0;
    }
    got.total = info.size.or(length.map(|n| n + got.done));
    progress(got.done, got.total);

    // A read cannot be interrupted, so it runs on its own thread, and silence
    // is noticed here. The thread ends with its connection.
    let mut body = response.into_body().into_reader();
    let (tx, rx) = sync_channel::<std::io::Result<Vec<u8>>>(4);
    std::thread::Builder::new()
        .name("kamin-update-read".into())
        .spawn(move || {
            loop {
                let mut chunk = vec![0; 64 * 1024];
                let read = body.read(&mut chunk).map(|n| {
                    chunk.truncate(n);
                    chunk
                });
                let last = !matches!(&read, Ok(chunk) if !chunk.is_empty());
                if tx.send(read).is_err() || last {
                    break;
                }
            }
        })
        .map_err(|e| Fault::Fatal(e.to_string()))?;
    loop {
        let chunk = match rx.recv_timeout(limits.stall) {
            Ok(Ok(chunk)) => chunk,
            Ok(Err(e)) => return Err(Fault::Network(e.to_string())),
            Err(RecvTimeoutError::Timeout) => {
                let secs = limits.stall.as_secs();
                return Err(Fault::Network(format!("no data for {secs} seconds")));
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err(Fault::Network("the connection was lost".into()));
            }
        };
        if chunk.is_empty() {
            break;
        }
        got.file
            .write_all(&chunk)
            .map_err(|e| Fault::Fatal(e.to_string()))?;
        got.hash.update(&chunk);
        got.done += chunk.len() as u64;
        progress(got.done, got.total);
    }
    match got.total {
        Some(total) if got.done < total => Err(Fault::Network(format!(
            "the connection closed at {} of {total} bytes",
            got.done
        ))),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "update_download_tests.rs"]
mod tests;
