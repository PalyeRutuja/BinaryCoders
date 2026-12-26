# Local and hosted practice

Run all commands from this folder. Install the packages, verify the official runner, and run the local checks before considering a hosted attempt:

```powershell
npm ci --ignore-scripts
npm run setup
npm run typecheck
npm test
npm run rehearse
```

The synthetic tests and rehearsal do not contact hosted tasks and do not predict a hosted score. A hosted run uses the benchmark's required protocol and consumes a team attempt. Coordinate with the team and follow the current event rules before starting one.

## Public index

`npm run build:index` downloads the public sources listed in `catalog.json`, parses HTML and PDF content, and writes `.local/public.json`. The catalog is a finite public collection, not a general web search provider. Generated snapshots, downloaded documents, private runner output, and credentials are not part of the source archive.

If a download fails, `npm run build:index -- --resume --reuse` retries missing sources from the partial snapshot. `npm run build:index -- --extend --reuse` keeps the existing index and adds catalog entries. Use `npm run evidence-check` to check source coverage and first-opened evidence.

## Run a practice attempt

Use your own approved participant details. Keep the resume handle and result URL private. The root `.local/run-benchmark.sh` is created and validated by `npm run setup`.

In PowerShell, set `NAME`, `TEAM_NAME`, `EMAIL`, `MODE=practice`, `ENGINE_NAME=Binary Engine`, `ENGINE_CMD=npx tsx server.ts`, and `SEARCH_INDEX=.local/public.json`; then launch the runner with Git Bash as shown in [README.md](README.md). Do not use `demo.json` for hosted runs. Resume an interrupted attempt with its existing private handle instead of starting a replacement.

Optional Tavily discovery is disabled by default. Only enable it for exact allowlisted public queries, after reviewing the data-sharing implications. Never send account cookies, private URLs, seeded queries, or run handles to a public provider.
