# Binary Engine

Binary Engine is a local agent-search service. It ranks sources, extracts stable evidence slices, and serves them through the `agent-search/1` HTTP contract. It can use a local index or a caller-provided search URL; optional public search is disabled by default.

This package is an authorized TypeScript port of an existing implementation. The external benchmark protocol and event identifiers remain unchanged where required for compatibility.

## Windows setup

Install Node.js 22 or newer, Git for Windows, and VS Code. From PowerShell, check:

```powershell
node -v
npm -v
git --version
```

Open PowerShell in this folder and install packages:

```powershell
npm ci --ignore-scripts
npm run setup
npm run typecheck
npm test
```

`npm run setup` verifies the pinned benchmark runner and requires Git Bash at `C:\Program Files\Git\bin\bash.exe`. The browser-backed tests require Microsoft Edge; set `$env:BROWSER_CHANNEL = "chrome"` to use an installed Chrome instead.

## Local smoke check

`MODE=check` only exercises `/find`, `/inspect`, and `/open` locally; it does not run the 55 hosted benchmark tasks. To get the task-progress and score output shown in your screenshot, use `MODE=practice` with the official runner below.

The demo index contains fictional documents and is for local checks only:

```powershell
$env:ENGINE_CMD = "npx tsx server.ts"
$env:PORT = "8787"
$env:MODE = "check"
$env:SEARCH_INDEX = "demo.json"
$env:QUERY = "Freight cutoff"
& "C:\Program Files\Git\bin\bash.exe" --noprofile --norc -c 'export PATH="/usr/bin:/c/PROGRA~1/nodejs:$PATH"; bash .local/run-benchmark.sh'
```

The runner starts the server, exercises `/find`, `/inspect`, and `/open`, then exits. For direct local use, start the server in one terminal:

```powershell
$env:SEARCH_INDEX = "demo.json"
npm start
```

Send JSON `POST` requests to `http://127.0.0.1:8787`. The engine requires the `agent-search/1` contract.

The root `run-benchmark.sh` keeps the runner's default query, `Pine Harbor ferry weekend schedule`. That query is not in the local catalog, so a check needs an index and a matching query. Set these variables in the same PowerShell window:

```powershell
$env:ENGINE_CMD = "npm start"
$env:PORT = "8787"
$env:MODE = "check"
$env:SEARCH_INDEX = ".local/public.json"
$env:QUERY = "Cloudflare Workers paid plan"
& "C:\Program Files\Git\bin\bash.exe" --noprofile --norc -c 'export PATH="/usr/bin:/c/PROGRA~1/nodejs:$PATH"; bash run-benchmark.sh'
```

The `.local/run-benchmark.sh` downloaded by setup is the verified official runner. It also needs `SEARCH_INDEX` and a query answerable from that index in check mode. Use `demo.json` with `QUERY=Freight cutoff` for the fictional demo, or `.local/public.json` with a query from the public catalog.

## Build the public index

Index generation downloads the public sources listed in `catalog.json` and needs internet access. It writes generated files under `.local`, which is excluded from version control:

```powershell
npm run build:index
Test-Path .local\public.json
npm run evidence-check
```

## Hosted 55-task practice benchmark

This creates a hosted practice run and sends the participant name, team name, and contact email to the benchmark service. Set your own values in PowerShell and use the generated index:

```powershell
$env:NAME = "YOUR_NAME"
$env:TEAM_NAME = "YOUR_TEAM_NAME"
$env:EMAIL = "YOUR_EMAIL"
$env:MODE = "practice"
$env:ENGINE_NAME = "Binary Engine"
$env:ENGINE_CMD = "npx tsx server.ts"
$env:PORT = "8787"
$env:SEARCH_INDEX = ".local/public.json"
$env:SEARCH_ENRICH = "1"
& "C:\Program Files\Git\bin\bash.exe" --noprofile --norc -c 'export PATH="/usr/bin:/c/PROGRA~1/nodejs:$PATH"; bash .local/run-benchmark.sh'
```

Keep participant details and private run handles out of logs and source control. Do not start a hosted practice or final run without the team's approval. Hosted scores depend on the benchmark service and cannot be guaranteed by local tests.

## Configuration

- `PORT`: loopback port; defaults to `8787`.
- `SEARCH_INDEX`: optional JSON index file.
- `SEARCH_ENRICH=1`: preview eligible same-origin public results.
- `SEARCH_METRICS=1`: print endpoint counts and warning codes.
- `BROWSER_CHANNEL`: browser channel used for dynamic rendering (`msedge` by default).
- `TAVILY_ENABLED=true`: opt in to public search, with `TAVILY_API_KEY` and exact allowlisted queries in `PUBLIC_QUERIES`. Keep keys local and never forward account data or private benchmark queries.

## Development

```powershell
npm run typecheck
npm test
npm run rehearse
```

The test suite uses synthetic fixtures. Passing local checks is not a prediction of any hosted benchmark score.
