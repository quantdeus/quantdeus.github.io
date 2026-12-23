# QuantDeus Vercel Swarm Dispatcher

Dedicated Vercel runtime for QuantDeus Issue #154.

## Canonical manifesto

Active charter: **Манифест Неонового Горизонта — QuantDeus v4.0**  
Archive: `Dropbox /quantdeus/QuantDeus_Manifest_Neon_Horizon_v4.0.pdf`  
Machine ID: `neon-horizon-v4`

The dispatcher must read GitHub as source of truth and inherit the manifesto through the canonical doctrine and agent registries.

## Project root

When importing `quantdeus/quantdeus.github.io` into Vercel, set:

`Root Directory = vercel-dispatcher`

Suggested Vercel project name:

`quantdeus`

## Endpoint

`GET/POST /api/quantdeus/hourly`

The endpoint is fail-closed and requires:

`Authorization: Bearer $CRON_SECRET`

## Required environment variables

- `CRON_SECRET` — required.
- `QUANTDEUS_GITHUB_TOKEN` — optional for the Telegram bridge's immediate GitHub Actions handoff. If absent or dispatch fails, the webhook returns retryable HTTP 503 so Telegram can redeliver the same update later. It remains required for Vercel-side GitHub mutations such as browser queueing.
- `QUANTDEUS_GITHUB_APP_ID`, `QUANTDEUS_GITHUB_APP_INSTALLATION_ID`, and `QUANTDEUS_GITHUB_APP_PRIVATE_KEY` — required to enable the trusted Office Actions-dispatch tool. Store these as Production environment variables; the private key must be sensitive/encrypted. These values are not currently provisioned automatically.

## Trusted OpenClaw Actions dispatch

The signed hourly Seven of Nine profile receives one dedicated stdio MCP tool: `dispatch_github_workflow`. GitHub MCP remains read-only. The Office route mints a short-lived GitHub App installation token scoped to the `quantdeus/quantdeus.github.io` repository and the `actions: write` permission, then exposes it only to that MCP child process. The workflow runner's own `GITHUB_TOKEN` keeps `actions: read`.

The tool allows at most one dispatch per Office turn and is restricted to:
- `agent-role-cron.yml` — requires a registered agent and an open `coord:task` Issue labeled `coord:active` or `coord:ready`.
- `qa-self-heal.yml` — hourly dispatch is limited to the Actions lane and a verified completed failed run.
- `octet-squad.yml` — requires an open `coord:task` + `squad-b:privileged` Issue.
- `contributor-onboarding.yml` — requires an immutable CEO-authored read-only onboarding Issue with the expected labels.
- `seven-priority-cycle.yml` — no caller-supplied inputs.

No repository contents, Issues, PRs, secrets, or deployment write permissions are granted to the GitHub App token. If the three App environment variables are absent, the dispatch tool is not exposed and the Office must report the missing setup instead of attempting a fallback.

## Current bootstrap behavior

The endpoint:
1. verifies the cron secret;
2. reads the canonical QuantDeus repository;
3. reads open Issues and PRs;
4. returns the current actionable queue;
5. reports `pending_mcp_execution_adapter` rather than pretending execution is complete.

## Hourly scheduling

The canonical execution cadence is GitHub Actions `.github/workflows/quantdeus-hourly-openclaw.yml` at:

`0 * * * *`

GitHub provides the schedule and OIDC identity; the actual agent runtime remains the Vercel-hosted OpenClaw Office. In the unattended hourly lane, GitHub MCP is enforced read-only. Seven of Nine may directly call the one-purpose `dispatch_github_workflow` MCP tool; the workflow runner no longer interprets an agent JSON decision or performs the dispatch itself. The privileged token is short-lived, repository-scoped and Actions-only.

The legacy `/api/quantdeus/hourly` endpoint remains a read/bootstrap surface and must not be mistaken for the execution adapter.

## Telegram boundary\n\nTelegram transport is owned by the GitHub Actions bot and direct Telegram Bot API. The Vercel dispatcher does not need a separate messaging bridge.\n
## Browser execution queue

`POST /api/quantdeus/browser` queues a governance-approved Browser Homunculus task as a GitHub Issue. The actual Chrome session runs in GitHub Actions through `vercel-labs/agent-browser`; GitHub remains the source of truth.

Authentication uses `BROWSER_DISPATCH_SECRET`, falling back to `CRON_SECRET` when a dedicated browser secret is not configured.

Additional optional environment variables:

- `BROWSER_DISPATCH_SECRET` — dedicated bearer secret for the browser queue endpoint.
- `QUANTDEUS_GITHUB_TOKEN` — must be able to create Issues for browser queueing.

Browser credentials are **not** sent through Vercel. Put them in GitHub Actions Secrets (`QD_BROWSER_EMAIL`, `QD_BROWSER_USERNAME`, `QD_BROWSER_PASSWORD`, etc.) and reference only the secret slot name in the task manifest.

See `docs/browser-homunculus.md`.
