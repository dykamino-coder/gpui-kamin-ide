//! Reduction of a failing page to what the failure needs.

use super::{Change, one};

/// Pieces of a page that can be dropped one by one.
fn pieces(text: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    for c in text.chars() {
        if matches!(c, '<' | '{' | ' ') {
            out.push(String::new());
        }
        out.last_mut().unwrap().push(c);
        if matches!(c, '>' | '}' | ';' | '{') {
            out.push(String::new());
        }
    }
    out.retain(|piece| !piece.is_empty());
    out
}

/// Drop from both pages what the failure does not need.
pub(super) fn shrink(mut change: Change, kind: &str) -> Change {
    let fails = |change: &Change| one(change).is_some_and(|(k, _)| k == kind);
    let (a, b) = (&change.before.0, &change.after.0);
    let head = a.bytes().zip(b.bytes()).take_while(|(a, b)| a == b).count();
    let head = (0..=head)
        .rev()
        .find(|at| a.is_char_boundary(*at) && b.is_char_boundary(*at));
    let head = head.unwrap();
    let rest = a[head..].bytes().rev().zip(b[head..].bytes().rev());
    let tail = rest.take_while(|(a, b)| a == b).count();
    let cut = |text: &str| {
        (0..=tail)
            .rev()
            .find(|t| text.is_char_boundary(text.len() - t))
    };
    let tail = cut(a).unwrap().min(cut(b).unwrap());
    let mut parts = [
        pieces(&a[..head]),
        pieces(&a[head..a.len() - tail]),
        pieces(&b[head..b.len() - tail]),
        pieces(&a[a.len() - tail..]),
    ];
    let join = |parts: &[Vec<String>; 4], widths: (f32, f32)| {
        let [head, old, new, tail] = parts.each_ref().map(|part| part.concat());
        Change {
            before: (format!("{head}{old}{tail}"), widths.0),
            after: (format!("{head}{new}{tail}"), widths.1),
        }
    };
    let widths = (change.before.1, change.after.1);
    let mut progress = true;
    while progress {
        progress = false;
        for part in 0..4 {
            let mut size = parts[part].len().max(1);
            while size > 0 {
                let mut at = 0;
                while at < parts[part].len() {
                    let mut fewer = parts.clone();
                    let end = (at + size).min(fewer[part].len());
                    fewer[part].drain(at..end);
                    let next = join(&fewer, widths);
                    if fails(&next) {
                        (parts, change, progress) = (fewer, next, true);
                    } else {
                        at += size;
                    }
                }
                size /= 2;
            }
        }
    }
    change
}
