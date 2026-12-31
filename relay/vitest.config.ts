import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/relay.test.ts']
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          ALLOWED_PWA_ORIGIN: 'https://phone.example.test',
          PAIRING_KILL_SWITCH: 'false',
          TICKET_SIGNING_KEY: 'test-only-relay-ticket-hmac-signing-key-32bytes-minimum',
          BETA_INVITE_CODES: 'pilot-invite-01,pilot-invite-02,pilot-invite-03,pilot-invite-04'
        }
      }
    })
  ]
});
