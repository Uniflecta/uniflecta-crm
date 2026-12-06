# Uniflecta CRM

Universal and flexible CRM built on Uniflecta standards

## Workspace

This repository uses pnpm workspaces and requires Node.js 22 or newer.

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

Run the web application and API service together with:

```bash
pnpm dev
```

The initial workspace contains:

- `apps/web`: Next.js browser application;
- `apps/service`: Fastify modular monolith;