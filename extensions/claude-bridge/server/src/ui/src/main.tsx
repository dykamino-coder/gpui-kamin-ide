import { render } from 'preact'
import { App } from './App'
// Fonts and icons ship with the dashboard: corporate networks block or
// redirect public CDNs (cdnjs answered 302 → CORS error, icons missing).
import '@kamin/bridge-ui/icons/icons.css'
import '@kamin/bridge-ui/fonts/fonts.css'
import './assets/styles/variables.css'
import './assets/styles/global.css'

render(<App />, document.getElementById('app')!)
