# Binary Engine

Binary Engine is a local agent-search service. It ranks sources, extracts stable evidence slices, and serves them through the `agent-search/1` HTTP contract. It can use a local index or a caller-provided search URL; optional public search is disabled by default. Pipe-delimited table evidence returned by `/open` uses a Markdown header and separator row; incomplete pipe-delimited content is returned as pipe-free text.

The benchmark endpoints stay retrieval-only. A separate `/research` endpoint can search Tavily, extract and rank evidence, and synthesize a cited answer with Gemini or Groq. Its web mode never uses the fictional `demo.json` records as live sources.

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
when using `demo.json` in the browser, search for `Freight cutoff`.

```powershell
$env:ENGINE_CMD = "npm start"
$env:PORT = "8787"
$env:MODE = "check"
$env:SEARCH_INDEX = "demo.json"
$env:QUERY = "Freight cutoff"
& "C:\Program Files\Git\bin\bash.exe" --noprofile --norc -c 'export PATH="/usr/bin:/c/PROGRA~1/nodejs:$PATH"; bash .local/run-benchmark.sh'
```

The runner starts the server, exercises `/find`, `/inspect`, and `/open`, then exits. `npm start` builds the TypeScript frontend bundle and serves it together with the API. Open `http://127.0.0.1:8787` in your browser. The UI calls `/find`, `/inspect`, and `/open` on that same origin.

For direct local use, start the server in one terminal:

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
$env:ENGINE_CMD = "npm start"
$env:PORT = "8787"
$env:SEARCH_INDEX = ".local/public.json"
$env:SEARCH_ENRICH = "1"
& "C:\Program Files\Git\bin\bash.exe" --noprofile --norc -c 'export PATH="/usr/bin:/c/PROGRA~1/nodejs:$PATH"; bash .local/run-benchmark.sh'
```

Keep participant details and private run handles out of logs and source control. Do not start a hosted practice or final run without the team's approval. Hosted scores depend on the benchmark service and cannot be guaranteed by local tests.

## Configuration

- `PORT`: server port; Render supplies it in production and local default is `8787`.
- `HOST`: optional bind host; local default is `127.0.0.1`, production default is `0.0.0.0`.
- `APP_ORIGINS`: optional comma-separated HTTPS origins for custom production domains; Render's `RENDER_EXTERNAL_URL` is allowed automatically.
- `RESEARCH_RATE_LIMIT_PER_HOUR`: production-wide research limit per process; defaults to `30`.
- `API_RATE_LIMIT_PER_MINUTE`: production retrieval limit per process; defaults to `120`.
- `SEARCH_INDEX`: optional JSON index file.
- `SEARCH_ENRICH=1`: preview eligible same-origin public results.
- `SEARCH_METRICS=1`: print endpoint counts and warning codes.
- `SEARCH_TRACE=1`: append sanitized request, retrieval-branch, candidate, result, warning, and error details to `.local/trace.jsonl`. `/inspect` and `/open` response text is truncated to 4,000 characters; `.local/` is gitignored.
- `BROWSER_CHANNEL`: browser channel used for dynamic rendering (`msedge` by default).
- `TAVILY_ENABLED=true`: enable Tavily for `/research`; set `TAVILY_API_KEY` in `.env`. This endpoint accepts arbitrary questions and does not use `PUBLIC_QUERIES`.
- `PUBLIC_QUERIES`: remains an exact-query allowlist for the existing optional public-search fallback used by `/find`; it does not constrain `/research`.

## Live web research and RAG

Create the project-root `.env` from `.env.example` if needed, then edit it locally. The file is ignored by Git:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Set one active provider and its key and model ID. For example, configure Gemini:

```dotenv
TAVILY_ENABLED=true
TAVILY_API_KEY=your_tavily_key
LLM_PROVIDER=gemini
GEMINI_API_KEY=your_gemini_key
GEMINI_MODEL=your_current_gemini_model_id
```

Or configure Groq:

```dotenv
TAVILY_ENABLED=true
TAVILY_API_KEY=your_tavily_key
LLM_PROVIDER=groq
GROQ_API_KEY=your_groq_key
GROQ_MODEL=your_current_groq_model_id
```

Use model IDs currently available to your account; the application deliberately does not pin a possibly stale model name. See [Gemini models](https://ai.google.dev/gemini-api/docs/models) and [Groq models](https://console.groq.com/docs/models). If both providers are configured, the UI can select either. Keys stay in the server process and are never returned by `/health` or sent to the browser. Do not commit or paste keys into source files.

Chunking and retrieval can be adjusted in `.env`: `RAG_CHUNK_SIZE` (default 1200 characters), `RAG_CHUNK_OVERLAP` (default 180 characters), `RAG_CONTEXT_TOKEN_BUDGET` (default 6000 estimated tokens), and `RAG_TOP_K` (default 8). `RESEARCH_LLM_TIMEOUT_MS` controls each Gemini/Groq request (default 25000 ms; accepted range 5000–60000 ms), so stalled model calls fail sooner than the previous 45-second wait. Context and source-attribution counts are returned with each result.

If both providers are configured, the other provider is tried automatically after a model timeout. Set `LLM_FALLBACK_PROVIDER=groq` or `LLM_FALLBACK_PROVIDER=gemini` to choose the fallback explicitly. A successful fallback is identified in the answer warning and usage data; it may incur a second provider request and its associated cost. If only one provider is configured, upstream timeouts return HTTP 504 with an actionable message.

Successful research responses are cached in server memory for up to five minutes (maximum 50 entries), keyed by query, mode, role, provider/model, and RAG settings. Repeating a request during that window avoids Tavily and LLM calls; concurrent identical requests share the same work. Failures are never cached. Cached responses are labeled in the UI, and **Refresh from sources** bypasses the cache. The cache is cleared when the server restarts.

`LLM_PRICING_JSON` is optional. To show cost, provide a JSON pricing table keyed by `provider/model`, containing current input/output prices per million tokens, an HTTPS pricing source, and a `YYYY-MM-DD` `lastUpdated` date. Its shape is:

```json
{"currency":"USD","source":"https://provider.example/pricing","lastUpdated":"YYYY-MM-DD","models":{"gemini/EXACT_MODEL_ID":{"inputPerMillion":0,"outputPerMillion":0}}}
```

Replace the example URL, model ID, date, and zero values with current provider pricing; no prices are built in. If pricing is absent or the selected model has no entry, cost is shown as unavailable. When token usage came from a count API or estimate rather than the generation response's reported usage, the UI labels the cost as estimated. Usage statistics are kept in memory for the current server process only.

Start the app from the project root:

```powershell
npm ci --ignore-scripts
npm run typecheck
npm test
$env:SEARCH_INDEX = ".local/public.json"
npm start
```

Open `http://127.0.0.1:8787`, enter a question, select a configured provider, and choose **Research live web** or **Research local index**. **Search local index** continues to use only the benchmark-compatible retrieval flow.

The live endpoint keeps the original query and can add a small number of comparison/aspect subqueries. It uses Tavily `/search`, deduplicates and ranks public HTTP(S) sources, then calls `/extract` for selected pages. Extracted sections and tables are split into bounded chunks, ranked against the original question, and selected within the configured context budget. The selected chunk text, source IDs, source titles, and URLs are sent to the chosen LLM. The server removes citations that do not match returned source IDs and resolves valid IDs to source URLs. Tavily errors are explicit; no demo-index fallback is used in web mode.

The research response includes retrieved chunks, source metadata, Tavily API-call counts, provider/model, citations, and only images/tables/charts returned or extracted from the selected sources. Charts are generated only from numeric table rows. Provider-reported prompt/completion usage is preferred; Gemini's token-count endpoint is used if its response has no usage metadata, while other missing usage is clearly marked as an estimate. Cost is calculated only from the optional configured pricing table, separately from Tavily API calls.

Research API:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/find` | Existing benchmark-compatible source retrieval |
| `POST` | `/inspect` | Existing evidence outline |
| `POST` | `/open` | Existing evidence extraction |
| `POST` | `/research` | Live Tavily or local-index RAG answer; optional `forceRefresh: true` bypasses the response cache |
| `GET` | `/health` | Provider/index configuration status; no keys returned |
| `GET` | `/usage` | Current-process token, cost, latency, search, and chunk totals |

Example long-query request from PowerShell:

```powershell
$body = @{
  query = "Compare the latest electric vehicle battery technologies, their energy density, charging speed, and costs."
  mode = "web"
  role = "research"
} | ConvertTo-Json -Compress
Invoke-RestMethod -Uri "http://127.0.0.1:8787/research" -Method Post -ContentType "application/json" -Body $body
```

Use `mode = "local-index"` to use `SEARCH_INDEX` instead of Tavily. Local results retain their `local-index` provenance; fictional `.example` index entries are explicitly warned about. Both modes still require the configured LLM provider to synthesize an answer.

Automated provider tests use mocked HTTP responses. A successful mock test does not confirm that your account's API keys, model access, quotas, or current provider availability work; run a live query only after configuring your own keys.

## Render deployment

Deploy this as a **Web Service**, not a Static Site. Push the production changes to GitHub first, then in Render select **New + → Web Service**, connect the repository and branch, and use:

| Setting | Value |
| --- | --- |
| Root Directory | `.` when `package.json` is at the repository root |
| Runtime | Node |
| Build Command | `npm ci --include=dev && npm run build:frontend` |
| Start Command | `npm run start:server` |
| Health Check Path | `/health` |

In **Environment**, add `NODE_ENV=production`, `TAVILY_ENABLED=true`, `TAVILY_API_KEY`, `LLM_PROVIDER` (`gemini` or `groq`), and the corresponding provider key and model (`GEMINI_API_KEY`/`GEMINI_MODEL` or `GROQ_API_KEY`/`GROQ_MODEL`). Add optional `LLM_FALLBACK_PROVIDER` if desired. Enter secret values directly in Render; do not upload `.env` or commit it. Render supplies `PORT` and `RENDER_EXTERNAL_URL`; the server binds to `0.0.0.0` in production. For a custom domain, add its exact HTTPS origin to `APP_ORIGINS` as a comma-separated value.

The production API accepts same-origin requests for the Render URL and configured custom domains. Research is capped at 30 requests per hour per running process by default; retrieval endpoints are capped at 120 requests per minute. Override these with `RESEARCH_RATE_LIMIT_PER_HOUR` and `API_RATE_LIMIT_PER_MINUTE`. These in-memory global limits reset on restart and apply per process/instance; they are a demo safeguard, not account-level authentication. Set provider-side spending limits as well.

If `SEARCH_INDEX` is set, its JSON file must be present in the deployed repository at that path. Generated files under `.local/` are ignored by Git; don’t point Render to a local-only file. Live web research can run without a local index.

After deployment, open the Render URL and confirm `/health` returns `ok: true`, then submit a live-web query. A free service may start slowly after idle time. If deployment fails, check Render’s build and runtime logs before changing provider keys.

## Development

```powershell
npm run typecheck
npm test
npm run rehearse
```

The test suite uses synthetic fixtures. Passing local checks is not a prediction of any hosted benchmark score.
