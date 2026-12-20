//! Вычисленный стиль: сокращение `animation` и его longhand (`-name`,
//! `-duration`, `-delay`, `-timing-function`, `-fill-mode`, …) одним разбором
//! в `AnimSpec`. Токены режутся вне скобок, чтобы аргументы функций
//! (`steps()`, `cubic-bezier()`) не распадались и не принимались за имена.

mod grammar;
use crate::style::animation::easing::Easing;
use crate::style::computed::split_outside_parens;
use crate::style::computed::{AnimSpec, Computed};

fn initial() -> AnimSpec {
    AnimSpec {
        name: String::new(),
        seconds: 0.0,
        infinite: false,
        alternate: false,
        delay: 0.0,
        paused: false,
        names: Vec::new(),
        fill: 0,
        iterations: 1.0,
        reverse: false,
        timeline: false,
    }
}

fn fill(value: &str) -> Option<u8> {
    match value {
        "none" => Some(0),
        "backwards" => Some(1),
        "forwards" => Some(2),
        "both" => Some(3),
        _ => None,
    }
}

impl Computed {
    pub(super) fn apply_animation(&mut self, key: &str, value: &str) {
        if key == "animation" {
            css_wide_reset!(
                self,
                reset_context.animation,
                reset_context.animation_easing
            );
        }
        if !grammar::valid(key, value) {
            return;
        }
        let tokens = split_outside_parens(value);
        if tokens.is_empty()
            || tokens
                .iter()
                .any(|t| t.contains('(') && Easing::parse(t).is_none())
        {
            return;
        }
        let mut easing = self.reset_context.animation_easing;
        let mut spec = self.reset_context.animation.clone().unwrap_or_else(initial);
        if key == "animation-fill-mode" {
            if let Some(mode) = fill(value) {
                spec.fill = mode;
            } else {
                return;
            }
        } else {
            if key == "animation" {
                spec = initial();
                easing = Some(Easing::default());
            }
            let mut times = 0;
            for token in split_outside_parens(value) {
                let token = token.as_str();
                let time = token
                    .strip_suffix("ms")
                    .and_then(|v| v.parse::<f32>().ok())
                    .map(|v| v / 1000.0)
                    .or_else(|| token.strip_suffix('s').and_then(|v| v.parse::<f32>().ok()));
                if let Some(time) = time {
                    match key {
                        "animation-delay" => spec.delay = time,
                        "animation-duration" => spec.seconds = time,
                        _ if times == 0 => spec.seconds = time,
                        _ => spec.delay = time,
                    }
                    times += 1;
                } else if key == "animation-name" {
                    spec.name = token.into();
                } else if let Some(parsed_easing) = Easing::parse(token) {
                    easing = Some(parsed_easing);
                } else if let Some(mode) = fill(token) {
                    spec.fill = mode;
                } else {
                    match token {
                        "paused" => spec.paused = true,
                        "running" => spec.paused = false,
                        "infinite" => spec.infinite = true,
                        "alternate" => spec.alternate = true,
                        "normal" => {
                            spec.alternate = false;
                            spec.reverse = false;
                        }
                        "reverse" => spec.reverse = true,
                        "alternate-reverse" => {
                            spec.reverse = true;
                            spec.alternate = true;
                        }
                        _ => {
                            if let Ok(iterations) = token.parse::<f64>() {
                                spec.iterations = iterations.max(0.0);
                                spec.infinite = false;
                            } else {
                                spec.name = token.into();
                            }
                        }
                    }
                }
            }
            if key == "animation-name" {
                let names: Vec<String> = value
                    .split(',')
                    .map(str::trim)
                    .filter(|n| !n.is_empty() && *n != "none")
                    .map(String::from)
                    .collect();
                spec.names = if names.len() > 1 { names } else { vec![] };
            }
        }
        self.reset_context.animation = accept_parsed!(self, Some(spec));
        self.reset_context.animation_easing = easing;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn functions_and_fill_are_not_animation_names() {
        let doc = crate::values::DocumentValues::detached(crate::style::css::Media::default());
        let vcx = doc.values();
        let mut style = Computed::default();
        style.apply_one(
            "animation",
            "slide 100s -50s steps(4, jump-end) both paused",
            vcx,
        );
        let spec = style.reset_context.animation.as_ref().unwrap();
        assert_eq!(spec.name, "slide");
        assert_eq!(spec.fill, 3);
        assert_eq!(spec.delay, -50.0);
        assert_eq!(
            style
                .reset_context
                .animation_easing
                .unwrap()
                .sample(0.6, false),
            0.5
        );
        style.apply_one("animation-timing-function", "cubic-bezier(0, 0, 1, 1)", vcx);
        assert_eq!(
            style
                .reset_context
                .animation_easing
                .unwrap()
                .sample(0.5, false),
            0.5
        );
        style.apply_one("animation-fill-mode", "backwards", vcx);
        assert_eq!(style.reset_context.animation.as_ref().unwrap().fill, 1);
        style.apply_one("animation-fill-mode", "invalid", vcx);
        assert_eq!(style.reset_context.animation.as_ref().unwrap().fill, 1);
    }
}
