//! Snippet records: positions, bounded text, order and limits.
use super::*;
use std::fs;

fn search(root: &Path, args: &[&str], records: usize) -> (Vec<serde_json::Value>, Outcome) {
    let mut all: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    all.extend(["--".to_owned(), root.display().to_string()]);
    let mut q = crate::args::parse(&all).unwrap();
    q.snippet = Some((40, 80));
    let control = Control {
        progress: None,
        cancelled: &AtomicBool::new(false),
        deadline: None,
        max_bytes: 1 << 20,
        max_records: records,
    };
    let out = run(&q, root, &control).unwrap();
    let rows = String::from_utf8(out.stdout.clone()).unwrap();
    let rows = rows.lines().map(|l| serde_json::from_str(l).unwrap());
    (rows.collect(), out)
}

fn folder(name: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let root = std::env::temp_dir().join(format!("kamin-snippets-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for (file, bytes) in files {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    root
}

const ARGS: &[&str] = &["-n", "-i", "--sort", "path", "-e"];

fn with(pattern: &'static str) -> Vec<&'static str> {
    [ARGS, &[pattern]].concat()
}

#[test]
fn counts_the_place_of_a_match_in_utf16_units() {
    let root = folder("utf16", &[("a.txt", "\r\n🌲Тест тест\r\n".as_bytes())]);
    let (rows, _) = search(&root, &with("тест"), 0);
    assert_eq!(rows.len(), 1, "one record a line");
    assert_eq!(rows[0]["line"], 2);
    assert_eq!(rows[0]["text"], "🌲Тест тест");
    assert_eq!(
        (rows[0]["start"].as_u64(), rows[0]["end"].as_u64()),
        (Some(2), Some(6))
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_line_of_megabytes_gives_only_the_text_around_the_match() {
    let line = format!(
        "{}🌳{}needle{}🌲{}",
        "я".repeat(1 << 20),
        "a".repeat(39),
        "b".repeat(79),
        "c".repeat(1 << 20)
    );
    let root = folder("long", &[("min.js", line.as_bytes())]);
    let (rows, _) = search(&root, &with("needle"), 0);
    let text = format!("🌳{}needle{}🌲", "a".repeat(39), "b".repeat(79));
    assert_eq!(rows[0]["text"], text.as_str());
    assert_eq!(rows[0]["start"], 41);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn broken_utf8_beside_the_match_keeps_its_place() {
    let root = folder("bytes", &[("a.txt", b"\xff\xd1needle\xd1")]);
    let (rows, _) = search(&root, &with("needle"), 0);
    let (start, end) = (rows[0]["start"].as_u64(), rows[0]["end"].as_u64());
    let text: Vec<u16> = rows[0]["text"].as_str().unwrap().encode_utf16().collect();
    let hit =
        &text[usize::try_from(start.unwrap()).unwrap()..usize::try_from(end.unwrap()).unwrap()];
    assert_eq!(String::from_utf16_lossy(hit), "needle");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn the_first_records_in_path_order_are_kept_and_more_is_reported() {
    let names: Vec<String> = (0..60).map(|i| format!("d{:02}/f.txt", i)).collect();
    let files: Vec<(&str, &[u8])> = names
        .iter()
        .map(|n| (n.as_str(), &b"needle\nneedle\n"[..]))
        .collect();
    let root = folder("limit", &files);
    let (rows, out) = search(&root, &with("needle"), 5);
    let paths: Vec<_> = rows
        .iter()
        .map(|r| r["path"].as_str().unwrap().replace('\\', "/"))
        .collect();
    assert_eq!(paths.len(), 5);
    for (path, want) in paths.iter().zip(["d00", "d00", "d01", "d01", "d02"]) {
        assert!(path.ends_with(&format!("{want}/f.txt")), "{path}");
    }
    assert!(out.truncated);
    let (rows, out) = search(&root, &with("needle"), 120);
    assert_eq!((rows.len(), out.truncated), (120, false));
    fs::remove_dir_all(root).unwrap();
}
