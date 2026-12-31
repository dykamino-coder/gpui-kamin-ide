use super::*;
use std::io::{BufRead as _, Write as _};
use std::net::TcpListener;

#[test]
fn launch_guard_two_folders_start_once_and_forward_the_other() {
    let dir = tempfile::tempdir().unwrap();
    let start = || attempt(dir.path(), 0, &mut || panic!());
    let Launch::Start { ticket, owner } = start().unwrap() else {
        panic!("the first launch must be the writer")
    };
    // Not listening yet. Discovery must not race publication.
    assert!(start().is_err());
    drop(ticket);

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let to = crate::win_integration::instance::Running {
        pid: std::process::id(),
        port: listener.local_addr().unwrap().port(),
        key: "ours".into(),
    };
    let server = std::thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        let mut line = String::new();
        std::io::BufReader::new(&socket)
            .read_line(&mut line)
            .unwrap();
        writeln!(&socket, "{{\"ok\":true,\"instance\":\"ours\"}}").unwrap();
        serde_json::from_str::<serde_json::Value>(&line).unwrap()
    });
    let next = attempt(dir.path(), 0, &mut || {
        crate::win_integration::forward_to(&to, Some(Path::new("two")))
    });
    assert!(matches!(next, Ok(Launch::Forwarded)));
    assert_eq!(server.join().unwrap()["path"], "two");
    drop(owner);
}

#[cfg(windows)]
#[test]
fn a_reused_port_receives_no_folder() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let old = crate::win_integration::instance::Running {
        pid: std::process::id().wrapping_add(1),
        port: listener.local_addr().unwrap().port(),
        key: "old".into(),
    };
    assert!(!crate::win_integration::forward_to(
        &old,
        Some(Path::new("private"))
    ));
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        io::ErrorKind::WouldBlock
    );
}

#[test]
fn no_discovery_or_a_finished_drain_cannot_release_a_live_writer() {
    let dir = tempfile::tempdir().unwrap();
    let start = || attempt(dir.path(), 0, &mut || false);
    let Launch::Start { ticket, owner } = start().unwrap() else {
        panic!()
    };
    drop(ticket);
    assert!(start().is_err());
    for missing in [&[note::LAYOUT][..], &[]] {
        note::write(&owner, missing).unwrap();
        assert!(start().is_err());
        let bytes = std::fs::read(dir.path().join("closing.lock")).unwrap();
        assert_eq!(bytes, missing.join(",").as_bytes());
    }
    drop(owner);
    assert!(matches!(start(), Ok(Launch::Start { .. })));
}

#[test]
fn legacy_port_alone_blocks_the_start_without_receiving_a_path() {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let busy = std::cell::Cell::new(true);
    let start = || {
        acquire(dir.path(), || Ok(busy.get()), &mut || {
            panic!("no trusted record")
        })
    };
    assert!(matches!(start(), Ok(Launch::Wait)));
    let path = dir.path().join("closing.lock");
    assert!(!path.exists());
    std::fs::write(&path, b"layout").unwrap();
    assert!(matches!(start(), Ok(Launch::Wait)));
    assert_eq!(std::fs::read(&path).unwrap(), b"layout");
    assert!(!dir.path().join("starting.lock").exists());
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        io::ErrorKind::WouldBlock
    );
    drop(listener);
    busy.set(false);
    assert!(matches!(start(), Ok(Launch::Start { .. })));
}

#[test]
fn unreadable_guard_is_not_permission_to_write() {
    let dir = tempfile::tempdir().unwrap();
    let broken = dir.path().join("closing.lock");
    std::fs::create_dir(&broken).unwrap();
    assert!(attempt(dir.path(), 0, &mut || false).is_err());
    assert!(broken.is_dir());
}

#[cfg(windows)]
#[test]
fn legacy_open_handle_without_a_lock_also_counts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("closing.lock");
    let old = File::create(&path).unwrap();
    assert!(attempt(dir.path(), 0, &mut || false).is_err());
    drop(old);
    assert!(matches!(
        attempt(dir.path(), 0, &mut || false),
        Ok(Launch::Start { .. })
    ));
}
