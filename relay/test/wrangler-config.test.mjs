import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';

const config = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'wrangler.toml');
const read = (env) => unstable_readConfig({ config, env }, { hideWarnings: true });
const hosts = (c) => [c.route, ...(c.routes ?? [])].filter(Boolean).map((r) => (typeof r === 'string' ? r : r.pattern));

test('a deploy without --env reaches neither production nor staging, and is not served anywhere', () => {
  const bare = read(undefined);
  // Without a name, wrangler takes package.json's, which is the production Worker's.
  assert.ok(bare.name);
  for (const env of ['staging', 'production']) assert.notEqual(bare.name, read(env).name);
  assert.deepEqual(hosts(bare), []);
  assert.equal(bare.workers_dev, false);
  assert.equal(bare.preview_urls, false);
});

test('staging and production have their own names, relay hosts and PWA origins', () => {
  const staging = read('staging');
  const production = read('production');
  assert.equal(production.name, 'office-species-relay');
  assert.equal(staging.name, 'office-species-relay-staging');
  assert.deepEqual(hosts(production), ['relay.officespecies.com']);
  assert.deepEqual(hosts(staging), ['relay-staging.officespecies.com']);
  assert.equal(production.vars.ALLOWED_PWA_ORIGIN, 'https://phone.officespecies.com');
  assert.equal(staging.vars.ALLOWED_PWA_ORIGIN, 'https://phone-staging.officespecies.com');
});

test('every deploy has both objects, the admission numbers, and logs without request URLs', () => {
  for (const env of [undefined, 'staging', 'production']) {
    const c = read(env);
    assert.deepEqual(c.durable_objects.bindings.map((b) => [b.name, b.class_name]).sort(), [
      ['ADMISSION', 'AdmissionDO'],
      ['INSTALLATION', 'InstallationDO']
    ]);
    // A migration that was deployed can't change: a new class takes a new tag.
    assert.deepEqual(c.migrations.map((m) => [m.tag, m.new_sqlite_classes]), [
      ['v1', ['InstallationDO']],
      ['v2', ['AdmissionDO']]
    ]);
    for (const name of [
      'REGISTRATION_DAILY_LIMIT',
      'REGISTRATION_HOURLY_LIMIT_PER_ADDRESS',
      'REGISTRATION_DAILY_LIMIT_PER_ADDRESS',
      'REGISTRATION_DAILY_LIMIT_PER_IPV6_48',
      'ROUTE_DAILY_FRAME_LIMIT',
      'PHONE_DAILY_FRAME_LIMIT',
      'ROUTE_DAILY_RESET_LIMIT',
      'PAIRING_DAILY_FRAME_LIMIT',
      'DAILY_REQUEST_ALLOWANCE',
      'DAILY_ROWS_WRITTEN_ALLOWANCE'
    ]) assert.match(c.vars[name] ?? '', /^[1-9]\d*$/, `${env ?? 'local'} ${name}`);
    assert.equal(c.observability.logs.enabled, true);
    assert.equal(c.observability.logs.invocation_logs, false);
  }
});
