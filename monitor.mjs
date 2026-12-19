#!/usr/bin/env node
/**
 * Site Change Monitor powered by BetterFetch (zero dependencies, Node 24; see .nvmrc).
 *
 * Fetches each URL in sites.json as clean Markdown via POST /api/v1/scrape,
 * compares against snapshots/<slug>.md, updates snapshots/manifest.json,
 * writes a GitHub Actions Job Summary, and optionally opens a GitHub Issue
 * or pings a Slack/Discord webhook when content changes.
 */

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const SITES_PATH = resolve(ROOT, "sites.json");
const SNAPSHOTS_DIR = resolve(ROOT, "snapshots");
const MANIFEST_PATH = join(SNAPSHOTS_DIR, "manifest.json");

export function loadDotEnv(filePath = join(ROOT, ".env")) {
  if (!existsSync(filePath)) return;
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

export function resolveApiKey() {
  const fromEnv = process.env.BETTERFETCH_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  const credFile = join(homedir(), ".betterfetch", "credentials.json");
  if (!existsSync(credFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(credFile, "utf8"));
    return typeof parsed?.apiKey === "string" && parsed.apiKey.trim()
      ? parsed.apiKey.trim()
      : null;
  } catch {
    return null;
  }
}

export function sanitizeSlug(slug) {
  const clean = String(slug || "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!clean) throw new Error(`Invalid site slug: ${JSON.stringify(slug)}`);
  return clean;
}

export function normalizeMarkdown(md) {
  return String(md || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}

export function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function summarizeLineDiff(beforeText, afterText, maxLines = 16) {
  const beforeLines = beforeText.split("\n");
  const afterLines = afterText.split("\n");
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);

  const removed = beforeLines.filter((l) => l.trim() && !afterSet.has(l));
  const added = afterLines.filter((l) => l.trim() && !beforeSet.has(l));

  const preview = [
    ...removed.slice(0, Math.floor(maxLines / 2)).map((l) => `- ${l}`),
    ...added.slice(0, Math.ceil(maxLines / 2)).map((l) => `+ ${l}`),
  ];

  return {
    addedCount: added.length,
    removedCount: removed.length,
    preview: preview.join("\n"),
  };
}

export async function scrapeSite(site, { apiKey, apiBaseUrl, timeoutMs = 45_000 }) {
  const payload = {
    url: site.url,
    formats: ["markdown"],
    onlyMainContent: site.onlyMainContent ?? true,
    render: Boolean(site.render),
    mode: "generic",
    timeout: timeoutMs,
    ...(site.geo ? { geo: site.geo } : {}),
    ...(Array.isArray(site.excludeTags) && site.excludeTags.length
      ? { excludeTags: site.excludeTags }
      : {}),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(`${apiBaseUrl}/api/v1/scrape`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "X-Betterfetch-Client": "starter/site-change-monitor",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs + 15_000),
    });

    if (resp.status === 429 && attempt === 0) {
      const retryAfter = Math.min(30, Math.max(2, Number(resp.headers.get("retry-after")) || 5));
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      continue;
    }

    const body = await resp.json().catch(() => ({ success: false, error: `HTTP ${resp.status}` }));
    const creditsUsed = Number(resp.headers.get("x-betterfetch-credits-used") ?? body.creditsUsed ?? 0);
    const creditsRemainingHeader = resp.headers.get("x-betterfetch-credits-remaining");
    const creditsRemaining =
      creditsRemainingHeader !== null
        ? Number(creditsRemainingHeader)
        : typeof body.creditsRemaining === "number"
          ? body.creditsRemaining
          : null;

    if (resp.status === 402) {
      const detail = body.detail ?? body;
      return {
        ok: false,
        creditsExhausted: true,
        errorCode: "credits_exhausted",
        error: detail.error || "Credit balance exhausted",
        upgradeUrl: detail.upgradeUrl || "https://betterfetch.co/dashboard?tab=billing",
        creditsUsed: 0,
        creditsRemaining: 0,
      };
    }

    if (!resp.ok || !body.success) {
      return {
        ok: false,
        errorCode: body.errorCode || `http_${resp.status}`,
        error: body.error || body.detail || `Request failed (HTTP ${resp.status})`,
        creditsUsed,
        creditsRemaining,
      };
    }

    const markdown = normalizeMarkdown(body.data?.markdown ?? "");
    return {
      ok: true,
      title: body.data?.metadata?.title ?? null,
      statusCode: body.data?.metadata?.statusCode ?? null,
      markdown,
      hash: sha256(markdown),
      creditsUsed,
      creditsRemaining,
    };
  }

  return { ok: false, errorCode: "rate_limited", error: "Rate limited after retry", creditsUsed: 0, creditsRemaining: null };
}

async function runPool(items, concurrency, worker) {
  const results = Array.from({ length: items.length });
  let cursor = 0;
  let stopEarly = false;

  async function next() {
    while (!stopEarly) {
      const idx = cursor++;
      if (idx >= items.length) return;
      const res = await worker(items[idx], idx);
      results[idx] = res;
      if (res?.creditsExhausted) {
        stopEarly = true;
        return;
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

async function sendWebhookAlerts(webhookUrl, changes) {
  if (!webhookUrl || changes.length === 0) return;
  const lines = changes.map(
    (c) => `• ${c.name} (${c.url}) — +${c.diff.addedCount} / -${c.diff.removedCount} lines`
  );
  const text = `BetterFetch Site Change Monitor detected ${changes.length} change(s):\n${lines.join("\n")}`;
  const resp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, content: text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) {
    console.warn(`Alert webhook returned HTTP ${resp.status}`);
  }
}

async function openGithubIssue(changes) {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repo = process.env.GITHUB_REPOSITORY?.trim();
  if (!token || !repo || process.env.OPEN_GITHUB_ISSUE !== "true" || changes.length === 0) {
    return;
  }

  const title =
    changes.length === 1
      ? `Change detected: ${changes[0].name}`
      : `Changes detected on ${changes.length} monitored sites`;

  const sections = changes.map((c) => {
    const block = c.diff.preview ? `\n\`\`\`diff\n${c.diff.preview}\n\`\`\`\n` : "";
    return `### [${c.name}](${c.url})\n\nSnapshot: \`snapshots/${c.slug}.md\` (+${c.diff.addedCount} / -${c.diff.removedCount} lines)\n${block}`;
  });

  const resp = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "betterfetch-site-change-monitor",
    },
    body: JSON.stringify({
      title,
      body: `Detected by BetterFetch Site Change Monitor at ${new Date().toISOString()}.\n\n${sections.join("\n")}`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    console.warn(`GitHub Issue creation failed (HTTP ${resp.status})`);
  }
}

function writeJobSummary(records, { creditsUsed, creditsRemaining }) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const rows = records.map((r) => {
    const state = !r.ok
      ? `Error: ${r.errorCode}`
      : r.status === "changed"
        ? `Changed (+${r.diff.addedCount} / -${r.diff.removedCount})`
        : r.status === "new"
          ? "Initial snapshot"
          : "Unchanged";
    return `| [${r.name}](${r.url}) | \`snapshots/${r.slug}.md\` | ${state} |`;
  });

  const md = [
    "## Site Change Monitor Run",
    "",
    "| Site | Snapshot | Result |",
    "|---|---|---|",
    ...rows,
    "",
    `**Credits used:** ${creditsUsed}` +
      (creditsRemaining !== null ? ` · **Remaining:** ${creditsRemaining}` : ""),
    "",
  ].join("\n");

  appendFileSync(summaryPath, md, "utf8");
}

export async function main() {
  loadDotEnv();

  const apiKey = resolveApiKey();
  if (!apiKey) {
    console.error(
      "Missing BETTERFETCH_API_KEY. Set it in .env, GitHub Secrets, or run `npx -y github:betterfetchco/betterfetch-mcp login`."
    );
    process.exitCode = 1;
    return;
  }

  const apiBaseUrl = (process.env.BETTERFETCH_API_URL || "https://betterfetch.co").replace(/\/$/, "");
  const concurrency = Math.max(1, Math.min(10, Number(process.env.BETTERFETCH_CONCURRENCY) || 3));
  const sites = JSON.parse(readFileSync(SITES_PATH, "utf8"));

  mkdirSync(SNAPSHOTS_DIR, { recursive: true });
  const checkedAt = new Date().toISOString();
  let totalCreditsUsed = 0;
  let lastCreditsRemaining = null;

  console.log(`Checking ${sites.length} site(s) via ${apiBaseUrl} (concurrency=${concurrency})...`);

  const rawResults = await runPool(sites, concurrency, async (site) => {
    try {
      return await scrapeSite(site, { apiKey, apiBaseUrl });
    } catch (err) {
      return {
        ok: false,
        errorCode: "network_error",
        error: err instanceof Error ? err.message : String(err),
        creditsUsed: 0,
        creditsRemaining: null,
      };
    }
  });

  const records = [];
  const changes = [];

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    const slug = sanitizeSlug(site.slug);
    const snapshotPath = join(SNAPSHOTS_DIR, `${slug}.md`);
    const res = rawResults[i] ?? {
      ok: false,
      errorCode: "skipped",
      error: "Skipped after credit exhaustion",
      creditsUsed: 0,
      creditsRemaining: 0,
    };

    totalCreditsUsed += res.creditsUsed ?? 0;
    if (typeof res.creditsRemaining === "number") {
      lastCreditsRemaining = res.creditsRemaining;
    }

    if (!res.ok) {
      console.warn(`  ✗ ${site.name}: [${res.errorCode}] ${res.error}`);
      if (res.creditsExhausted) {
        console.error(`Credits exhausted. Upgrade at ${res.upgradeUrl}`);
      }
      records.push({
        slug,
        name: site.name,
        url: site.url,
        ok: false,
        status: "error",
        errorCode: res.errorCode,
        error: res.error,
        checkedAt,
      });
      continue;
    }

    const hadPrevious = existsSync(snapshotPath);
    const previousText = hadPrevious ? readFileSync(snapshotPath, "utf8") : "";
    const previousHash = hadPrevious ? sha256(normalizeMarkdown(previousText)) : null;

    let status = "unchanged";
    let diff = null;
    if (!hadPrevious) {
      status = "new";
      writeFileSync(snapshotPath, res.markdown, "utf8");
      console.log(`  + ${site.name}: saved initial snapshot (snapshots/${slug}.md)`);
    } else if (previousHash !== res.hash) {
      status = "changed";
      diff = summarizeLineDiff(normalizeMarkdown(previousText), res.markdown);
      writeFileSync(snapshotPath, res.markdown, "utf8");
      console.log(`  ! ${site.name}: CHANGED (+${diff.addedCount} / -${diff.removedCount} lines)`);
    } else {
      console.log(`  ✓ ${site.name}: unchanged`);
    }

    const record = {
      slug,
      name: site.name,
      url: site.url,
      ok: true,
      status,
      title: res.title,
      statusCode: res.statusCode,
      sha256: res.hash,
      diff,
      checkedAt,
    };
    records.push(record);
    if (status === "changed") {
      changes.push(record);
    }
  }

  writeFileSync(
    MANIFEST_PATH,
    JSON.stringify(
      {
        checkedAt,
        creditsUsed: totalCreditsUsed,
        creditsRemaining: lastCreditsRemaining,
        sites: records.map(({ diff: _diff, ...rest }) => rest),
      },
      null,
      2
    ) + "\n",
    "utf8"
  );

  await sendWebhookAlerts(process.env.ALERT_WEBHOOK_URL?.trim(), changes);
  await openGithubIssue(changes);
  writeJobSummary(records, {
    creditsUsed: totalCreditsUsed,
    creditsRemaining: lastCreditsRemaining,
  });

  console.log(
    `Done. ${records.filter((r) => r.ok).length}/${records.length} checked · ` +
      `${changes.length} changed · ${totalCreditsUsed} credit(s) used` +
      (lastCreditsRemaining !== null ? ` · ${lastCreditsRemaining} remaining` : "")
  );

  if (records.every((r) => !r.ok)) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
