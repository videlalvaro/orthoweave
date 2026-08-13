import type { ElkNode } from 'elkjs/lib/elk-api.js';
import {
	orthoweaveNodeSize as measureInternalNode,
	buildOrthoweaveElkGraph,
	computeOrthoweaveLayout,
	endpointPorts as internalEndpointPorts,
	expandObstacle as internalExpandObstacle,
	ORTHOWEAVE_LAYOUT_CONSTANTS,
	placeOrthoweaveRouteLabels,
	pointInsideObstacle as internalPointInsideObstacle,
	segmentIntersectsObstacle as internalSegmentIntersectsObstacle,
	type OrthoweaveLayoutNode as InternalLayoutNode,
	type OrthoweaveLayoutRoute as InternalRoutedEdge,
	type OrthoweaveLayout as InternalLayout,
	type RouteObstacle as InternalObstacle,
} from './layout-engine.js';
import {
	buildOrthoweaveNetworkCorridors,
	measureOrthoweaveRouteNetwork,
	type OrthoweaveNetworkCorridor as InternalNetworkCorridor,
	type OrthoweaveNetworkMetrics as InternalNetworkMetrics,
} from './route-network.js';
import {
	buildOrthoweaveNetworkStudy,
	buildOrthoweaveRoutingProblem,
	ORTHOWEAVE_NETWORK_STUDY_CONSTANTS,
	generateOrthoweaveCandidatePaths,
	type OrthoweaveCandidatePath as InternalCandidatePath,
	type OrthoweaveCandidateSegment as InternalCandidateSegment,
	type OrthoweaveDemandPort as InternalDemandPort,
	type OrthoweaveNetworkEdge as InternalNetworkEdge,
	type OrthoweaveNetworkStudy as InternalNetworkStudy,
	type OrthoweaveNetworkVertex as InternalNetworkVertex,
	type OrthoweaveRoutingDemand as InternalRoutingDemand,
	type OrthoweaveRoutingProblem as InternalRoutingProblem,
	type OrthoweaveStudyObstacle as InternalStudyObstacle,
	type OrthoweaveVisibilityGraph as InternalVisibilityGraph,
} from './route-study.js';
import {
	ORTHOWEAVE_OPTIMIZATION_CONSTANTS,
	optimizeOrthoweaveNetwork,
	optimizeOrthoweaveNetworkDeterministically,
	type OrthoweaveNetworkSolution as InternalNetworkSolution,
	type OrthoweaveOptimizationModelStats as InternalOptimizationModelStats,
} from './route-optimizer.js';
import {
	computeOptimizedOrthoweaveLayout,
	optimizeOrthoweaveLayout,
} from './optimized-layout.js';
import type {
	OrthoweaveLayoutOptions as InternalLayoutOptions,
	OrthoweaveOntology as InternalGraph,
} from './internal-types.js';

export type EdgeKind =
	| 'association'
	| 'containment'
	| 'dependency'
	| 'integration'
	| 'data-flow';

export interface NodeInput {
	id: string;
	label: string;
}

export interface EdgeInput {
	id: string;
	label: string;
	source: string;
	target: string;
	kind: EdgeKind;
}

export interface GraphInput {
	nodes: readonly NodeInput[];
	edges: readonly EdgeInput[];
}

export interface GroupDefinition {
	id: string;
	label: string;
	memberIds: readonly string[];
}

export interface LayoutOptions {
	groups?: readonly GroupDefinition[];
	focusNodeIds?: readonly string[];
	compactNodeIds?: readonly string[];
}

export interface QualityGates {
	minimumUnionInkReduction?: number;
	minimumSingletonInkReduction?: number;
	minimumPaintedCorridorReduction?: number;
	maximumP95Stretch?: number;
	maximumStretch?: number;
}

export interface OptimizedLayoutOptions extends LayoutOptions {
	qualityGates?: QualityGates;
}

export interface Point {
	x: number;
	y: number;
}

export interface LayoutNode extends Point {
	id: string;
	width: number;
	height: number;
	compoundId?: string;
	groupId?: string;
}

export interface LayoutFrame extends LayoutNode {
	titleBounds: LayoutNode;
}

export interface LabelBounds extends Point {
	width: number;
	height: number;
}

export interface RoutedEdge {
	id: string;
	from: string;
	to: string;
	kind: Exclude<EdgeKind, 'containment' | 'dependency'>;
	sections: Point[][];
	label: LabelBounds;
}

export interface Layout {
	width: number;
	height: number;
	compounds: LayoutFrame[];
	groups: LayoutFrame[];
	nodes: LayoutNode[];
	routes: RoutedEdge[];
}

export interface Obstacle extends LabelBounds {
	id: string;
}

export interface Port {
	boundary: Point;
	exit: Point;
	axis: 1 | 2;
}

export interface CorridorOptions {
	partitionByKind?: boolean;
	mergeByTrafficTier?: boolean;
	preserveKindMembership?: boolean;
}

export type NetworkCorridor = InternalNetworkCorridor;
export type NetworkMetrics = InternalNetworkMetrics;
export type StudyObstacle = InternalStudyObstacle;
export type NetworkVertex = InternalNetworkVertex;
export type NetworkEdge = InternalNetworkEdge;
export type VisibilityGraph = InternalVisibilityGraph;
export type CandidateSegment = InternalCandidateSegment;
export type DemandPort = InternalDemandPort;
export type RoutingDemand = InternalRoutingDemand;
export type CandidatePath = InternalCandidatePath;
export type RoutingProblem = InternalRoutingProblem;
export type NetworkStudy = InternalNetworkStudy;
export type OptimizationModelStats = InternalOptimizationModelStats;
export type NetworkSolution = Omit<InternalNetworkSolution, 'selectedRoutes'> & {
	selectedRoutes: RoutedEdge[];
};

function duplicateIds(values: readonly { id: string }[]): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const { id } of values) {
		if (seen.has(id)) duplicates.add(id);
		seen.add(id);
	}
	return [...duplicates].sort();
}

export function validateGraph(graph: GraphInput, options: LayoutOptions = {}): void {
	const duplicateNodeIds = duplicateIds(graph.nodes);
	if (duplicateNodeIds.length > 0) {
		throw new Error(`Duplicate node IDs: ${duplicateNodeIds.join(', ')}.`);
	}
	const duplicateEdgeIds = duplicateIds(graph.edges);
	if (duplicateEdgeIds.length > 0) {
		throw new Error(`Duplicate edge IDs: ${duplicateEdgeIds.join(', ')}.`);
	}
	const nodeIds = new Set(graph.nodes.map(({ id }) => id));
	for (const edge of graph.edges) {
		if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
			throw new Error(`Edge ${edge.id} references an unknown endpoint.`);
		}
	}
	const groups = options.groups ?? [];
	const duplicateGroupIds = duplicateIds(groups);
	if (duplicateGroupIds.length > 0) {
		throw new Error(`Duplicate group IDs: ${duplicateGroupIds.join(', ')}.`);
	}
	const groupedNodeIds = new Set<string>();
	for (const group of groups) {
		if (nodeIds.has(group.id)) throw new Error(`Group ID ${group.id} conflicts with a node ID.`);
		for (const memberId of group.memberIds) {
			if (!nodeIds.has(memberId)) {
				throw new Error(`Group ${group.id} references unknown node ${memberId}.`);
			}
			if (groupedNodeIds.has(memberId)) {
				throw new Error(`Node ${memberId} belongs to more than one explicit group.`);
			}
			groupedNodeIds.add(memberId);
		}
	}
	const containmentByNode = Map.groupBy(
		graph.edges.filter(({ kind }) => kind === 'containment'),
		({ source }) => source,
	);
	const multiplyContained = [...containmentByNode]
		.filter(([, edges]) => edges.length > 1)
		.map(([nodeId]) => nodeId)
		.sort();
	if (multiplyContained.length > 0) {
		throw new Error(`Nodes have more than one containment parent: ${multiplyContained.join(', ')}.`);
	}
}

function toInternalGraph(graph: GraphInput): InternalGraph {
	return {
		entityTypes: graph.nodes.map(({ id, label }) => ({ id, name: label })),
		relationships: graph.edges.map(({ id, label, source, target, kind }) => ({
			id,
			name: label,
			from: source,
			to: target,
			kind,
		})),
	};
}

function toInternalOptions(options: LayoutOptions): InternalLayoutOptions {
	return {
		groups: options.groups,
		focusEntityIds: options.focusNodeIds,
		compactEntityIds: options.compactNodeIds,
	};
}

function fromInternalNode(node: InternalLayoutNode): LayoutNode {
	return {
		id: node.id,
		x: node.x,
		y: node.y,
		width: node.width,
		height: node.height,
		...(node.ownerId ? { compoundId: node.ownerId } : {}),
		...(node.platformGroupId ? { groupId: node.platformGroupId } : {}),
	};
}

function toInternalNode(node: LayoutNode): InternalLayoutNode {
	return {
		id: node.id,
		x: node.x,
		y: node.y,
		width: node.width,
		height: node.height,
		...(node.compoundId ? { ownerId: node.compoundId } : {}),
		...(node.groupId ? { platformGroupId: node.groupId } : {}),
	};
}

function fromInternalFrame(frame: InternalLayout['workloads'][number]): LayoutFrame {
	return {
		...fromInternalNode(frame),
		titleBounds: fromInternalNode(frame.titleBounds),
	};
}

function toInternalFrame(frame: LayoutFrame): InternalLayout['workloads'][number] {
	return {
		...toInternalNode(frame),
		titleBounds: toInternalNode(frame.titleBounds),
	};
}

function fromInternalLayout(layout: InternalLayout): Layout {
	return {
		width: layout.width,
		height: layout.height,
		compounds: layout.workloads.map(fromInternalFrame),
		groups: layout.platformGroups.map(fromInternalFrame),
		nodes: layout.nodes.map(fromInternalNode),
		routes: layout.routes,
	};
}

function toInternalLayout(layout: Layout): InternalLayout {
	return {
		width: layout.width,
		height: layout.height,
		workloads: layout.compounds.map(toInternalFrame),
		platformGroups: layout.groups.map(toInternalFrame),
		nodes: layout.nodes.map(toInternalNode),
		routes: layout.routes as InternalRoutedEdge[],
	};
}

export function measureNode(
	id: string,
	label: string,
	options: Pick<LayoutOptions, 'focusNodeIds' | 'compactNodeIds'> = {},
): { width: number; height: number } {
	return measureInternalNode(id, label, toInternalOptions(options));
}

export function buildElkGraph(graph: GraphInput, options: LayoutOptions = {}): ElkNode {
	validateGraph(graph, options);
	return buildOrthoweaveElkGraph(toInternalGraph(graph), toInternalOptions(options));
}

export async function computeLayout(
	graph: GraphInput,
	options: LayoutOptions = {},
): Promise<Layout> {
	validateGraph(graph, options);
	return fromInternalLayout(
		await computeOrthoweaveLayout(toInternalGraph(graph), toInternalOptions(options)),
	);
}

export function placeRouteLabels(
	graph: GraphInput,
	layout: Omit<Layout, 'routes'>,
	routes: RoutedEdge[],
	options: LayoutOptions = {},
): RoutedEdge[] {
	validateGraph(graph, options);
	const internalLayout = toInternalLayout({ ...layout, routes: [] });
	return placeOrthoweaveRouteLabels(
		toInternalGraph(graph),
		internalLayout,
		routes as InternalRoutedEdge[],
		toInternalOptions(options),
	);
}

export function buildRoutingProblem(
	graph: GraphInput,
	layout: Layout,
	options: LayoutOptions = {},
): RoutingProblem {
	validateGraph(graph, options);
	return buildOrthoweaveRoutingProblem(
		toInternalGraph(graph),
		toInternalLayout(layout),
		toInternalOptions(options),
	);
}

export function generateCandidatePaths(problem: RoutingProblem): Record<string, CandidatePath[]> {
	return generateOrthoweaveCandidatePaths(problem);
}

export function buildNetworkStudy(
	graph: GraphInput,
	layout: Layout,
	options: LayoutOptions = {},
): NetworkStudy {
	validateGraph(graph, options);
	return buildOrthoweaveNetworkStudy(
		toInternalGraph(graph),
		toInternalLayout(layout),
		toInternalOptions(options),
	);
}

export function buildNetworkCorridors(
	routes: RoutedEdge[],
	options: CorridorOptions = {},
): NetworkCorridor[] {
	return buildOrthoweaveNetworkCorridors(routes as InternalRoutedEdge[], options);
}

export function measureRouteNetwork(routes: RoutedEdge[]): NetworkMetrics {
	return measureOrthoweaveRouteNetwork(routes as InternalRoutedEdge[]);
}

export function optimizeNetworkDeterministically(study: NetworkStudy): NetworkSolution {
	return optimizeOrthoweaveNetworkDeterministically(study) as NetworkSolution;
}

export async function optimizeNetwork(study: NetworkStudy): Promise<NetworkSolution> {
	return optimizeOrthoweaveNetwork(study) as Promise<NetworkSolution>;
}

export function optimizeLayout(
	graph: GraphInput,
	baselineLayout: Layout,
	options: OptimizedLayoutOptions = {},
): Layout {
	validateGraph(graph, options);
	return fromInternalLayout(optimizeOrthoweaveLayout(
		toInternalGraph(graph),
		toInternalLayout(baselineLayout),
		toInternalOptions(options),
		options.qualityGates,
	));
}

export async function computeOptimizedLayout(
	graph: GraphInput,
	options: OptimizedLayoutOptions = {},
): Promise<Layout> {
	validateGraph(graph, options);
	return fromInternalLayout(await computeOptimizedOrthoweaveLayout(
		toInternalGraph(graph),
		toInternalOptions(options),
		options.qualityGates,
	));
}

export function expandObstacle(
	id: string,
	node: LayoutNode,
	clearance?: number,
): Obstacle {
	return internalExpandObstacle(id, toInternalNode(node), clearance);
}

export function pointInsideObstacle(candidate: Point, obstacle: Obstacle): boolean {
	return internalPointInsideObstacle(candidate, obstacle as InternalObstacle);
}

export function segmentIntersectsObstacle(
	start: Point,
	end: Point,
	obstacle: Obstacle,
): boolean {
	return internalSegmentIntersectsObstacle(start, end, obstacle as InternalObstacle);
}

export function endpointPorts(node: LayoutNode, headerHeight = 0): Port[] {
	return internalEndpointPorts(toInternalNode(node), headerHeight);
}

export const LAYOUT_CONSTANTS = ORTHOWEAVE_LAYOUT_CONSTANTS;
export const NETWORK_STUDY_CONSTANTS = ORTHOWEAVE_NETWORK_STUDY_CONSTANTS;
export const OPTIMIZATION_CONSTANTS = ORTHOWEAVE_OPTIMIZATION_CONSTANTS;