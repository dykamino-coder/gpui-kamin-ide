import type { JSX } from "preact";
import type { JsonlEntryData } from "../../types/jsonl";
import { submissions } from "../../signals/submissions";
import { activeTabId } from "../../signals/tabs";
import { OpenTerminalButton } from "../ui/OpenTerminalButton";
import { useBridge } from "../../hooks/useBridge";
import { resendUndelivered } from "../../lib/undelivered";
import { Button } from "../ui/Button";
import styles from "./SubmissionBadge.module.css";

export function SubmissionBadge({
  entry,
}: {
  entry: JsonlEntryData;
}): JSX.Element | null {
  const bridge = useBridge();
  const tabId = activeTabId.value;
  const item = tabId
    ? submissions.value
        .get(tabId)
        ?.find(
          (i) =>
            i.id === entry.submissionId ||
            (entry.uuid !== undefined && i.uuid === entry.uuid),
        )
    : undefined;
  if (!item || !tabId) return null;
  const read = item.state === "read";
  const uncertain = item.state === "uncertain";
  const allows = (name: NonNullable<typeof item.actions>[number]) =>
    item.actions?.includes(name);
  const warning =
    allows("push") &&
    item.warning === "Waiting for the CLI to finish its current turn."
      ? "Queued for the next turn. Send now adds it to the current turn."
      : item.warning;
  // A delivered message needs no caption: the bubble is dimmed until the CLI has it (module CSS).
  // A wait reason left on the receipt from before delivery no longer applies.
  if (read && item.localResponse === undefined) return null;
  const label =
    item.localResponse !== undefined
      ? "Local"
      : read
        ? "Read"
        : uncertain
          ? "Unconfirmed"
          : item.state === "sending"
            ? "Sending"
            : item.state === "fallback"
              ? "Sent"
              : "Queued";
  const explanation =
    warning ||
    (item.localResponse !== undefined
      ? "Local CLI information; no model turn was started."
      : read
        ? "CLI has received this message in its conversation."
        : item.state === "native"
          ? "Queued in CLI for its next step."
          : item.state === "sending"
            ? "Delivering this message to CLI."
            : "Waiting for delivery to CLI.");
  const action = (name: "cancel" | "push" | "interrupt" | "dismiss") =>
    bridge.submissionAction(tabId, item.id, name);
  return (
    <span
      class={`submission-status ${styles.status}`}
      data-submission-id={item.id}
      data-state={item.state}
    >
      <span role="status" title={explanation}>
        {label}
      </span>
      {(item.state === "queued" || item.state === "sending" || uncertain) &&
        warning && (
          <span class={styles.warning} role="status">
            {warning}
          </span>
        )}
      {item.dialogEpoch &&
        (item.state === "queued" || item.state === "sending") && (
          <OpenTerminalButton primary class={styles.action} />
        )}
      {allows("dismiss") && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Close this unconfirmed receipt for all views; this does not cancel CLI delivery"
          onClick={() => action("dismiss")}
        >
          Dismiss
        </Button>
      )}
      {uncertain && item.retryable && allows("push") && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Check the transcript before retrying in the replacement CLI session"
          onClick={() => {
            if (
              !submissions.peek().get(tabId)?.includes(item) ||
              item.committed
            )
              return;
            if (!resendUndelivered(bridge, tabId, item.id)) action("push");
          }}
        >
          Retry
        </Button>
      )}
      {allows("cancel") && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Cancel this message before CLI delivery"
          onClick={() => action("cancel")}
        >
          Cancel
        </Button>
      )}
      {allows("close-dialog") && item.dialogEpoch && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Close the terminal input panel by sending Escape"
          onClick={() =>
            bridge.submissionAction(
              tabId,
              item.id,
              "close-dialog",
              item.dialogEpoch,
            )
          }
        >
          Close panel in terminal (Esc)
        </Button>
      )}
      {allows("push") && !uncertain && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Deliver into the current turn without interrupting it"
          onClick={() => action("push")}
        >
          Send now
        </Button>
      )}
      {allows("interrupt") && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Interrupt the current turn and process the queued message"
          onClick={() => action("interrupt")}
        >
          Interrupt and send
        </Button>
      )}
    </span>
  );
}
