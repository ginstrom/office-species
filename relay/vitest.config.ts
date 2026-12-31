import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/*.test.ts'],
    testTimeout: 30_000 // some tests make over 50 requests: slow on a busy machine
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          ALLOWED_PWA_ORIGIN: 'https://phone.example.test',
          PAIRING_KILL_SWITCH: 'false',
          TICKET_SIGNING_KEY: 'test-only-relay-ticket-hmac-signing-key-32bytes-minimum'
        }
      }
    })
  ]
});
