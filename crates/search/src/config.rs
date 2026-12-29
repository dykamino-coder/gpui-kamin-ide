//! Configures the walker, matcher and searcher from the ripgrep flags.
use crate::args::{Mode, Query};
use grep_matcher::LineTerminator;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{MmapChoice, Searcher, SearcherBuilder};
use ignore::{WalkBuilder, overrides::OverrideBuilder, types::TypesBuilder};
use std::path::Path;

/// ripgrep's choice: one thread for a single file, else min(cores, 12).
pub(crate) fn threads(q: &Query) -> usize {
    if let Some(n) = q.threads {
        return n;
    }
    if q.paths.len() == 1 && !q.paths[0].is_dir() {
        return 1;
    }
    std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(12)
}

pub(crate) fn walk_builder(q: &Query, cwd: &Path) -> Result<WalkBuilder, String> {
    let mut types = TypesBuilder::new();
    types.add_defaults();
    for t in &q.types {
        types.select(t);
    }
    let types = types.build().map_err(|e| e.to_string())?;
    let overrides = if q.globs.is_empty() && q.iglobs.is_empty() {
        ignore::overrides::Override::empty()
    } else {
        let mut b = OverrideBuilder::new(cwd);
        for g in &q.globs {
            b.add(g).map_err(|e| e.to_string())?;
        }
        // As in ripgrep, whatever their order on the command line.
        b.case_insensitive(true).map_err(|e| e.to_string())?;
        for g in &q.iglobs {
            b.add(g).map_err(|e| e.to_string())?;
        }
        b.build().map_err(|e| e.to_string())?
    };
    let mut builder = WalkBuilder::new(&q.paths[0]);
    for p in q.paths.iter().skip(1) {
        builder.add(p);
    }
    let no_ignore = q.no_ignore;
    builder
        .follow_links(q.follow)
        .threads(threads(q))
        .max_depth(q.max_depth)
        // Bridge receives a framed response over a pipe. On Windows the
        // identity check reopens every entry and fails on literal NUL files
        // before the reader can open them using their verbatim paths.
        .skip_stdout(cfg!(not(windows)) && q.mode != Mode::Files)
        .overrides(overrides)
        .types(types)
        .hidden(!q.hidden)
        .parents(!no_ignore)
        .ignore(!no_ignore)
        .git_global(!no_ignore)
        .git_ignore(!no_ignore)
        .git_exclude(!no_ignore)
        .require_git(true)
        .current_dir(cwd);
    if !no_ignore {
        builder.add_custom_ignore_filename(".rgignore");
    }
    Ok(builder)
}

pub(crate) fn matcher(q: &Query) -> Result<RegexMatcher, String> {
    let mut b = RegexMatcherBuilder::new();
    b.multi_line(true)
        .unicode(true)
        .octal(false)
        .fixed_strings(false)
        .case_insensitive(q.case_insensitive);
    if q.multiline {
        b.dot_matches_new_line(q.multiline_dotall);
    } else {
        b.line_terminator(Some(b'\n')).dot_matches_new_line(false);
    }
    b.ban_byte(Some(b'\x00'));
    b.build_many(&q.patterns).map_err(|e| e.to_string())
}

pub(crate) fn searcher(q: &Query, matcher: &RegexMatcher) -> Searcher {
    let line_number = q.line_number.unwrap_or(false) && q.mode == Mode::Standard;
    let mut b = SearcherBuilder::new();
    b.line_terminator(LineTerminator::byte(b'\n'))
        .line_number(line_number)
        .multi_line(q.multiline)
        .memory_map(MmapChoice::never());
    if q.mode == Mode::Standard {
        b.before_context(q.before_context)
            .after_context(q.after_context);
    }
    let searcher = b.build();
    if searcher.multi_line_with_matcher(matcher) {
        // SearchReader decodes the entire file once before searching the slice.
        return b.bom_sniffing(false).build();
    }
    searcher
}
