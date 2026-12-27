//! Downloads against a local server that breaks in the ways networks do.

use super::*;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;

/// What the server does with one connection.
enum Answer {
    /// The rest of the file, `ranges` honoured or not.
    Serve {
        ranges: bool,
    },
    /// Announces everything, sends this many bytes and closes.
    Cut(usize),
    /// The same, but keeps the connection open and silent.
    Hang(usize),
    Status(&'static str),
}

struct Case {
    url: String,
    /// Short only for a server that falls silent: a busy machine is no silence.
    stall: Duration,
    dir: PathBuf,
    /// Requested offsets and the sockets still held open.
    served: std::thread::JoinHandle<(Vec<u64>, Vec<std::net::TcpStream>)>,
}

/// Serve `file` to one connection per answer.
fn server(file: Vec<u8>, answers: Vec<Answer>) -> Case {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/a/KaminIDE_9.exe", listener.local_addr().unwrap());
    let silent = answers.iter().any(|a| matches!(a, Answer::Hang(_)));
    let stall = Duration::from_secs(if silent { 1 } else { 30 });
    let served = std::thread::spawn(move || {
        let mut held = Vec::new();
        let mut asked = Vec::new();
        for answer in answers {
            let (mut socket, _) = listener.accept().unwrap();
            let mut from = 0;
            for line in BufReader::new(socket.try_clone().unwrap()).lines() {
                let line = line.unwrap().to_ascii_lowercase();
                if line.is_empty() {
                    break;
                }
                if let Some(range) = line.strip_prefix("range: bytes=") {
                    from = range.trim_end_matches('-').parse().unwrap();
                }
            }
            asked.push(from as u64);
            let all = file.len();
            let (start, send) = match answer {
                Answer::Serve { ranges: true } | Answer::Cut(_) | Answer::Hang(_) => (from, all),
                Answer::Serve { ranges: false } => (0, all),
                Answer::Status(status) => {
                    let head = format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\n\r\n");
                    socket.write_all(head.as_bytes()).unwrap();
                    continue;
                }
            };
            let status = if start > 0 {
                format!(
                    "206 Partial Content\r\nContent-Range: bytes {start}-{}/{all}",
                    all - 1
                )
            } else {
                "200 OK".into()
            };
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n",
                all - start
            );
            socket.write_all(head.as_bytes()).unwrap();
            let end = match answer {
                Answer::Cut(n) | Answer::Hang(n) => start + n,
                _ => send,
            };
            socket.write_all(&file[start..end]).unwrap();
            if matches!(answer, Answer::Hang(_)) {
                held.push(socket);
            }
        }
        (asked, held)
    });
    let dir = crate::test_temp::dir(&format!("update-{}", url.replace([':', '/'], "-")));
    std::fs::create_dir_all(&dir).unwrap();
    Case {
        url,
        stall,
        dir,
        served,
    }
}

fn installer() -> Vec<u8> {
    let mut file = b"MZ".to_vec();
    file.extend((0..300_000u32).map(|i| (i % 251) as u8));
    file
}

fn sha(file: &[u8]) -> Option<String> {
    Some(
        Sha256::digest(file)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
    )
}

fn run(case: &Case, sha256: Option<String>) -> Result<PathBuf, String> {
    let info = UpdateInfo {
        version: "9.0.0".into(),
        url: case.url.clone(),
        sha256,
        size: None,
    };
    let limits = Limits {
        stall: case.stall,
        attempts: 3,
        pause: Duration::ZERO,
    };
    download(&info, &case.dir, &limits, |_, _| {})
}

fn leftovers(case: &Case) -> usize {
    std::fs::read_dir(&case.dir).unwrap().count()
}

#[test]
fn a_broken_download_continues_from_the_missing_byte() {
    let file = installer();
    let answers = vec![
        Answer::Cut(100_000),
        Answer::Hang(50_000),
        Answer::Serve { ranges: true },
    ];
    let case = server(file.clone(), answers);
    let path = run(&case, sha(&file)).unwrap();
    assert_eq!(path.extension().unwrap(), "exe");
    assert_eq!(std::fs::read(path).unwrap(), file);
    assert_eq!(leftovers(&case), 1);
    assert_eq!(case.served.join().unwrap().0, [0, 100_000, 150_000]);
}

#[test]
fn a_server_without_ranges_sends_the_file_again() {
    let file = installer();
    let answers = vec![Answer::Cut(100_000), Answer::Serve { ranges: false }];
    let case = server(file.clone(), answers);
    assert_eq!(
        std::fs::read(run(&case, sha(&file)).unwrap()).unwrap(),
        file
    );
}

#[test]
fn a_file_with_another_checksum_is_not_kept() {
    let case = server(installer(), vec![Answer::Serve { ranges: true }]);
    let error = run(&case, sha(b"another file")).unwrap_err();
    assert!(error.contains("checksum"), "{error}");
    assert_eq!(leftovers(&case), 0);
}

#[test]
fn a_page_is_not_an_installer() {
    let case = server(
        b"<html>login</html>".to_vec(),
        vec![Answer::Serve { ranges: true }],
    );
    assert!(run(&case, None).unwrap_err().contains("installer"));
    assert_eq!(leftovers(&case), 0);
}

#[test]
fn a_dead_server_ends_the_download() {
    let silent = || Answer::Hang(0);
    let case = server(installer(), vec![silent(), silent(), silent()]);
    assert!(run(&case, None).unwrap_err().contains("no data"));
    let case = server(installer(), vec![Answer::Status("404 Not Found")]);
    assert_eq!(run(&case, None).unwrap_err(), "HTTP 404");
}

#[test]
fn a_failed_download_keeps_foreign_files() {
    let case = server(installer(), vec![Answer::Status("404 Not Found")]);
    for name in ["KaminIDE_9.exe", "KaminIDE_9.exe.part"] {
        std::fs::write(case.dir.join(name), b"mine").unwrap();
    }
    assert!(run(&case, None).is_err());
    for name in ["KaminIDE_9.exe", "KaminIDE_9.exe.part"] {
        assert_eq!(std::fs::read(case.dir.join(name)).unwrap(), b"mine");
    }
}
