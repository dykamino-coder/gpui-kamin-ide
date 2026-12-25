//! Проверяемый ввод-вывод PTY; размер grid меняется только после успеха backend.

use super::{Dims, Proxy};
use alacritty_terminal::term::Term;
use portable_pty::{MasterPty, PtySize};
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

pub(super) fn report(operation: &str, result: io::Result<()>) {
    if let Err(error) = result {
        eprintln!("[term] {operation} failed: {error}");
    }
}

pub(super) fn write(writer: &Mutex<Box<dyn Write + Send>>, bytes: &[u8]) -> io::Result<()> {
    let mut writer = writer.lock().map_err(|e| io::Error::other(e.to_string()))?;
    writer.write_all(bytes)?;
    writer.flush()
}

pub(super) fn resize(
    master: &dyn MasterPty,
    term: &Arc<Mutex<Term<Proxy>>>,
    cols: u16,
    rows: u16,
) -> io::Result<()> {
    let mut term = term.lock().map_err(|e| io::Error::other(e.to_string()))?;
    master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| io::Error::other(e.to_string()))?;
    term.resize(Dims {
        cols: cols as usize,
        rows: rows as usize,
    });
    Ok(())
}

#[cfg(test)]
#[path = "io_tests.rs"]
mod tests;
