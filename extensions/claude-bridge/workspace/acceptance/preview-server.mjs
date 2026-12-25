// Both dev servers may open watchers before start() resolves. Always release
// them, including on startup failure, and subscribe before the first build.
export async function startPreviewServer(server, compiler) {
  async function close() {
    try { await server.stop() }
    finally { await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve())) }
  }
  let timer
  try {
    const compiled = new Promise((resolve, reject) => {
      compiler.hooks.done.tap('preview-ready', stats => stats.hasErrors()
        ? reject(new Error(stats.toString({ all: false, errors: true }))) : resolve())
      timer = setTimeout(() => reject(new Error('Preview build timeout')), 30000)
      timer.unref()
    })
    await Promise.all([compiled, Promise.resolve().then(() => server.start())])
    return close
  } catch (error) {
    try { await close() }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Preview startup and cleanup failed') }
    throw error
  } finally { clearTimeout(timer) }
}
