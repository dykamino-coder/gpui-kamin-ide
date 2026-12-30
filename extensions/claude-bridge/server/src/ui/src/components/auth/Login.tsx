// ============================================================================
// Login Screen — Sidebar Auth variant (V10)
// ============================================================================

import { field } from '../shared/controls'
import { useState } from 'preact/hooks'
import { login, loginError, loginLoading } from '../../signals/auth'
import { BridgeLogo } from '../shared/BridgeLogo'
import styles from './Login.module.css'

export function Login() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const handleSubmit = async (e: Event) => {
    e.preventDefault()
    if (!username.trim() || !password.trim()) return
    await login(username.trim(), password.trim())
  }

  return (
    <div class={styles.backdrop}>
      <div class={styles.card}>
        {/* Left info panel */}
        <div class={styles.info}>
          <div class={styles.logo}>
            <BridgeLogo />
          </div>
          <h2 class={styles.title}>KBridge</h2>
          <p class={styles.subtitle}>Claude, ChatGPT and Antigravity on your own server</p>
          <ul class={styles.features}>
            <li>
              <i class="fa-solid fa-check" /> Anthropic & OpenAI API formats
            </li>
            <li>
              <i class="fa-solid fa-check" /> Multi-user token management
            </li>
            <li>
              <i class="fa-solid fa-check" /> Real-time usage dashboard
            </li>
            <li>
              <i class="fa-solid fa-check" /> Session persistence & resumption
            </li>
          </ul>
        </div>

        {/* Right form panel */}
        <form class={styles.formSide} onSubmit={handleSubmit}>
          <h3 class={styles.formTitle}>Sign in</h3>

          <div class={field.field}>
            <label class={field.label} htmlFor="admin-user">
              Username
            </label>
            <input
              class={field.input}
              id="admin-user"
              type="text"
              autoComplete="username"
              placeholder="admin"
              value={username}
              onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
              autoFocus
            />
          </div>

          <div class={field.field}>
            <label class={field.label} htmlFor="admin-password">
              Password
            </label>
            <input
              class={field.input}
              id="admin-password"
              type="password"
              autoComplete="current-password"
              placeholder="Enter password"
              value={password}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
            />
          </div>

          {loginError.value && (
            <div class={styles.error}>
              <i class="fa-solid fa-circle-exclamation" />
              {loginError.value}
            </div>
          )}

          <button
            class="ade-submit"
            type="submit"
            disabled={loginLoading.value || !username.trim() || !password.trim()}
          >
            {loginLoading.value ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}
