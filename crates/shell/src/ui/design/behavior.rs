//! What moves independently, what follows another control, and what has no clock.
#[derive(Clone, Copy)]
pub(super) struct Behavior {
    pub key: &'static str,
    mode: &'static str,
    pub caption: &'static str,
    pub policy: &'static str,
}

impl Behavior {
    /// A shared score describes one action, sometimes on a different screen.
    pub(super) fn scope(self, sample: &str) -> Option<&'static str> {
        let action = sample.split(';').next()?;
        Some(match action {
            "Glide with row actions · GPU" if matches!(self.key, "tools" | "palette") => {
                "Speed measures moving between rows. Load measures opening the whole window."
            }
            "Glide with row actions · GPU" => {
                "The reference is a chat row with its action buttons."
            }
            "Header · Refresh" => "Speed measures the Refresh button. Load includes its hint.",
            "Hint · Refresh" => "Speed starts after the reading delay. Load includes the button.",
            "Tab to overflow · GPU" => {
                "The test moved between the last chat tab and the overflow button."
            }
            "Quiet hover · GPU" => "The score uses the slowest verified button hover.",
            "Toggle switch" => "The switch was tested in Design after the pointer stopped moving.",
            "Join panels" => "The test changed the layout of the whole window.",
            "Bridge button colour · Design" => {
                "Speed refers to a colour change on an earlier button in Design."
            }
            "Bridge tab selection · Design" | "Bridge switch · Design" => {
                "Speed comes from an earlier test in Design, including a delay before the click."
            }
            _ => return None,
        })
    }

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
