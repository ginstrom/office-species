import { RELAY_SUBPROTOCOL } from '../../src/shared/phone/relayProtocol';
import { ADMISSION, DESKTOP_TOKEN_TTL_MS, PAIRING_DISABLED, type Refusal, UNAVAILABLE, addressBucket, bucketMessage, networkBucket } from './admission';
import { AdmissionDO } from './admissionDo';
import type { RelayEnv } from './env';
import { InstallationDO } from './installationDo';
import { emitMetric } from './metrics';
import {
  ROUTE_ID_RE,
  hmacSha256Hex,
  parseBearerToken,
  parsePhoneSubprotocol,
  randomBase64Url,
  sha256Hex,
  verifyTicket
} from './tickets';
import { admissionStub, reportSample, sampled } from './usage';

export { AdmissionDO, InstallationDO };

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function refusalResponse(refusal: Refusal, extraHeaders?: Record<string, string>): Response {
  return jsonResponse({ error: refusal.error }, refusal.status, {
    ...extraHeaders,
    'Retry-After': String(refusal.retryAfterSec)
  });
}

function getInstallationStub(env: RelayEnv, routeId: string): DurableObjectStub {
  const id = env.INSTALLATION.idFromName(`route:${routeId}`);
  return env.INSTALLATION.get(id);
}

function isKillSwitchEnabled(env: RelayEnv): boolean {
  return env.PAIRING_KILL_SWITCH === 'true';
}

function corsHeadersForOrigin(origin: string | null, env: RelayEnv): Record<string, string> | undefined {
  if (!origin || origin !== env.ALLOWED_PWA_ORIGIN) return undefined;
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_PWA_ORIGIN,
    Vary: 'Origin'
  };
}

export default {
  async fetch(request: Request, env: RelayEnv, ctx?: ExecutionContext): Promise<Response> {
    if (sampled(ADMISSION.sampleEvery)) reportSample(env, ctx, 'worker');
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/v1/health') {
      return jsonResponse({ ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/v1/register') {
      return handleRegister(request, env);
    }

    if (request.method === 'OPTIONS' && url.pathname === '/v1/tickets') {
      return handleTicketsOptions(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/v1/tickets') {
      return handleMintTicket(request, env);
    }

    const revokeMatch = /^\/v1\/channels\/([A-Za-z0-9_-]{1,64})\/revoke$/.exec(url.pathname);
    if (request.method === 'POST' && revokeMatch) {
      return handleRevokeChannel(request, env, revokeMatch[1], url);
    }

    if (request.method === 'POST' && url.pathname === '/v1/reset') {
      return handleReset(request, env, url);
    }

    if (request.method === 'GET' && url.pathname === '/v1/ws/desktop') {
      return handleDesktopWsUpgrade(request, env, url);
    }

    if (request.method === 'GET' && url.pathname === '/v1/ws/phone') {
      return handlePhoneWsUpgrade(request, env, url);
    }

    return jsonResponse({ error: 'not_found' }, 404);
  }
};

/** Null lets the registration through. Without an answer from the admission object nobody registers. */
async function admitRegistration(request: Request, env: RelayEnv): Promise<Refusal | null> {
  try {
    const address = request.headers.get('CF-Connecting-IP');
    const now = Date.now();
    const hash = (bucket: string) => hmacSha256Hex(env.TICKET_SIGNING_KEY, bucketMessage(bucket, now));
    const network = networkBucket(address);
    return await admissionStub(env).register(await hash(addressBucket(address)), network && (await hash(network)));
  } catch {
    return UNAVAILABLE;
  }
}

async function handleRegister(request: Request, env: RelayEnv): Promise<Response> {
  if (request.headers.has('Cookie')) {
    emitMetric('register', { outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
    return jsonResponse({ error: 'cookies_forbidden' }, 403);
  }
  if (isKillSwitchEnabled(env)) {
    emitMetric('kill_switch_blocked', { outcome: 'rejected', reason: 'kill_switch', status: PAIRING_DISABLED.status });
    return refusalResponse(PAIRING_DISABLED);
  }
  const refusal = await admitRegistration(request, env);
  if (refusal) {
    emitMetric('register', { outcome: 'rejected', reason: refusal.error, status: refusal.status });
    return refusalResponse(refusal);
  }

  const routeId = randomBase64Url(24);
  const desktopToken = randomBase64Url(32);
  const desktopTokenHash = await sha256Hex(desktopToken);
  const expiresAt = Date.now() + DESKTOP_TOKEN_TTL_MS;

  const stub = getInstallationStub(env, routeId);
  const initRes = await stub.fetch('https://do.internal/internal/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId, desktopTokenHash, expiresAt })
  });
  if (!initRes.ok) {
    emitMetric('register', { outcome: 'rejected', reason: 'init_failed', status: 500 });
    return jsonResponse({ error: 'init_failed' }, 500);
  }

  emitMetric('register', { outcome: 'ok', status: 201 });
  return jsonResponse({ routeId, desktopToken, expiresAt }, 201);
}

function handleTicketsOptions(request: Request, env: RelayEnv): Response {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== env.ALLOWED_PWA_ORIGIN) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': env.ALLOWED_PWA_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      Vary: 'Origin'
    }
  });
}

async function handleMintTicket(request: Request, env: RelayEnv): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== env.ALLOWED_PWA_ORIGIN) {
    emitMetric('ticket_mint', { outcome: 'rejected', reason: 'invalid_origin', status: 403 });
    return jsonResponse({ error: 'invalid_origin' }, 403);
  }
  const cors = corsHeadersForOrigin(origin, env);

  if (request.headers.has('Cookie')) {
    emitMetric('ticket_mint', { outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
    return jsonResponse({ error: 'cookies_forbidden' }, 403, cors);
  }

  const token = parseBearerToken(request.headers.get('Authorization'));
  if (!token) {
    emitMetric('ticket_mint', { outcome: 'rejected', reason: 'missing_auth', status: 401 });
    return jsonResponse({ error: 'unauthorized' }, 401, cors);
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400, cors);
  }
  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'invalid_json' }, 400, cors);
  }

  const url = new URL(request.url);
  const queryRoute = url.searchParams.get('route');
  const bodyRoute = typeof body.routeId === 'string' ? body.routeId : null;
  if (queryRoute && bodyRoute && queryRoute !== bodyRoute) {
    return jsonResponse({ error: 'route_mismatch' }, 400, cors);
  }
  const routeId = bodyRoute ?? queryRoute;
  if (!routeId || !ROUTE_ID_RE.test(routeId)) {
    return jsonResponse({ error: 'invalid_route' }, 400, cors);
  }

  const role = body.role;
  if (role !== 'desktop' && role !== 'pair' && role !== 'phone') {
    return jsonResponse({ error: 'invalid_role' }, 400, cors);
  }

  if (role === 'pair' && isKillSwitchEnabled(env)) {
    emitMetric('kill_switch_blocked', { role: 'pair', outcome: 'rejected', reason: 'kill_switch', status: 503 });
    return jsonResponse({ error: 'pairing_disabled' }, 503, cors);
  }

  const stub = getInstallationStub(env, routeId);
  const doRes = await stub.fetch('https://do.internal/internal/tickets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routeId,
      role,
      channelId: typeof body.channelId === 'string' ? body.channelId : undefined,
      renewalTokenHash: typeof body.renewalTokenHash === 'string' ? body.renewalTokenHash : undefined,
      token,
      fromOrigin: origin !== null,
      killSwitch: isKillSwitchEnabled(env)
    })
  });

  const payload = await doRes.json();
  const retryAfter = doRes.headers.get('Retry-After');
  return jsonResponse(payload, doRes.status, retryAfter ? { ...cors, 'Retry-After': retryAfter } : cors);
}

async function handleRevokeChannel(
  request: Request,
  env: RelayEnv,
  channelId: string,
  url: URL
): Promise<Response> {
  if (request.headers.has('Cookie')) {
    return jsonResponse({ error: 'cookies_forbidden' }, 403);
  }
  const token = parseBearerToken(request.headers.get('Authorization'));
  if (!token) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  let routeId = url.searchParams.get('route');
  if (!routeId) {
    try {
      const body = (await request.json()) as { routeId?: string };
      if (typeof body?.routeId === 'string') routeId = body.routeId;
    } catch {
      // optional body
    }
  }
  if (!routeId || !ROUTE_ID_RE.test(routeId)) {
    return jsonResponse({ error: 'invalid_route' }, 400);
  }

  const stub = getInstallationStub(env, routeId);
  return stub.fetch('https://do.internal/internal/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId, channelId, token })
  });
}

async function handleReset(request: Request, env: RelayEnv, url: URL): Promise<Response> {
  if (request.headers.has('Cookie')) {
    return jsonResponse({ error: 'cookies_forbidden' }, 403);
  }
  const token = parseBearerToken(request.headers.get('Authorization'));
  if (!token) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  let routeId = url.searchParams.get('route');
  if (!routeId) {
    try {
      const body = (await request.json()) as { routeId?: string };
      if (typeof body?.routeId === 'string') routeId = body.routeId;
    } catch {
      // optional body
    }
  }
  if (!routeId || !ROUTE_ID_RE.test(routeId)) {
    return jsonResponse({ error: 'invalid_route' }, 400);
  }

  const stub = getInstallationStub(env, routeId);
  return stub.fetch('https://do.internal/internal/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeId, token })
  });
}

async function handleDesktopWsUpgrade(request: Request, env: RelayEnv, url: URL): Promise<Response> {
  emitMetric('ws_connect_attempt', { role: 'desktop' });

  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'upgrade_required', status: 426 });
    return jsonResponse({ error: 'upgrade_required' }, 426);
  }
  if (request.headers.has('Cookie')) {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
    return jsonResponse({ error: 'cookies_forbidden' }, 403);
  }
  if (request.headers.has('Origin')) {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'unexpected_origin', status: 403 });
    return jsonResponse({ error: 'unexpected_origin' }, 403);
  }

  const routeId = url.searchParams.get('route');
  if (!routeId || !ROUTE_ID_RE.test(routeId)) {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'invalid_route', status: 400 });
    return jsonResponse({ error: 'invalid_route' }, 400);
  }

  const ticket = parseBearerToken(request.headers.get('Authorization'));
  if (!ticket) {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'missing_ticket', status: 401 });
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  const verified = await verifyTicket(env.TICKET_SIGNING_KEY, ticket);
  if (!verified.ok) {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: verified.reason, status: 401 });
    return jsonResponse({ error: verified.reason }, 401);
  }
  if (verified.claims.role !== 'desktop') {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'wrong_role', status: 403 });
    return jsonResponse({ error: 'wrong_role' }, 403);
  }
  if (verified.claims.routeId !== routeId) {
    emitMetric('ws_connect_rejected', { role: 'desktop', outcome: 'rejected', reason: 'route_mismatch', status: 403 });
    return jsonResponse({ error: 'route_mismatch' }, 403);
  }

  const stub = getInstallationStub(env, routeId);
  return stub.fetch('https://do.internal/internal/ws', {
    method: 'GET',
    headers: {
      Upgrade: 'websocket',
      'X-Relay-Route-Id': verified.claims.routeId,
      'X-Relay-Role': verified.claims.role,
      'X-Relay-Channel-Id': verified.claims.channelId,
      'X-Relay-Epoch': String(verified.claims.epoch),
      'X-Relay-Echo-Subprotocol': '0'
    }
  });
}

async function handlePhoneWsUpgrade(request: Request, env: RelayEnv, url: URL): Promise<Response> {
  emitMetric('ws_connect_attempt', { role: 'phone' });

  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'upgrade_required', status: 426 });
    return jsonResponse({ error: 'upgrade_required' }, 426);
  }
  if (request.headers.has('Cookie')) {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'cookies_forbidden', status: 403 });
    return jsonResponse({ error: 'cookies_forbidden' }, 403);
  }

  const origin = request.headers.get('Origin');
  if (!origin || origin !== env.ALLOWED_PWA_ORIGIN) {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'invalid_origin', status: 403 });
    return jsonResponse({ error: 'invalid_origin' }, 403);
  }

  const routeId = url.searchParams.get('route');
  if (!routeId || !ROUTE_ID_RE.test(routeId)) {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'invalid_route', status: 400 });
    return jsonResponse({ error: 'invalid_route' }, 400);
  }

  const subproto = parsePhoneSubprotocol(request.headers.get('Sec-WebSocket-Protocol'));
  if (!subproto.ok) {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: subproto.reason, status: 401 });
    return jsonResponse({ error: subproto.reason }, 401);
  }

  const verified = await verifyTicket(env.TICKET_SIGNING_KEY, subproto.ticket);
  if (!verified.ok) {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: verified.reason, status: 401 });
    return jsonResponse({ error: verified.reason }, 401);
  }

  const { role, channelId, routeId: claimRoute, epoch } = verified.claims;
  if (role !== 'pair' && role !== 'phone') {
    emitMetric('ws_connect_rejected', { role: 'phone', outcome: 'rejected', reason: 'wrong_role', status: 403 });
    return jsonResponse({ error: 'wrong_role' }, 403);
  }
  if (claimRoute !== routeId) {
    emitMetric('ws_connect_rejected', { role, outcome: 'rejected', reason: 'route_mismatch', status: 403 });
    return jsonResponse({ error: 'route_mismatch' }, 403);
  }
  if (role === 'pair' && isKillSwitchEnabled(env)) {
    emitMetric('kill_switch_blocked', { role: 'pair', outcome: 'rejected', reason: 'kill_switch', status: 503 });
    return jsonResponse({ error: 'pairing_disabled' }, 503);
  }

  const stub = getInstallationStub(env, routeId);
  return stub.fetch('https://do.internal/internal/ws', {
    method: 'GET',
    headers: {
      Upgrade: 'websocket',
      'Sec-WebSocket-Protocol': RELAY_SUBPROTOCOL,
      'X-Relay-Route-Id': claimRoute,
      'X-Relay-Role': role,
      'X-Relay-Channel-Id': channelId,
      'X-Relay-Epoch': String(epoch),
      'X-Relay-Echo-Subprotocol': '1'
    }
  });
}
