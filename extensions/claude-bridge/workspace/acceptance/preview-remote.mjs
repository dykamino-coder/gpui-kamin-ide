import { startPreviewServer } from './preview-server.mjs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(new URL('../../webview/package.json', import.meta.url))
const webpack = require('webpack')
const DevServer = require('webpack-dev-server')

export async function startRemote(root, { name = 'preview_fixture', requiredVersion = '19.3.1', hot = true } = {}) {
  const directory = path.join(root, name)
  await fs.mkdir(directory)
  const component = text => `import React from 'react'; export default function Panel(props) {
    const [count, setCount] = React.useState(0);
    if (props.fail) throw new Error('Fixture render failure');
    return React.createElement('button', {id:'remote-counter', onClick:()=>setCount(count+1)}, ${JSON.stringify(text)}+' '+props.label+' '+count);
  }`
  await fs.writeFile(path.join(directory, 'component.js'), component('Before'))
  await fs.writeFile(path.join(directory, 'panel.js'), `
    import React from 'react'; import {createRoot} from 'react-dom/client'; import Component from './component';
    ${hot ? `import ${JSON.stringify(require.resolve('webpack-dev-server/client/index.js') + '?url=%2Fpreview%2Fremotes%2F' + name + '%2Fws&apply=hmr-only&overlay=false&logging=none')};` : ''}
    export function mount(element, initial) {
      window.__previewMounts = (window.__previewMounts || 0) + 1;
      const root = createRoot(element); let props = initial; const render=()=>root.render(React.createElement(Component,props)); render();
      ${hot ? `module.hot.accept('./component', render);` : ''}
      return {update(next){props=next;render()}, unmount(){root.unmount()}};
    }
  `)
  const compiler = webpack({ mode: 'development', context: directory, entry: {}, devtool: false,
    output: { path: path.join(directory, 'dist'), publicPath: 'auto', uniqueName: name, chunkFilename: '[name].[contenthash].js' },
    resolve: { modules: [path.dirname(require.resolve('react/package.json')).replace(/[/\\]react$/, '')] },
    plugins: [new webpack.container.ModuleFederationPlugin({ name, filename: 'remoteEntry.js',
      exposes: { './Panel': './panel.js', './Component': './component.js' },
      shared: Object.fromEntries(['react', 'react-dom', 'react-dom/client'].map(pkg => [pkg, { singleton: true, strictVersion: true, requiredVersion, import: false }])) })],
    infrastructureLogging: { level: 'none' }, stats: 'errors-only' })
  const server = new DevServer({ host: '127.0.0.1', port: 0, static: false, hot: hot ? 'only' : false, liveReload: false,
    client: false, allowedHosts: 'all', webSocketServer: hot ? { type: 'ws', options: { path: `/preview/remotes/${name}/ws` } } : false }, compiler)
  const close = await startPreviewServer(server, compiler)
  const port = server.server.address().port
  return { name, entry: `http://127.0.0.1:${port}/remoteEntry.js`, exposedModule: './Panel', close,
    async edit(text) { await fs.writeFile(path.join(directory, 'component.js'), component(text)) },
  }
}
