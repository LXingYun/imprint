# Imprint

An opinionated, editorial-meets-industrial self-hosted publication suite sharing one unified print & precision-instrument design system (`packages/design`).

## Sister Publications

- **`apps/desk`** — **Imprint Desk**: A single-screen browser startpage and Homelab cockpit featuring a three-stage elastic viewport layout, horizontal precision telemetry band, inline per-service live metrics (auto-collapsing to defend single-screen fit with one-click overflow breakout), visual Web GUI editor, public-WAN stealth passphrase gate, and optional in-place AI agent workspace.
- **`apps/site`** — **Public Monograph** *(planned)*: Long-form essays and project showcase sharing `@imprint/design`.

## Quick Start

```bash
cp .env.example .env
pnpm install
pnpm dev
```

Or build & run with Docker Compose:

```bash
cp .env.example .env
docker compose up -d --build
```

## Architecture Highlights

- **Zero Secrets in Git**: All service endpoints, credentials, and personal bookmarks live in `.env` and SQLite (`data/imprint.db`). Run `pnpm audit:privacy` before publishing.
- **Least-Privilege Telemetry**: Optional host hardware metrics (fan PWM, disk array health, container inventory) are ingested from a read-only JSON snapshot produced by a host timer — the web container never needs SSH keys or a Docker socket.
- **Stealth Public Gate**: Trusted LAN / Tailscale networks load directly with zero login friction. Public reverse-proxy visitors only see the masthead and web search bar until unlocked with a passphrase (30-day `HttpOnly` cookie, rate-limited, strict `TRUSTED_PROXY_IPS` validation).
