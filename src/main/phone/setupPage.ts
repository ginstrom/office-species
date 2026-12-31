/**
 * THE SETUP PAGE: the one thing served without HTTPS, because the phone doesn't
 * trust the office yet (design 5.3). It has the certificate and the steps for
 * the phone that asks, and nothing else. No script.
 *
 * The server decides when it is open. Its words are `native.phone`, read through
 * `text`: `setup.title`, `setup.download`, `setup.fingerprint`, `setup.other.ios`,
 * `setup.other.android`, `steps.<id>` and `labels.<id>`.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { iosTrust } from '../../shared/phone/trust-ios';
import { androidTrust } from '../../shared/phone/trust-android';
import type { StepId, TrustSteps } from '../../shared/phone/trust';
import { PICTURES } from '../../shared/phone/pictures';
import { fingerprint } from './cert';

export interface SetupPage { port: number; close(): void }

const PLATFORMS: Record<'ios' | 'android', TrustSteps> = { ios: iosTrust, android: androidTrust };

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => ENTITIES[c]);

const STYLE = 'body{font:16px/1.7 system-ui,sans-serif;margin:0 auto;max-width:34rem;padding:1.5rem}' +
  'a.get{display:block;min-height:44px;line-height:44px;text-align:center;border:1px solid;border-radius:8px}' +
  'code{overflow-wrap:anywhere}li{margin-bottom:.75rem}' +
  '.p{width:13rem;margin:.5rem 0;padding:.5rem;border:3px solid #1c1c1e;border-radius:14px;background:#f2f2f7;color:#1c1c1e;font-size:13px;line-height:1.4}' +
  '.p b{display:block;text-align:center;padding-bottom:.35rem}.p i{display:block;min-height:1.4em;padding:.35rem .5rem;background:#fff;border-top:1px solid #e3e3e8;font-style:normal}' +
  '.p i.t{background:#fff3c4;font-weight:700}';

/** The phone's own screen, with the row to look for. The words beside it say the same. */
function drawing(id: StepId, say: (key: string) => string): string {
  const picture = PICTURES[id];
  if (!picture) return '';
  const rows = picture.rows.map((r) => (r ? `<i class="t">${say(`labels.${r.label}`)} ${r.mark === 'on' ? '✓' : '›'}</i>` : '<i></i>')).join('');
  return `<div class="p" aria-hidden="true">${picture.title ? `<b>${say(`labels.${picture.title}`)}</b>` : ''}${rows}</div>`;
}

function page(platform: 'ios' | 'android', print: string, lang: string, text: (key: string) => string): string {
  const say = (key: string): string => escape(text(key));
  const trust = PLATFORMS[platform];
  const other = platform === 'ios' ? 'android' : 'ios';
  return `<!doctype html><html lang="${escape(lang)}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${say('setup.title')}</title><style>${STYLE}</style></head>` +
    `<body><h1>${say('setup.title')}</h1><p><a class="get" href="/${escape(trust.file.name)}">${say('setup.download')}</a></p>` +
    `<ol>${trust.steps.map((id) => `<li>${say(`steps.${id}`)}${drawing(id, say)}</li>`).join('')}</ol>` +
    `<p>${say('setup.fingerprint')}<br><code>${escape(print)}</code></p>` +
    `<p><a href="/${other}">${say(`setup.other.${other}`)}</a></p></body></html>`;
}

/** Listens on `bind`, on a port of its own, for requests addressed to `name`. */
export function openSetupPage(o: {
  bind: string;
  /** The address phones use. */
  name: string;
  root: Uint8Array;
  lang: () => string;
  text: (key: string) => string;
  log: (line: string) => void;
  /** The page was opened, or the certificate asked for. */
  seen?: (what: 'page' | 'file', address: string) => void;
  /** Tried in turn: the next only when the one before is taken. */
  ports: number[];
}): Promise<SetupPage | null> {
  const print = fingerprint(o.root);
  let host = '';

  function serve(req: IncomingMessage, res: ServerResponse): void {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    };
    const reply = (status: number, type: string, body: string | Uint8Array): void => {
      res.writeHead(status, { ...headers, 'Content-Type': type });
      res.end(body);
    };
    try {
      const target = (req.url ?? '').split('?')[0];
      if (req.method === 'GET' && req.headers.host?.toLowerCase() === host) {
        const file = Object.values(PLATFORMS).find((p) => target === `/${p.file.name}`)?.file;
        if (file) {
          o.seen?.('file', req.socket.remoteAddress ?? '');
          return reply(200, file.type, file.body(o.root));
        }
        const platform = target === '/ios' ? 'ios' : target === '/android' ? 'android'
          : target !== '/' ? null : /android/i.test(req.headers['user-agent'] ?? '') ? 'android' : 'ios';
        if (platform) o.seen?.('page', req.socket.remoteAddress ?? '');
        if (platform) return reply(200, 'text/html; charset=utf-8', page(platform, print, o.lang(), o.text));
      }
      reply(404, 'text/plain', 'Not found');
    } catch {
      o.log('[phone] the setup page could not be shown');
      res.destroy();
    }
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 20_000 }, serve);
  server.maxConnections = 32;
  server.on('clientError', (_, socket) => socket.destroy());
  return new Promise((resolve) => {
    const listen = ([port, ...rest]: number[]): void => {
      const failed = (e: NodeJS.ErrnoException): void => {
        server.off('listening', listening);
        if (e.code === 'EADDRINUSE' && rest.length) return listen(rest);
        o.log('[phone] the setup page could not be opened');
        resolve(null);
      };
      const listening = (): void => {
        server.off('error', failed);
        const address = server.address();
        if (!address || typeof address === 'string') return resolve(null);
        host = new URL(`http://${o.name.includes(':') ? `[${o.name}]` : o.name}:${address.port}`).host;
        resolve({
          port: address.port,
          close: () => {
            server.close();
            server.closeAllConnections();
          }
        });
      };
      server.once('error', failed);
      server.once('listening', listening);
      server.listen({ host: o.bind, port, exclusive: true });
    };
    listen(o.ports);
  });
}
