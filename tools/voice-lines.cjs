'use strict';
// The lines the animals say aloud, for sound-tool to record.
//
//   node tools/voice-lines.cjs ja        write audio/voice.ja.jobs.json
//   node tools/voice-lines.cjs --check   is every line recorded as it's written now?
//
// `npm run voice ja` does the first and then records what has changed. A
// language with no voices in audio/voices.toml has nothing to record: its
// animals make their own noises instead.

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const toml = require('toml');
const loadTs = require('../test/load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const { takesOf } = loadTs('src/shared/speech.ts');
const { SPECIES, CONSULTANTS } = loadTs('src/shared/species.ts');

const sha = (data) => createHash('sha256').update(data).digest('hex');
/** The same for the same settings, whatever order they're in. */
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical)}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)}}`
    : JSON.stringify(v));

function readVoices(root = ROOT) {
  const audio = path.join(root, 'audio');
  const { adapter_version, ...voices } = toml.parse(fs.readFileSync(path.join(audio, 'voices.toml'), 'utf8'));
  const settings = toml.parse(fs.readFileSync(path.join(audio, 'audio.toml'), 'utf8')).voice;
  const clips = Object.fromEntries(Object.entries(voices).map(([name, v]) => [name, Object.values(v.clips ?? {}).map((f) => sha(fs.readFileSync(path.join(audio, f))))]));
  return { adapter_version, voices, settings, clips };
}

/** Every line of a language's flavor.json that has an id, and who says it. */
function linesOf(flavor) {
  const found = [];
  for (const part of ['chatter', 'work']) for (const [species, places] of Object.entries(flavor[part] ?? {})) {
    for (const line of Object.values(places).flat()) if (typeof line === 'object') found.push({ species, line });
  }
  return found;
}

/** What to record in one language, and what's wrong with how it's written. */
function voiceJobs(code, flavor, { adapter_version, voices, settings, clips }) {
  const errors = [];
  const jobs = [];
  const ids = new Set();
  for (const { species, line } of linesOf(flavor)) {
    const voice = `${code}_${species}`;
    if (![...SPECIES, ...CONSULTANTS].includes(species)) { errors.push(`${line.id}: one animal has to say it, not "${species}"`); continue; }
    if (!/^[a-z0-9]+(\.[a-z0-9]+)*$/.test(line.id)) errors.push(`${line.id}: an id is small letters and numbers, with dots between`);
    if (ids.has(line.id)) errors.push(`${line.id}: used twice`);
    ids.add(line.id);
    if (!voices[voice]) continue;
    const says = (take) => (typeof line.takes === 'object' ? line.takes[take]?.spoken : undefined) ?? line.spoken ?? line.text;
    takesOf(line).forEach((name, i) => {
      const own = typeof line.takes === 'object' ? line.takes[i] : {};
      const spoken = says(i);
      if (code === 'ja' && /\p{Script=Han}/u.test(spoken)) errors.push(`${name}: the engine guesses at kanji, so give it "spoken" in kana`);
      const job = {
        spoken, voice, voiceTable: voices[voice],
        emotion: own.emotion ?? line.emotion ?? 'neutral', intensity: own.intensity ?? line.intensity ?? 0.5,
        seed: own.seed ?? line.seed ?? createHash('sha256').update(name).digest().readUInt32BE(0)
      };
      jobs.push({ line: name, ...job, hash: sha(canonical({ ...job, clips: clips[voice], settings, adapter_version })).slice(0, 16) });
    });
  }
  return { errors, file: { adapter_version, voice_settings: settings, jobs } };
}

const flavorOf = (code) => JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', code, 'flavor.json'), 'utf8'));

/** What's out of date in one language's recordings. */
function checkVoices(code, registry = readVoices()) {
  const { errors, file } = voiceJobs(code, flavorOf(code), registry);
  const folder = path.join(ROOT, 'src/locales', code, 'voice');
  const manifest = path.join(folder, 'manifest.json');
  const lines = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).lines : {};
  for (const { line, hash } of file.jobs) {
    if (!lines[line] || !fs.existsSync(path.join(folder, `${line}.opus`))) errors.push(`${line}: not recorded`);
    else if (lines[line].hash !== hash) errors.push(`${line}: changed since it was recorded`);
  }
  const wanted = new Set(file.jobs.map((j) => j.line));
  const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.opus')).map((f) => f.slice(0, -5)) : [];
  for (const name of new Set([...Object.keys(lines), ...files])) if (!wanted.has(name)) errors.push(`${name}: recorded, but nobody says it`);
  return { errors, count: file.jobs.length };
}

module.exports = { checkVoices, linesOf, voiceJobs };

if (require.main === module) {
  const [what] = process.argv.slice(2);
  if (what === '--check') {
    let failed = 0;
    for (const code of fs.readdirSync(path.join(ROOT, 'src/locales')).filter((c) => fs.existsSync(path.join(ROOT, 'src/locales', c, 'flavor.json')))) {
      const { errors, count } = checkVoices(code);
      failed += errors.length;
      if (errors.length || count) console.log(`${code}: ${count} recordings, ${errors.length} wrong${errors.map((e) => `\n  ${e}`).join('')}`);
    }
    if (failed) console.error('Record them again with: npm run voice <language>   (on an Apple silicon Mac)');
    process.exit(failed ? 1 : 0);
  }
  if (!what) { console.error('Which language? node tools/voice-lines.cjs ja'); process.exit(1); }
  const { errors, file } = voiceJobs(what, flavorOf(what), readVoices());
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  fs.writeFileSync(path.join(ROOT, 'audio', `voice.${what}.jobs.json`), `${JSON.stringify(file, null, 2)}\n`);
  console.log(`${what}: ${file.jobs.length} recordings wanted`);
}
