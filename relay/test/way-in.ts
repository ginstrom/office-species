/** One list of ways in for phones, asked of both the Worker (way-in.test.ts) and the stand-in (way-in.test.mjs). */

export interface Answer {
  status: number;
  body: string;
  headers: Headers;
}
/** Sends one request. An accepted WebSocket is closed again, and answers 101. */
export type Ask = (path: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<Answer>;

/** What a request may carry, and what must make no difference. */
const CARRIED: Record<string, Record<string, string>> = {
  'no origin': {},
  'strange origin': { Origin: 'https://evil.example.test' },
  'null origin': { Origin: 'null' },
  "old page's origin": { Origin: 'https://phone.officespecies.com' },
  cookie: { Cookie: 'way-in-cookie=1' },
  'origin and cookie': { Origin: 'https://evil.example.test', Cookie: 'way-in-cookie=1' }
};

const SOCKETS: Record<string, string> = {
  'good phone ticket': '101',
  'good pairing ticket': '101',
  'no ticket': '401 missing_subprotocol',
  'signature of another key': '401 invalid_signature',
  'claims changed after signing': '401 invalid_signature',
  'role: desktop': '403 wrong_role',
  'route: another one': '403 route_mismatch',
  'channel: desktop': '401 invalid_claims',
  'channel: pairing, for a phone': '401 invalid_claims',
  'channel: a phone, for pairing': '401 invalid_claims',
  'channel: unknown': '403 channel_revoked',
  'channel: revoked': '403 channel_revoked',
  'expiry: just over': '401 expired_ticket',
  'expiry: too far off': '401 invalid_claims',
  'epoch: an earlier one': '401 ticket_invalidated',
  'epoch: a later one': '401 ticket_invalidated'
};
const TICKETS: Record<string, string> = {
  'ticket for the phone': '200',
  'ticket for the desktop': '200',
  'ticket without a token': '401 unauthorized',
  'ticket with a wrong token': '401 unauthorized',
  "ticket for pairing with the phone's token": '401 unauthorized',
  "ticket for the desktop with the phone's token": '401 unauthorized',
  "ticket for another phone with the phone's token": '401 unauthorized',
  'preflight for a ticket': '404 not_found'
};

export const EXPECTED: Record<string, string> = Object.fromEntries(
  Object.keys(CARRIED).flatMap((carried) =>
    Object.entries({ ...SOCKETS, ...TICKETS }).map(([name, answer]) => [`${name} (${carried})`, answer])
  )
);

interface Claims { r: string; role: string; c: string; exp: number; ep: number }

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

/** Signs any claims at all, also those the relay would never sign. */
async function sign(key: string, claims: Claims): Promise<string> {
  const text = new TextEncoder();
  const payload = base64Url(text.encode(JSON.stringify(claims)));
  const hmac = await crypto.subtle.importKey('raw', text.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${payload}.${base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, text.encode(payload))))}`;
}

/** Tries them all. `secrets` is what no log line may contain. */
export async function askAll(ask: Ask, signingKey: string): Promise<{ answers: Record<string, string>; cors: string[]; secrets: string[] }> {
  const json = async (path: string, token?: string, body?: unknown): Promise<Record<string, string>> => {
    const res = await ask(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (res.status > 201) throw new Error(`${path.split('?')[0]} answered ${res.status}`);
    return JSON.parse(res.body) as Record<string, string>;
  };

  const { routeId: route, desktopToken } = await json('/v1/register');
  // A reset first, so that an earlier epoch exists.
  const { desktopToken: token } = await json(`/v1/reset?route=${route}`, desktopToken);
  const other = await json('/v1/register');
  const phone = await json('/v1/tickets', token, { routeId: route, role: 'phone', channelId: 'way-in-phone' });
  const second = await json('/v1/tickets', token, { routeId: route, role: 'phone', channelId: 'way-in-second' });
  await json('/v1/tickets', token, { routeId: route, role: 'phone', channelId: 'way-in-gone' });
  await json(`/v1/channels/way-in-gone/revoke?route=${route}`, token);

  const now = Date.now();
  const good: Claims = { r: route, role: 'phone', c: 'way-in-phone', exp: now + 100_000, ep: 2 };
  const pairing: Claims = { ...good, role: 'pair', c: 'pair' };
  const signed = (claims: Partial<Claims>, from = good): Promise<string> => sign(signingKey, { ...from, ...claims });
  const ticket = await signed({});
  const sockets: Record<string, string | null> = {
    'good phone ticket': ticket,
    'good pairing ticket': await signed({}, pairing),
    'no ticket': null,
    'signature of another key': await sign('another-signing-key-of-at-least-32-characters', good),
    'claims changed after signing': `${(await signed({ c: 'way-in-second' })).split('.')[0]}.${ticket.split('.')[1]}`,
    'role: desktop': await signed({ role: 'desktop', c: 'desktop' }),
    'route: another one': await signed({ r: other.routeId }),
    'channel: desktop': await signed({ c: 'desktop' }),
    'channel: pairing, for a phone': await signed({ c: 'pair' }),
    'channel: a phone, for pairing': await signed({ c: 'way-in-phone' }, pairing),
    'channel: unknown': await signed({ c: 'way-in-nobody' }),
    'channel: revoked': await signed({ c: 'way-in-gone' }),
    'expiry: just over': await signed({ exp: now - 1 }),
    'expiry: too far off': await signed({ exp: now + 86_400_000 }),
    'epoch: an earlier one': await signed({ ep: 1 }),
    'epoch: a later one': await signed({ ep: 3 })
  };
  const tickets: Record<string, [string | null, string, string?]> = {
    'ticket for the phone': [phone.renewalToken, 'phone', 'way-in-phone'],
    'ticket for the desktop': [token, 'desktop'],
    'ticket without a token': [null, 'phone', 'way-in-phone'],
    'ticket with a wrong token': ['x'.repeat(43), 'phone', 'way-in-phone'],
    "ticket for pairing with the phone's token": [phone.renewalToken, 'pair'],
    "ticket for the desktop with the phone's token": [phone.renewalToken, 'desktop'],
    "ticket for another phone with the phone's token": [phone.renewalToken, 'phone', 'way-in-second']
  };

  const answers: Record<string, string> = {};
  const cors: string[] = [];
  const note = (name: string, res: Answer): void => {
    const error = res.status >= 400 ? ` ${(JSON.parse(res.body || '{}') as { error?: string }).error}` : '';
    answers[name] = `${res.status}${error}`;
    for (const header of res.headers.keys()) if (header.startsWith('access-control-')) cors.push(`${name}: ${header}`);
  };
  for (const [carried, headers] of Object.entries(CARRIED)) {
    for (const [name, value] of Object.entries(sockets)) {
      note(`${name} (${carried})`, await ask(`/v1/ws/phone?route=${route}`, {
        method: 'GET',
        headers: {
          ...headers,
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'd2F5LWluLXdheS1pbi0xMg==',
          ...(value === null ? {} : { 'Sec-WebSocket-Protocol': `officespecies-v1, ticket.${value}` })
        }
      }));
    }
    for (const [name, [bearer, role, channelId]] of Object.entries(tickets)) {
      note(`${name} (${carried})`, await ask('/v1/tickets', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify({ routeId: route, role, channelId })
      }));
    }
    note(`preflight for a ticket (${carried})`, await ask('/v1/tickets', { method: 'OPTIONS', headers }));
  }
  const values = [...Object.values(sockets).filter((v) => v !== null), token, phone.renewalToken, second.renewalToken, route, other.routeId];
  return { answers, cors, secrets: [...values, 'way-in-', 'evil.example', 'phone.officespecies.com'] };
}
