import { Strip } from '../shared/Strip'
import { action } from '../shared/controls'
import { currentRoute, navigate } from '../../router'
import type { Route } from '../../router'
import { terminalSessions } from '../../signals/server'
import { isAuthenticated, logout } from '../../signals/auth'
import { BridgeLogo } from '../shared/BridgeLogo'
import styles from './Sidebar.module.css'

interface NavEntry {
  route: Route
  icon: string
  label: string
}

const navItems: NavEntry[] = [
  { route: 'dashboard', icon: 'fa-solid fa-gauge', label: 'Dashboard' },
  { route: 'console', icon: 'fa-solid fa-terminal', label: 'Console' },
  { route: 'config', icon: 'fa-solid fa-gear', label: 'Configuration' },
  { route: 'tokens', icon: 'fa-solid fa-key', label: 'API Tokens' },
]

export function Sidebar() {
  const active = currentRoute.value

  return (
    <aside class={styles.sidebar}>
      <div class={styles.logo} title="KBridge">
        <BridgeLogo />
      </div>

      <nav class={`${action.group} ${styles.nav}`}>
        <Strip items="button,a" />
        {navItems.map((item) => (
          <button
            key={item.route}
            class={`${action.bare} ${styles.navItem}${active === item.route ? ' selected' : ''}`}
            aria-current={active === item.route ? 'page' : undefined}
            onClick={() => navigate(item.route)}
            title={item.label}
          >
            <i class={item.icon} />
            {item.route === 'console' && terminalSessions.value > 0 && (
              <span class={styles.badge}>{terminalSessions.value}</span>
            )}
            <span class={styles.tooltip}>{item.label}</span>
          </button>
        ))}
        <a class={styles.navItem} href="/api/docs" title="API">
          <i class="fa-solid fa-code" />
          <span class={styles.tooltip}>API</span>
        </a>
      </nav>

      {isAuthenticated.value && (
        <button
          class={`${action.bare} ${styles.navItem}`}
          onClick={logout}
          title="Sign Out"
          style={{ marginTop: 'auto', flexShrink: 0 }}
        >
          <i class="fa-solid fa-right-from-bracket" style={{ transform: 'scaleX(-1)' }} />
          <span class={styles.tooltip}>Sign Out</span>
        </button>
      )}
    </aside>
  )
}
