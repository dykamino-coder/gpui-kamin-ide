# Current webview root styles

The chat, tools, customize and browser workspace entries import these shared
styles in order after global/theme tokens:

1. `chat.css`: root surfaces, overlays, agents, chat and terminal containers.
2. `jsonl.css`: transcript entries, content blocks and viewer states.
3. `widgets.css`: input, permissions, tools/customize panels and shared controls.

KaminADE and the browser workspace share the KBridge pages. The native title
bar and the Zen canvas live in the GPUI shell. The chat header and the chat
or console below it live in the page.

Use [the shared controls](../../../../packages/ui/README.md) for buttons,
fields, switches and strips. `../variables.css` imports the generated design
values and the common control styles. Keep colours, spacing, radii and fonts
tied to the theme tokens. Put component-specific styles beside the component.
