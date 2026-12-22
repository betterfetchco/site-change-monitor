# Site Change Monitor

Monitor pricing pages, changelogs, docs, and competitor websites for real content changes — including JavaScript-rendered and anti-bot-protected pages — with **zero servers**, **zero npm dependencies**, and **Git-backed diffs** powered by [BetterFetch](https://betterfetch.co).

- **Clean Markdown diffs, not noisy HTML:** BetterFetch strips navigation, scripts, and footers (`onlyMainContent: true`) so you only get alerted when real text changes.
- **GitHub Issues & Webhook alerts:** Automatically commits updated snapshots under [`snapshots/`](snapshots/), opens a GitHub Issue with a line-by-line diff preview, or posts to Slack/Discord.
- **0 credits on failures:** Blocked or timed-out fetches never deduct from your balance.

---

## 60-Second Setup (GitHub Actions — No Terminal Required)

1. **Create your copy:** Click **Use this template** (or **Fork**) at the top of this repo.
2. **Add your API key:** Get a free key at [betterfetch.co](https://betterfetch.co) (**1,500 free credits/month**), then add it under **Settings → Secrets and variables → Actions → New repository secret**:
   - `BETTERFETCH_API_KEY` = `bf_live_...`
   - *(Optional)* `ALERT_WEBHOOK_URL` = your Slack or Discord webhook URL
3. **Edit [`sites.json`](sites.json) and run:** Add the URLs you want to watch, then open **Actions → Monitor Websites → Run workflow**.

When a watched page changes, GitHub Actions commits the new Markdown snapshot and opens a GitHub Issue summarizing what changed. Until `BETTERFETCH_API_KEY` is set, each run skips with a notice instead of failing.

---

## Local Quickstart

Requires **Node 24** (pinned in `.nvmrc`; no `npm install` needed).

```bash
# Option A: 1-click browser login (reuses ~/.betterfetch/credentials.json)
npx -y github:betterfetchco/betterfetch-mcp login
node monitor.mjs

# Option B: environment variable or .env file
cp .env.example .env
# add BETTERFETCH_API_KEY=bf_live_... to .env
node monitor.mjs
```

---

## Configuring `sites.json`

Edit [`sites.json`](sites.json) directly on GitHub or locally:

```json
[
  {
    "slug": "stripe-pricing",
    "name": "Stripe Pricing",
    "url": "https://stripe.com/pricing",
    "onlyMainContent": true,
    "render": false
  }
]
```

| Field | Required | Description |
|---|---|---|
| `slug` | Yes | Filename used under `snapshots/<slug>.md` (letters, numbers, hyphens). |
| `name` | Yes | Friendly display name shown in alerts and Job Summary. |
| `url` | Yes | Public URL to monitor. |
| `onlyMainContent` | No | Defaults to `true` (strips nav/header/footer chrome). |
| `render` | No | Set `true` for JS-heavy SPAs that need headless browser rendering. |
| `geo` | No | Optional egress country (`us`, `gb`, `au`) for geo-localized pages. |
| `excludeTags` | No | Optional HTML tags to exclude (e.g. `["aside", "form"]`). |

---

## Credit Math

On BetterFetch's **Free plan (1,500 credits/month, concurrency 3)**:

- **48 pages** monitored **once per day** = up to 1,488 credits/month → **$0/mo**
- **12 pages** monitored **4× per day** = up to 1,488 credits/month → **$0/mo**

Need higher volume or frequency? See plans at [betterfetch.co/dashboard?tab=billing](https://betterfetch.co/dashboard?tab=billing).

## License

MIT
