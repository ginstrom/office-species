# What comes from upstream

The harness is [Munder Difflin](https://github.com/HarnessMD/munder-difflin), by Chaitanya Giri and its contributors. We import a filtered copy and merge their changes as they make them.

| | |
|---|---|
| Imported | [`979d1cfbf935`](https://github.com/HarnessMD/munder-difflin/commit/979d1cfbf935fe99e962d1cb1165cf6c83fe5693), version 0.6.1 |
| Last checked | [`7f37097e76a4`](https://github.com/HarnessMD/munder-difflin/commit/7f37097e76a4), on 2026-12-26. Nothing in it gets through the filter |
| License | MIT, with parts from [the-office](https://github.com/shahar061/the-office) under ISC. Both notices are in [LICENSE-UPSTREAM](LICENSE-UPSTREAM) |

## Merging their latest version

```sh
node tools/upstream/sync.cjs      # adds one commit to the upstream branch
git merge upstream
```

Then update the commit above, run the tests, and push both branches. The `upstream` branch holds only filtered snapshots. Don't commit anything else to it: it's what lets Git work out who changed what.

The sync stops if upstream adds a binary file we haven't looked at. Find out where the file came from. If we may share it, add it to `KNOWN_BINARIES` in the filter and to [assets/LICENSES.json](assets/LICENSES.json). If we may not, exclude it.

## What the filter does

[tools/upstream/filter.cjs](tools/upstream/filter.cjs) has the details.

**It lets in only the paths on its list.** A folder that upstream adds stays out until someone here has looked at it.

**It keeps out the art.** Upstream's tilesets are by LimeZu and are used there under a licence that doesn't let us pass them on. That goes for the maps drawn with them too. Deleting a file later wouldn't help, because it would still be in the history, so it never goes in. `tools/check-licenses.cjs` looks for these files in every commit on every branch.

**It keeps out the parts that talk to upstream.** These are the analytics, the settings card and the model list that the app fetches. We have our own `src/main/analytics.ts` and `src/main/modelCatalog.ts` in their place. They do nothing, but they let upstream's calls to them stay as they are, so those lines don't conflict.

**It keeps out the people.** Upstream draws its staff in code, in `portraitArt.ts` and `costumes.ts`. Ours are PNGs, so those two files and their tests stay out. `castRoster.ts` and `cast.ts` keep upstream's names but are ours inside, so expect to resolve a conflict there by keeping our side.

**It changes the name.** Doing that by hand on `main` would mean a conflict every time upstream edited a line with its name in it. Some names stay:

- Credits, copyright lines and issue links, which have to stay true
- `munder-difflin/hire@1`, the hire file format, so that a shared file works in both apps
- `window.cth` and the `md-` prefixes, which only the code sees

**It moves the translations.** Upstream keeps them in `src/renderer/src/i18n/locales/ja.json`, and we keep them in `src/locales/ja/app.json`. The filter puts each one in our place, so a merge finds the right file. After a sync, run `npm run check:locales`: it lists new English that has no Japanese, and new text written straight into the code.

## Changing upstream's code

Put new things in new files where you can. `src/renderer/src/theme/floor.ts` has our whole office, and upstream's scene reads it from a few lines. Every line we edit in one of their files is one that may conflict later.
