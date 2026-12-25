import { expect, it } from 'vitest'
import { convertHtml } from './web-html'

it('drops unfinished scripts and nested navigation but retains the article and custom tags', async () => {
  const source = '<nav>first<nav>second</nav>menu</nav><scripture>story</scripture>' +
    '<h1>Title</h1><p>Start <a href="/doc">docs</a></p><script>' + 'hidden<script>'.repeat(5000)
  const result = await convertHtml(source)
  expect(result).toContain('story')
  expect(result).toContain('# Title')
  expect(result).toContain('[docs](/doc)')
  expect(result).not.toMatch(/hidden|menu|first|second/)
})

it('preserves normal markdown and paragraph boundaries across large articles', async () => {
  const article = '<p>One <em>small</em> lesson &amp; <a href="/link">reference</a>.</p>'.repeat(5000)
  const result = await convertHtml('<header>chrome</header><main><h1>Intro</h1>' + article + '</main><footer>tail</footer>')
  expect(result).toBe('# Intro\n\n' + Array(5000).fill('One _small_ lesson & [reference](/link).').join('\n\n'))
})

it('yields while converting long responses and honors cancellation during extraction', async () => {
  const task = new AbortController()
  setImmediate(() => task.abort(new Error('stop extraction')))
  await expect(convertHtml('<p>Article</p>'.repeat(6000), task.signal)).rejects.toThrow('stop extraction')
})

it('bounds deeply nested markup and keeps its readable text', async () => {
  const source = '<section>'.repeat(4000) + 'visible &amp; readable' + '</section>'.repeat(4000)
  expect(await convertHtml(source)).toContain('visible & readable')
})
