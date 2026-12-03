//! Complete publication coverage, independent of the bounded cause examples.

/// Missing physical outputs grouped by input box class and producer route.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MissingLayoutGroup {
    pub kind: String,
    pub route: String,
    pub count: usize,
    pub example: String,
}

/// One final candidate's completeness, including successful empty reports.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LayoutCoverage {
    pub required: usize,
    pub missing: usize,
    pub groups: Vec<MissingLayoutGroup>,
}

/// Preserve every group even when unrelated causes have filled their budget.
pub fn layout_coverage(report: LayoutCoverage) {
    if super::enabled() && super::kept_here() {
        super::with(|journal| journal.layout_coverage.push(report));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coverage_survives_a_full_cause_budget() {
        let (_guard, _reader) = super::super::test_reader();
        for _ in 0..super::super::CAUSES + 1 {
            super::super::note("test", String::new);
        }
        let report = LayoutCoverage {
            required: 700,
            missing: 600,
            groups: (0..600)
                .map(|n| MissingLayoutGroup {
                    kind: format!("class {n}"),
                    count: 1,
                    ..Default::default()
                })
                .collect(),
        };
        layout_coverage(report.clone());
        let journal = super::super::take();
        assert_eq!(journal.layout_coverage, [report]);
        assert_eq!(journal.dropped, 1);
    }
}
