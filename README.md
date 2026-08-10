# Adaptive Learning Atlas

Adaptive Learning Atlas is a local, single-user, BYOK learning environment for high-school and early-college mathematics, physics, chemistry, and biology. A deterministic fixture mode supports the complete local V1 without network calls; optional OpenAI operations require the learner's own key and explicit configuration.

## Start locally

```powershell
pnpm install
pnpm data:doctor
$env:ATLAS_DATA_DIRECTORY='E:\path\to\an\explicit\atlas-data-root'
pnpm db:migrate
pnpm dev
```

The web development shell runs at `http://127.0.0.1:4173` and proxies API calls to the loopback server at `http://127.0.0.1:4318`. The production Fastify build serves the client and API from one loopback origin. Use the read-only doctor before adopting any existing archive; adoption is never automatic.

Without a key, the app starts in deterministic **Local fixtures** mode and makes no provider calls. When `OPENAI_API_KEY` is supplied by the deployment environment or in the project-root `.env`, the server keeps it private and starts with **Live OpenAI** selected. A key entered in Settings also switches the current server session to **Live OpenAI** automatically. Pro mode requires a fresh confirmation for each exact operation.

```dotenv
OPENAI_API_KEY=sk-your-key
```

Real provider smoke tests are separate from `pnpm check` and require explicit opt-in:

```powershell
$env:ATLAS_LIVE_OPENAI='1'
$env:OPENAI_API_KEY='...'
pnpm test:live:openai
```

No live-readiness claim is valid when either variable is absent. V1 browser support is Chromium-family browsers. Layout support begins at 768 CSS pixels; mobile layouts below 768 px, hosted accounts, LMS integration, voice, standards alignment, psychometric validation, and efficacy claims are outside V1.

## Deploy the full app on Fly.io

This repository contains the server-backed edition of Atlas. It cannot run on GitHub Pages because it needs the Fastify API and a persistent SQLite data volume. The included `Dockerfile`, `.dockerignore`, and `fly.toml` deploy the full app to Fly.io.

Install and authenticate the Fly CLI, then configure the app from this repository:

```powershell
fly secrets set OPENAI_API_KEY='your-key' --app ai-tutor-atlas
fly deploy --app ai-tutor-atlas
```

Fly stores the key as a deployment secret; never commit it to `.env` or any repository file. Without the secret, the deployment remains usable in deterministic Local fixtures mode. The persistent `/data` volume is declared in `fly.toml`; create or attach its volume before a first deployment if you are deploying under a different Fly application name.

## Verification

```powershell
$env:ATLAS_DATA_DIRECTORY='E:\path\to\a\fresh\release-data-root'
pnpm check
pnpm test:e2e
pnpm release:check
```

`release:check` writes machine-readable evidence to ignored `test-results/release/`. It exits with code 2 while the mandatory 60-case human-review gate is pending; that is an honest external gate, not permission to self-certify cases.

## Source bundle scope

This branch contains the runnable application source, migrations, tests, tool scripts, dependency manifests, and deployment configuration needed to continue development. It intentionally excludes local data, environment files, API keys, logs, plans, and non-code project documentation.
