# cockpit

The Next.js console for atlas-agent-kit. See the top-level `README.md` and `docs/ARCHITECTURE.md`.

```bash
pnpm install --frozen-lockfile
pnpm test         # vitest
pnpm lint         # eslint (0 errors, warnings only)
pnpm build
pnpm start        # production, http://127.0.0.1:8444
pnpm dev          # development, http://127.0.0.1:8445
```

State lives under `ATLAS_HOME` (default: the parent directory of `cockpit/`). Run commands from this directory, or set `ATLAS_HOME` explicitly.

If the `pnpm` shim on your machine is broken, `npx --yes pnpm@10 <command>` works the same.
