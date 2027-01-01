/** Checks, as the computer does, every signature that DeviceCheck.tsx logged: `node verify.cjs < the log`. */
const { createPublicKey, verify } = require('node:crypto');

let identity;
let bad = 0;
let count = 0;
for (const [, what, json] of require('node:fs').readFileSync(0, 'utf8').matchAll(/N12 (create|sign) (\{.*\})/g)) {
  const said = JSON.parse(json);
  if (what === 'create') identity = said.identity;
  const text = what === 'create' ? [identity, said.level, said.authorize?.key ?? '-', said.authorize?.level ?? '-'].join('\n') : said.text;
  const data = Buffer.concat([Buffer.from('office-species-pair-v1\n'), Buffer.alloc(64, 7), Buffer.from(`\n${text}`)]);
  const good = identity !== undefined && verify('sha256', data, createPublicKey({ key: Buffer.from(identity, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(said.sig, 'base64url'));
  console.log(`${what}: ${good ? 'good' : 'BAD'}${what === 'create' ? ` (${said.mode}, ${said.level}, ${said.authorize?.level ?? 'no authorization key'})` : ''}`);
  count += 1;
  if (!good) bad += 1;
}
process.exitCode = bad || !count ? 1 : 0;
