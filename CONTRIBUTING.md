# Contributing to Orthoweave

## Prerequisites

- Node.js 22 or newer
- npm 11 or newer

## Set Up

```sh
npm ci
npm run check
```

## Changes

Keep changes focused on layout, routing, metrics, or their public contracts. Orthoweave is renderer-free, so SVG, Canvas, DOM, application policy, and filesystem behavior belong in callers.

For behavioral changes:

1. Add or update the smallest relevant test.
2. Run that focused test while iterating.
3. Run `npm run check` before submitting the change.
4. Update `README.md`, `docs/algorithm.md`, and `CHANGELOG.md` when the public behavior changes.

Do not weaken obstacle, orthogonality, demand-coverage, or determinism assertions to make a new fixture pass. Explain intentional geometry changes in the contribution description.

## Code Style

- Use strict TypeScript and ESM imports.
- Keep public types in `src/index.ts`.
- Keep app-specific IDs, grouping rules, quality thresholds, and rendering out of the package.
- Prefer deterministic ordering and explicit tie breaks.
- Avoid new runtime dependencies unless they remove substantial algorithmic complexity.

## Tests

```sh
npm test
npm run build
```

The dense network tests are intentionally slower than the public API tests. Run one file with:

```sh
npx vitest run test/public-api.test.ts
```

## Releases

Before publishing:

1. Update the version in `package.json` and `package-lock.json`.
2. Move relevant entries from `Unreleased` in `CHANGELOG.md` into the versioned section.
3. Run `npm ci`, `npm run check`, and `npm audit`.
4. Inspect `npm pack --dry-run` and confirm only intended files are included.
5. Publish from an environment that supports the provenance setting in `package.json`.

No release automation is included in this repository.