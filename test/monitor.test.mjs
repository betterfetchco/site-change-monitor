// Unit tests for monitor.mjs. Hermetic: fetch is stubbed, the API key is fake,
// and main() is never called (it reads .env and calls the BetterFetch API).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  loadDotEnv,
  normalizeMarkdown,
  sanitizeSlug,
  scrapeSite,
  sha256,
  summarizeLineDiff,
} from "../monitor.mjs";

const api = { apiKey: "fake-key-for-tests", apiBaseUrl: "https://api.invalid" };

test("sanitizeSlug keeps letters, digits, hyphens and underscores", () => {
  assert.equal(sanitizeSlug("Stripe Pricing"), "stripe-pricing");
  assert.equal(sanitizeSlug("--a/b..c--"), "a-b-c");
  assert.equal(sanitizeSlug("keep_under-score"), "keep_under-score");
});

test("sanitizeSlug rejects a slug with nothing usable", () => {
  assert.throws(() => sanitizeSlug("///"), /Invalid site slug/);
  assert.throws(() => sanitizeSlug(undefined), /Invalid site slug/);
});

test("normalizeMarkdown makes line endings, trailing spaces and blank runs canonical", () => {
  assert.equal(normalizeMarkdown("# Title  \r\n\r\n\r\n\r\nBody\t\r\n"), "# Title\n\nBody\n");
  assert.equal(normalizeMarkdown(""), "\n");
  assert.equal(normalizeMarkdown(null), "\n");
});

test("sha256 returns the hex digest", () => {
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("summarizeLineDiff counts removed and added lines and previews them", () => {
  assert.deepEqual(summarizeLineDiff("a\nb\nc\n", "a\nc\nd\ne\n"), {
    addedCount: 2,
    removedCount: 1,
    preview: "- b\n+ d\n+ e",
  });
});

test("summarizeLineDiff caps the preview at maxLines, half removed and half added", () => {
  const diff = summarizeLineDiff("r1\nr2\nr3", "a1\na2\na3", 4);
  assert.equal(diff.removedCount, 3);
  assert.equal(diff.addedCount, 3);
  assert.equal(diff.preview, "- r1\n- r2\n+ a1\n+ a2");
});

test("loadDotEnv sets unset names from the file and never overrides the environment", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "site-change-monitor-"));
  const names = ["SCM_TEST_PLAIN", "SCM_TEST_QUOTED", "SCM_TEST_KEPT"];
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const name of names) delete process.env[name];
  });
  const file = join(dir, "fixture.env");
  writeFileSync(
    file,
    ["# a comment", "SCM_TEST_PLAIN=plain", 'SCM_TEST_QUOTED="quoted value"', "SCM_TEST_KEPT=from-file", "not a pair", ""].join("\n"),
  );
  process.env.SCM_TEST_KEPT = "from-env";

  loadDotEnv(file);

  assert.equal(process.env.SCM_TEST_PLAIN, "plain");
  assert.equal(process.env.SCM_TEST_QUOTED, "quoted value");
  assert.equal(process.env.SCM_TEST_KEPT, "from-env");
});

test("scrapeSite posts the site to the scrape API and returns normalized Markdown", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return Response.json(
      { success: true, data: { markdown: "# Hi  \r\n", metadata: { title: "Hi", statusCode: 200 } } },
      { headers: { "x-betterfetch-credits-used": "1", "x-betterfetch-credits-remaining": "41" } },
    );
  });

  const result = await scrapeSite({ url: "https://example.com/pricing", render: true, geo: "gb" }, api);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.invalid/api/v1/scrape");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${api.apiKey}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    url: "https://example.com/pricing",
    formats: ["markdown"],
    onlyMainContent: true,
    render: true,
    mode: "generic",
    timeout: 45_000,
    geo: "gb",
  });
  assert.deepEqual(result, {
    ok: true,
    title: "Hi",
    statusCode: 200,
    markdown: "# Hi\n",
    hash: sha256("# Hi\n"),
    creditsUsed: 1,
    creditsRemaining: 41,
  });
});

test("scrapeSite reports exhausted credits on HTTP 402 so the run stops early", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ detail: { error: "Out of credits", upgradeUrl: "https://example.com/upgrade" } }, { status: 402 }),
  );

  assert.deepEqual(await scrapeSite({ url: "https://example.com" }, api), {
    ok: false,
    creditsExhausted: true,
    errorCode: "credits_exhausted",
    error: "Out of credits",
    upgradeUrl: "https://example.com/upgrade",
    creditsUsed: 0,
    creditsRemaining: 0,
  });
});

test("scrapeSite returns the API's error code when a fetch fails", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: false, errorCode: "blocked", error: "Blocked by the site" }, { status: 502 }),
  );

  assert.deepEqual(await scrapeSite({ url: "https://example.com" }, api), {
    ok: false,
    errorCode: "blocked",
    error: "Blocked by the site",
    creditsUsed: 0,
    creditsRemaining: null,
  });
});
