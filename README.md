# Adaptive Learning Atlas - GitHub Pages edition

This repository hosts the browser-only edition of Adaptive Learning Atlas at [jivishov.github.io/ai_tutor](https://jivishov.github.io/ai_tutor/).

It accepts one STEM question, creates a deterministic learning route, and guides the learner through an evidence statement and honest self-review. It runs entirely in the browser: there is no account, upload endpoint, database, server process, provider call, environment file, or API key.

## GitHub Pages boundary

GitHub Pages serves static files only. The private, full Atlas application uses a Fastify API for local study storage, attachments, event updates, and optional provider operations; those server capabilities are intentionally not included here. This Pages edition does not represent provider-backed feedback or durable study records.

## Development

```powershell
pnpm install
pnpm dev
```

Build the static artifact with:

```powershell
pnpm build
```

The deployment workflow builds `apps/web/dist` and publishes it to GitHub Pages. It sets the `/ai_tutor/` Vite base path during the remote build.

## Security

Do not commit `.env` files, provider keys, database files, or learner data. The repository `.gitignore` excludes those paths, and the Pages application has no configuration surface for secrets.
