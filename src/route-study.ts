import type {
  OrthoweaveLayoutRelationship as Relationship,
  OrthoweaveLayoutOptions,
  OrthoweaveOntology as Ontology,
  OrthoweaveRelationshipKind as RelationshipKind,
} from './internal-types.js';
import {
  endpointPorts,
  expandObstacle,
  ORTHOWEAVE_LAYOUT_CONSTANTS,
  pointInsideObstacle,
  segmentIntersectsObstacle,
  type OrthoweaveLayoutNode,
  type OrthoweavePoint,
  type OrthoweaveLayout,
  type RouteObstacle,
  type RoutePort,
} from './layout-engine.js';

const MIN_CANDIDATES_PER_DEMAND = 12;
const MAX_CANDIDATES_PER_DEMAND = 16;
const MAX_CANDIDATE_STRETCH = 2;
const COST_EPSILON = 1e-9;

type SemanticRelationshipKind = Exclude<RelationshipKind, 'containment' | 'dependency'>;

export interface OrthoweaveStudyObstacle extends RouteObstacle {
  category: 'frame' | 'node' | 'title';
  ownerId?: string;
}

export interface OrthoweaveNetworkVertex extends OrthoweavePoint {
  id: string;
  blockingObstacleIds: string[];
}

export interface OrthoweaveNetworkEdge {
  id: string;
  firstVertexId: string;
  secondVertexId: string;
  length: number;
  blockingObstacleIds: string[];
}

export interface OrthoweaveVisibilityGraph {
  vertices: OrthoweaveNetworkVertex[];
  edges: OrthoweaveNetworkEdge[];
  obstacles: OrthoweaveStudyObstacle[];
}

export interface OrthoweaveCandidateSegment {
  edgeId: string;
  start: OrthoweavePoint;
  end: OrthoweavePoint;
  length: number;
}

export interface OrthoweaveDemandPort extends RoutePort {
  id: string;
  vertexId: string;
  terminalSegment: OrthoweaveCandidateSegment;
}

export interface OrthoweaveRoutingDemand {
  id: string;
  from: string;
  to: string;
  kind: SemanticRelationshipKind;
  blockedObstacleIds: string[];
  sourcePorts: OrthoweaveDemandPort[];
  targetPorts: OrthoweaveDemandPort[];
}

export interface OrthoweaveCandidatePath {
  id: string;
  demandId: string;
  sourcePortId: string;
  targetPortId: string;
  points: OrthoweavePoint[];
  segments: OrthoweaveCandidateSegment[];
  edgeIds: string[];
  graphEdgeIds: string[];
  length: number;
  bends: number;
  stretch: number;
}

export interface OrthoweaveRoutingProblem {
  graph: OrthoweaveVisibilityGraph;
  demands: OrthoweaveRoutingDemand[];
}

export interface OrthoweaveNetworkStudy extends OrthoweaveRoutingProblem {
  candidatesByDemand: Record<string, OrthoweaveCandidatePath[]>;
}

interface RoutingContext {
  endpoints: OrthoweaveLayoutNode[];
  endpointById: Map<string, OrthoweaveLayoutNode>;
  frameById: Map<string, OrthoweaveLayout['workloads'][number] | OrthoweaveLayout['platformGroups'][number]>;
  ownerByEndpointId: Map<string, string>;
  headerHeightById: Map<string, number>;
  obstacles: OrthoweaveStudyObstacle[];
}

interface GraphAdjacency {
  edgeIndex: number;
  vertexIndex: number;
}

interface SearchGraph {
  adjacency: GraphAdjacency[][];
  edgeAxisByIndex: Uint8Array;
  edgeIndexById: Map<string, number>;
  vertexIndexById: Map<string, number>;
}

interface SearchOptions {
  bendPenalty: number;
  sourcePortId?: string;
  targetPortId?: string;
  bannedEdgeIds?: ReadonlySet<string>;
  edgeUsage?: ReadonlyMap<string, number>;
}

interface DemandLegality {
  vertexAllowed: boolean[];
  edgeAllowed: boolean[];
}

interface QueueEntry {
  state: number;
  cost: number;
}

function quantize(value: number): number {
  return Math.round(value * 2) / 2;
}

function pointKey(point: OrthoweavePoint): string {
  return `${point.x},${point.y}`;
}

function comparePoints(first: OrthoweavePoint, second: OrthoweavePoint): number {
  return first.x - second.x || first.y - second.y;
}

function canonicalSegmentId(start: OrthoweavePoint, end: OrthoweavePoint): string {
  const [first, second] = comparePoints(start, end) <= 0 ? [start, end] : [end, start];
  return `edge:${pointKey(first)}|${pointKey(second)}`;
}

function segmentLength(start: OrthoweavePoint, end: OrthoweavePoint): number {
  return Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
}

function simplifyPoints(points: OrthoweavePoint[]): OrthoweavePoint[] {
  const simplified: OrthoweavePoint[] = [];
  for (const point of points) {
    const previous = simplified.at(-1);
    if (previous?.x === point.x && previous.y === point.y) continue;
    const beforePrevious = simplified.at(-2);
    if (beforePrevious && previous
      && ((beforePrevious.x === previous.x && previous.x === point.x)
        || (beforePrevious.y === previous.y && previous.y === point.y))) {
      simplified[simplified.length - 1] = point;
    } else {
      simplified.push(point);
    }
  }
  return simplified;
}

function semanticRelationships(ontology: Ontology): Array<Relationship & { kind: SemanticRelationshipKind }> {
  return ontology.relationships
    .filter((relationship): relationship is Relationship & { kind: SemanticRelationshipKind } =>
      relationship.kind === 'association'
      || relationship.kind === 'integration'
      || relationship.kind === 'data-flow')
    .sort((first, second) => first.id.localeCompare(second.id));
}

function buildRoutingContext(
  layout: OrthoweaveLayout,
  options: OrthoweaveLayoutOptions,
): RoutingContext {
  const frames = [...layout.workloads, ...layout.platformGroups];
  const frameNodes: OrthoweaveLayoutNode[] = frames.map(({ id, x, y, width, height }) => ({
    id, x, y, width, height,
  }));
  const endpoints = [...layout.nodes, ...frameNodes].sort((first, second) => first.id.localeCompare(second.id));
  const endpointById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const frameById = new Map(frames.map((frame) => [frame.id, frame]));
  const ownerByEndpointId = new Map(endpoints.map((endpoint) => [
    endpoint.id,
    endpoint.ownerId ?? endpoint.platformGroupId ?? endpoint.id,
  ]));
  const headerHeightById = new Map<string, number>([
    ...layout.workloads.map(({ id }) => [id, ORTHOWEAVE_LAYOUT_CONSTANTS.workloadHeaderHeight] as const),
    ...layout.platformGroups.map(({ id }) => [id, ORTHOWEAVE_LAYOUT_CONSTANTS.platformGroupHeaderHeight] as const),
  ]);
  const focusIds = new Set(options.focusEntityIds ?? []);
  const obstacles: OrthoweaveStudyObstacle[] = [
    ...frames.map((frame) => ({
      ...expandObstacle(`frame:${frame.id}`, frame),
      category: 'frame' as const,
      ownerId: frame.id,
    })),
    ...layout.nodes.map((node) => ({
      ...expandObstacle(
        `node:${node.id}`,
        node,
        focusIds.has(node.id)
          ? ORTHOWEAVE_LAYOUT_CONSTANTS.routeFocusClearance
          : ORTHOWEAVE_LAYOUT_CONSTANTS.routeClearance,
      ),
      category: 'node' as const,
      ownerId: node.ownerId ?? node.platformGroupId,
    })),
    ...frames.map((frame) => ({
      ...expandObstacle(`title:${frame.id}`, frame.titleBounds),
      category: 'title' as const,
      ownerId: frame.id,
    })),
  ].sort((first, second) => first.id.localeCompare(second.id));
  return {
    endpoints,
    endpointById,
    frameById,
    ownerByEndpointId,
    headerHeightById,
    obstacles,
  };
}

function obstacleIdsForDemand(
  relationship: Relationship,
  context: RoutingContext,
): string[] {
  const sourceOwner = context.ownerByEndpointId.get(relationship.from);
  const targetOwner = context.ownerByEndpointId.get(relationship.to);
  const allowedOwners = new Set([sourceOwner, targetOwner].filter((id): id is string => id !== undefined));
  return context.obstacles.filter((obstacle) => {
    if (obstacle.category === 'frame') return !allowedOwners.has(obstacle.ownerId!);
    if (obstacle.category === 'title') return allowedOwners.has(obstacle.ownerId!);
    const endpointId = obstacle.id.slice('node:'.length);
    if (endpointId === relationship.from || endpointId === relationship.to) return false;
    return obstacle.ownerId === undefined || allowedOwners.has(obstacle.ownerId);
  }).map(({ id }) => id).sort();
}

function clearPorts(
  endpoint: OrthoweaveLayoutNode,
  role: 'source' | 'target',
  headerHeight: number,
  blockedObstacles: OrthoweaveStudyObstacle[],
  vertexByPoint: Map<string, OrthoweaveNetworkVertex>,
): OrthoweaveDemandPort[] {
  return endpointPorts(endpoint, headerHeight)
    .map((port, index): OrthoweaveDemandPort | undefined => {
      if (blockedObstacles.some((obstacle) =>
        pointInsideObstacle(port.boundary, obstacle)
        || pointInsideObstacle(port.exit, obstacle)
        || segmentIntersectsObstacle(port.boundary, port.exit, obstacle))) return undefined;
      const vertex = vertexByPoint.get(pointKey(port.exit));
      if (!vertex) throw new Error(`Visibility graph is missing port ${pointKey(port.exit)}.`);
      const terminalSegment = {
        edgeId: canonicalSegmentId(port.boundary, port.exit),
        start: port.boundary,
        end: port.exit,
        length: segmentLength(port.boundary, port.exit),
      };
      return {
        ...port,
        id: `${endpoint.id}:${role}:${index}`,
        vertexId: vertex.id,
        terminalSegment,
      };
    })
    .filter((port): port is OrthoweaveDemandPort => port !== undefined);
}

export function buildOrthoweaveRoutingProblem(
  ontology: Ontology,
  layout: OrthoweaveLayout,
  options: OrthoweaveLayoutOptions = {},
): OrthoweaveRoutingProblem {
  const context = buildRoutingContext(layout, options);
  const xCoordinates = new Set<number>([
    ORTHOWEAVE_LAYOUT_CONSTANTS.routeCanvasInset,
    layout.width - ORTHOWEAVE_LAYOUT_CONSTANTS.routeCanvasInset,
  ]);
  const yCoordinates = new Set<number>([
    ORTHOWEAVE_LAYOUT_CONSTANTS.routeCanvasInset,
    layout.height - ORTHOWEAVE_LAYOUT_CONSTANTS.routeCanvasInset,
  ]);
  for (const obstacle of context.obstacles) {
    xCoordinates.add(obstacle.x);
    xCoordinates.add(obstacle.x + obstacle.width);
    yCoordinates.add(obstacle.y);
    yCoordinates.add(obstacle.y + obstacle.height);
  }
  for (const endpoint of context.endpoints) {
    for (const port of endpointPorts(endpoint, context.headerHeightById.get(endpoint.id) ?? 0)) {
      xCoordinates.add(port.exit.x);
      yCoordinates.add(port.exit.y);
    }
  }
  const laneCoordinates = (coordinates: Set<number>, maximum: number): number[] =>
    [...new Set([...coordinates].flatMap((coordinate) => [
      coordinate - ORTHOWEAVE_LAYOUT_CONSTANTS.routeLaneClearance,
      coordinate,
      coordinate + ORTHOWEAVE_LAYOUT_CONSTANTS.routeLaneClearance,
    ]).map(quantize))]
      .filter((value) => value >= 0 && value <= maximum)
      .sort((first, second) => first - second);
  const xs = laneCoordinates(xCoordinates, layout.width)
    .filter((value) => value >= 0 && value <= layout.width)
    .sort((first, second) => first - second);
  const ys = laneCoordinates(yCoordinates, layout.height)
    .filter((value) => value >= 0 && value <= layout.height)
    .sort((first, second) => first - second);
  const vertices: OrthoweaveNetworkVertex[] = [];
  for (const y of ys) {
    for (const x of xs) {
      const point = { x, y };
      vertices.push({
        id: `vertex:${pointKey(point)}`,
        ...point,
        blockingObstacleIds: context.obstacles
          .filter((obstacle) => pointInsideObstacle(point, obstacle))
          .map(({ id }) => id),
      });
    }
  }
  const vertexByPoint = new Map(vertices.map((vertex) => [pointKey(vertex), vertex]));
  const edges: OrthoweaveNetworkEdge[] = [];
  const addEdge = (start: OrthoweavePoint, end: OrthoweavePoint): void => {
    const firstVertex = vertexByPoint.get(pointKey(start));
    const secondVertex = vertexByPoint.get(pointKey(end));
    if (!firstVertex || !secondVertex) throw new Error('Visibility graph edge has no endpoint vertex.');
    edges.push({
      id: canonicalSegmentId(start, end),
      firstVertexId: firstVertex.id,
      secondVertexId: secondVertex.id,
      length: segmentLength(start, end),
      blockingObstacleIds: context.obstacles
        .filter((obstacle) => segmentIntersectsObstacle(start, end, obstacle))
        .map(({ id }) => id),
    });
  };
  for (const y of ys) {
    for (let index = 1; index < xs.length; index += 1) {
      addEdge({ x: xs[index - 1], y }, { x: xs[index], y });
    }
  }
  for (const x of xs) {
    for (let index = 1; index < ys.length; index += 1) {
      addEdge({ x, y: ys[index - 1] }, { x, y: ys[index] });
    }
  }
  edges.sort((first, second) => first.id.localeCompare(second.id));
  const obstacleById = new Map(context.obstacles.map((obstacle) => [obstacle.id, obstacle]));
  const demands = semanticRelationships(ontology).map((relationship): OrthoweaveRoutingDemand => {
    const source = context.endpointById.get(relationship.from);
    const target = context.endpointById.get(relationship.to);
    if (!source || !target) throw new Error(`Cannot build routing demand ${relationship.id}.`);
    const blockedObstacleIds = obstacleIdsForDemand(relationship, context);
    const blockedObstacles = blockedObstacleIds.map((id) => obstacleById.get(id)!);
    const sourcePorts = clearPorts(
      source,
      'source',
      context.headerHeightById.get(source.id) ?? 0,
      blockedObstacles,
      vertexByPoint,
    );
    const targetPorts = clearPorts(
      target,
      'target',
      context.headerHeightById.get(target.id) ?? 0,
      blockedObstacles,
      vertexByPoint,
    );
    if (sourcePorts.length === 0 || targetPorts.length === 0) {
      throw new Error(`Routing demand ${relationship.id} has no clear endpoint ports.`);
    }
    return {
      id: relationship.id,
      from: relationship.from,
      to: relationship.to,
      kind: relationship.kind,
      blockedObstacleIds,
      sourcePorts,
      targetPorts,
    };
  });
  return {
    graph: { vertices, edges, obstacles: context.obstacles },
    demands,
  };
}

function buildSearchGraph(graph: OrthoweaveVisibilityGraph): SearchGraph {
  const vertexIndexById = new Map(graph.vertices.map((vertex, index) => [vertex.id, index]));
  const edgeIndexById = new Map(graph.edges.map((edge, index) => [edge.id, index]));
  const edgeAxisByIndex = Uint8Array.from(graph.edges, (edge) => {
    const first = graph.vertices[vertexIndexById.get(edge.firstVertexId)!];
    const second = graph.vertices[vertexIndexById.get(edge.secondVertexId)!];
    return first.y === second.y ? 1 : 2;
  });
  const adjacency = graph.vertices.map((): GraphAdjacency[] => []);
  for (let edgeIndex = 0; edgeIndex < graph.edges.length; edgeIndex += 1) {
    const edge = graph.edges[edgeIndex];
    const first = vertexIndexById.get(edge.firstVertexId)!;
    const second = vertexIndexById.get(edge.secondVertexId)!;
    adjacency[first].push({ edgeIndex, vertexIndex: second });
    adjacency[second].push({ edgeIndex, vertexIndex: first });
  }
  for (const neighbors of adjacency) {
    neighbors.sort((first, second) => graph.edges[first.edgeIndex].id.localeCompare(
      graph.edges[second.edgeIndex].id,
    ));
  }
  return { adjacency, edgeAxisByIndex, edgeIndexById, vertexIndexById };
}

function compareQueueEntries(first: QueueEntry, second: QueueEntry): number {
  return first.cost - second.cost || first.state - second.state;
}

function pushQueue(queue: QueueEntry[], entry: QueueEntry): void {
  queue.push(entry);
  let index = queue.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (compareQueueEntries(queue[parent], entry) <= 0) break;
    queue[index] = queue[parent];
    index = parent;
  }
  queue[index] = entry;
}

function popQueue(queue: QueueEntry[]): QueueEntry | undefined {
  const first = queue[0];
  const last = queue.pop();
  if (!first || !last || queue.length === 0) return first;
  let index = 0;
  while (true) {
    const left = (index * 2) + 1;
    const right = left + 1;
    if (left >= queue.length) break;
    const child = right < queue.length && compareQueueEntries(queue[right], queue[left]) < 0
      ? right
      : left;
    if (compareQueueEntries(queue[child], last) >= 0) break;
    queue[index] = queue[child];
    index = child;
  }
  queue[index] = last;
  return first;
}

function candidateSignature(candidate: OrthoweaveCandidatePath): string {
  return candidate.segments.map(({ start, end }) => `${pointKey(start)}>${pointKey(end)}`).join('|');
}

function buildDemandLegality(
  graph: OrthoweaveVisibilityGraph,
  demand: OrthoweaveRoutingDemand,
): DemandLegality {
  const blockedObstacleIds = new Set(demand.blockedObstacleIds);
  return {
    vertexAllowed: graph.vertices.map((vertex) =>
      vertex.blockingObstacleIds.every((id) => !blockedObstacleIds.has(id))),
    edgeAllowed: graph.edges.map((edge) =>
      edge.blockingObstacleIds.every((id) => !blockedObstacleIds.has(id))),
  };
}

function findShortestCandidate(
  graph: OrthoweaveVisibilityGraph,
  searchGraph: SearchGraph,
  demand: OrthoweaveRoutingDemand,
  legality: DemandLegality,
  options: SearchOptions,
): OrthoweaveCandidatePath | undefined {
  const { vertexAllowed, edgeAllowed } = legality;
  const sourcePorts = demand.sourcePorts.filter(({ id }) => !options.sourcePortId || id === options.sourcePortId);
  const targetPorts = demand.targetPorts.filter(({ id }) => !options.targetPortId || id === options.targetPortId);
  if (sourcePorts.length === 0 || targetPorts.length === 0) return undefined;
  const stateCount = graph.vertices.length * 2;
  const distances = new Float64Array(stateCount);
  distances.fill(Number.POSITIVE_INFINITY);
  const previousState = new Int32Array(stateCount);
  previousState.fill(-1);
  const previousEdge = new Int32Array(stateCount);
  previousEdge.fill(-1);
  const sourcePortByState = new Int16Array(stateCount);
  sourcePortByState.fill(-1);
  const queue: QueueEntry[] = [];
  for (const sourcePort of sourcePorts) {
    const vertexIndex = searchGraph.vertexIndexById.get(sourcePort.vertexId)!;
    if (!vertexAllowed[vertexIndex]) continue;
    const state = (vertexIndex * 2) + (sourcePort.axis - 1);
    const sourcePortIndex = demand.sourcePorts.indexOf(sourcePort);
    const cost = sourcePort.terminalSegment.length;
    if (cost + COST_EPSILON < distances[state]) {
      distances[state] = cost;
      previousState[state] = -2;
      sourcePortByState[state] = sourcePortIndex;
      pushQueue(queue, { state, cost });
    }
  }
  const targetPortsByVertex = new Map<number, OrthoweaveDemandPort[]>();
  for (const targetPort of targetPorts) {
    const vertexIndex = searchGraph.vertexIndexById.get(targetPort.vertexId)!;
    targetPortsByVertex.set(vertexIndex, [...(targetPortsByVertex.get(vertexIndex) ?? []), targetPort]);
  }
  let bestGoalState = -1;
  let bestTargetPort: OrthoweaveDemandPort | undefined;
  let bestGoalCost = Number.POSITIVE_INFINITY;
  while (queue.length > 0) {
    const current = popQueue(queue)!;
    if (Math.abs(current.cost - distances[current.state]) > COST_EPSILON) continue;
    if (current.cost > bestGoalCost + COST_EPSILON) break;
    const currentVertex = Math.floor(current.state / 2);
    const currentAxis = (current.state % 2) + 1 as 1 | 2;
    for (const targetPort of targetPortsByVertex.get(currentVertex) ?? []) {
      const goalCost = current.cost
        + targetPort.terminalSegment.length
        + (currentAxis === targetPort.axis ? 0 : options.bendPenalty);
      if (goalCost + COST_EPSILON < bestGoalCost
        || (Math.abs(goalCost - bestGoalCost) <= COST_EPSILON
          && targetPort.id.localeCompare(bestTargetPort?.id ?? '') < 0)) {
        bestGoalState = current.state;
        bestTargetPort = targetPort;
        bestGoalCost = goalCost;
      }
    }
    for (const neighbor of searchGraph.adjacency[currentVertex]) {
      const edge = graph.edges[neighbor.edgeIndex];
      if (!vertexAllowed[neighbor.vertexIndex]
        || !edgeAllowed[neighbor.edgeIndex]
        || options.bannedEdgeIds?.has(edge.id)) continue;
      const nextAxis = searchGraph.edgeAxisByIndex[neighbor.edgeIndex] as 1 | 2;
      const nextState = (neighbor.vertexIndex * 2) + (nextAxis - 1);
      const usage = options.edgeUsage?.get(edge.id) ?? 0;
      const congestionCost = usage * ((edge.length * 0.35) + 12);
      const nextCost = current.cost
        + edge.length
        + congestionCost
        + (currentAxis === nextAxis ? 0 : options.bendPenalty);
      if (nextCost + COST_EPSILON >= distances[nextState]) continue;
      distances[nextState] = nextCost;
      previousState[nextState] = current.state;
      previousEdge[nextState] = neighbor.edgeIndex;
      sourcePortByState[nextState] = sourcePortByState[current.state];
      pushQueue(queue, { state: nextState, cost: nextCost });
    }
  }
  if (bestGoalState < 0 || !bestTargetPort) return undefined;
  const reversedVertexIndices: number[] = [];
  const reversedEdgeIndices: number[] = [];
  let cursor = bestGoalState;
  while (cursor >= 0) {
    reversedVertexIndices.push(Math.floor(cursor / 2));
    if (previousState[cursor] === -2) break;
    reversedEdgeIndices.push(previousEdge[cursor]);
    cursor = previousState[cursor];
  }
  const sourcePortIndex = sourcePortByState[bestGoalState];
  const sourcePort = demand.sourcePorts[sourcePortIndex];
  if (!sourcePort) throw new Error(`Could not recover source port for ${demand.id}.`);
  const vertexIndices = reversedVertexIndices.reverse();
  const graphEdgeIndices = reversedEdgeIndices.reverse();
  const graphPoints = vertexIndices.map((index) => graph.vertices[index]);
  const graphSegments = graphEdgeIndices.map((edgeIndex, index): OrthoweaveCandidateSegment => {
    const start = graphPoints[index];
    const end = graphPoints[index + 1];
    return {
      edgeId: graph.edges[edgeIndex].id,
      start: { x: start.x, y: start.y },
      end: { x: end.x, y: end.y },
      length: graph.edges[edgeIndex].length,
    };
  });
  const targetTerminal = {
    ...bestTargetPort.terminalSegment,
    start: bestTargetPort.exit,
    end: bestTargetPort.boundary,
  };
  const segments = [sourcePort.terminalSegment, ...graphSegments, targetTerminal];
  const points = simplifyPoints([
    sourcePort.boundary,
    sourcePort.exit,
    ...graphPoints,
    bestTargetPort.exit,
    bestTargetPort.boundary,
  ]);
  const edgeIds = [...new Set(segments.map(({ edgeId }) => edgeId))];
  return {
    id: '',
    demandId: demand.id,
    sourcePortId: sourcePort.id,
    targetPortId: bestTargetPort.id,
    points,
    segments,
    edgeIds,
    graphEdgeIds: graphEdgeIndices.map((index) => graph.edges[index].id),
    length: segments.reduce((total, segment) => total + segment.length, 0),
    bends: Math.max(0, points.length - 2),
    stretch: 1,
  };
}

export function generateOrthoweaveCandidatePaths(
  problem: OrthoweaveRoutingProblem,
): Record<string, OrthoweaveCandidatePath[]> {
  const searchGraph = buildSearchGraph(problem.graph);
  return Object.fromEntries(problem.demands.map((demand) => {
    const legality = buildDemandLegality(problem.graph, demand);
    const reference = findShortestCandidate(problem.graph, searchGraph, demand, legality, { bendPenalty: 0 });
    if (!reference) throw new Error(`No legal path exists for routing demand ${demand.id}.`);
    const accepted = new Map<string, OrthoweaveCandidatePath>();
    const addCandidate = (candidate: OrthoweaveCandidatePath | undefined): void => {
      if (!candidate) return;
      const stretch = candidate.length / reference.length;
      if (stretch > MAX_CANDIDATE_STRETCH + COST_EPSILON) return;
      const withStretch = { ...candidate, stretch };
      accepted.set(candidateSignature(withStretch), withStretch);
    };
    addCandidate(reference);
    addCandidate(findShortestCandidate(problem.graph, searchGraph, demand, legality, {
      bendPenalty: ORTHOWEAVE_LAYOUT_CONSTANTS.routeBendPenalty,
    }));
    for (const sourcePort of demand.sourcePorts) {
      for (const targetPort of demand.targetPorts) {
        addCandidate(findShortestCandidate(problem.graph, searchGraph, demand, legality, {
          bendPenalty: ORTHOWEAVE_LAYOUT_CONSTANTS.routeBendPenalty,
          sourcePortId: sourcePort.id,
          targetPortId: targetPort.id,
        }));
      }
    }
    const replacementSeeds = [...accepted.values()]
      .sort((first, second) => first.length - second.length
        || first.bends - second.bends
        || candidateSignature(first).localeCompare(candidateSignature(second)));
    for (const seed of replacementSeeds) {
      const replacementEdges = [...new Set(seed.graphEdgeIds)]
        .map((edgeId) => problem.graph.edges[searchGraph.edgeIndexById.get(edgeId)!])
        .sort((first, second) => second.length - first.length || first.id.localeCompare(second.id));
      for (const edge of replacementEdges) {
        if (accepted.size >= MAX_CANDIDATES_PER_DEMAND) break;
        addCandidate(findShortestCandidate(problem.graph, searchGraph, demand, legality, {
          bendPenalty: ORTHOWEAVE_LAYOUT_CONSTANTS.routeBendPenalty,
          sourcePortId: seed.sourcePortId,
          targetPortId: seed.targetPortId,
          bannedEdgeIds: new Set([edge.id]),
        }));
      }
      if (accepted.size >= MAX_CANDIDATES_PER_DEMAND) break;
    }
    const edgeUsage = new Map<string, number>();
    for (const candidate of accepted.values()) {
      for (const edgeId of candidate.graphEdgeIds) edgeUsage.set(edgeId, (edgeUsage.get(edgeId) ?? 0) + 1);
    }
    for (let attempt = 0; accepted.size < MIN_CANDIDATES_PER_DEMAND && attempt < 64; attempt += 1) {
      const candidate = findShortestCandidate(problem.graph, searchGraph, demand, legality, {
        bendPenalty: ORTHOWEAVE_LAYOUT_CONSTANTS.routeBendPenalty,
        edgeUsage,
      });
      if (!candidate) break;
      addCandidate(candidate);
      for (const edgeId of candidate.graphEdgeIds) {
        edgeUsage.set(edgeId, (edgeUsage.get(edgeId) ?? 0) + 1);
      }
    }
    const candidates = [...accepted.values()]
      .sort((first, second) => first.length - second.length
        || first.bends - second.bends
        || candidateSignature(first).localeCompare(candidateSignature(second)))
      .slice(0, MAX_CANDIDATES_PER_DEMAND)
      .map((candidate, index) => ({ ...candidate, id: `${demand.id}:candidate:${index}` }));
    if (candidates.length < MIN_CANDIDATES_PER_DEMAND) {
      throw new Error(
        `Routing demand ${demand.id} has ${candidates.length} bounded-stretch candidates; expected at least ${MIN_CANDIDATES_PER_DEMAND}.`,
      );
    }
    return [demand.id, candidates];
  }));
}

export function buildOrthoweaveNetworkStudy(
  ontology: Ontology,
  layout: OrthoweaveLayout,
  options: OrthoweaveLayoutOptions = {},
): OrthoweaveNetworkStudy {
  const problem = buildOrthoweaveRoutingProblem(ontology, layout, options);
  return {
    ...problem,
    candidatesByDemand: generateOrthoweaveCandidatePaths(problem),
  };
}

export const ORTHOWEAVE_NETWORK_STUDY_CONSTANTS = {
  minimumCandidatesPerDemand: MIN_CANDIDATES_PER_DEMAND,
  maximumCandidatesPerDemand: MAX_CANDIDATES_PER_DEMAND,
  maximumCandidateStretch: MAX_CANDIDATE_STRETCH,
} as const;
