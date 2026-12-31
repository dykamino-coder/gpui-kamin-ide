//! Only an explicit refusal tells us the outcome of a mutation.
pub(super) fn message(method: &str, uncertain: bool) -> String {
    let (action, result) = match method {
        "kamin:sessions:setPinned" => (
            "change the session pin",
            "Its previous setting was restored.",
        ),
        "kamin:sessions:closeUnpinned" => ("close the unpinned tabs", "They are still open."),
        "kamin:sessions:deactivate" => ("close the session", "It is still open."),
        "kamin:sessions:delete" => ("delete the session", "It is still in the list."),
        "kamin:sessions:deleteProject" => ("remove the project", "It is still in the list."),
        "kamin:sessions:rename" => ("rename the session", "Its name is unchanged."),
        "kamin:sessions:reorder" => ("save the new session order", "The previous order was kept."),
        "kamin:sessions:setColor" => ("change the session color", "The previous color was kept."),
        "kamin:sessions:newSession"
        | "kamin:sessions:newNoFolderSession"
        | "kamin:sessions:newSessionInFolder" => {
            ("create the session", "Try again when connected.")
        }
        _ => ("save the session settings", "Try again when connected."),
    };
    if uncertain {
        format!(
            "There was no reply to the request to {action}. The session list will refresh automatically."
        )
    } else {
        format!("Could not {action}. {result}")
    }
}
