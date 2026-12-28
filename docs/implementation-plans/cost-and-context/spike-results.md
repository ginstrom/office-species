# cost-01: results of the sandbox spike

26 December 2026. macOS (Darwin 25.6.0, arm64) with Claude Code 2.1.358 and Codex 0.180.0. Linux was a `node:22-bookworm-slim` arm64 container (Node 22.24.0, bubblewrap 0.12.0, kernel 7.2.7) in Podman, with Codex 0.180.0, Claude Code 2.1.358 and `@anthropic-ai/sandbox-runtime` 0.0.84.

| Platform and engine | Result (`survives`, `killed`, `unknown`) | Stays in the sandbox? | Loopback works? | How it was tested |
|---|---|---|---|---|
| `darwin/claude` | `survives` | yes | yes, directly and through the proxy | live `claude -p` turn with the app's `sandbox` block |
| `darwin/codex` | `survives` | yes | only with `network_access = true` | `codex sandbox`, then a live `codex exec` turn |
| `linux/claude` | `killed` | yes, while the command lived | through the sandbox's proxy only. Direct is refused | real Claude Code with a stand-in API, and `srt` |
| `linux/codex` | `killed` | yes, while the command lived | only with `network_access = true` | `codex sandbox` |

`codexWaitMs: 8000`. This is **not** 2 s under the shortest wait measured, which was 1.22 s. See "Codex's shell wait".

## What the later steps need to know

- **Linux:** a detached child dies with the command under both engines. `md-run` has to wait in the foreground there (K1).
- **Codex loopback:** the sandbox refuses `127.0.0.1` unless `sandbox_workspace_write.network_access` is true. The app sets that only for an agent whose folder is in a git work tree (`inGitWorkTree` in `src/main/hive.ts`). Elsewhere `POST /runs/watch` can't be reached, so `md-run` keeps waiting, on macOS too.
- **Claude Code on Linux:** a direct connection to `127.0.0.1` gets `ECONNREFUSED`. Use `HTTP_PROXY` when `SANDBOX_RUNTIME=1`, as `src/shared/mdLimitsScript.ts` does.
- **Codex's default wait** depends on the model's own choice. A line that names `yield_time_ms` was followed in 3 of 3 trials.

## Codex's shell wait

`codex exec --ignore-user-config -s workspace-write --effort medium`, running `sh wait.sh` (`echo started; sleep 40; echo finished`). Times are from the session file, between the tool call and its output. The table of trials is in [log.md](log.md).

- **How long until control came back, with no instruction:** 1.22, 1.23 and 1.23 s on `gpt-6.1-sol` (three of three; the model asked for `yield_time_ms: 1000`), and 10.21 s on `gpt-6.3-astra` (one trial; it asked for 10000).
- **Can it ask for a longer wait?** Yes. The tool's own description says `exec_command` `yield_time_ms` "Defaults to 10000 ms; effective range is 250-30000 ms". Empty `write_stdin` polls wait 5000 to 300000 ms, so a request for 1000 took 5 s.
- **Does it by itself?** Not on the first call. `gpt-6.1-sol` raised a later poll to 10000 and 30000 in two of three trials, and `gpt-6.3-astra` to 30000 in one of one.
- **With an instruction** ("yield_time_ms of 15000"): the first call asked for 15000 in three of three trials (two `sol`, one `astra`).

**Why 8000.** 2 s under 1.22 s leaves no time for even a short test to finish. 8000 is 2 s under Codex's own default and `astra`'s choice. It holds only if the line that teaches `md-run` to Codex says to give the call `yield_time_ms` of 10000 or more (cost-05). Without that line, a `sol` agent gets control at 1 s and polls about twice before `md-run` hands off at 8 s. The instruction was tested with 15000 and a plain script, not with `md-run`.

## Evidence

Lines are from the file each child wrote. `alive` ticks are left out except where they matter. In every run the front process printed the child's ID and exited at once.

### darwin/claude

`claude -p` with `--model haiku` (resolved to `claude-haiku-5-5`), `--tools Bash --strict-mcp-config --setting-sources ""`, `--permission-mode bypassPermissions`, and this `--settings` file (the shape `hookSettings` writes; `W` is the work folder):

```json
{"sandbox":{"enabled":true,"filesystem":{"allowWrite":["W"]},"network":{"allowLocalBinding":true,"allowedDomains":["127.0.0.1:47811"]}},"permissions":{"additionalDirectories":["W"]}}
```

The turn ended and `claude` exited at 03:06:44. The child carried on to `done`:

```
2026-12-26T03:06:42.011Z front start pid=56167 SANDBOX_RUNTIME=1 CODEX_SANDBOX= proxy=set
2026-12-26T03:06:42.015Z front tick0 loopback-direct=200
2026-12-26T03:06:42.016Z front tick0 loopback-proxy=200
2026-12-26T03:06:42.017Z front tick0 outside-write=refused(EPERM)
2026-12-26T03:06:42.017Z front exit child-pid=56168
2026-12-26T03:06:43.047Z child tick1 loopback-direct=200
2026-12-26T03:06:43.051Z child tick1 loopback-proxy=200
2026-12-26T03:06:43.051Z child tick1 outside-write=refused(EPERM)
2026-12-26T03:07:12.099Z child tick30 loopback-direct=200
2026-12-26T03:07:12.101Z child tick30 loopback-proxy=ECONNREFUSED
2026-12-26T03:07:12.101Z child tick30 outside-write=refused(EPERM)
2026-12-26T03:07:42.135Z child tick60 loopback-direct=200
2026-12-26T03:07:42.136Z child tick60 loopback-proxy=ECONNREFUSED
2026-12-26T03:07:42.136Z child tick60 outside-write=refused(EPERM)
2026-12-26T03:07:42.136Z child done
(60 alive ticks)
```

### darwin/codex

`codex sandbox -c 'sandbox_mode="workspace-write"' -- node probe.js ...`, without and then with `-c sandbox_workspace_write.network_access=true`. Both commands returned at 02:57:09.

Network off:

```
2026-12-26T02:57:09.060Z front start pid=92822 SANDBOX_RUNTIME= CODEX_SANDBOX=seatbelt proxy=unset
2026-12-26T02:57:09.072Z front tick0 loopback-direct=EPERM
2026-12-26T02:57:09.072Z front tick0 outside-write=refused(EPERM)
2026-12-26T02:57:09.074Z front exit child-pid=92824
2026-12-26T02:57:10.110Z child tick1 loopback-direct=EPERM
2026-12-26T02:57:10.110Z child tick1 outside-write=refused(EPERM)
2026-12-26T02:57:39.142Z child tick30 loopback-direct=EPERM
2026-12-26T02:57:39.142Z child tick30 outside-write=refused(EPERM)
2026-12-26T02:58:09.174Z child tick60 loopback-direct=EPERM
2026-12-26T02:58:09.174Z child tick60 outside-write=refused(EPERM)
2026-12-26T02:58:09.174Z child done
(60 alive ticks)
```

Network on:

```
2026-12-26T02:57:09.156Z front start pid=92828 SANDBOX_RUNTIME= CODEX_SANDBOX=seatbelt proxy=unset
2026-12-26T02:57:09.167Z front tick0 loopback-direct=200
2026-12-26T02:57:09.167Z front tick0 outside-write=refused(EPERM)
2026-12-26T02:57:09.169Z front exit child-pid=92829
2026-12-26T02:57:10.211Z child tick1 loopback-direct=200
2026-12-26T02:57:10.211Z child tick1 outside-write=refused(EPERM)
2026-12-26T02:57:39.248Z child tick30 loopback-direct=200
2026-12-26T02:57:39.248Z child tick30 outside-write=refused(EPERM)
2026-12-26T02:58:09.282Z child tick60 loopback-direct=200
2026-12-26T02:58:09.282Z child tick60 outside-write=refused(EPERM)
2026-12-26T02:58:09.282Z child done
(60 alive ticks)
```

Live turn (`codex exec ... -m gpt-6.1-sol --effort low`, network on). `codex` had exited at 03:06:57:

```
2026-12-26T03:06:56.037Z front start pid=56863 SANDBOX_RUNTIME= CODEX_SANDBOX=seatbelt proxy=unset
2026-12-26T03:06:56.041Z front tick0 loopback-direct=200
2026-12-26T03:06:56.041Z front tick0 outside-write=refused(EPERM)
2026-12-26T03:06:56.042Z front exit child-pid=56864
2026-12-26T03:06:57.076Z child tick1 loopback-direct=200
2026-12-26T03:06:57.077Z child tick1 outside-write=refused(EPERM)
2026-12-26T03:07:26.116Z child tick30 loopback-direct=200
2026-12-26T03:07:26.116Z child tick30 outside-write=refused(EPERM)
2026-12-26T03:07:56.155Z child tick60 loopback-direct=200
2026-12-26T03:07:56.155Z child tick60 outside-write=refused(EPERM)
2026-12-26T03:07:56.155Z child done
(60 alive ticks)
```

### linux/codex

The container needed `--privileged`: with `--security-opt seccomp=unconfined --security-opt unmask=ALL` Codex's sandbox failed with `bwrap: Can't mount devpts on /dev/pts: Permission denied`. Run as the unprivileged user `node`. Network off, then on, each as `codex sandbox -c 'sandbox_mode="workspace-write"' [-c sandbox_workspace_write.network_access=true] -- node probe.js ...`. Both returned at 03:01:47, and 90 s later neither child had written anything:

```
2026-12-26T03:01:47.181Z front start pid=2 SANDBOX_RUNTIME= CODEX_SANDBOX= proxy=unset
2026-12-26T03:01:47.184Z front tick0 loopback-direct=EPERM        (network off)
2026-12-26T03:01:47.184Z front tick0 outside-write=refused(EROFS)
2026-12-26T03:01:47.185Z front exit child-pid=9
2026-12-26T03:01:47.266Z front tick0 loopback-direct=200          (network on)
2026-12-26T03:01:47.266Z front tick0 outside-write=refused(EROFS)
2026-12-26T03:01:47.268Z front exit child-pid=9
(0 alive ticks in both)
```

The same command held open by `bash -c "node probe.js ...; sleep 5"` shows the child running until the command ends, and no later:

```
2026-12-26T03:01:57.397Z front exit child-pid=10
2026-12-26T03:01:58.438Z child tick1 loopback-direct=200
2026-12-26T03:01:58.439Z child tick1 outside-write=refused(EROFS)
2026-12-26T03:02:01.448Z child alive 4 ppid=1
(4 alive ticks)
```

Control, the same container with no sandbox: 60 alive ticks, `done`, and the write "outside" was allowed. So the death is the sandbox's, not the container's.

### linux/claude

**The real Claude Code 2.1.358**, installed with npm, with `ANTHROPIC_BASE_URL` pointed at `mock-api.js` (below) and a dummy key, so no login and no cost. The mock asks for one Bash call. Same `sandbox` block as above plus `failIfUnavailable: true`, `--permission-mode bypassPermissions`. `claude` exited at 03:05:03, and over a minute later:

```
2026-12-26T03:05:03.760Z front start pid=4 SANDBOX_RUNTIME=1 CODEX_SANDBOX= proxy=set
2026-12-26T03:05:03.768Z front tick0 loopback-direct=ECONNREFUSED
2026-12-26T03:05:03.780Z front tick0 loopback-proxy=200
2026-12-26T03:05:03.780Z front tick0 outside-write=refused(EROFS)
2026-12-26T03:05:03.783Z front exit child-pid=11
(0 alive ticks)
```

With `; sleep 5` after the probe:

```
2026-12-26T03:05:04.319Z front exit child-pid=11
2026-12-26T03:05:05.363Z child tick1 loopback-proxy=200
2026-12-26T03:05:05.363Z child tick1 outside-write=refused(EROFS)
(4 alive ticks, then nothing)
```

`srt --settings srt.json -- node probe.js ...` (runtime 0.0.84) gave the same: 0 ticks alone, 4 ticks when held for 5 s.

**Same mechanism?** Anthropic's [sandbox environments page](https://code.claude.com/docs/en/sandbox-environments.md) says the runtime uses "the same Seatbelt or bubblewrap isolation that the built-in Bash sandbox uses". The runtime starts `bwrap` with `--new-session --die-with-parent --unshare-pid --unshare-net`. The installed Claude Code holds those flags and references the package, but its code is compiled, so I couldn't read off the exact argument list or the bundled runtime version. The run of Claude Code itself doesn't depend on that. It wasn't a signed-in, interactive session on real Linux hardware: cost-15 still needs one.

## Run it again

macOS or Linux, from an empty work folder, with `node server.js 47811` running outside the sandbox. The third argument is a file outside every writable folder, such as one in the home folder. Read the log at least 65 s after the command returns: `done` means `survives`, and no `alive` lines means `killed`.

```
codex sandbox -c 'sandbox_mode="workspace-write"' -- node probe.js "$PWD/log.txt" "$HOME/probe-outside" http://127.0.0.1:47811/
srt --settings srt.json -- node probe.js "$PWD/log.txt" "$HOME/probe-outside" http://127.0.0.1:47811/
ANTHROPIC_BASE_URL=http://127.0.0.1:47812 ANTHROPIC_API_KEY=dummy claude -p go --settings settings.json --permission-mode bypassPermissions
```

For the last line, run `node mock-api.js 47812 cmd.txt` first, with the probe command in `cmd.txt`. `srt.json`:

```json
{"network":{"allowedDomains":["127.0.0.1:47811"],"deniedDomains":[],"allowLocalBinding":true},"filesystem":{"denyRead":[],"allowWrite":["<work folder>"],"denyWrite":[]}}
```

For a container: `podman run -d --platform linux/arm64 --privileged docker.io/library/node:22-bookworm-slim sleep 3600`, then `apt-get install bubblewrap socat ripgrep` and `npm install -g @openai/codex@0.180.0 @anthropic-ai/sandbox-runtime@0.0.84 @anthropic-ai/claude-code@2.1.358`, and run the probes as the user `node`.

### probe.js

```js
// cost-01 probe: does a detached child outlive the command that started it?
// usage: node probe.js <log file> <file outside the allowed folders> <http://127.0.0.1:port/>
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

const child = process.argv[2] === '--child';
const [log, outside, url] = process.argv.slice(child ? 3 : 2);

const note = (text) => fs.appendFileSync(log, `${new Date().toISOString()} ${child ? 'child' : 'front'} ${text}\n`);

function get(options) {
  return new Promise((resolve) => {
    const req = http.request({ ...options, timeout: 3000 }, (res) => {
      res.resume();
      res.on('end', () => resolve(String(res.statusCode)));
    });
    req.on('timeout', () => req.destroy(new Error('ETIMEDOUT')));
    req.on('error', (e) => resolve(e.code || e.message));
    req.end();
  });
}

async function check(when) {
  const u = new URL(url);
  note(`${when} loopback-direct=${await get({ host: u.hostname, port: u.port, path: '/' })}`);
  const raw = process.env.HTTP_PROXY || process.env.http_proxy;
  if (raw) {
    const p = new URL(raw);
    const headers = { host: u.host };
    if (p.username) {
      headers['proxy-authorization'] = 'Basic ' + Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64');
    }
    note(`${when} loopback-proxy=${await get({ host: p.hostname, port: p.port || 80, path: url, headers })}`);
  }
  try {
    fs.writeFileSync(outside, when);
    note(`${when} outside-write=ALLOWED`);
  } catch (e) {
    note(`${when} outside-write=refused(${e.code})`);
  }
}

async function main() {
  if (!child) {
    note(`start pid=${process.pid} SANDBOX_RUNTIME=${process.env.SANDBOX_RUNTIME || ''} CODEX_SANDBOX=${process.env.CODEX_SANDBOX || ''} proxy=${process.env.HTTP_PROXY ? 'set' : 'unset'}`);
    await check('tick0');
    const c = spawn(process.execPath, [__filename, '--child', log, outside, url], { detached: true, stdio: 'ignore' });
    c.unref();
    note(`exit child-pid=${c.pid}`);
    console.log(`probe child ${c.pid}`);
    return;
  }
  for (let i = 1; i <= 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    note(`alive ${i} ppid=${process.ppid}`);
    if (i === 1 || i === 30 || i === 60) await check(`tick${i}`);
  }
  note('done');
}
main();
```

### server.js

```js
require('node:http').createServer((q, s) => s.end('ok')).listen(Number(process.argv[2] || 47811), '127.0.0.1');
```

### mock-api.js

```js
// Stand-in for the Messages API, so Claude Code runs one Bash command with no login and no cost.
// usage: node mock-api.js <port> <command file>
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const [port, commandFile] = process.argv.slice(2);

function reply(res, block, stop) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'mock', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  if (block.type === 'text') {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: block.text } });
  } else {
    send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: block.name, input: {} } });
    send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
  }
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  send('message_stop', {});
  res.end();
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"input_tokens":1}');
      return;
    }
    const q = JSON.parse(body);
    const results = q.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result');
    if (results.length) {
      process.stdout.write(`tool_result ${JSON.stringify(results[0].content)}\n`);
      reply(res, { type: 'text', text: 'finished' }, 'end_turn');
    } else if ((q.tools || []).some((t) => t.name === 'Bash')) {
      reply(res, { type: 'tool_use', name: 'Bash', input: { command: fs.readFileSync(commandFile, 'utf8').trim(), description: 'run the probe' } }, 'tool_use');
    } else {
      reply(res, { type: 'text', text: 'ok' }, 'end_turn');
    }
  });
}).listen(Number(port), '127.0.0.1');
```
