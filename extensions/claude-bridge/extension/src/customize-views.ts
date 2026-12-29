/** Each customize section is its OWN webview view (a separate page) under the
 *  `claudeBridgeCustomize` container — KaminIDE renders them as a TOC tree. They
 *  all load the same bundle; the bundle reads its view id from the iframe URL and
 *  renders only that section. Must match contributes.views in package.json
 *  (index-visibility.test.ts), which must match the browser version's sections
 *  (webview customize/sections-in-app.test.ts). */
export const CUSTOMIZE_VIEW_IDS = [
  "claudeBridgeCzSettings", "claudeBridgeCzSkills", "claudeBridgeCzAgents", "claudeBridgeCzMcp",
  "claudeBridgeCzHooks", "claudeBridgeCzPlugins", "claudeBridgeCzSources", "claudeBridgeCzCompatibility", "claudeBridgeCzMonitors",
  "claudeBridgeCzSync", "claudeBridgeCzLogs", "claudeBridgeCzStats", "claudeBridgeCzDesign",
]
