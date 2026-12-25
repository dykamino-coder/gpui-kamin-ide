//! `#[test_pub]`: a declaration of a lower engine crate keeps its own
//! visibility in the ordinary build and becomes `pub` only with the `enabled`
//! feature, which the lower crate's `engine-test-support` selects for the
//! facade tests that name it. Without the feature the attribute changes
//! nothing, so the facade's plain build checks that product code does not
//! name the declaration.
//!
//! An attribute macro cannot stand on a field, so the fields are named on
//! their struct: `#[test_pub(fields(a, b))]` opens those named fields and keeps
//! the struct's own visibility, `#[test_pub(item, fields(a, b))]` opens both.
//! A listed field that the struct does not have is a compile error.

use proc_macro::{Delimiter, Group, Ident, Punct, Spacing, Span, TokenStream, TokenTree};

const OPEN: bool = cfg!(feature = "enabled");
const USAGE: &str =
    "expected `#[test_pub]`, `#[test_pub(fields(a, b))]` or `#[test_pub(item, fields(a, b))]`";

#[proc_macro_attribute]
pub fn test_pub(args: TokenStream, item: TokenStream) -> TokenStream {
    let Some((open_item, names)) = parse_args(args) else {
        return error(USAGE);
    };
    let tokens: Vec<TokenTree> = item.into_iter().collect();
    if names.is_empty() {
        return open_at(&tokens, OPEN && open_item).into_iter().collect();
    }
    let keyword = after_visibility(&tokens, skip_attributes(&tokens, 0));
    let body = tokens.iter().rposition(
        |tree| matches!(tree, TokenTree::Group(group) if group.delimiter() == Delimiter::Brace),
    );
    let named = matches!(
        tokens.get(keyword),
        Some(TokenTree::Ident(word)) if matches!(word.to_string().as_str(), "struct" | "union")
    );
    let (true, Some(body)) = (named, body) else {
        return error("`fields(..)` stands on a struct or a union with named fields");
    };
    let TokenTree::Group(group) = &tokens[body] else {
        unreachable!("the position of a brace group")
    };
    let fields = match open_fields(group, &names) {
        Ok(fields) => fields,
        Err(message) => return error(&message),
    };
    let mut out = open_at(&tokens, OPEN && open_item);
    let at = out.len() - (tokens.len() - body);
    out[at] = TokenTree::Group(fields);
    out.into_iter().collect()
}

/// `(item, field names)` of the attribute arguments, or `None` when malformed.
fn parse_args(args: TokenStream) -> Option<(bool, Vec<String>)> {
    let args: Vec<TokenTree> = args.into_iter().collect();
    let (mut item, mut names, mut at) = (args.is_empty(), Vec::new(), 0);
    while at < args.len() {
        match (&args[at], args.get(at + 1)) {
            (TokenTree::Ident(word), _) if word.to_string() == "item" => {
                item = true;
                at += 1;
            }
            (TokenTree::Ident(word), Some(TokenTree::Group(list)))
                if word.to_string() == "fields" && list.delimiter() == Delimiter::Parenthesis =>
            {
                for tree in list.stream() {
                    match tree {
                        TokenTree::Ident(name) => names.push(name.to_string()),
                        TokenTree::Punct(comma) if comma.as_char() == ',' => {}
                        _ => return None,
                    }
                }
                at += 2;
            }
            _ => return None,
        }
        match args.get(at) {
            Some(TokenTree::Punct(comma)) if comma.as_char() == ',' => at += 1,
            None => {}
            _ => return None,
        }
    }
    (item || !names.is_empty()).then_some((item, names))
}

/// The named fields of `group` with the visibility of each of `names` opened
/// when the feature is on; every name must be a field of the group.
fn open_fields(group: &Group, names: &[String]) -> Result<Group, String> {
    let tokens: Vec<TokenTree> = group.stream().into_iter().collect();
    let mut found = vec![false; names.len()];
    let mut out = Vec::with_capacity(tokens.len());
    let mut start = 0;
    for (at, tree) in tokens.iter().enumerate() {
        let TokenTree::Ident(word) = tree else {
            continue;
        };
        let colon = matches!(
            tokens.get(at + 1),
            Some(TokenTree::Punct(p)) if p.as_char() == ':' && p.spacing() == Spacing::Alone
        );
        let Some(index) = names.iter().position(|name| *name == word.to_string()) else {
            continue;
        };
        // A field name starts its field: after the attributes and visibility
        // that follow the previous comma (or the group's start).
        let field = tokens[..at]
            .iter()
            .rposition(|t| matches!(t, TokenTree::Punct(p) if p.as_char() == ','))
            .map_or(0, |comma| comma + 1);
        let attrs = skip_attributes(&tokens, field);
        if !colon || after_visibility(&tokens, attrs) != at {
            continue;
        }
        found[index] = true;
        out.extend_from_slice(&tokens[start..attrs]);
        if OPEN {
            out.push(TokenTree::Ident(Ident::new("pub", word.span())));
        } else {
            out.extend_from_slice(&tokens[attrs..at]);
        }
        start = at;
    }
    if let Some(missing) = found.iter().position(|seen| !seen) {
        return Err(format!("`#[test_pub]`: no field `{}`", names[missing]));
    }
    out.extend_from_slice(&tokens[start..]);
    let mut opened = Group::new(group.delimiter(), out.into_iter().collect());
    opened.set_span(group.span());
    Ok(opened)
}

/// `tokens` with the visibility after the outer attributes replaced by `pub`
/// when `open`.
fn open_at(tokens: &[TokenTree], open: bool) -> Vec<TokenTree> {
    if !open {
        return tokens.to_vec();
    }
    let attrs = skip_attributes(tokens, 0);
    let span = tokens
        .get(attrs)
        .map_or_else(Span::call_site, TokenTree::span);
    let mut out = tokens[..attrs].to_vec();
    out.push(TokenTree::Ident(Ident::new("pub", span)));
    out.extend_from_slice(&tokens[after_visibility(tokens, attrs)..]);
    out
}

/// The index after the outer attributes (`#[...]`, doc comments) at `at`.
fn skip_attributes(tokens: &[TokenTree], mut at: usize) -> usize {
    while let (Some(TokenTree::Punct(hash)), Some(TokenTree::Group(body))) =
        (tokens.get(at), tokens.get(at + 1))
    {
        if hash.as_char() != '#' || body.delimiter() != Delimiter::Bracket {
            break;
        }
        at += 2;
    }
    at
}

/// The index after a visibility (`pub`, `pub(...)`) at `at`, or `at`.
fn after_visibility(tokens: &[TokenTree], at: usize) -> usize {
    match (tokens.get(at), tokens.get(at + 1)) {
        (Some(TokenTree::Ident(word)), Some(TokenTree::Group(scope)))
            if word.to_string() == "pub" && scope.delimiter() == Delimiter::Parenthesis =>
        {
            at + 2
        }
        (Some(TokenTree::Ident(word)), _) if word.to_string() == "pub" => at + 1,
        _ => at,
    }
}

fn error(message: &str) -> TokenStream {
    let span = Span::call_site();
    let mut bang = Punct::new('!', Spacing::Alone);
    bang.set_span(span);
    let text = TokenTree::Literal(proc_macro::Literal::string(message));
    [
        TokenTree::Ident(Ident::new("compile_error", span)),
        TokenTree::Punct(bang),
        TokenTree::Group(Group::new(Delimiter::Parenthesis, text.into())),
        TokenTree::Punct(Punct::new(';', Spacing::Alone)),
    ]
    .into_iter()
    .collect()
}
