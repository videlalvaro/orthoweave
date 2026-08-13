# Algorithm

Orthoweave separates node placement from edge-network selection. The renderer never participates in either phase.

```mermaid
flowchart LR
  A[Graph input] --> B[Validate IDs and containment]
  B --> C[ELK compound placement]
  C --> D[Sequential orthogonal routes]
  D --> E[Visibility graph]
  E --> F[Bounded candidate paths]
  F --> G[Deterministic or HiGHS selection]
  G --> H[Route label placement]
  H --> I[Layout geometry]
```

## Placement

Containment edges define one-level compounds. Their source nodes become children of the target frame. `LayoutOptions.groups` define separate one-level frames around standalone routed nodes.

ELK's layered algorithm receives fixed spacing, orthogonal routing, hierarchy handling, and a fixed random seed. Orthoweave then packs compound children into regular rows and columns, fits frame widths to their labels, places top-level frames using connectivity and aspect-ratio costs, and quantizes coordinates to half units.

`focusNodeIds` and `compactNodeIds` select fixed sizing tiers. They affect geometry only.

## Baseline Routing

Association, integration, and data-flow edges are routed. Containment and dependency edges are excluded from the route set.

Frames, frame titles, and unrelated nodes become rectangular obstacles. Orthoweave enumerates endpoint ports and finds orthogonal paths through legal horizontal and vertical segments. The cost includes length, bends, obstacle crossings, and existing segment usage. Reusing a legal same-kind trunk receives a discount, which encourages shared paths before branches diverge.

Routing order and all tie breaks are stable. Data-flow routes run first, followed by integration and association routes.

## Visibility Graph

The global routing phase builds a rectilinear visibility graph from obstacle boundaries, endpoint ports, and legal intersections. Each routed edge becomes a demand with source ports, target ports, and the obstacle IDs it may not cross.

Candidate generation retains 12 to 16 paths per demand when available. A candidate must be orthogonal, obstacle-safe, and no more than twice the shortest-path length. Exact bounds are exported through `NETWORK_STUDY_CONSTANTS`.

## Network Objective

Route selection chooses exactly one candidate per demand. The objective prioritizes a compact shared network:

$$
J = I_{union} + I_{singleton} + 10^{-4} Q_{route} + \epsilon_{tie}
$$

where:

- $I_{union}$ is the total length of active typed corridors.
- $I_{singleton}$ is active corridor length used by exactly one demand.
- $Q_{route}$ combines candidate length and bend cost.
- $\epsilon_{tie}$ is a deterministic rank-based tie break.

The public deterministic optimizer uses fixed construction orders, 24 stable hashed restarts, and at most 12 local-improvement sweeps. It reports a local optimum and never claims proof of optimality.

`optimizeNetwork` builds the same objective as a binary mixed-integer model and invokes HiGHS with one thread, a zero MIP gap target, a 5,000-node cap, and a 90-second time limit. Its `provenOptimal` field is true only when HiGHS reports `Optimal`.

## Metrics

`measureRouteNetwork` decomposes collinear route segments into atomic corridors and reports:

- Semantic length, routed segments, and bends.
- Union ink and singleton ink across physical corridors.
- Typed union and singleton ink, where edge kinds remain separate.
- Logical and rendered traffic-corridor counts.
- Reuse ratio between semantic length and physical union ink.

These metrics let callers define domain-specific quality gates. Orthoweave always verifies demand coverage; every reduction or stretch threshold is opt-in.

## Complexity And Limits

ELK placement and sequential routing are in-memory. Visibility-graph size grows with obstacle boundaries and ports. Candidate and optimizer costs grow with both routed demand count and candidate overlap. Dense graphs should be bounded before processing untrusted input.

The current implementation supports one-level compounds, one-level groups, fixed node-size tiers, and three routed edge kinds. These are public constraints, not renderer assumptions.