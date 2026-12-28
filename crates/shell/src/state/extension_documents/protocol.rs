//! Validate extension edits and map byte offsets from the original text.
use serde::Deserialize;
use serde_json::Value;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    pub uri: String,
    pub owner: String,
    pub version: u64,
    pub complete: bool,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Edit {
    range: Range,
    text: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Range {
    start_line: usize,
    start_char: usize,
    end_line: usize,
    end_char: usize,
}

#[derive(Clone)]
pub(crate) enum Action {
    Save(Target),
    SaveAll,
    Apply(Target, Vec<Edit>),
    View(super::view::View),
}
impl Action {
    pub(crate) fn parse(method: &str, params: &[Value]) -> Option<Self> {
        let [arg] = params else { return None };
        if method == "kamin:editor:view" {
            return serde_json::from_value(arg.clone()).ok().map(Self::View);
        }
        let mut obj = arg.as_object()?.clone();
        if method == "kamin:editor:saveAll" {
            // Every shell tab is file-backed.
            return (obj.len() == 1 && obj.get("includeUntitled")?.is_boolean())
                .then_some(Self::SaveAll);
        }
        let batch = method == "kamin:editor:applyVersionedEdits";
        let edits = if batch {
            Some(serde_json::from_value(obj.remove("edits")?).ok()?)
        } else {
            None
        };
        let target: Target = serde_json::from_value(Value::Object(obj)).ok()?;
        if !target.complete || target.owner.is_empty() || target.version > 9_007_199_254_740_991 {
            return None;
        }
        match edits {
            Some(edits) => Some(Self::Apply(target, edits)),
            None if method == "kamin:editor:save" => Some(Self::Save(target)),
            _ => None,
        }
    }
}

pub(super) struct Replacement {
    pub text: String,
    // Original byte range and its new end offset after preceding edits.
    shifts: Vec<(usize, usize, usize)>,
}
impl Replacement {
    pub fn remap(&self, selection: std::ops::Range<usize>) -> std::ops::Range<usize> {
        let mut remapped = selection.clone();
        for &(from, to, new_end) in &self.shifts {
            let map = |pos: usize, prior: usize, end: bool| {
                if pos < from || (pos == from && (from != to || end)) {
                    prior
                } else {
                    new_end + pos.saturating_sub(to)
                }
            };
            remapped.start = map(selection.start, remapped.start, false);
            remapped.end = map(selection.end, remapped.end, !selection.is_empty());
        }
        remapped
    }
}

// Translate all offsets against the original buffer. A CR in CRLF is not
// addressable and the middle of a surrogate pair is never a valid boundary.
pub(super) fn prepare(text: &str, edits: Vec<Edit>) -> Option<Replacement> {
    let mut lines = vec![0];
    lines.extend(text.match_indices('\n').map(|(i, _)| i + 1));
    let offset = |line: usize, column: usize| {
        let start = *lines.get(line)?;
        let end = lines.get(line + 1).map_or(text.len(), |n| n - 1);
        let row = &text[start..end];
        let row = row.strip_suffix('\r').unwrap_or(row);
        let mut remaining = column;
        for (i, ch) in row.char_indices() {
            if remaining == 0 {
                return Some(start + i);
            }
            remaining = remaining.checked_sub(ch.len_utf16())?;
        }
        (remaining == 0).then_some(start + row.len())
    };
    let mut parts = Vec::new();
    for Edit {
        range: r,
        text: replacement,
    } in edits
    {
        let from = offset(r.start_line, r.start_char)?;
        let to = offset(r.end_line, r.end_char)?;
        if to < from {
            return None;
        }
        parts.push((from, to, replacement));
    }
    parts.sort_by_key(|(from, to, _)| (*from, *to));
    let mut result = String::new();
    let mut shifts = Vec::with_capacity(parts.len());
    let mut last = 0;
    for (from, to, replacement) in parts {
        result.push_str(text.get(last..from)?);
        result.push_str(&replacement);
        shifts.push((from, to, result.len()));
        last = to;
    }
    result.push_str(&text[last..]);
    Some(Replacement {
        text: result,
        shifts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn extension_documents_offsets_and_invalid_batches() {
        let apply = |text: &str, edits| prepare(text, edits).map(|r| r.text);
        let edit = |a, b| {
            serde_json::from_value(
                json!({"range":{"startLine":0,"startChar":a,"endLine":0,"endChar":b},"text":"!"}),
            )
            .unwrap()
        };
        let text = "a\u{1F603}x\r\ny";
        assert_eq!(
            apply(text, vec![edit(3, 4), edit(0, 1)]).unwrap(),
            "!\u{1F603}!\r\ny"
        );
        assert_eq!(prepare(text, vec![edit(1, 3)]).unwrap().remap(8..9), 5..6);
        for bad in [edit(2, 3), edit(0, 3), edit(3, 5), edit(4, 1)] {
            assert!(apply(text, vec![edit(0, 1), bad]).is_none());
        }
    }

    #[test]
    fn extension_documents_reject_missing_and_mixed_authority() {
        let target = json!({"uri":"/doc","owner":"tab","version":4,"complete":true,"edits":[]});
        for (key, value) in [
            ("owner", json!("")),
            ("complete", json!(false)),
            ("version", json!(-1)),
            ("files", json!([])),
        ] {
            let mut arg = target.clone();
            arg[key] = value;
            assert!(Action::parse("kamin:editor:applyVersionedEdits", &[arg]).is_none());
        }
    }
}
