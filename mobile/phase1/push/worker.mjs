import { EncryptJWT, SignJWT, importPKCS8, jwtDecrypt } from 'jose';

/**
 * Sends one fixed notification to one phone, the way the push gateway will. The desktop would hold only the sealed
 * handle, never the phone's token.
 */
const alert = { title: 'Office Species', body: 'Something needs you' };
let keys;
let google;

async function send({ os, token }, env) {
  keys ??= { apple: await importPKCS8(env.APPLE_KEY, 'ES256'), google: await importPKCS8(env.GOOGLE_KEY, 'RS256'), handle: crypto.getRandomValues(new Uint8Array(32)) };
  const handle = await new EncryptJWT({ os, token }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setExpirationTime('30d').encrypt(keys.handle);
  const { payload } = await jwtDecrypt(handle, keys.handle);
  if (payload.os === 'ios') {
    const bearer = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: env.APPLE_KEY_ID }).setIssuer(env.APPLE_TEAM_ID).setIssuedAt().sign(keys.apple);
    const answer = await fetch(`https://api.sandbox.push.apple.com/3/device/${payload.token}`, {
      method: 'POST',
      headers: { authorization: `bearer ${bearer}`, 'apns-topic': 'com.officespecies.phone.test', 'apns-push-type': 'alert', 'apns-priority': '10' },
      body: JSON.stringify({ aps: { alert } })
    });
    return { status: answer.status, reason: (await answer.text()).slice(0, 200) };
  }
  if (!google || google.until < Date.now()) {
    const url = 'https://oauth2.googleapis.com/token';
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' }).setProtectedHeader({ alg: 'RS256' })
      .setIssuer(env.GOOGLE_EMAIL).setAudience(url).setIssuedAt().setExpirationTime('1h').sign(keys.google);
    const answer = await fetch(url, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    if (!answer.ok) return { status: answer.status, reason: 'no access token' };
    const { access_token: access, expires_in: seconds } = await answer.json();
    google = { access, until: Date.now() + (seconds - 60) * 1000 };
  }
  const answer = await fetch(`https://fcm.googleapis.com/v1/projects/${env.GOOGLE_PROJECT}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${google.access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token: payload.token, notification: alert, android: { priority: 'high' } } })
  });
  return { status: answer.status, reason: answer.ok ? '' : (await answer.text()).slice(0, 300) };
}

export default {
  async fetch(request, env) {
    if (!env.TEST_SECRET || request.method !== 'POST' || request.headers.get('authorization') !== `Bearer ${env.TEST_SECRET}`) {
      return new Response(null, { status: 404 });
    }
    try {
      return Response.json(await send(await request.json(), env));
    } catch (e) {
      return Response.json({ error: String(e) });
    }
  }
};
