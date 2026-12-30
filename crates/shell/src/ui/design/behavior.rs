//! What moves independently, what follows another control, and what has no clock.
#[derive(Clone, Copy)]
pub(super) struct Behavior {
    pub key: &'static str,
    mode: &'static str,
    pub caption: &'static str,
    pub policy: &'static str,
}

impl Behavior {
    pub(super) fn lookup(key: &str) -> Option<Self> {
        include_str!("behavior.txt").lines().find_map(|line| {
            let mut fields = line.split('|');
            let name = fields.next()?;
            (name == key).then_some(Self {
                key: name,
                mode: fields.next()?,
                caption: fields.next()?,
                policy: fields.next()?,
            })
        })
    }

    /// A missing measurement must never turn into a pass or a zero cost.
    pub(super) fn missing(self, check: usize) -> &'static str {
        match (check, self.mode) {
            (0, _) => "Source review pending",
            (1, _) => "No local color sample",
            (2, "static") => "Static by design",
            (2, "direct") => "Follows input or data",
            (2, "shared") => "Child control only",
            (2, _) => "Frame review pending",
            (3, "static" | "direct") => "No timed transition",
            (3, "shared") => "No separate duration",
            (3, "cycle") => "Depends on the task",
            (3, _) => "Not measured yet",
            (_, "static") => "No animation work",
            (_, "shared") => "Included in the parent",
            _ => "Not compared with an older version",
        }
    }

    #[cfg(test)]
    pub(super) fn valid(self) -> bool {
        matches!(
            self.mode,
            "static" | "direct" | "motion" | "shared" | "cycle"
        ) && !self.caption.is_empty()
            && self.policy.ends_with('.')
    }
}
