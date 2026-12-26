"""Local narration recorder.

    python3 booth.py [SCRIPT] [--data DIR] [--port N] [--open]
    python3 booth.py [SCRIPT] [--data DIR] --status    what's recorded, without starting

SCRIPT defaults to the last docs/devlogs/*-narration.md by name. 02-narration.md
keeps its takes in .preview/booth-02.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from pathlib import Path
import argparse, json, os, re, shutil, subprocess, sys, time, wave, webbrowser

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]  # <root>/.agents/skills/narration-booth/scripts
ASSETS = HERE.parent / 'assets'
env = ROOT / '.preview/voice-env/bin/python'
if __name__ == '__main__' and env.exists() and Path(sys.prefix) != env.parent.parent:
    os.execv(str(env), [str(env), *sys.argv])
try:
    from compare import render
except ImportError:
    render = None


def read_script(path):
    lines, chapter, key = {}, None, None
    for n, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
        if line.startswith('## '):
            chapter, key = line[3:], None
        elif match := re.fullmatch(r'(\d+)\. (.+)', line):
            key, text = match.groups()
            if chapter is None:
                sys.exit(f'{path}:{n}: cue {key} comes before the first ## chapter')
            if key in lines:
                sys.exit(f'{path}:{n}: cue {key} is used twice')
            lines[key] = dict(id=key, chapter=chapter, text=text, note='')
        elif line.startswith('*') and key:
            lines[key]['note'] = line.strip('*')
    if not lines:
        sys.exit(f'{path}: no cues. Write them as "01. Text" under a ## chapter')
    return lines


def choices():
    """The selected takes in script order. A cue cut from the script drops out; its takes stay on disk."""
    saved = json.loads(CHOICES.read_text()) if CHOICES.exists() else {}
    return {k: saved[k] for k in lines if k in saved}


def takes(key):
    return sorted(p.name for p in DATA.glob(f'{key}-*.wav'))


def stamp(samples):
    s, ms = divmod(round(samples / 48), 1000)
    m, s = divmod(s, 60)
    return f'00:{m:02}:{s:02},{ms:03}'


def compose(selected, mode):
    if mode == 'Raw':
        captions = raw_preview(selected)
    else:
        mixes, starts, ends = render(DATA, selected)
        with wave.open(str(DATA / 'preview.tmp'), 'wb') as out:
            out.setparams((1, 2, 48000, 0, 'NONE', ''))
            out.writeframes(mixes[mode].tobytes())
        captions = [
            f"{n}\n{stamp(start)} --> {stamp(ends[k])}\n{lines[k]['text']}\n\n"
            for n, (k, start) in enumerate(starts.items(), 1)
        ]
    (DATA / 'preview.tmp').replace(DATA / 'preview.wav')
    (DATA / 'preview.srt').write_text(''.join(captions))
    (DATA / 'edit.json').write_text(json.dumps(
        [dict(cue, file=selected.get(k), processing=mode) for k, cue in lines.items()], ensure_ascii=False, indent=2))


def raw_preview(selected):
    samples, captions = 0, []
    with wave.open(str(DATA / 'preview.tmp'), 'wb') as out:
        out.setparams((1, 2, 48000, 0, 'NONE', ''))
        for key, cue in lines.items():
            if key not in selected:
                continue
            if samples:
                gap = 33600 if previous != cue['chapter'] else 14400
                out.writeframes(bytes(2 * gap))
                samples += gap
            previous = cue['chapter']
            start = samples
            with wave.open(str(DATA / selected[key])) as clip:
                out.writeframes(clip.readframes(clip.getnframes()))
                samples += clip.getnframes()
            captions.append(f"{len(captions)+1}\n{stamp(start)} --> {stamp(samples)}\n{cue['text']}\n\n")
    return captions


class Booth(BaseHTTPRequestHandler):
    def reply(self, data, mime='application/json'):
        if not isinstance(data, bytes):
            data = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def allowed(self):
        return self.headers.get('Host') == host and self.headers.get('Origin', url) == url

    def do_GET(self):
        if not self.allowed():
            return self.send_error(403)
        path = self.path.split('?')[0]
        if path == '/':
            return self.reply((ASSETS / 'index.html').read_bytes(), 'text/html; charset=utf-8')
        if path == '/bear.png':
            return self.reply((ROOT / 'assets/sprites/bear_act__stand.png').read_bytes(), 'image/png')
        if path == '/state':
            return self.reply(dict(lines=[dict(v, takes=takes(k)) for k,v in lines.items()],
                                   selected=choices(), episode=episode, folder=str(DATA), processing=bool(render)))
        if re.fullmatch(r'/(?:\d+-\d+\.wav|preview\.wav|preview\.srt|edit\.json)', path):
            file = DATA / path[1:]
            if file.is_file():
                return self.reply(file.read_bytes(), 'audio/wav' if path.endswith('.wav') else 'text/plain; charset=utf-8')
        self.send_error(404)

    lock = Lock()

    def do_POST(self):
        with self.lock:
            self.save()

    def save(self):
        if not self.allowed() or self.headers.get('X-Booth') != '1':
            return self.send_error(403)
        selected = choices()
        if self.path in ('/compose', '/compose/Drier', '/compose/Light', '/compose/Raw') and selected:
            mode = self.path.split('/')[-1] if self.path != '/compose' else ('Drier' if render else 'Raw')
            if not render and mode != 'Raw':
                return self.send_error(503)
            compose(selected, mode)
            return self.reply(dict(count=len(selected), mode=mode))
        action, _, key = self.path[1:].partition('/')
        size = int(self.headers.get('Content-Length', 0))
        if key not in lines or size > 16_000_000:
            return self.send_error(400)
        body = self.rfile.read(size)
        if action == 'record':
            name = f'{key}-{time.time_ns()}.wav'
            temp = DATA / 'incoming.tmp'
            result = subprocess.run(['ffmpeg','-v','error','-y','-protocol_whitelist','pipe',
                '-i','pipe:0','-t','120','-ac','1','-ar','48000','-f','wav',str(temp)], input=body)
            print('ffmpeg exit_code', result.returncode, flush=True)
            if result.returncode or temp.stat().st_size < 1000:
                return self.send_error(422)
            temp.replace(DATA / name)
            selected.setdefault(key, name)
        elif action == 'choose' and body.decode() in takes(key):
            selected[key] = body.decode()
        elif action == 'skip':
            selected.pop(key, None)
        else:
            return self.send_error(400)
        temp = CHOICES.with_suffix('.tmp')
        temp.write_text(json.dumps(selected, indent=2))
        temp.replace(CHOICES)
        self.reply(selected)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Record narration one cue at a time.')
    parser.add_argument('script', nargs='?', type=Path, help='default: the last docs/devlogs/*-narration.md')
    parser.add_argument('--data', type=Path, help='where takes are kept (default: .preview/booth-<episode>)')
    parser.add_argument('--port', type=int, help='default: 8765, or any free port with --open')
    parser.add_argument('--open', action='store_true', help='open the booth in the default browser')
    parser.add_argument('--status', action='store_true', help="print what's recorded and exit")
    args = parser.parse_args()

    script = args.script or max((ROOT / 'docs/devlogs').glob('*-narration.md'), default=None)
    if not script or not script.is_file():
        sys.exit(f'No narration script at {script or "docs/devlogs/*-narration.md"}')
    lines = read_script(script)
    episode = script.stem.removesuffix('-narration')
    DATA = (args.data or ROOT / f'.preview/booth-{episode}').resolve()
    CHOICES = DATA / 'choices.json'

    if args.status:
        selected = choices()
        print(json.dumps(dict(
            script=str(script), folder=str(DATA), processing=bool(render), cues=len(lines), selected=len(selected),
            unrecorded=[k for k in lines if not takes(k)],
            excluded=[k for k in lines if takes(k) and k not in selected],
        ), ensure_ascii=False, indent=2))
        sys.exit()
    if not shutil.which('ffmpeg'):
        sys.exit('The booth needs ffmpeg to save takes. Try: brew install ffmpeg')

    DATA.mkdir(parents=True, exist_ok=True)
    port = args.port if args.port is not None else 0 if args.open else 8765
    server = ThreadingHTTPServer(('127.0.0.1', port), Booth)
    host = f'127.0.0.1:{server.server_port}'
    url = 'http://' + host
    print(url, DATA, flush=True)
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
