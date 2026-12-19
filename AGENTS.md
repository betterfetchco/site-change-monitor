<!-- engineering-standard v1: AGENTS.md -->
# Site Change Monitor

## What this is

A public starter from Better Fetch that people copy into their own GitHub
account. `monitor.mjs`, a Node script with no dependencies, fetches each page in
`sites.json` as Markdown through the BetterFetch scrape API, compares it with
the snapshot in `snapshots/`, and reports changes in the job summary, a GitHub
issue or a Slack or Discord webhook. Each copy runs it daily in GitHub Actions
(`monitor.yml`) with its own `BETTERFETCH_API_KEY` secret, or on a laptop with
`node monitor.mjs`. Nothing is deployed. This repo
(betterfetchco/site-change-monitor) has no key set, so its scheduled run skips
with a notice.

- `monitor.mjs`: the monitor; it exports the helpers the tests call.
- `sites.json`: the pages to watch (README, "Configuring sites.json").
- `snapshots/`: the last Markdown of each page and `manifest.json`; the
  scheduled run commits them.
- `test/`: `node:test` suites, including the guards for the project rules below.
- `.github/workflows/`: `ci.yml` (verify, audit, secret scan) and `monitor.yml`
  (the daily run).

## Commands

- Verify: `npm run verify`. CI runs exactly this as its Verify step, and every
  change must pass it before a PR. It runs `npm run lint` (oxlint), then
  `npm test` (`node --test`). It is hermetic: no network, secrets or real
  database (the tests stub `fetch`, use a fake API key and never call `main()`,
  which reads `.env` and calls the API).
- Install: `npm ci`, from the lockfile only. Only lint needs it: oxlint is the
  one devDependency, and the monitor itself runs without an install.
- Run locally: `node monitor.mjs`, with `BETTERFETCH_API_KEY` in the
  environment or `.env`, or with `~/.betterfetch/credentials.json` from
  `npx -y github:betterfetchco/betterfetch-mcp login`. A real run spends
  BetterFetch credits and rewrites `snapshots/`.

## Project rules

Each rule names the gate that fails when the rule is broken.

- Toolchain pins agree everywhere: `.nvmrc` (24.24.0), package.json `engines`
  (`>=24.24.0 <25`) and `packageManager` (`npm@11.21.3`, the npm bundled with
  that Node), and both workflows read `node-version-file: .nvmrc`. There is no
  Dockerfile. Gates: `scripts/standard-check.sh` from the engineering standard
  (package.json and `ci.yml`), and `test/guards.test.mjs` (every workflow).
- Lint findings are fixed in code. A rule that is wrong for this repo is turned
  off in `.oxlintrc.json` with a reason beside it. Correctness and suspicious
  rules are errors, warnings fail, and unused disable directives fail. oxlint
  has no `noInlineConfig`, so `test/guards.test.mjs` fails on any inline
  disable or `@ts-` suppression comment in code. Gates: `npm run lint` and
  `npm test`.
- The monitor has no runtime dependencies: `monitor.mjs` imports only `node:`
  built-ins and package.json has no `dependencies`, so a copy runs with plain
  `node`. Gate: `test/guards.test.mjs`.
- Env: users set the names in `.env.example` (`BETTERFETCH_API_KEY`,
  `ALERT_WEBHOOK_URL`, `BETTERFETCH_CONCURRENCY`); the workflow and GitHub
  Actions set `GITHUB_TOKEN`, `OPEN_GITHUB_ISSUE`, `GITHUB_REPOSITORY` and
  `GITHUB_STEP_SUMMARY`; `BETTERFETCH_API_URL` points the script at another API
  host. A new name a user sets goes in `.env.example` and the README. Gate:
  review (there is no env check; S10 is not part of tier T0).
- `monitor.yml` skips with a notice, rather than failing, while
  `BETTERFETCH_API_KEY` is unset, because this public repo has no key. Gate:
  the daily Monitor Websites run on main, which turns red if it fails.

## Deploying

This repo is not deployed. There is no release step either: a copy made from
it takes `main` as it is, so `main` stays green.

## Database

This repo has no database. Snapshots are files in git.

## Working here

- Branch from `origin/main`. Land changes through a PR whose "All required
  checks" passed, squash-merged.
- No inline lint or type suppressions (`eslint-disable`, `@ts-ignore`,
  `# noqa`, `# type: ignore`, `swiftlint:disable`, `#pragma warning disable`);
  fix the code, or change the config with a reason.
- Secrets never enter git: `.env*` files are ignored except `.env.example`,
  and gitleaks scans every commit on every branch in CI. Never print or paste a
  secret value.
- The repo is public, and every copy inherits what is in it, including this
  file, `ci.yml` and `dependabot.yml`. Keep `sites.json` and `snapshots/` as
  harmless examples.
- Don't run `node monitor.mjs` with a real key to try a change: it spends
  credits, rewrites `snapshots/` and, with `OPEN_GITHUB_ISSUE=true` and a
  `GITHUB_TOKEN`, opens issues. The tests cover the logic without the network.
- With the key set, `monitor.yml` pushes snapshot commits straight to `main`
  as github-actions[bot]. A ruleset that requires pull requests on `main`
  rejects that push unless GitHub Actions may bypass it.

## Standard

This repo follows [engineering standard v1](https://github.com/PaulCrossland1/engineering-standard)
at tier **T0**. Waivers: S1 (private remote): the repo is public on purpose,
as a starter people copy.
