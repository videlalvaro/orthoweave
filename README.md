# Orthoweave

Deterministic compound-graph layout with obstacle-aware orthogonal edge routing for Node.js.

Orthoweave places compound nodes with ELK, routes semantic edges around nodes and frame titles, measures shared corridors, and can select a globally coherent route network. It returns geometry only. Rendering, interaction, persistence, and file formats stay with the caller.

## Requirements

- Node.js 22 or newer
- ESM

## Install

```sh
npm install orthoweave
```

## Quick Start

```ts
import {
  computeOptimizedLayout,
  type GraphInput,
} from 'orthoweave';

const graph = {
  nodes: [
    { id: 'orders', label: 'Orders' },
    { id: 'order-api', label: 'Order API' },
    { id: 'billing', label: 'Billing' },
    { id: 'invoice-api', label: 'Invoice API' },
  ],
  edges: [
    {
      id: 'orders-contain-api',
      label: 'contains',
      source: 'order-api',
      target: 'orders',
      kind: 'containment',
    },
    {
      id: 'billing-contain-api',
      label: 'contains',
      source: 'invoice-api',
      target: 'billing',
      kind: 'containment',
    },
    {
      id: 'orders-call-billing',
      label: 'creates invoice',
      source: 'order-api',
      target: 'invoice-api',
      kind: 'integration',
    },
  ],
} as const satisfies GraphInput;

const layout = await computeOptimizedLayout(graph);

for (const route of layout.routes) {
  console.log(route.id, route.sections);
}
```

`computeOptimizedLayout` uses the deterministic optimizer. It does not invoke the HiGHS solver.

## Graph Contract

Every node and edge ID must be unique, and every edge endpoint must reference an existing node.

| Edge kind | Behavior |
| --- | --- |
| `containment` | Places `source` inside compound `target`; no route is emitted. |
| `association` | Emits a lower-priority semantic route. |
| `integration` | Emits a semantic route. |
| `data-flow` | Emits the highest-priority semantic route. |
| `dependency` | Accepted as nonvisual metadata; it is not placed or routed. |

Containment is one level deep. A node can have at most one containment parent. Explicit groups are also one level deep and may contain standalone routed nodes only.

```ts
const options = {
  groups: [
    {
      id: 'shared-services',
      label: 'Shared services',
      memberIds: ['gateway', 'identity'],
    },
  ],
  focusNodeIds: ['order-api'],
  compactNodeIds: ['gateway'],
};
```

Focus and compact lists select built-in node-size tiers. Groups and sizing policy are caller-owned; Orthoweave does not infer them from labels or IDs.

## Output

`Layout` contains:

- `width` and `height`: layout bounds.
- `compounds`: frames created by containment targets.
- `groups`: frames created by `LayoutOptions.groups`.
- `nodes`: positioned leaf nodes with optional `compoundId` or `groupId`.
- `routes`: orthogonal paths and label bounds for routed semantic edges.

Each route has one or more `sections`. Every adjacent point pair in a section is horizontal or vertical. Coordinates are quantized to half units.

## Optimization

The main entry points are:

| Function | Purpose |
| --- | --- |
| `computeLayout` | ELK placement plus deterministic sequential routing. |
| `computeOptimizedLayout` | Baseline layout followed by deterministic shared-network selection. |
| `buildNetworkStudy` | Visibility graph, demands, and bounded candidate paths. |
| `optimizeNetworkDeterministically` | Repeatable multi-start local selection. |
| `optimizeNetwork` | HiGHS-backed mixed-integer selection. |
| `optimizeLayout` | Optimize routes for an existing placement. |
| `measureRouteNetwork` | Corridor, ink, reuse, segment, and bend metrics. |

Quality thresholds are opt-in. This keeps sparse graphs from failing dense-network reduction targets:

```ts
const layout = await computeOptimizedLayout(graph, {
  qualityGates: {
    maximumP95Stretch: 1.6,
    maximumStretch: 2,
    minimumUnionInkReduction: 0.2,
  },
});
```

Demand coverage is always enforced. A supplied quality gate causes `optimizeLayout` or `computeOptimizedLayout` to throw when the selected network misses it.

Advanced APIs expose the visibility graph, candidate paths, corridor decomposition, geometry predicates, constants, and route-label placement. See [docs/algorithm.md](docs/algorithm.md) for the pipeline and objective.

## Determinism

The placement seed, route ordering, candidate ordering, optimizer restarts, and tie breaks are fixed. Identical inputs with the same Orthoweave and dependency versions produce identical quantized output in the regression suite. Determinism is not promised across version or dependency upgrades.

## Limits And Trust Boundary

Orthoweave accepts in-memory objects and has no path, URL, credential, or subprocess API. ELK and HiGHS execute in the same Node.js process.

`validateGraph` checks duplicate IDs, unknown endpoints, conflicting group IDs, repeated group membership, and multiple containment parents. It does not impose graph-size, label-length, time, or memory limits. Candidate generation and optimization can consume substantial CPU and memory on dense graphs. Bound untrusted input before calling the library, and isolate work that needs a hard resource limit.

Current structural limits:

- One-level containment and one-level explicit groups.
- Fixed node-size tiers rather than arbitrary caller-supplied dimensions.
- Routed kinds are limited to `association`, `integration`, and `data-flow`.
- The package targets Node.js; browser bundling is not supported.
- Optimized routing requires at least one routed semantic edge.

## Development

```sh
npm ci
npm run check
```

The test suite covers public input validation, neutral compound graphs, deterministic geometry, obstacle clearance, edge-path sharing, bounded candidate generation, metrics, and repeatable route selection. The dense provenance fixture under `test/fixtures/` is excluded from the npm package.

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution and release checks, [SECURITY.md](SECURITY.md) for vulnerability reporting, and [CHANGELOG.md](CHANGELOG.md) for release history.

## License

MIT. See [LICENSE](LICENSE). Dependency license information is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).