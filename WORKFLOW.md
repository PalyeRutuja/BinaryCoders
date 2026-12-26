# Development workflow

## Setup and verification

Use Node.js 22 or newer and Git Bash on Windows. From PowerShell in this folder:

```powershell
npm ci --ignore-scripts
npm run setup
npm run typecheck
npm test
npm run rehearse
```

Both runners need a query that exists in the selected index. The default `Pine Harbor ferry weekend schedule` query is not present in either local index. For example, set `SEARCH_INDEX=.local/public.json` and `QUERY=Cloudflare Workers paid plan` before running the root `run-benchmark.sh` or verified `.local/run-benchmark.sh` through Git Bash. See [README.md](README.md) for the full PowerShell command.

## Change and test

1. Reproduce an issue with a focused synthetic fixture and identify the first failing endpoint.
2. Fix the relevant search, rendering, date, or evidence-slicing behavior.
3. Run the focused test, then `npm run typecheck`, `npm test`, and `npm run rehearse`.
4. Keep credentials, private benchmark URLs, generated `.local` files, and run handles outside the source archive.

The external runner and `agent-search/1` schema are compatibility dependencies. Keep their required request and event identifiers unchanged. Local test outcomes do not predict hosted scoring.
