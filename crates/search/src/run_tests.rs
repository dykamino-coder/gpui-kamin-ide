use super::*;
use crate::args::parse;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn tree(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("kamin-search-run-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    for i in 0..40 {
        let dir = root.join(format!("d{}", i % 4));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("f{i}.txt")), format!("hit {i}\nmiss\n")).unwrap();
    }
    root
}

fn args(v: &[&str], root: &Path) -> Query {
    let mut a: Vec<String> = v.iter().map(|s| (*s).to_owned()).collect();
    a.push(root.display().to_string());
    parse(&a).unwrap()
}

fn control(cancelled: &AtomicBool) -> Control<'_> {
    Control {
        cancelled,
        progress: None,
        deadline: None,
        max_bytes: usize::MAX,
        max_records: 0,
    }
}

#[cfg(windows)]
#[test]
fn reads_literal_device_names_without_changing_display_paths() {
    let root = tree("device-names");
    let folder = root.canonicalize().unwrap();
    let names = [
        "nul", "NuL.txt", "COM1.log", "aux.dat", "PRN.dat", "con.txt",
    ];
    for name in names {
        std::fs::write(folder.join(name), b"literal-file\n").unwrap();
    }
    let result = run(
        &args(&["-l", "-e", "literal-file", "--"], &root),
        &root,
        &control(&AtomicBool::new(false)),
    )
    .unwrap();
    std::fs::remove_dir_all(folder).unwrap();
    assert_eq!(result.code, 0, "{}", result.stderr);
    let output = String::from_utf8(result.stdout).unwrap();
    assert_eq!(output.lines().count(), names.len());
    for name in names {
        assert!(
            output
                .lines()
                .any(|line| Path::new(line) == root.join(name))
        );
    }
}

#[test]
fn newest_window_keeps_late_matches_even_when_full_listing_exceeds_byte_limit() {
    let root = tree("newest");
    let now = std::time::SystemTime::now();
    let mut expected = Vec::new();
    for i in 0..40 {
        let path = root.join(format!("d{}/f{i}.txt", i % 4));
        let time = now - Duration::from_secs(40 - i);
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(time)
            .unwrap();
        if i >= 37 {
            expected.push(path);
        }
    }
    let mut q = args(&["-l", "-e", "hit", "--"], &root);
    q.newest = Some(3);
    let flag = AtomicBool::new(false);
    let mut limit = control(&flag);
    limit.max_bytes = 3 * (expected[0].to_string_lossy().len() + 1);
    let result = run(&q, &root, &limit).unwrap();
    let _ = std::fs::remove_dir_all(&root);
    assert!(!result.truncated);
    assert_eq!(result.code, 0);
    let paths = String::from_utf8(result.stdout).unwrap();
    let actual: Vec<_> = paths.split_terminator('\0').map(PathBuf::from).collect();
    expected.reverse();
    assert_eq!(actual, expected);
}

#[test]
fn prints_file_blocks_in_path_order_with_rg_exit_codes() {
    let root = tree("order");
    let flag = AtomicBool::new(false);
    let o = run(
        &args(&["-n", "-e", "hit 1", "--"], &root),
        &root,
        &control(&flag),
    )
    .unwrap();
    let text = String::from_utf8(o.stdout).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let mut sorted = lines.clone();
    sorted.sort_unstable();
    assert_eq!(lines.len(), 11, "{text}");
    assert_eq!(lines, sorted);
    assert!(
        lines.iter().any(|l| l.ends_with("f1.txt:1:hit 1")),
        "{text}"
    );
    assert_eq!(o.code, 0);
    let o = run(
        &args(&["-e", "nothing", "--"], &root),
        &root,
        &control(&flag),
    )
    .unwrap();
    assert_eq!((o.code, o.stdout.len()), (1, 0));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn cancellation_and_the_deadline_stop_the_walk() {
    let root = tree("stop");
    let cancelled = AtomicBool::new(true);
    let o = run(
        &args(&["-e", "hit", "--"], &root),
        &root,
        &control(&cancelled),
    )
    .unwrap();
    assert!(o.cancelled && o.stdout.is_empty() && o.code == 1);
    let flag = AtomicBool::new(false);
    let past = Control {
        cancelled: &flag,
        progress: None,
        deadline: Some(Instant::now() - Duration::from_millis(1)),
        max_bytes: usize::MAX,
        max_records: 0,
    };
    let o = run(&args(&["-e", "hit", "--"], &root), &root, &past).unwrap();
    assert!(o.timed_out && o.stdout.is_empty());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn output_limits_truncate_and_stop() {
    let root = tree("limit");
    let flag = AtomicBool::new(false);
    let bytes = Control {
        cancelled: &flag,
        progress: None,
        deadline: None,
        max_bytes: 30,
        max_records: 0,
    };
    let o = run(&args(&["-e", "hit", "--"], &root), &root, &bytes).unwrap();
    assert!(o.truncated && o.stdout.len() == 30);
    let records = Control {
        cancelled: &flag,
        progress: None,
        deadline: None,
        max_bytes: usize::MAX,
        max_records: 3,
    };
    let o = run(&args(&["--files", "--null", "--"], &root), &root, &records).unwrap();
    assert!(o.truncated && o.stdout.iter().filter(|&&b| b == 0).count() == 3);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn limited_content_is_a_prefix_even_when_context_fills_the_budget() {
    let root = tree("content-limit");
    let file = root.join("single.txt");
    std::fs::write(&file, b"before\nhit\nafter\n").unwrap();
    let flag = AtomicBool::new(false);
    let q = args(&["-C", "1", "-e", "hit", "--"], &file);
    let full = run(&q, &root, &control(&flag)).unwrap();
    assert_eq!(full.stdout, b"before\nhit\nafter\n");
    for (bytes, records, expected, clipped) in [
        (0, 0, &b""[..], true),
        (3, 0, &b"bef"[..], true),
        (usize::MAX, 1, &b"before\n"[..], true),
        (usize::MAX, 3, full.stdout.as_slice(), false),
    ] {
        let limit = Control {
            max_bytes: bytes,
            max_records: records,
            ..control(&flag)
        };
        let result = run(&q, &root, &limit).unwrap();
        assert_eq!(result.stdout, expected);
        assert_eq!((result.truncated, result.code), (clipped, 0));
        assert!(result.stderr.is_empty());
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn stopping_within_one_file_does_not_match_an_unfinished_line() {
    use std::cell::Cell;

    let root = tree("mid-file-stop");
    let file = root.join("line.txt");
    std::fs::write(&file, format!("{}b\n", "a".repeat(256 * 1024))).unwrap();
    let q = args(&["-e", "a$", "--"], &file);
    let flag = AtomicBool::new(false);
    let mut printer = Printer::new(&q, false, None, &control(&flag));
    let reads = Cell::new(0);
    let matcher = matcher(&q).unwrap();
    let result = printer
        .search(&matcher, &mut searcher(&q, &matcher), &file, None, || {
            reads.set(reads.get() + 1);
            reads.get() > 1
        })
        .unwrap();
    assert_eq!(reads.get(), 2);
    assert_eq!(result, (false, Vec::new(), false));
    let _ = std::fs::remove_dir_all(&root);
}
#[test]
fn multiline_search_matches_ripgrep_for_consecutive_boms() {
    let root = tree("multiline-bom");
    let file = root.join("encoded.txt");
    let text = "\u{feff}first\r\nsecond\r\n";
    let q = args(&["-U", "-e", r"first\r\nsecond", "--"], &file);
    let flag = AtomicBool::new(false);
    for encoded in [
        [b"\xef\xbb\xbf".as_slice(), text.as_bytes()].concat(),
        [0xfeff]
            .into_iter()
            .chain(text.encode_utf16())
            .flat_map(u16::to_le_bytes)
            .collect(),
        [0xfeff]
            .into_iter()
            .chain(text.encode_utf16())
            .flat_map(u16::to_be_bytes)
            .collect(),
    ] {
        // ripgrep preserves the second UTF-8 BOM; its UTF-16 decoder consumes it.
        let expected = if encoded.starts_with(b"\xef\xbb\xbf") {
            text
        } else {
            &text[3..]
        };
        std::fs::write(&file, encoded).unwrap();
        let result = run(&q, &root, &control(&flag)).unwrap();
        assert_eq!(result.stdout, expected.as_bytes());
        assert!(result.stderr.is_empty());
    }
    let _ = std::fs::remove_dir_all(&root);
}
