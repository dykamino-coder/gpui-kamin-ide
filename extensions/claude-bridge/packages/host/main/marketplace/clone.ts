import fs from 'fs'
import path from 'path'
import { bridgeHome } from '../bridge-home'
import { assertValidName, assertValidGitUrl } from '../validators'
import { publishCheckout, publishNamedCheckout } from './checkout'
import { applyAuthToUrl, displaySource, redactUrlsInText } from './url-auth'
import { updateOwnMarketplaces } from './known-store'
import { newMarketplaceFolder, ownMarketplaceName, refuseMarketplaceName } from './marketplace-name'
import { runGit } from '../lib/git-async'

export interface CloneInput {
  /** None: the one the marketplace gives itself. */
  name?: string | null
  rawInput: string
  auth?: { username?: string; token?: string } | null
}

export interface CloneResult {
  name: string
  source: unknown
  installLocation: string
  lastUpdated: string
  isAnthropicOfficial: boolean
}

export async function cloneMarketplace({ name: wanted, rawInput, auth }: CloneInput): Promise<CloneResult> {
  if (wanted) {
    assertValidName(wanted, 'marketplace name')
    refuseMarketplaceName(wanted)
  }
  if (typeof rawInput !== 'string') throw new Error('Invalid repository input')
  const input = rawInput.trim()
  if (!input) throw new Error('Repository is required')

  // The list has three source shapes, those of Claude Code:
  //   { source: 'git', url }        — arbitrary git URL
  //   { source: 'github', repo }    — shortform owner/repo, preferred when applicable
  //   { source: 'directory', path } — local filesystem
  const SHORTFORM = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/
  let sourceBlock: { source: 'git'; url: string } | { source: 'github'; repo: string } | { source: 'directory'; path: string }
  let cloneUrl: string | null = null
  let localPath: string | null = null
  if (SHORTFORM.test(input)) {
    sourceBlock = { source: 'github', repo: input }
    cloneUrl = `https://github.com/${input}.git`
  } else if (path.isAbsolute(input) && fs.existsSync(input) && fs.statSync(input).isDirectory()) {
    sourceBlock = { source: 'directory', path: input }
    localPath = input
  } else {
    assertValidGitUrl(input)
    sourceBlock = { source: 'git', url: input }
    cloneUrl = input
  }

  // Token handling — only for HTTP(S) clone URLs. SSH / git:// / local
  // directories ignore it. When provided, we bake the token straight into
  // the URL stored in known_marketplaces.json (plaintext). The file is
  // user-only on POSIX (0600) and per-user ACL'd on Windows.
  const token = auth?.token?.trim() || ''
  const username = auth?.username?.trim() || 'oauth2'
  const hasToken = Boolean(token && cloneUrl && /^https?:\/\//i.test(cloneUrl))
  const authedUrl = hasToken && cloneUrl ? applyAuthToUrl(cloneUrl, { username, token }) : cloneUrl
  if (hasToken && sourceBlock.source === 'git') {
    sourceBlock = { source: 'git', url: authedUrl! }
  }
  // github shortform already resolves `https://github.com/owner/repo.git`;
  // we keep the shortform in source but store the authed URL by flipping
  // to a `git` source: the only way to attach credentials to a github-shortform entry.
  if (hasToken && sourceBlock.source === 'github') {
    sourceBlock = { source: 'git', url: authedUrl! }
  }

  const name = cloneUrl ? await checkOut(authedUrl!, wanted, hasToken) : wanted || ownMarketplaceName(localPath!, localPath!)
  const installLocation = localPath ?? path.join(bridgeHome().marketplaces, name)
  const lastUpdated = new Date().toISOString()
  await updateOwnMarketplaces(known => {
    refuseMarketplaceName(name)
    known[name] = { source: sourceBlock, installLocation, lastUpdated }
  })
  return {
    name,
    source: displaySource(sourceBlock),
    installLocation,
    lastUpdated,
    isAnthropicOfficial: name.includes('anthropic') || name === 'claude-plugins-official',
  }
}

/** Answers with the name it is kept under. */
async function checkOut(url: string, wanted: string | null | undefined, hasToken: boolean): Promise<string> {
  if (wanted) {
    await publishCheckout(newMarketplaceFolder(wanted), temporary => clone(url, temporary, hasToken))
    return wanted
  }
  return publishNamedCheckout(bridgeHome().marketplaces, async temporary => {
    await clone(url, temporary, hasToken)
    const name = ownMarketplaceName(temporary, url)
    newMarketplaceFolder(name)
    return name
  })
}

async function clone(url: string, folder: string, hasToken: boolean): Promise<void> {
  try {
    await runGit(['clone', '--depth=1', '--', url, folder], { timeoutMs: 60_000 })
  } catch (err: any) {
    const stderrRaw = typeof err?.stderr === 'string' ? err.stderr : ''
    const stderr = redactUrlsInText(stderrRaw).slice(0, 2000)
    const stdoutRaw = typeof err?.stdout === 'string' ? err.stdout : ''
    const stdout = redactUrlsInText(stdoutRaw).slice(0, 1000)
    let hint = ''
    if (/authentication failed|could not read (Username|Password)|fatal: unable to access/i.test(stderrRaw)) {
      hint = hasToken
        ? 'Token was rejected by the server. Check the token has read access and is not expired.'
        : 'No credentials — provide a personal access token in the Token field, or configure Git Credential Manager.'
    } else if (/terminal prompts disabled/i.test(stderrRaw)) {
      hint = 'Server asked for credentials but none were supplied. Add a token in the form.'
    }
    const message = [
      `git clone failed: ${err?.message || 'unknown error'}`,
      hint && `Hint: ${hint}`,
      stderr && `--- git stderr ---\n${stderr}`,
      stdout && `--- git stdout ---\n${stdout}`,
    ].filter(Boolean).join('\n')
    throw new Error(redactUrlsInText(message))
  }
}
