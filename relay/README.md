# Office Species relay

A Cloudflare Worker with two SQLite Durable Object classes. It passes encrypted frames between a desktop and its phones.

| Environment | Worker | Relay host |
| --- | --- | --- |
| staging | `office-species-relay-staging` | `relay-staging.officespecies.com` |
| production | `office-species-relay` | `relay.officespecies.com` |

Only its ticket lets a phone in. The relay doesn't look at a phone's `Origin` or `Cookie`: native apps send both by themselves, and any client can claim them. It sends no CORS headers, so a web page on another origin can't get a ticket.

## Deploy

Run these in `relay/`. **Always pass `--env`.** Without it, wrangler uses the local-only settings at the top of `wrangler.toml`.

The relay hosts are custom domains. The `officespecies.com` zone must be in the Cloudflare account you log in to.

First staging:

```sh
npm ci
npm run typecheck && npm test
npx wrangler deploy --env staging
npx wrangler secret put TICKET_SIGNING_KEY --env staging   # first time only
curl https://relay-staging.officespecies.com/v1/health     # {"ok":true}
npm run load:reconnect -- --origin https://relay-staging.officespecies.com
```

Then production, after staging works:

```sh
npx wrangler deploy --env production
npx wrangler secret put TICKET_SIGNING_KEY --env production   # first time only
curl https://relay.officespecies.com/v1/health
```

### Secrets

There is one: `TICKET_SIGNING_KEY`. It signs tickets and hashes addresses.

- At least 32 random characters. `openssl rand -base64 48` makes one.
- Use a different one for staging and production.
- Never commit it. Paste it when `secret put` asks.
- Until it is set, nobody can register or connect. The health check still answers.
- Changing it voids tickets already issued. Clients ask for new ones. Registrations and pairings stay.

### Release the Worker and the desktop together

The frame envelope between them is version `0x02`. A desktop and a Worker on different envelope versions can't talk. When the envelope changes, deploy the Worker and ship the desktop release at the same time.

### A deploy drops every connection

Desktops and phones reconnect by themselves.

## Limits and launch

The vars are in `wrangler.toml`. Change them under `[env.<name>.vars]`, then deploy that environment.

| Var | Default | What it does |
| --- | --- | --- |
| `REGISTRATION_DAILY_LIMIT` | 200 | New desktops per UTC day, for everyone together. |
| `REGISTRATION_HOURLY_LIMIT_PER_ADDRESS` | 5 | New desktops an hour from one address. |
| `REGISTRATION_DAILY_LIMIT_PER_ADDRESS` | 20 | New desktops per UTC day from one address. |
| `REGISTRATION_DAILY_LIMIT_PER_IPV6_48` | 40 | New desktops per UTC day from one IPv6 `/48`, all its addresses together. |
| `ROUTE_DAILY_FRAME_LIMIT` | 20000 | Frames per UTC day of one desktop and its phones together. About 500 is an ordinary day. |
| `PHONE_DAILY_FRAME_LIMIT` | 3500 | Frames per UTC day of one phone, to and from it. |
| `PAIRING_DAILY_FRAME_LIMIT` | 500 | Frames per UTC day of a desktop's pairing, to and from it. |
| `ROUTE_DAILY_RESET_LIMIT` | 50 | Resets of one desktop per UTC day. Nothing else counts toward it. |
| `DAILY_REQUEST_ALLOWANCE` | 100000 | The day's requests the warnings are measured against. |
| `DAILY_ROWS_WRITTEN_ALLOWANCE` | 100000 | The day's rows written the warnings are measured against. |
| `PAIRING_KILL_SWITCH` | `false` | See [Kill switch](#kill-switch). |

For a launch, raise `REGISTRATION_DAILY_LIMIT`.

An IPv6 `/64` counts as one address. People behind one office or event network share an address: raise the limits per address for an event.

The two allowances do not change what Cloudflare allows. Raise them only if the account's plan allows more. Otherwise the warnings come too late.

The other limits are in `src/admission.ts`:

- Handshakes: 20 a minute for the desktop, for pairing and for each phone. A day (UTC): 1440 for the desktop, 200 for pairing, 500 for each phone and 2500 for all phones of a route.
- 6 open sockets for pairing and for each phone. A new one replaces the last, so this is only a backstop. The desktop has no socket cap, so it can always replace its own.
- A client that never answers the relay's close keeps that socket. Such sockets don't count as open, so they keep nobody out. Only the handshakes limit them: per route and UTC day at most 200 new ones for pairing and 2500 for all phones. They stay until the client lets go or a deploy drops them, so over several days they can add up. Measured on staging for 5 minutes: such a client was still connected.
- A registration lasts 180 days from the last time its desktop asked for a ticket, which it does each time it connects. The relay writes that down at most once a day. A paired phone has no expiry of its own. A day after a registration expires, the relay deletes all it stored for it. While a socket is open it waits, and looks again each week.
- Frames are counted 500 at a time from a random start, so the limit is approximate. At the limit, that desktop's and its phones' sockets close with code 4029. Until 00:00 UTC, new connections and phone tickets get `route_frame_limit` (429). Revoking a phone and resetting still work. Other desktops are not affected.
- Frames of each phone and of pairing are counted too, 100 at a time. At its limit, only that phone's or pairing's socket closes with code 4029. Only its connections and tickets get `route_frame_limit`, until 00:00 UTC. The desktop and the others stay connected.
- A ticket works for 120 seconds, more than once. So a pairing code cancelled at the desktop still opens the pairing socket for the rest of that time. Whoever has it can get in the way of a pairing, but can't pair: that takes the invitation's secret and the person's confirmation at the desktop. A reset voids every ticket at once.
- Keep five times `PHONE_DAILY_FRAME_LIMIT` plus `PAIRING_DAILY_FRAME_LIMIT` below `ROUTE_DAILY_FRAME_LIMIT`. Otherwise phones can use up the route's day for everyone on it.
- Removing a phone or resetting does not give its channel new frames. A phone paired anew is a new channel with its own 3500. Only the desktop can make one, at most 50 a day, so a phone can't do it alone. Someone who keeps pairing an abusive phone again can still reach the route's limit.
- Anyone with a valid invitation can use up pairing's 500. Then nobody can pair until 00:00 UTC. Paired phones keep working.
- When a desktop's socket goes, its phones' and pairing sockets close with code 4005. Phones then show that they can't reach the computer, and try again after a wait. A desktop that replaces its own socket keeps its phones.
- Frames of at most 65,608 bytes, and per second 30 from a phone or pairing and 240 from the desktop. A whole office of 1 MiB is 17 frames. The relay closes a socket that goes over. The relay also looks at a socket's `bufferedAmount`, but on Cloudflare that does nothing, so `relayPendingBytes` protects nothing in production. On staging, a phone that read nothing was sent 48.0 MB and stayed connected. What limits a phone that doesn't read is the desktop's own limits, these frame rates and the phone's 3,500 frames a day.
- 50 changes a day per route: new phones and new renewal hashes. Resets have their own limit, `ROUTE_DAILY_RESET_LIMIT`, so a route that used up its changes can still reset. Revoking a phone always works.

As the day's use goes up, by whichever allowance is nearest its limit:

- At 50%: a warning.
- At 75%: a warning. Registration stops at a quarter of `REGISTRATION_DAILY_LIMIT`.
- At 90%: a warning. Registration closes.

Desktops already registered keep working.

### Before launch: a Cloudflare rate-limiting rule

Beyond the limits above, nothing in the Worker caps requests. `/v1/tickets` and `/v1/health` have no cap of their own, and a refused request still counts as a request.

Add a rule in the Cloudflare dashboard, for the `officespecies.com` zone, under Security. The Free plan allows one rule, which counts per IP address over 10 seconds:

- URI path starts with `/v1/`
- 50 requests in 10 seconds, by IP
- Block for 10 seconds

The rule covers the whole zone, so staging too. If people behind one shared address get blocked, raise the 50.

**It slows a flood. It does not cap a day.** One address that stays just under 50 in 10 seconds can still send 432,000 requests a day.

### What happens when the Free plan runs out

The account gets 100,000 requests and 100,000 rows written a day. Going over **either one** stops phones **for everyone** until 00:00 UTC. The relay can't prevent that. Its own warnings and closed registration only make it less likely.

A paid Workers plan has no such daily stop. It bills the extra use instead.

## Warnings

The warnings are in the Worker's logs: Cloudflare dashboard, Workers & Pages, the Worker, Logs. Search for `budget_warning`.

```json
{"event":"budget_warning","percent":75,"workerRequests":75000,"objectRequests":41000,"rowsWritten":12000}
```

Each is logged once per UTC day. **Nothing sends a message.** Someone has to look, above all during a launch.

Cloudflare can email a usage notification, but that needs a paid plan.

`wrangler tail` shows the same lines. It also shows request URLs, which contain route IDs. Prefer the dashboard.

### What the Worker can't measure

The counts are an estimate for this one Worker, from 1 request and 1 row written in 50.

- **Account-wide use.** Staging, production and any other Worker may share the account's allowance. Each relay sees only itself.
- **GB-seconds** of Durable Object time.

Check both in the Cloudflare dashboard.

## Kill switch

It stops new registrations and new pairing. Paired phones and registered desktops keep working.

Set `PAIRING_KILL_SWITCH = "true"` under `[env.<name>.vars]` in `wrangler.toml`, then deploy that environment. Set it back to `"false"` the same way.

A change made only in the dashboard is lost at the next deploy.

## Rollback

```sh
npx wrangler deployments list --env production
npx wrangler rollback <version-id> --env production
```

- **A rollback can't cross a Durable Object class migration.** You can't go back to a version from before a `[[migrations]]` tag that has been deployed, such as `v2`, which added `AdmissionDO`. Fix forward instead.
- A rollback does not undo stored data.
- Don't roll back across an envelope version change. The released desktops would stop working.

## Local

```sh
npm run dev:local        # stand-in relay, phone page and a desktop simulator
npm run load:reconnect   # reconnect storm against the stand-in
```

The stand-in decides who gets in the same way the Worker does. It is not the Worker: it counts every request and keeps nothing.

`load:reconnect` drops every desktop and phone at once and times their return. It also checks the caps, the warnings and the throttling. It exits non-zero if a check fails. Options: `--desktops`, `--phones`, `--deadline` (seconds).

With `--origin` it runs against a deployed relay. That relay allows **5 registrations an hour per address**, so it uses 5 desktops and can run about once an hour. It counts against that day's limits. Use staging. It can't check the warnings there.

### Measurements

```sh
npm run measure:sockets   # bufferedAmount, and a client that never answers Close: about 30 seconds
npm run measure:day       # what one phone uses in a day: about 10 seconds
```

`measure:sockets` takes `--origin` for a deployed relay. It uses one of the 5 registrations an hour, and resets its route at the end. Give it `--wait 300` there: Cloudflare may also drop a silent connection, so 45 seconds would not tell why one was dropped.

| | Stand-in | Staging |
|---|---|---|
| `bufferedAmount` | works: a phone with over 2 MiB unread is closed with 1008 | does nothing: a phone that read nothing was sent 48.0 MB and stayed connected |
| A socket whose client never answers Close | dropped 30 seconds after the Close | still connected after 300 seconds; one that answers is closed with 4003 |

The stand-in's answers come from its WebSocket library and say nothing about Cloudflare. On staging, a phone that did read got all 48.0 MB, and a silent socket that got no Close also stayed connected for the 300 seconds. Where Cloudflare keeps the unread bytes was not measured.

One phone that opens the app 50 times a day on a 700 KB office, with 200 changes of 8 KB, uses 1,050 frames and 37 MB. That is 30% of its 3,500 frames. One opening is 16 frames.
