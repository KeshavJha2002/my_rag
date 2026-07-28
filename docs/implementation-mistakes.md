# Implementation Mistakes

This file records mistakes found during implementation so they can be retested later.

## Fixed

- The registry API imported `@platform/config`, but no such workspace package existed.
- `FastifyInstance.isShuttingDown()` was decorated at runtime without TypeScript module augmentation.
- Workspace packages had placeholder failing `test` scripts or missing `build` scripts.
- `@platform/database` used `pg` generics without constraining query result rows.
- `@platform/database` accepted readonly query parameter arrays, which do not match `node-postgres` overloads.
- `packages/object-store` was named `object-store` instead of following the repo's `@platform/*` workspace naming convention.
- Build output was not ignored by git.
- `README.md` described planned packages and pnpm-era filenames instead of the current npm workspace state.
- Vitest was discovering stale emitted tests in `dist`; registry tests now run from `src`.
- Strict TypeScript indexing caught unchecked regex capture groups and array indexing in migration tests.
- Integration commands need Docker services with published host ports when Node connects through `localhost`.
- Health-check database capability and registry-write database capability should be separate dependency roles.
- Build configs should exclude test files from emitted `dist` output.
- Registry identity must not be accepted from document registration request bodies.
- Worker handlers must not run inside the job-claim transaction.
- Extending a shared interface requires updating every fake implementation used by tests.
- Library examples may be stale; `pdfjs-dist` v6 uses the loading task lifecycle instead of `PDFDocumentProxy.destroy()`.
- `Buffer` is a `Uint8Array`, but `pdfjs-dist` rejects `Buffer` directly; parser adapters should normalize external byte types at the boundary.

## Watch Later

- Keep generated JavaScript out of `src`.
- Keep package entrypoints, TypeScript module settings, and npm workspace names aligned.
- Do not run migrations from API startup code.
- Keep database exercises and integration checks separate from always-on unit tests.
- Add authentication and authorization before treating document registration as production-safe.
- Replace development API-key auth before production use.
- Add integration tests for queue claiming against PostgreSQL before running multiple workers.
- Add memory/file-size limits before parsing arbitrary PDFs.
- Retest deterministic chunking after switching from character counts to token-aware boundaries.
- Retest embedding dimensions when replacing the deterministic fake model with a real provider model.
