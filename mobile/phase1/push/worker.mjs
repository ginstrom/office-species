import { EncryptJWT, SignJWT, importPKCS8, jwtDecrypt } from 'jose';

/** Uses keys nobody knows and a phone that doesn't exist, so a working connection answers with a refusal. */
let keys;
const device = 'f'.repeat(64);

async function run(what, env) {
  // Read once in each isolate, as the real gateway would.
  keys ??= { apple: await importPKCS8(env.APPLE_KEY, 'ES256'), google: await importPKCS8(env.GOOGLE_KEY, 'RS256'), handle: crypto.getRandomValues(new Uint8Array(32)) };
  const handle = await new EncryptJWT({ token: device }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setExpirationTime('1h').encrypt(keys.handle);
  const { payload } = await jwtDecrypt(handle, keys.handle);
  if (what === 'apple') {
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'AAAAAAAAAA' }).setIssuer('AAAAAAAAAA').setIssuedAt().sign(keys.apple);
    const answer = await fetch(`https://api.sandbox.push.apple.com/3/device/${payload.token}`, {
      method: 'POST',
      headers: { authorization: `bearer ${token}`, 'apns-topic': 'com.officespecies.phone.test', 'apns-push-type': 'alert', 'apns-priority': '10' },
      body: JSON.stringify({ aps: { alert: { title: 'Office Species', body: 'Something needs you' } } })
    });
    return { status: answer.status, apnsId: Boolean(answer.headers.get('apns-id')), body: (await answer.text()).slice(0, 300) };
  }
  if (what === 'google') {
    const url = 'https://oauth2.googleapis.com/token';
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' }).setProtectedHeader({ alg: 'RS256' })
      .setIssuer('nobody@example.iam.gserviceaccount.com').setAudience(url).setIssuedAt().setExpirationTime('1h').sign(keys.google);
    const answer = await fetch(url, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    return { status: answer.status, body: (await answer.text()).slice(0, 300) };
  }
  return null;
}

export default {
  async fetch(request, env) {
    const [, secret, what] = new URL(request.url).pathname.split('/');
    if (!env.TEST_SECRET || secret !== env.TEST_SECRET) return new Response(null, { status: 404 });
    try {
      return Response.json(await run(what, env));
    } catch (e) {
      return Response.json({ error: String(e) });
    }
  }
};
