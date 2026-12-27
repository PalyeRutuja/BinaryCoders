import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createEngine, selectSources } from "./engine.ts";

const contract = "agent-search/1";
const roles = ["finance", "engineering", "security"] as const;
type Role = (typeof roles)[number];

async function readPublicIndex(t) {
  if (!existsSync(".local/public.json")) {
    t.skip("Build .local/public.json to run real-index evaluations");
    return null;
  }
  return JSON.parse(await readFile(".local/public.json", "utf8"));
}

test("real index: one Cloudflare query selects and ranks role-relevant pages", async (t) => {
  const index = await readPublicIndex(t);
  if (!index) return;

  const query = "Cloudflare Workers paid plan";
  const paths: Record<Role, RegExp> = {
    finance: /\/workers\/platform\/pricing\/$/,
    engineering: /\/workers\/platform\/limits\/$/,
    security: /\/workers\/reference\/security-model\/$/,
  };
  const roleEvidence: Record<Role, RegExp> = {
    finance: /finance|billing|fees|pricing/i,
    engineering: /engineering|runtime|cpu|memory|limits/i,
    security: /security|isolation|sandbox/i,
  };
  const expected = Object.fromEntries(
    roles.map((role) => [
      role,
      index.find((row) => paths[role].test(new URL(row.url).pathname)),
    ]),
  ) as Record<Role, (typeof index)[number] | undefined>;
  for (const role of roles)
    assert.ok(expected[role], `Missing indexed ${role} document`);

  const run = createEngine({ index });
  const observations = [];
  for (const role of roles) {
    const selectedUrls = selectSources(index, query, role).map(
      (row) => row.url,
    );
    const reply = await run("/find", { contract, query, role });
    const rankedUrls = reply.results?.map((row) => row.url) || [];
    const firstDocument = index.find((row) => row.url === rankedUrls[0]);
    const firstResultRelevantToRole = Boolean(
      firstDocument &&
      roleEvidence[role].test(
        [firstDocument.title, firstDocument.content].join(" "),
      ),
    );

    assert.ok(selectedUrls.includes(expected[role]!.url));
    assert.equal(rankedUrls[0], expected[role]!.url);
    assert.ok(firstResultRelevantToRole);
    observations.push({
      role,
      selectedCandidateUrls: selectedUrls,
      finalRankedUrls: rankedUrls,
      firstResultRelevantToRole,
    });
  }

  const candidateSetsDiffer =
    new Set(
      observations.map((row) =>
        JSON.stringify([...row.selectedCandidateUrls].sort()),
      ),
    ).size > 1;
  assert.equal(candidateSetsDiffer, false);
  console.log(
    "REAL_INDEX_ROLE_EVALUATION " +
      JSON.stringify({ query, candidateSetsDiffer, observations }),
  );
});

test("real index: finance terminology absent from the query can be filtered out", async (t) => {
  const index = await readPublicIndex(t);
  if (!index) return;

  const pricing = index.find((row) =>
    /\/workers\/platform\/pricing\/$/.test(new URL(row.url).pathname),
  );
  assert.ok(pricing, "Missing indexed Cloudflare pricing document");

  const query = "operating expenditures";
  const selectedUrls = selectSources(index, query, "finance").map(
    (row) => row.url,
  );
  const run = createEngine({
    index,
    transport: async (url) => ({
      status: 200,
      headers: { "content-type": "application/json" },
      text: JSON.stringify([
        { url: pricing.url, title: pricing.title, content: pricing.content },
      ]),
      url,
    }),
  });
  const externalReply = await run("/find", {
    contract,
    query,
    role: "finance",
    source: { search_url: "https://search.example/search" },
  });
  const externalRankedUrls = externalReply.results?.map((row) => row.url) || [];

  assert.ok(
    /pricing|billing|fees|cost/i.test(
      [pricing.title, pricing.content].join(" "),
    ),
    "The indexed document should describe finance-related information",
  );
  assert.ok(!selectedUrls.includes(pricing.url));
  assert.ok(!externalRankedUrls.includes(pricing.url));
  console.log(
    "REAL_INDEX_LEXICAL_GAP " +
      JSON.stringify({
        query,
        relevantIndexedUrl: pricing.url,
        selectedCandidateUrls: selectedUrls,
        externalRankedUrls,
        excludedLocally: true,
        excludedByExternalRanking: true,
      }),
  );
});
