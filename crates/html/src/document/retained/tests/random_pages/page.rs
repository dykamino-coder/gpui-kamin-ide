//! A random page and a random edit of it.

use super::data::{COLORS, LENGTHS, NUMBERS, PROPS, RULES, TAGS, WORDS};
use std::fmt::Write as _;

pub(super) struct Rng(pub(super) u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    pub(super) fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
        from[self.below(from.len())]
    }
    /// One of the parts of `text` between `|` or line ends.
    fn part<'a>(&mut self, text: &'a str) -> &'a str {
        let parts: Vec<&str> = text.split(['|', '\n']).map(str::trim).collect();
        self.pick(&parts)
    }
    fn line<'a>(&mut self, text: &'a str) -> &'a str {
        let lines: Vec<&str> = text.lines().collect();
        self.pick(&lines)
    }
}

fn style(rng: &mut Rng) -> String {
    let mut out = String::new();
    for _ in 0..1 + rng.below(5) {
        let (name, values) = rng.line(PROPS).split_once(": ").unwrap();
        let value = match rng.part(values) {
            "L" => rng.part(LENGTHS),
            "N" => rng.part(NUMBERS),
            "C" => rng.part(COLORS),
            own => own,
        };
        let important = if rng.below(20) == 0 { "!important" } else { "" };
        write!(out, "{name}:{value}{important};").unwrap();
    }
    out
}

fn nodes(rng: &mut Rng, depth: usize, left: &mut usize, out: &mut String) {
    for _ in 0..1 + rng.below(5) {
        if *left == 0 {
            return;
        }
        *left -= 1;
        if rng.below(3) == 0 {
            for _ in 0..1 + rng.below(9) {
                out.push_str(rng.pick(WORDS));
            }
            continue;
        }
        let tags: Vec<&str> = TAGS.split_whitespace().collect();
        let tag = rng.pick(&tags);
        write!(out, "<{tag}").unwrap();
        if rng.below(3) != 0 {
            write!(out, " class='{}'", rng.pick(&["a", "b", "a b"])).unwrap();
        }
        if rng.below(2) == 0 {
            write!(out, " style=\"{}\"", style(rng)).unwrap();
        }
        match rng.below(14) {
            0 => write!(out, " colspan={}", rng.pick(&["2", "0", "99999", "-1"])).unwrap(),
            1 => write!(out, " rowspan={}", rng.pick(&["2", "0", "70000"])).unwrap(),
            2 => out.push_str(" open"),
            3 => out.push_str(" dir=auto"),
            4 => write!(out, " width={}", rng.pick(&["10", "50%", "x"])).unwrap(),
            _ => {}
        }
        out.push('>');
        if depth > 0 {
            nodes(rng, depth - 1, left, out);
        }
        // An unclosed tag now and then: the parser repairs it.
        if rng.below(12) != 0 {
            write!(out, "</{tag}>").unwrap();
        }
    }
}

pub(super) struct Page {
    css: String,
    body: String,
}

impl Page {
    pub(super) fn new(rng: &mut Rng) -> Self {
        let mut css = String::new();
        for _ in 0..rng.below(6) {
            css.push_str(&rng.line(RULES).replace('%', &style(rng)));
        }
        let mut body = String::new();
        let mut left = 5 + rng.below(60);
        nodes(rng, 7, &mut left, &mut body);
        Self { css, body }
    }
    pub(super) fn html(&self) -> String {
        format!("<style>{}</style><body>{}", self.css, self.body)
    }
    /// The same page with one class, style or text run changed.
    pub(super) fn edit(&mut self, rng: &mut Rng) {
        let (from, to) = match rng.below(4) {
            0 => ("class='a'", "class='b'".to_owned()),
            1 => ("class='b'", "class='a b'".to_owned()),
            2 => ("style=\"", format!("style=\"{}", style(rng))),
            _ => ("word", "word another".to_owned()),
        };
        let places: Vec<usize> = self.body.match_indices(from).map(|(at, _)| at).collect();
        if !places.is_empty() {
            let at = places[rng.below(places.len())];
            self.body.replace_range(at..at + from.len(), &to);
        }
    }
}
