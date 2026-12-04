import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { AppConfig } from '../config.js';
import { readHermesToken } from '../config.js';
import { resolveAuthContext } from '../middleware/auth.js';

export async function proxyHermesRest(
  config: AppConfig,
  pathAndQuery: string,
  init: { method?: string; body?: string; contentType?: string } = {}
): Promise<{ status: number; body: string; contentType: string }> {
  if (!config.hermesUrl) {
    return { status: 503, body: JSON.stringify({ error: 'HERMES_NOT_CONFIGURED' }), contentType: 'application/json' };
  }
  const token = readHermesToken(config);
  const headers: Record<string, string> = {};
  if (token) headers['X-Hermes-Session-Token'] = token;
  if (init.contentType) headers['Content-Type'] = init.contentType;

  try {
    const res = await fetch(`${config.hermesUrl}${pathAndQuery}`, {
      method: init.method || 'GET',
      headers,
      body: init.body,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: text,
      contentType: res.headers.get('content-type') || 'application/json',
    };
  } catch (err) {
    return {
      status: 502,
      body: JSON.stringify({ error: 'HERMES_UNREACHABLE', detail: String(err) }),
      contentType: 'application/json',
    };
  }
}

export function attachAgentWebSocketProxy(
  server: { on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): void },
  config: AppConfig
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws/agent') {
      return;
    }

    const auth = resolveAuthContext(req.socket.remoteAddress, req.headers, config);
    if (!auth.unlocked) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!config.hermesUrl) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      bridgeToHermes(clientWs, config);
    });
  });

  return wss;
}

function bridgeToHermes(clientWs: WebSocket, config: AppConfig): void {
  const token = readHermesToken(config);
  const wsBase = config.hermesUrl.replace(/^http/i, 'ws');
  const upstreamUrl = `${wsBase}/api/ws?token=${encodeURIComponent(token)}`;
  const upstream = new WebSocket(upstreamUrl);

  const pendingToUpstream: Array<string | Buffer> = [];
  let closed = false;

  const cleanup = (code = 1000, reason = '') => {
    if (closed) return;
    closed = true;
    try {
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.close(code, reason);
      }
    } catch {
      // ignore
    }
    try {
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
        upstream.close();
      }
    } catch {
      // ignore
    }
  };

  upstream.on('open', () => {
    while (pendingToUpstream.length > 0 && upstream.readyState === WebSocket.OPEN) {
      const next = pendingToUpstream.shift();
      if (next !== undefined) upstream.send(next);
    }
  });

  upstream.on('message', (data, isBinary) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(isBinary ? data : data.toString('utf8'));
    }
  });

  upstream.on('close', (code) => {
    cleanup(code >= 1000 && code < 5000 ? code : 1000, 'upstream_closed');
  });

  upstream.on('error', () => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'event',
          params: { type: 'imprint.upstream_error', payload: { message: 'Hermes upstream connection failed' } },
        })
      );
    }
    cleanup(1011, 'upstream_error');
  });

  clientWs.on('message', (data, isBinary) => {
    const payload = isBinary ? (data as Buffer) : data.toString('utf8');
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(payload);
    } else if (upstream.readyState === WebSocket.CONNECTING && pendingToUpstream.length < 32) {
      pendingToUpstream.push(payload);
    }
  });

  clientWs.on('close', () => cleanup(1000));
  clientWs.on('error', () => cleanup(1011));
}
