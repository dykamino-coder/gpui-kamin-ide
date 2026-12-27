//! A move belongs to one successful clipboard write, never just to a path.
pub(crate) fn consume_cut(
    pending: &mut Option<(u32, Vec<String>)>,
    sequence: u32,
    files: &[String],
) -> bool {
    let Some((written, paths)) = pending.take() else {
        return false;
    };
    sequence != 0
        && sequence == written
        && !files.is_empty()
        && paths
            .iter()
            .map(|s| s.replace('/', "\\"))
            .eq(files.iter().map(String::as_str))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_unavailable_and_new_copies_invalidate_cut() {
        let fresh = || Some((17, vec!["C:/one".to_owned()]));
        let files = [r"C:\one".to_owned()];
        assert!(!consume_cut(&mut fresh(), 18, &files));
        assert!(!consume_cut(&mut fresh(), 17, &["other".into()]));
        assert!(!consume_cut(&mut Some((0, files.to_vec())), 0, &files));
        for generation in [0, 17, 18] {
            let mut cut = fresh();
            assert!(!consume_cut(&mut cut, generation, &[]));
            assert!(!consume_cut(&mut cut, 17, &files));
        }
        let mut cut = fresh();
        assert!(consume_cut(&mut cut, 17, &files));
        assert!(!consume_cut(&mut cut, 17, &files));
    }
}
