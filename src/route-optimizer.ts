import highsModule from 'highs';
import type { OrthoweaveLayoutRoute } from './layout-engine.js';
import {
  buildOrthoweaveNetworkCorridors,
  measureOrthoweaveRouteNetwork,
  type OrthoweaveNetworkMetrics,
} from './route-network.js';
import type {
  OrthoweaveCandidatePath,
  OrthoweaveNetworkStudy,
} from './route-study.js';

interface HighsResult {
  Columns: Record<string, { Primal: number }>;
  ObjectiveValue: number;
  Status: string;
}

interface HighsInstance {
  solve(problem: string, options: Record<string, boolean | number | string>): HighsResult;
}

const loadHighs = highsModule as unknown as () => Promise<HighsInstance>;

const SINGLETON_INK_WEIGHT = 1;
const ROUTE_QUALITY_WEIGHT = 0.0001;
const P95_STRETCH_LIMIT = 1.6;
const SOLVER_MAX_NODES = 5_000;
const SOLVER_TIME_LIMIT_SECONDS = 90;
const DETERMINISTIC_RESTARTS = 24;
const DETERMINISTIC_MAX_SWEEPS = 12;

interface CandidateVariable {
  candidate: OrthoweaveCandidatePath;
  name: string;
  rank: number;
}

interface PhysicalEdgeVariable {
  edgeId: string;
  length: number;
  activeName: string;
  singletonName: string;
  candidateVariables: CandidateVariable[];
}

export interface OrthoweaveOptimizationModelStats {
  candidateVariables: number;
  physicalEdgeVariables: number;
  binaryVariables: number;
  constraints: number;
}

export interface OrthoweaveNetworkSolution {
  status: string;
  provenOptimal: boolean;
  objectiveValue: number;
  selectedCandidates: OrthoweaveCandidatePath[];
  selectedRoutes: OrthoweaveLayoutRoute[];
  metrics: OrthoweaveNetworkMetrics;
  modelTypedUnionInk: number;
  modelTypedSingletonInk: number;
  maximumStretch: number;
  p95Stretch: number;
  modelStats: OrthoweaveOptimizationModelStats;
}

interface OptimizationModel {
  lp: string;
  candidates: CandidateVariable[];
  edges: PhysicalEdgeVariable[];
  stats: OrthoweaveOptimizationModelStats;
}

function numeric(value: number): string {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(6).replace(/0+$/, '');
}

function positiveExpression(terms: Array<{ coefficient: number; variable: string }>): string {
  return terms.map(({ coefficient, variable }, index) =>
    `${index === 0 ? '' : '+ '}${numeric(coefficient)} ${variable}`).join(' ');
}

function binaryLines(variableNames: string[]): string {
  const lineLength = 12;
  return Array.from({ length: Math.ceil(variableNames.length / lineLength) }, (_, index) =>
    ` ${variableNames.slice(index * lineLength, (index + 1) * lineLength).join(' ')}`).join('\n');
}

export function buildOrthoweaveOptimizationModel(
  study: OrthoweaveNetworkStudy,
): OptimizationModel {
  const candidates: CandidateVariable[] = study.demands.flatMap((demand) =>
    study.candidatesByDemand[demand.id]
      .filter(({ stretch }) => stretch <= P95_STRETCH_LIMIT)
      .map((candidate, rank) => ({
      candidate,
      name: `x${study.demands.indexOf(demand)}_${rank}`,
      rank,
      })));
  const candidateById = new Map(candidates.map((entry) => [entry.candidate.id, entry]));
  const candidateCorridors = buildOrthoweaveNetworkCorridors(candidates.map(({ candidate }) => ({
    id: candidate.id,
    from: candidate.demandId,
    to: candidate.demandId,
    kind: study.demands.find(({ id }) => id === candidate.demandId)!.kind,
    sections: [candidate.points],
    label: { x: 0, y: 0, width: 0, height: 0 },
  })), { partitionByKind: true });
  const edges = candidateCorridors
    .map((corridor, index): PhysicalEdgeVariable => ({
      edgeId: corridor.id,
      length: Math.abs(corridor.end.x - corridor.start.x)
        + Math.abs(corridor.end.y - corridor.start.y),
      activeName: `y${index}`,
      singletonName: `s${index}`,
      candidateVariables: corridor.demandIds
        .map((candidateId) => candidateById.get(candidateId)!)
        .sort((first, second) => first.name.localeCompare(second.name)),
    }));
  const objectiveTerms = [
    ...edges.map(({ length, activeName }) => ({ coefficient: length, variable: activeName })),
    ...edges.map(({ length, singletonName }) => ({
      coefficient: length * SINGLETON_INK_WEIGHT,
      variable: singletonName,
    })),
    ...candidates.map(({ candidate, name, rank }) => ({
      coefficient: ((candidate.length + (candidate.bends * 28)) * ROUTE_QUALITY_WEIGHT)
        + ((rank + 1) * 0.000001),
      variable: name,
    })),
  ];
  const constraints: string[] = [];
  for (const demand of study.demands) {
    const variables = candidates
      .filter(({ candidate }) => candidate.demandId === demand.id)
      .map(({ name }) => name);
    if (variables.length === 0) {
      throw new Error(`Routing demand ${demand.id} has no candidate within the stretch limit.`);
    }
    constraints.push(` choose_${constraints.length}: ${variables.join(' + ')} = 1`);
  }
  for (const edge of edges) {
    const maximumUsage = new Set(edge.candidateVariables.map(({ candidate }) => candidate.demandId)).size;
    constraints.push(
      ` link_${constraints.length}: ${edge.candidateVariables.map(({ name }) => name).join(' + ')} - ${maximumUsage} ${edge.activeName} <= 0`,
    );
    constraints.push(
      ` singleton_${constraints.length}: ${edge.candidateVariables.map(({ name }) => name).join(' + ')} - 2 ${edge.activeName} + ${edge.singletonName} >= 0`,
    );
  }
  const binaryVariables = [
    ...candidates.map(({ name }) => name),
    ...edges.flatMap(({ activeName, singletonName }) => [activeName, singletonName]),
  ];
  const lp = `Minimize
 objective: ${positiveExpression(objectiveTerms)}
Subject To
${constraints.join('\n')}
Binary
${binaryLines(binaryVariables)}
End`;
  return {
    lp,
    candidates,
    edges,
    stats: {
      candidateVariables: candidates.length,
      physicalEdgeVariables: edges.length,
      binaryVariables: binaryVariables.length,
      constraints: constraints.length,
    },
  };
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
}

function candidateQualityCost({ candidate, rank }: CandidateVariable): number {
  return ((candidate.length + (candidate.bends * 28)) * ROUTE_QUALITY_WEIGHT)
    + ((rank + 1) * 0.000001);
}

function edgeNetworkCost(edge: PhysicalEdgeVariable, usage: number): number {
  if (usage <= 0) return 0;
  return edge.length * (usage === 1 ? 1 + SINGLETON_INK_WEIGHT : 1);
}

function buildNetworkSolution(
  study: OrthoweaveNetworkStudy,
  model: OptimizationModel,
  selectedCandidates: OrthoweaveCandidatePath[],
  status: string,
  objectiveValue: number,
  provenOptimal: boolean,
): OrthoweaveNetworkSolution {
  const sortedCandidates = [...selectedCandidates]
    .sort((first, second) => first.demandId.localeCompare(second.demandId));
  if (sortedCandidates.length !== study.demands.length
    || new Set(sortedCandidates.map(({ demandId }) => demandId)).size !== study.demands.length) {
    throw new Error(
      `Network optimization selected ${sortedCandidates.length} paths for ${study.demands.length} demands.`,
    );
  }
  const demandById = new Map(study.demands.map((demand) => [demand.id, demand]));
  const selectedRoutes = sortedCandidates.map((candidate): OrthoweaveLayoutRoute => {
    const demand = demandById.get(candidate.demandId)!;
    return {
      id: demand.id,
      from: demand.from,
      to: demand.to,
      kind: demand.kind,
      sections: [candidate.points],
      label: { x: 0, y: 0, width: 0, height: 0 },
    };
  });
  const selectedCandidateIds = new Set(sortedCandidates.map(({ id }) => id));
  const edgeUsage = new Map(model.edges.map((edge) => [
    edge.edgeId,
    edge.candidateVariables.filter(({ candidate }) => selectedCandidateIds.has(candidate.id)).length,
  ]));
  const modelTypedUnionInk = model.edges.reduce((total, edge) =>
    total + ((edgeUsage.get(edge.edgeId) ?? 0) > 0 ? edge.length : 0), 0);
  const modelTypedSingletonInk = model.edges.reduce((total, edge) =>
    total + (edgeUsage.get(edge.edgeId) === 1 ? edge.length : 0), 0);
  const stretches = sortedCandidates.map(({ stretch }) => stretch);
  return {
    status,
    provenOptimal,
    objectiveValue,
    selectedCandidates: sortedCandidates,
    selectedRoutes,
    metrics: measureOrthoweaveRouteNetwork(selectedRoutes),
    modelTypedUnionInk,
    modelTypedSingletonInk,
    maximumStretch: Math.max(...stretches),
    p95Stretch: percentile(stretches, 0.95),
    modelStats: model.stats,
  };
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function optimizeOrthoweaveNetworkDeterministically(
  study: OrthoweaveNetworkStudy,
): OrthoweaveNetworkSolution {
  const model = buildOrthoweaveOptimizationModel(study);
  const candidatesByDemand = Map.groupBy(
    model.candidates,
    ({ candidate }) => candidate.demandId,
  );
  const edgeIndexesByCandidate = new Map<string, number[]>();
  model.edges.forEach((edge, edgeIndex) => {
    for (const { candidate } of edge.candidateVariables) {
      const indexes = edgeIndexesByCandidate.get(candidate.id) ?? [];
      indexes.push(edgeIndex);
      edgeIndexesByCandidate.set(candidate.id, indexes);
    }
  });
  const demandIds = study.demands.map(({ id }) => id);
  const demandById = new Map(study.demands.map((demand) => [demand.id, demand]));
  const sharePotential = new Map(demandIds.map((demandId) => {
    const candidates = candidatesByDemand.get(demandId) ?? [];
    const potential = Math.max(...candidates.map((candidate) =>
      (edgeIndexesByCandidate.get(candidate.candidate.id) ?? []).reduce((total, edgeIndex) => {
        const edge = model.edges[edgeIndex];
        const otherDemandCount = new Set(edge.candidateVariables
          .map(({ candidate: edgeCandidate }) => edgeCandidate.demandId)
          .filter((id) => id !== demandId)).size;
        return total + (otherDemandCount > 0 ? edge.length : 0);
      }, 0)));
    return [demandId, potential] as const;
  }));
  const fixedOrders: string[][] = [
    [...demandIds],
    [...demandIds].reverse(),
    [...demandIds].sort((first, second) =>
      (sharePotential.get(second) ?? 0) - (sharePotential.get(first) ?? 0)
        || first.localeCompare(second)),
    [...demandIds].sort((first, second) => {
      const firstDemand = demandById.get(first)!;
      const secondDemand = demandById.get(second)!;
      return firstDemand.kind.localeCompare(secondDemand.kind)
        || firstDemand.from.localeCompare(secondDemand.from)
        || first.localeCompare(second);
    }),
    [...demandIds].sort((first, second) => {
      const firstDemand = demandById.get(first)!;
      const secondDemand = demandById.get(second)!;
      return firstDemand.kind.localeCompare(secondDemand.kind)
        || firstDemand.to.localeCompare(secondDemand.to)
        || first.localeCompare(second);
    }),
  ];
  const restartOrders = Array.from({ length: DETERMINISTIC_RESTARTS }, (_, restart) =>
    [...demandIds].sort((first, second) =>
      stableHash(`${restart}:${first}`) - stableHash(`${restart}:${second}`)
        || first.localeCompare(second)));
  const orders = [...fixedOrders, ...restartOrders];
  let bestObjective = Number.POSITIVE_INFINITY;
  let bestSelection: Map<string, CandidateVariable> | undefined;

  for (const constructionOrder of orders) {
    const usage = new Uint16Array(model.edges.length);
    const selection = new Map<string, CandidateVariable>();
    const additionCost = (candidate: CandidateVariable): number =>
      (edgeIndexesByCandidate.get(candidate.candidate.id) ?? []).reduce((total, edgeIndex) => {
        const edge = model.edges[edgeIndex];
        return total + edgeNetworkCost(edge, usage[edgeIndex] + 1)
          - edgeNetworkCost(edge, usage[edgeIndex]);
      }, candidateQualityCost(candidate));
    const apply = (candidate: CandidateVariable, direction: 1 | -1): void => {
      for (const edgeIndex of edgeIndexesByCandidate.get(candidate.candidate.id) ?? []) {
        usage[edgeIndex] += direction;
      }
    };
    const choose = (demandId: string): CandidateVariable => {
      const candidates = candidatesByDemand.get(demandId) ?? [];
      if (candidates.length === 0) throw new Error(`Routing demand ${demandId} has no candidate.`);
      return [...candidates].sort((first, second) =>
        additionCost(first) - additionCost(second)
          || first.name.localeCompare(second.name))[0];
    };
    for (const demandId of constructionOrder) {
      const candidate = choose(demandId);
      selection.set(demandId, candidate);
      apply(candidate, 1);
    }
    for (let sweep = 0; sweep < DETERMINISTIC_MAX_SWEEPS; sweep += 1) {
      let changed = false;
      const sweepOrder = fixedOrders[sweep % fixedOrders.length];
      for (const demandId of sweepOrder) {
        const current = selection.get(demandId)!;
        apply(current, -1);
        const next = choose(demandId);
        apply(next, 1);
        selection.set(demandId, next);
        if (next.name !== current.name) changed = true;
      }
      if (!changed) break;
    }
    const objective = model.edges.reduce((total, edge, edgeIndex) =>
      total + edgeNetworkCost(edge, usage[edgeIndex]), 0)
      + [...selection.values()].reduce((total, candidate) =>
        total + candidateQualityCost(candidate), 0);
    const selectionKey = [...selection]
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([, candidate]) => candidate.name)
      .join('|');
    const bestSelectionKey = bestSelection
      ? [...bestSelection]
        .sort(([first], [second]) => first.localeCompare(second))
        .map(([, candidate]) => candidate.name)
        .join('|')
      : '';
    if (objective < bestObjective
      || (objective === bestObjective && selectionKey.localeCompare(bestSelectionKey) < 0)) {
      bestObjective = objective;
      bestSelection = new Map(selection);
    }
  }
  if (!bestSelection) throw new Error('Deterministic network optimization produced no selection.');
  return buildNetworkSolution(
    study,
    model,
    [...bestSelection.values()].map(({ candidate }) => candidate),
    'Deterministic local optimum',
    bestObjective,
    false,
  );
}

export async function optimizeOrthoweaveNetwork(
  study: OrthoweaveNetworkStudy,
): Promise<OrthoweaveNetworkSolution> {
  const model = buildOrthoweaveOptimizationModel(study);
  const highs = await loadHighs();
  const solution = highs.solve(model.lp, {
    log_to_console: false,
    output_flag: false,
    mip_rel_gap: 0,
    mip_max_nodes: SOLVER_MAX_NODES,
    parallel: 'off',
    presolve: 'on',
    random_seed: 0,
    threads: 1,
    time_limit: SOLVER_TIME_LIMIT_SECONDS,
  });
  const selectedCandidates = model.candidates
    .filter(({ name }) => (solution.Columns[name]?.Primal ?? 0) > 0.5)
    .map(({ candidate }) => candidate);
  return buildNetworkSolution(
    study,
    model,
    selectedCandidates,
    solution.Status,
    solution.ObjectiveValue,
    solution.Status === 'Optimal',
  );
}

export const ORTHOWEAVE_OPTIMIZATION_CONSTANTS = {
  singletonInkWeight: SINGLETON_INK_WEIGHT,
  routeQualityWeight: ROUTE_QUALITY_WEIGHT,
  p95StretchLimit: P95_STRETCH_LIMIT,
  solverMaxNodes: SOLVER_MAX_NODES,
  solverTimeLimitSeconds: SOLVER_TIME_LIMIT_SECONDS,
  deterministicRestarts: DETERMINISTIC_RESTARTS,
  deterministicMaxSweeps: DETERMINISTIC_MAX_SWEEPS,
} as const;
