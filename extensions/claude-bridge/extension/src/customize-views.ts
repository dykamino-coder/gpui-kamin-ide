/** Each customize section is its OWN webview view (a separate page) under the
 *  `claudeBridgeCustomize` container — KaminIDE renders them as a TOC tree. They
 *  all load the same bundle; the bundle reads its view id from the iframe URL and
 *  renders only that section. The same pages in the same order as contributes.views
 *  in package.json and the sections of the browser version (webview customize/sections.ts);
 *  webview customize/sections-in-app.test.ts fails when one of the three misses a page. */
export const CUSTOMIZE_VIEW_IDS = [
  "claudeBridgeCzSettings", "claudeBridgeCzSkills", "claudeBridgeCzAgents", "claudeBridgeCzMcp",
  "claudeBridgeCzHooks", "claudeBridgeCzPlugins", "claudeBridgeCzCompatibility", "claudeBridgeCzMonitors",
  "claudeBridgeCzSync", "claudeBridgeCzLogs", "claudeBridgeCzStats",
]
