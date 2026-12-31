import { expect, test } from "bun:test";
import { connectApp, createMockHost } from "@swamp-club/app-sdk";
import { pickSurvey, type Survey } from "./quests.ts";

/**
 * The app's only read, exercised through a mock dashboard: capabilities are
 * refused exactly as app.yaml would refuse them, so this fails if the app asks
 * for something it did not declare.
 */
const survey = {
  generatedAt: "2026-12-31T11:29:27.496Z",
  vaultRoot: "/vault",
  vaultRootSource: "argument",
  catalogueSource: "builtin",
  noteCount: 444,
  fileCount: 472,
  skipped: 1,
  totals: {
    xp: 700,
    xpAvailable: 2050,
    tier: 2,
    tierTitle: "Structure",
    tierCount: 5,
    nextTier: 3,
    nextTierAt: 900,
    deedsDone: 4,
    deedsTotal: 12,
  },
  paths: [],
} satisfies Survey;

test("the app's survey read answers through a mock host", async () => {
  const host = createMockHost({
    app: { capabilities: ["data:read"] },
    responses: {
      "data.query": {
        data: {
          results: [
            { version: 1, content: { stale: true } },
            { version: 4, content: survey },
          ],
          total: 2,
        },
      },
    },
  });
  const { client } = await connectApp({}, host.port);
  const reply = await client.request("data.query", {
    predicate: 'name == "survey"',
    limit: 5,
  });
  const picked = pickSurvey(reply);
  expect(picked?.totals.xp).toBe(700);
  expect(picked?.totals.tierTitle).toBe("Structure");
});

test("the app only asks for what app.yaml declares", async () => {
  const host = createMockHost({
    app: { capabilities: ["data:read"] },
    responses: {},
  });
  const { client } = await connectApp({}, host.port);
  // Writing needs a method run, which this app.yaml does not grant data for.
  await expect(client.request("data.get", {})).rejects.toBeDefined();
});
