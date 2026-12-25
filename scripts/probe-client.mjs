import net from 'node:net';

// One request, one reply. In particular, never retry a send after a lost reply.
export function requestProbe(request, {
  port = Number(process.env.KAMIN_PROBE_PORT ?? 9333),
  token = process.env.KAMIN_PROBE_TOKEN,
  timeoutMs = 10000,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid probe port');
  const line = JSON.stringify(token ? { ...request, token } : request) + '\n';
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let buffer = '';
    const timer = setTimeout(() => finish({ ok: false, err: 'probe timeout' }), timeoutMs);
    function finish(reply) {
      clearTimeout(timer);
      socket.destroy();
      resolve(reply);
    }
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(line));
    socket.once('error', (error) => finish({ ok: false, err: error.message }));
    socket.once('end', () => finish({ ok: false, err: 'probe disconnected before reply' }));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end === -1) return;
      try {
        finish(JSON.parse(buffer.slice(0, end)));
      } catch {
        finish({ ok: false, err: 'bad response' });
      }
    });
  });
}
