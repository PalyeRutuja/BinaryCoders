# Local evaluation

Run `npm run typecheck`, `npm test`, and `npm run rehearse` from this folder. Browser-backed tests need Microsoft Edge or an installed Chrome selected with `BROWSER_CHANNEL=chrome`. The tests use simulated upstream responses and fictional documents; they do not call the hosted benchmark.

The suite checks the three HTTP endpoints and covers source ranking, role-specific results, HTML and table extraction, dates and amendments, dynamic pages, same-origin session handling, hostile page content, public-search allowlisting, request limits, and concurrent inspections. The rehearsal runs the verified benchmark script against a loopback mock service; it does not create a hosted attempt.

Local pass status only demonstrates that these fixtures and assertions pass. It does not verify the official agent, accepted citations, hidden tasks, live search formats, or a hosted score such as 55/55.
