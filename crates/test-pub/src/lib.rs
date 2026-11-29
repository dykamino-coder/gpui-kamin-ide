//! `#[test_pub]`: a declaration of a lower engine crate keeps its own
//! visibility in the ordinary build and becomes `pub` only with the `enabled`
//! feature, which the lower crate's `engine-test-support` selects for the
//! facade tests that name it. Without the feature the attribute changes
//! nothing, so the facade's plain build checks that product code does not
//! name the declaration.
//!
//! On a `struct`/`union` the attribute also opens the fields marked by an
//! inner `#[test_pub]` (an attribute macro cannot stand on a field); the outer
//! attribute removes those marks in both builds. `#[test_pub(fields)]` opens
//! only the marked fields and keeps the struct's own visibility.

use proc_macro::{Delimiter, Group, Ident, Punct, Spacing, Span, TokenStream, TokenTree};

const MARK: &str = "test_pub";
const OPEN: bool = cfg!(feature = "enabled");

#[proc_macro_attribute]
pub fn test_pub(args: TokenStream, item: TokenStream) -> TokenStream {
    let fields_only = match args.into_iter().collect::<Vec<_>>().as_slice() {
        [] => false,
        [TokenTree::Ident(word)] if word.to_string() == "fields" => true,
        _ => return error("expected `#[test_pub]` or `#[test_pub(fields)]`"),
    };
    let tokens: Vec<TokenTree> = item.into_iter().collect();
    let keyword = after_visibility(&tokens, skip_attributes(&tokens, 0));
    let has_fields = matches!(
        tokens.get(keyword),
        Some(TokenTree::Ident(word)) if matches!(word.to_string().as_str(), "struct" | "union")
    );
    if fields_only && !has_fields {
        return error("`#[test_pub(fields)]` stands on a struct or a union");
    }
    let mut out = open_at(&tokens, 0, OPEN && !fields_only);
    if has_fields {
        out = out
            .into_iter()
            .map(|tree| match tree {
                TokenTree::Group(group)
                    if matches!(group.delimiter(), Delimiter::Brace | Delimiter::Parenthesis) =>
                {
                    TokenTree::Group(fields(&group))
                }
                other => other,
            })
            .collect();
    }
    out.into_iter().collect()
}

/// The fields of `group` with every inner mark removed and the visibility of
/// each marked field opened when the feature is on.
fn fields(group: &Group) -> Group {
    let tokens: Vec<TokenTree> = group.stream().into_iter().collect();
    let mut out = Vec::with_capacity(tokens.len());
    let mut at = 0;
    while at < tokens.len() {
        if is_mark(&tokens, at) {
            // The mark, then the field's other attributes and its visibility.
            let start = at + 2;
            let attrs = skip_attributes(&tokens, start);
            let field = open_at(&tokens[..after_visibility(&tokens, attrs)], start, OPEN);
            at = after_visibility(&tokens, attrs);
            out.extend(field);
        } else {
            out.push(tokens[at].clone());
            at += 1;
        }
    }
    let mut opened = Group::new(group.delimiter(), out.into_iter().collect());
    opened.set_span(group.span());
    opened
}

/// `tokens[start..]` with the visibility after its attributes replaced by
/// `pub` when `open`.
fn open_at(tokens: &[TokenTree], start: usize, open: bool) -> Vec<TokenTree> {
    let attrs = skip_attributes(tokens, start);
    if !open {
        return tokens[start..].to_vec();
    }
    let span = tokens
        .get(attrs)
        .map_or_else(Span::call_site, TokenTree::span);
    let mut out = tokens[start..attrs].to_vec();
    out.push(TokenTree::Ident(Ident::new("pub", span)));
    out.extend_from_slice(&tokens[after_visibility(tokens, attrs)..]);
    out
}

/// Whether `tokens[at..]` starts with the inner mark `#[test_pub]`.
fn is_mark(tokens: &[TokenTree], at: usize) -> bool {
    matches!(
        (tokens.get(at), tokens.get(at + 1)),
        (Some(TokenTree::Punct(hash)), Some(TokenTree::Group(body)))
            if hash.as_char() == '#'
                && body.delimiter() == Delimiter::Bracket
                && body.stream().to_string() == MARK
    )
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
