use super::*;
use crate::args::parse;

#[test]
fn leading_nul_matches_only_in_an_explicit_file() {
    // CI differential seed 962195201, tree 21.
    let root = std::env::temp_dir().join(format!("kamin-search-binary-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let file = root.join("build");
    std::fs::write(&file, b"\0bin\n").unwrap();
    let cancelled = AtomicBool::new(false);
    let control = Control {
        cancelled: &cancelled,
        progress: None,
        deadline: None,
        max_bytes: usize::MAX,
        max_records: 0,
    };
    let check = |path: &Path| {
        let mut flags = [
            "-C",
            "2",
            "-i",
            "-U",
            "--multiline-dotall",
            "-e",
            "[a-c]+",
            "--",
        ]
        .map(str::to_owned)
        .to_vec();
        flags.push(path.display().to_string());
        run(&parse(&flags).unwrap(), &root, &control).unwrap()
    };
    let direct = check(&file);
    assert_eq!(direct.code, 0);
    assert_eq!(
        direct.stdout,
        b"binary file matches (found \"\\0\" byte around offset 0)\n"
    );
    let walked = check(&root);
    assert_eq!(walked.code, 1);
    assert!(walked.stdout.is_empty());
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir(root).unwrap();
}
