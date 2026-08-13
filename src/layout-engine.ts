import ElkBundled, {
  type ElkNode,
} from 'elkjs/lib/elk.bundled.js';
import type {
  ELK as ElkInstance,
  ELKConstructorArguments,
} from 'elkjs/lib/elk-api.js';
import type {
  OrthoweaveLayoutRelationship as Relationship,
  OrthoweaveLayoutOptions,
  OrthoweaveOntology as Ontology,
  OrthoweaveRelationshipKind as RelationshipKind,
} from './internal-types.js';

const ELK = ElkBundled as unknown as {
  new(args?: ELKConstructorArguments): ElkInstance;
};

const WORKLOAD_HEADER_HEIGHT = 64;
const WORKLOAD_PADDING = 24;
const WORKLOAD_COLUMN_GAP = 72;
const WORKLOAD_ROW_GAP = 56;
const PLATFORM_GROUP_HEADER_HEIGHT = 48;
const PLATFORM_GROUP_PADDING = 20;
const ROUTE_LABEL_HEIGHT = 20;
const COMPOUND_MARGIN = 36;
const COMPOUND_HORIZONTAL_GAP = 112;
const COMPOUND_VERTICAL_GAP = 104;
const COMPOUND_CENTRALITY_WEIGHT = 0.6;
const TARGET_LAYOUT_ASPECT_RATIO = 1.99;
const ROUTE_CLEARANCE = 12;
const ROUTE_BEND_PENALTY = 28;
const ROUTE_OVERLAP_PENALTY = 100_000;
const ROUTE_SHARED_TRUNK_DISCOUNT = 0.82;
const ROUTE_ENDPOINT_TRUNK_DISCOUNT = 0.97;
const ROUTE_MAX_DETOUR_RATIO = 4;
const ROUTE_MAX_DETOUR_FLOOR = 2_000;
const ROUTE_MAX_LENGTH = 4_000;
const ROUTE_LANE_CLEARANCE = 10;
const ROUTE_CORNER_CLEARANCE = 22;
const FOCUS_ROUTE_CLEARANCE = 17;
const WORKLOAD_TITLE_LEFT_INSET = 44;
const WORKLOAD_TITLE_RIGHT_PADDING = 14;
const WORKLOAD_TITLE_CHARACTER_WIDTH = 8;

export interface OrthoweavePoint {
  x: number;
  y: number;
}

export interface OrthoweaveLayoutNode extends OrthoweavePoint {
  id: string;
  width: number;
  height: number;
  ownerId?: string;
  platformGroupId?: string;
}

export interface OrthoweaveLayoutWorkload extends OrthoweaveLayoutNode {
  titleBounds: OrthoweaveLayoutNode;
}

export interface OrthoweaveLayoutPlatformGroup extends OrthoweaveLayoutNode {
  titleBounds: OrthoweaveLayoutNode;
}

export interface OrthoweaveLayoutLabel extends OrthoweavePoint {
  width: number;
  height: number;
}

export interface OrthoweaveLayoutRoute {
  id: string;
  from: string;
  to: string;
  kind: Exclude<RelationshipKind, 'containment' | 'dependency'>;
  sections: OrthoweavePoint[][];
  label: OrthoweaveLayoutLabel;
}

export interface OrthoweaveLayout {
  width: number;
  height: number;
  workloads: OrthoweaveLayoutWorkload[];
  platformGroups: OrthoweaveLayoutPlatformGroup[];
  nodes: OrthoweaveLayoutNode[];
  routes: OrthoweaveLayoutRoute[];
}

interface CompoundPlacement {
  nodes: ElkNode[];
  width: number;
  height: number;
}

interface CompoundRowLayout {
  positions: Map<string, OrthoweavePoint>;
  width: number;
  height: number;
  envelopeWaste: number;
}

interface CompoundConnectivity {
  incoming: number;
  outgoing: number;
  memberCount: number;
}

export interface RouteObstacle extends OrthoweaveLayoutLabel {
  id: string;
}

export interface RoutePort {
  boundary: OrthoweavePoint;
  exit: OrthoweavePoint;
  axis: 1 | 2;
}

interface RoutedSegment {
  start: OrthoweavePoint;
  end: OrthoweavePoint;
  from: string;
  to: string;
  kind: RelationshipKind;
  startIsBend: boolean;
  endIsBend: boolean;
}

interface QueueEntry {
  state: number;
  cost: number;
}

function displayName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function wrappedLineCount(value: string, maxCharacters: number): number {
  const words = displayName(value).split(/\s+/);
  let lines = 1;
  let currentLength = 0;
  for (const word of words) {
    const candidateLength = currentLength === 0 ? word.length : currentLength + word.length + 1;
    if (candidateLength <= maxCharacters || currentLength === 0) currentLength = candidateLength;
    else {
      lines += 1;
      currentLength = word.length;
    }
  }
  return lines;
}

export function orthoweaveNodeSize(
  id: string,
  name: string,
  options: Pick<OrthoweaveLayoutOptions, 'focusEntityIds' | 'compactEntityIds'> = {},
): { width: number; height: number } {
  const focus = options.focusEntityIds?.includes(id) ?? false;
  const compact = options.compactEntityIds?.includes(id) ?? false;
  const width = focus ? 126 : compact ? 86 : 102;
  const maxCharacters = focus ? 17 : compact ? 13 : 14;
  const lines = wrappedLineCount(name, maxCharacters);
  return {
    width,
    height: Math.max(focus ? 54 : 38, 18 + (lines * 10)),
  };
}

function routeLabelSize(relationship: Relationship): { width: number; height: number } {
  const label = relationship.kind === 'association'
    ? `ALSO / ${displayName(relationship.to)}`
    : displayName(relationship.name);
  return {
    width: Math.max(58, (label.length * 5.2) + 18),
    height: ROUTE_LABEL_HEIGHT,
  };
}

function quantize(value: number | undefined): number {
  return Math.round((value ?? 0) * 2) / 2;
}

function orthogonalize(points: OrthoweavePoint[]): OrthoweavePoint[] {
  const normalized = [points[0]];
  for (const current of points.slice(1)) {
    const previous = normalized[normalized.length - 1];
    if (previous.x === current.x && previous.y === current.y) continue;
    if (previous.x !== current.x && previous.y !== current.y) {
      normalized.push({ x: previous.x, y: current.y });
    }
    normalized.push(current);
  }
  return normalized;
}

type SemanticRelationship = Relationship & {
  kind: Exclude<RelationshipKind, 'containment' | 'dependency'>;
};

function semanticRelationships(ontology: Ontology): SemanticRelationship[] {
  return ontology.relationships
    .filter((relationship): relationship is SemanticRelationship => relationship.kind === 'association'
      || relationship.kind === 'integration'
      || relationship.kind === 'data-flow')
    .sort((first, second) => first.id.localeCompare(second.id));
}

function elkItemNode(id: string, name: string, options: OrthoweaveLayoutOptions): ElkNode {
  const size = orthoweaveNodeSize(id, name, options);
  return {
    id,
    ...size,
    layoutOptions: {
      'elk.portConstraints': 'FREE',
    },
  };
}

function longestSegmentMidpoint(sections: OrthoweavePoint[][]): OrthoweavePoint {
  let longest = { length: -1, midpoint: { x: 0, y: 0 } };
  for (const section of sections) {
    for (let index = 1; index < section.length; index += 1) {
      const start = section[index - 1];
      const end = section[index];
      const length = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
      if (length > longest.length) {
        longest = {
          length,
          midpoint: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
        };
      }
    }
  }
  return longest.midpoint;
}

function rectanglesOverlap(first: OrthoweaveLayoutLabel, second: OrthoweaveLayoutLabel, gap = 0): boolean {
  return first.x < second.x + second.width + gap
    && first.x + first.width + gap > second.x
    && first.y < second.y + second.height + gap
    && first.y + first.height + gap > second.y;
}

function labelCandidates(route: OrthoweaveLayoutRoute, size: { width: number; height: number }): OrthoweaveLayoutLabel[] {
  const fractions = [0.5, 0.35, 0.65, 0.2, 0.8];
  const offsets = [0, -18, 18, -36, 36, -54, 54, -72, 72, -90, 90];
  const candidates: Array<OrthoweaveLayoutLabel & { segmentLength: number }> = [];
  for (const section of route.sections.map(simplifyRoutePoints)) {
    for (let index = 1; index < section.length; index += 1) {
      const start = section[index - 1];
      const end = section[index];
      const horizontal = start.y === end.y;
      const segmentLength = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
      for (const fraction of fractions) {
        const centerX = start.x + ((end.x - start.x) * fraction);
        const centerY = start.y + ((end.y - start.y) * fraction);
        if (horizontal && segmentLength >= 18) {
          for (const offset of offsets) {
            for (const tangentOffset of [0, -(size.width / 2) - 12, (size.width / 2) + 12, -size.width - 24, size.width + 24]) {
              candidates.push({
                x: quantize(centerX - (size.width / 2) + tangentOffset),
                y: quantize(centerY - (size.height / 2) + offset),
                ...size,
                segmentLength,
              });
            }
          }
        } else if (!horizontal && segmentLength >= 18) {
          for (const offset of [
            8,
            -size.width - 8,
            26,
            -size.width - 26,
            44,
            -size.width - 44,
            62,
            -size.width - 62,
            80,
            -size.width - 80,
            98,
            -size.width - 98,
          ]) {
            for (const tangentOffset of [0, -size.height - 12, size.height + 12, -(size.height * 2) - 24, (size.height * 2) + 24]) {
              candidates.push({
                x: quantize(start.x + offset),
                y: quantize(centerY - (size.height / 2) + tangentOffset),
                ...size,
                segmentLength,
              });
            }
          }
        }
      }
    }
  }
  return candidates
    .sort((first, second) => second.segmentLength - first.segmentLength)
    .map((candidate) => ({
      x: candidate.x,
      y: candidate.y,
      width: candidate.width,
      height: candidate.height,
    }));
}

function placeRouteLabels(
  routes: OrthoweaveLayoutRoute[],
  obstacles: OrthoweaveLayoutLabel[],
  relationships: Map<string, Relationship>,
  width: number,
  height: number,
): OrthoweaveLayoutRoute[] {
  const placed: OrthoweaveLayoutLabel[] = [];
  const labelsByRouteId = new Map<string, OrthoweaveLayoutLabel>();
  const placements = routes.map((route) => {
    const relationship = relationships.get(route.id);
    if (!relationship) throw new Error(`Cannot place a label for unknown relationship ${route.id}.`);
    const size = routeLabelSize(relationship);
    const candidates = labelCandidates(route, size).filter((candidate) => candidate.x >= 0
      && candidate.y >= 0
      && candidate.x + candidate.width <= width
      && candidate.y + candidate.height <= height
      && obstacles.every((obstacle) => !rectanglesOverlap(candidate, obstacle, 0.5)));
    return { route, candidates };
  }).sort((first, second) => first.candidates.length - second.candidates.length
    || first.route.id.localeCompare(second.route.id));
  for (const { route, candidates } of placements) {
    const label = candidates.find((candidate) => placed.every((other) => !rectanglesOverlap(candidate, other, 2)));
    if (!label) {
      throw new Error(`Could not place route label ${route.id}: ${candidates.length} card/title-safe candidates, none clear prior labels.`);
    }
    placed.push(label);
    labelsByRouteId.set(route.id, label);
  }
  return routes.map((route) => ({ ...route, label: labelsByRouteId.get(route.id) ?? route.label }));
}

export function placeOrthoweaveRouteLabels(
  ontology: Ontology,
  layout: Omit<OrthoweaveLayout, 'routes'>,
  routes: OrthoweaveLayoutRoute[],
  options: OrthoweaveLayoutOptions = {},
): OrthoweaveLayoutRoute[] {
  const focusIds = new Set(options.focusEntityIds ?? []);
  const obstacles: OrthoweaveLayoutLabel[] = [
    ...layout.nodes.map(({ id, x, y, width, height }) => {
      const halo = focusIds.has(id) ? 5 : 0;
      return { x: x - halo, y: y - halo, width: width + (halo * 2), height: height + (halo * 2) };
    }),
    ...layout.workloads.map(({ titleBounds: { x, y, width, height } }) => ({ x, y, width, height })),
    ...layout.platformGroups.map(({ titleBounds: { x, y, width, height } }) => ({ x, y, width, height })),
  ];
  return placeRouteLabels(
    routes,
    obstacles,
    new Map(semanticRelationships(ontology).map((relationship) => [relationship.id, relationship])),
    layout.width,
    layout.height,
  );
}

function absoluteNodes(node: ElkNode, offset: OrthoweavePoint, ownerId?: string): OrthoweaveLayoutNode[] {
  const x = offset.x + quantize(node.x);
  const y = offset.y + quantize(node.y);
  const children = node.children ?? [];
  return [
    ...(ownerId ? [{
      id: node.id,
      x,
      y,
      width: quantize(node.width),
      height: quantize(node.height),
      ownerId,
    }] : []),
    ...children.flatMap((child) => absoluteNodes(child, { x, y }, node.id)),
  ];
}

function relationshipPlacementWeight(kind: RelationshipKind | undefined): number {
  if (kind === 'data-flow') return 6;
  if (kind === 'integration') return 2.5;
  if (kind === 'association') return 0.75;
  return 0;
}

function collectCompoundOwners(nodes: ElkNode[]): Map<string, string> {
  const owners = new Map<string, string>();
  const visit = (node: ElkNode, ownerId: string): void => {
    owners.set(node.id, ownerId);
    for (const child of node.children ?? []) visit(child, ownerId);
  };
  for (const node of nodes) visit(node, node.id);
  return owners;
}

function collectCompoundConnectivity(
  relationships: Relationship[],
  ownerByEntityId: Map<string, string>,
): Map<string, CompoundConnectivity> {
  const connectivity = new Map<string, CompoundConnectivity>();
  const membersByCompound = new Map<string, Set<string>>();
  for (const relationship of relationships) {
    for (const endpointId of [relationship.from, relationship.to]) {
      const ownerId = ownerByEntityId.get(endpointId);
      if (!ownerId) continue;
      const members = membersByCompound.get(ownerId) ?? new Set<string>();
      members.add(endpointId);
      membersByCompound.set(ownerId, members);
    }
  }
  const add = (id: string, direction: 'incoming' | 'outgoing', weight: number): void => {
    const current = connectivity.get(id) ?? {
      incoming: 0,
      outgoing: 0,
      memberCount: membersByCompound.get(id)?.size ?? 1,
    };
    current[direction] += weight;
    connectivity.set(id, current);
  };
  for (const relationship of relationships) {
    const sourceId = ownerByEntityId.get(relationship.from);
    const targetId = ownerByEntityId.get(relationship.to);
    if (!sourceId || !targetId || sourceId === targetId) continue;
    const weight = relationshipPlacementWeight(relationship.kind);
    add(sourceId, 'outgoing', weight);
    add(targetId, 'incoming', weight);
  }
  return connectivity;
}

function fitWorkloadTitle(node: ElkNode, title: string): ElkNode {
  const minimumWidth = quantize(
    WORKLOAD_TITLE_LEFT_INSET
      + (displayName(title).length * WORKLOAD_TITLE_CHARACTER_WIDTH)
      + WORKLOAD_TITLE_RIGHT_PADDING,
  );
  const currentWidth = quantize(node.width);
  if (currentWidth >= minimumWidth) return node;
  const childOffset = quantize((minimumWidth - currentWidth) / 2);
  return {
    ...node,
    width: minimumWidth,
    children: (node.children ?? []).map((child) => ({
      ...child,
      x: quantize(child.x) + childOffset,
    })),
  };
}

function workloadColumnCount(itemCount: number): number {
  if (itemCount <= 3) return itemCount;
  if (itemCount === 4) return 2;
  return Math.min(3, itemCount);
}

function packWorkloadChildren(node: ElkNode): ElkNode {
  const children = [...(node.children ?? [])].sort((first, second) =>
    quantize(first.x) - quantize(second.x)
      || quantize(first.y) - quantize(second.y)
      || first.id.localeCompare(second.id));
  if (children.length === 0) return node;

  const columnCount = workloadColumnCount(children.length);
  const rowCount = Math.ceil(children.length / columnCount);
  const columnWidths = Array.from({ length: columnCount }, (_, columnIndex) => Math.max(
    ...children
      .filter((_, index) => index % columnCount === columnIndex)
      .map((child) => quantize(child.width)),
  ));
  const rowHeights = Array.from({ length: rowCount }, (_, rowIndex) => Math.max(
    ...children
      .slice(rowIndex * columnCount, (rowIndex + 1) * columnCount)
      .map((child) => quantize(child.height)),
  ));
  const contentWidth = columnWidths.reduce((sum, width) => sum + width, 0)
    + (Math.max(0, columnCount - 1) * WORKLOAD_COLUMN_GAP);
  const contentHeight = rowHeights.reduce((sum, height) => sum + height, 0)
    + (Math.max(0, rowCount - 1) * WORKLOAD_ROW_GAP);
  const columnLefts = columnWidths.map((_, columnIndex) => WORKLOAD_PADDING
    + columnWidths.slice(0, columnIndex).reduce((sum, width) => sum + width, 0)
    + (columnIndex * WORKLOAD_COLUMN_GAP));
  const rowTops = rowHeights.map((_, rowIndex) => WORKLOAD_HEADER_HEIGHT + WORKLOAD_PADDING
    + rowHeights.slice(0, rowIndex).reduce((sum, height) => sum + height, 0)
    + (rowIndex * WORKLOAD_ROW_GAP));

  return {
    ...node,
    width: quantize(contentWidth + (WORKLOAD_PADDING * 2)),
    height: quantize(WORKLOAD_HEADER_HEIGHT + (WORKLOAD_PADDING * 2) + contentHeight),
    children: children.map((child, index) => {
      const columnIndex = index % columnCount;
      const rowIndex = Math.floor(index / columnCount);
      return {
        ...child,
        x: quantize(columnLefts[columnIndex] + ((columnWidths[columnIndex] - quantize(child.width)) / 2)),
        y: quantize(rowTops[rowIndex]),
      };
    }),
  };
}

function rowPatterns(itemCount: number): number[][] {
  const rowCount = Math.max(2, Math.round(Math.sqrt(itemCount)));
  const patterns: number[][] = [];
  const build = (remaining: number, current: number[]): void => {
    if (current.length === rowCount - 1) {
      if (remaining > 0) patterns.push([...current, remaining]);
      return;
    }
    const rowsLeft = rowCount - current.length - 1;
    for (let size = 1; size <= remaining - rowsLeft; size += 1) build(remaining - size, [...current, size]);
  };
  build(itemCount, []);
  const average = itemCount / rowCount;
  return patterns.filter((pattern) => Math.max(...pattern) - Math.min(...pattern) <= 2
    && pattern.every((size) => Math.abs(size - average) <= 2));
}

function layoutCompoundRows(
  order: string[],
  pattern: number[],
  nodeById: Map<string, ElkNode>,
): CompoundRowLayout {
  const rows: Array<{ ids: string[]; width: number; height: number }> = [];
  let offset = 0;
  for (const count of pattern) {
    const ids = order.slice(offset, offset + count);
    offset += count;
    const rowNodes = ids.map((id) => nodeById.get(id));
    if (rowNodes.some((node) => !node?.width || !node.height)) {
      throw new Error(`Cannot place unsized compound row: ${ids.join(', ')}.`);
    }
    rows.push({
      ids,
      width: rowNodes.reduce((sum, node) => sum + (node?.width ?? 0), 0)
        + (Math.max(0, ids.length - 1) * COMPOUND_HORIZONTAL_GAP),
      height: Math.max(...rowNodes.map((node) => node?.height ?? 0)),
    });
  }
  const naturalWidth = Math.max(...rows.map(({ width }) => width)) + (COMPOUND_MARGIN * 2);
  const height = rows.reduce((sum, row) => sum + row.height, 0)
    + (Math.max(0, rows.length - 1) * COMPOUND_VERTICAL_GAP)
    + (COMPOUND_MARGIN * 2);
  const width = Math.max(naturalWidth, height * TARGET_LAYOUT_ASPECT_RATIO);
  const positions = new Map<string, OrthoweavePoint>();
  let y = COMPOUND_MARGIN;
  let envelopeWaste = 0;
  for (const row of rows) {
    let x = (width - row.width) / 2;
    for (const id of row.ids) {
      const node = nodeById.get(id)!;
      positions.set(id, {
        x: quantize(x),
        y: quantize(y + ((row.height - (node.height ?? 0)) / 2)),
      });
      x += (node.width ?? 0) + COMPOUND_HORIZONTAL_GAP;
      envelopeWaste += (node.width ?? 0) * (row.height - (node.height ?? 0));
    }
    y += row.height + COMPOUND_VERTICAL_GAP;
  }
  return { positions, width: quantize(width), height: quantize(height), envelopeWaste };
}

function compoundPlacementScore(
  layout: CompoundRowLayout,
  relationships: Relationship[],
  ownerByEntityId: Map<string, string>,
  nodeById: Map<string, ElkNode>,
  connectivityByCompound: Map<string, CompoundConnectivity>,
): number {
  let adjacencyCost = 0;
  for (const relationship of relationships) {
    const firstId = ownerByEntityId.get(relationship.from);
    const secondId = ownerByEntityId.get(relationship.to);
    if (!firstId || !secondId || firstId === secondId) continue;
    const first = nodeById.get(firstId)!;
    const second = nodeById.get(secondId)!;
    const firstPosition = layout.positions.get(firstId)!;
    const secondPosition = layout.positions.get(secondId)!;
    const horizontalDistance = Math.max(
      firstPosition.x - (secondPosition.x + (second.width ?? 0)),
      secondPosition.x - (firstPosition.x + (first.width ?? 0)),
      0,
    );
    const verticalDistance = Math.max(
      firstPosition.y - (secondPosition.y + (second.height ?? 0)),
      secondPosition.y - (firstPosition.y + (first.height ?? 0)),
      0,
    );
    adjacencyCost += relationshipPlacementWeight(relationship.kind)
      * (horizontalDistance + verticalDistance);
  }
  const centerX = layout.width / 2;
  const centerY = layout.height / 2;
  const centralityCost = [...nodeById].reduce((cost, [id, node]) => {
    const position = layout.positions.get(id)!;
    const connectivity = connectivityByCompound.get(id) ?? { incoming: 0, outgoing: 0, memberCount: 1 };
    const centerDistance = Math.abs(position.x + ((node.width ?? 0) / 2) - centerX)
      + Math.abs(position.y + ((node.height ?? 0) / 2) - centerY);
    const connectionDensity = (connectivity.incoming + connectivity.outgoing)
      / Math.sqrt(connectivity.memberCount);
    return cost + (connectionDensity * centerDistance);
  }, 0);
  return adjacencyCost
    + (centralityCost * COMPOUND_CENTRALITY_WEIGHT)
    + ((layout.width * layout.height) / 450)
    + (layout.envelopeWaste / 240);
}

function seededShuffle(values: string[], seed: number): string[] {
  const shuffled = [...values];
  let state = seed >>> 0;
  const random = (): number => {
    state = ((state * 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function optimizeCompoundOrder(
  initialOrder: string[],
  pattern: number[],
  relationships: Relationship[],
  ownerByEntityId: Map<string, string>,
  nodeById: Map<string, ElkNode>,
  connectivityByCompound: Map<string, CompoundConnectivity>,
): { order: string[]; layout: CompoundRowLayout; score: number } {
  let order = [...initialOrder];
  let layout = layoutCompoundRows(order, pattern, nodeById);
  let score = compoundPlacementScore(
    layout,
    relationships,
    ownerByEntityId,
    nodeById,
    connectivityByCompound,
  );
  for (;;) {
    let bestOrder = order;
    let bestLayout = layout;
    let bestScore = score;
    for (let first = 0; first < order.length; first += 1) {
      for (let second = first + 1; second < order.length; second += 1) {
        const candidateOrder = [...order];
        [candidateOrder[first], candidateOrder[second]] = [candidateOrder[second], candidateOrder[first]];
        const candidateLayout = layoutCompoundRows(candidateOrder, pattern, nodeById);
        const candidateScore = compoundPlacementScore(
          candidateLayout,
          relationships,
          ownerByEntityId,
          nodeById,
          connectivityByCompound,
        );
        if (candidateScore < bestScore) {
          bestOrder = candidateOrder;
          bestLayout = candidateLayout;
          bestScore = candidateScore;
        }
      }
    }
    if (bestScore >= score) return { order, layout, score };
    order = bestOrder;
    layout = bestLayout;
    score = bestScore;
  }
}

function placeTopLevelCompounds(nodes: ElkNode[], ontology: Ontology): CompoundPlacement {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const ownerByEntityId = collectCompoundOwners(nodes);
  const relationships = semanticRelationships(ontology);
  const connectivityByCompound = collectCompoundConnectivity(relationships, ownerByEntityId);
  const ids = [...nodeById.keys()].sort();
  let best: { order: string[]; layout: CompoundRowLayout; score: number } | undefined;
  for (const pattern of rowPatterns(ids.length)) {
    for (let seed = 1; seed <= 18; seed += 1) {
      const candidate = optimizeCompoundOrder(
        seededShuffle(ids, seed),
        pattern,
        relationships,
        ownerByEntityId,
        nodeById,
        connectivityByCompound,
      );
      const candidateKey = `${candidate.order.join('|')}:${pattern.join('|')}`;
      const bestKey = best ? `${best.order.join('|')}:${pattern.join('|')}` : '';
      if (!best || candidate.score < best.score || (candidate.score === best.score && candidateKey < bestKey)) {
        best = candidate;
      }
    }
  }
  if (!best) throw new Error('Could not derive a top-level Orthoweave placement.');
  return {
    nodes: nodes.map((node) => {
      const position = best.layout.positions.get(node.id);
      if (!position) throw new Error(`Top-level placement omitted ${node.id}.`);
      return { ...node, ...position };
    }),
    width: best.layout.width,
    height: best.layout.height,
  };
}

export function expandObstacle(
  id: string,
  rectangle: { x: number; y: number; width: number; height: number },
  gap = ROUTE_CLEARANCE,
): RouteObstacle {
  return {
    id,
    x: quantize(rectangle.x - gap),
    y: quantize(rectangle.y - gap),
    width: quantize(rectangle.width + (gap * 2)),
    height: quantize(rectangle.height + (gap * 2)),
  };
}

export function pointInsideObstacle(candidate: OrthoweavePoint, obstacle: RouteObstacle): boolean {
  return candidate.x > obstacle.x
    && candidate.x < obstacle.x + obstacle.width
    && candidate.y > obstacle.y
    && candidate.y < obstacle.y + obstacle.height;
}

export function segmentIntersectsObstacle(start: OrthoweavePoint, end: OrthoweavePoint, obstacle: RouteObstacle): boolean {
  if (start.x === end.x) {
    return start.x > obstacle.x
      && start.x < obstacle.x + obstacle.width
      && Math.max(start.y, end.y) > obstacle.y
      && Math.min(start.y, end.y) < obstacle.y + obstacle.height;
  }
  if (start.y === end.y) {
    return start.y > obstacle.y
      && start.y < obstacle.y + obstacle.height
      && Math.max(start.x, end.x) > obstacle.x
      && Math.min(start.x, end.x) < obstacle.x + obstacle.width;
  }
  return true;
}

export function endpointPorts(node: OrthoweaveLayoutNode, headerHeight = 0): RoutePort[] {
  const centerX = quantize(node.x + (node.width / 2));
  const bodyCenterY = quantize(node.y + headerHeight + ((node.height - headerHeight) / 2));
  const ports: RoutePort[] = [
    {
      boundary: { x: node.x, y: bodyCenterY },
      exit: { x: node.x - ROUTE_CLEARANCE, y: bodyCenterY },
      axis: 1,
    },
    {
      boundary: { x: node.x + node.width, y: bodyCenterY },
      exit: { x: node.x + node.width + ROUTE_CLEARANCE, y: bodyCenterY },
      axis: 1,
    },
    {
      boundary: { x: centerX, y: node.y },
      exit: { x: centerX, y: node.y - ROUTE_CLEARANCE },
      axis: 2,
    },
    {
      boundary: { x: centerX, y: node.y + node.height },
      exit: { x: centerX, y: node.y + node.height + ROUTE_CLEARANCE },
      axis: 2,
    },
  ];
  return ports.map((port) => ({
    boundary: { x: quantize(port.boundary.x), y: quantize(port.boundary.y) },
    exit: { x: quantize(port.exit.x), y: quantize(port.exit.y) },
    axis: port.axis,
  }));
}

function simplifyRoutePoints(points: OrthoweavePoint[]): OrthoweavePoint[] {
  const deduplicated = points.filter((candidate, index) => index === 0
    || candidate.x !== points[index - 1].x
    || candidate.y !== points[index - 1].y);
  const simplified: OrthoweavePoint[] = [];
  for (const candidate of deduplicated) {
    const previous = simplified[simplified.length - 1];
    const beforePrevious = simplified[simplified.length - 2];
    if (beforePrevious && previous
      && ((beforePrevious.x === previous.x && previous.x === candidate.x)
        || (beforePrevious.y === previous.y && previous.y === candidate.y))) {
      simplified[simplified.length - 1] = candidate;
    } else {
      simplified.push(candidate);
    }
  }
  return orthogonalize(simplified);
}

function routePointLength(points: OrthoweavePoint[]): number {
  return points.slice(1).reduce((total, end, index) => total
    + Math.abs(end.x - points[index].x)
    + Math.abs(end.y - points[index].y), 0);
}

function pushQueue(heap: QueueEntry[], entry: QueueEntry): void {
  heap.push(entry);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (heap[parent].cost <= entry.cost) break;
    heap[index] = heap[parent];
    index = parent;
  }
  heap[index] = entry;
}

function popQueue(heap: QueueEntry[]): QueueEntry | undefined {
  const first = heap[0];
  const last = heap.pop();
  if (!first || !last || heap.length === 0) return first;
  let index = 0;
  while (true) {
    const left = (index * 2) + 1;
    const right = left + 1;
    if (left >= heap.length) break;
    const child = right < heap.length && heap[right].cost < heap[left].cost ? right : left;
    if (heap[child].cost >= last.cost) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = last;
  return first;
}

function routeConflictPenalty(
  start: OrthoweavePoint,
  end: OrthoweavePoint,
  relationship: Relationship,
  usage: RoutedSegment[],
  startIsBend = false,
  endIsBend = false,
  sharedTrunkDiscount = ROUTE_SHARED_TRUNK_DISCOUNT,
): number {
  const horizontal = start.y === end.y;
  const minimum = horizontal ? Math.min(start.x, end.x) : Math.min(start.y, end.y);
  const maximum = horizontal ? Math.max(start.x, end.x) : Math.max(start.y, end.y);
  const segmentLength = maximum - minimum;
  let sharedLength = 0;
  let sharedEndpointLength = 0;
  for (const used of usage) {
    const usedHorizontal = used.start.y === used.end.y;
    const sharesEndpoint = used.from === relationship.from || used.from === relationship.to
      || used.to === relationship.from || used.to === relationship.to;
    const sharesTrunk = used.kind === (relationship.kind ?? 'association');
    if (horizontal === usedHorizontal) {
      const laneDistance = horizontal
        ? Math.abs(start.y - used.start.y)
        : Math.abs(start.x - used.start.x);
      const usedMinimum = horizontal
        ? Math.min(used.start.x, used.end.x)
        : Math.min(used.start.y, used.end.y);
      const usedMaximum = horizontal
        ? Math.max(used.start.x, used.end.x)
        : Math.max(used.start.y, used.end.y);
      const overlapLength = Math.min(maximum, usedMaximum) - Math.max(minimum, usedMinimum);
      const sameDirection = horizontal
        ? Math.sign(end.x - start.x) === Math.sign(used.end.x - used.start.x)
        : Math.sign(end.y - start.y) === Math.sign(used.end.y - used.start.y);
      if (sharesTrunk && laneDistance === 0 && overlapLength > 0 && sameDirection) {
        sharedLength = Math.max(sharedLength, overlapLength);
        if (sharesEndpoint) sharedEndpointLength = Math.max(sharedEndpointLength, overlapLength);
        continue;
      }
      if (sharesEndpoint) continue;
      if (laneDistance < ROUTE_LANE_CLEARANCE
        && overlapLength > 0) {
        return ROUTE_OVERLAP_PENALTY;
      }
      continue;
    }
    if (sharesEndpoint) continue;
    const intersection = horizontal
      ? { x: used.start.x, y: start.y }
      : { x: start.x, y: used.start.y };
    const currentContainsIntersection = intersection.x >= Math.min(start.x, end.x)
      && intersection.x <= Math.max(start.x, end.x)
      && intersection.y >= Math.min(start.y, end.y)
      && intersection.y <= Math.max(start.y, end.y);
    const usedContainsIntersection = intersection.x >= Math.min(used.start.x, used.end.x)
      && intersection.x <= Math.max(used.start.x, used.end.x)
      && intersection.y >= Math.min(used.start.y, used.end.y)
      && intersection.y <= Math.max(used.start.y, used.end.y);
    if (!currentContainsIntersection || !usedContainsIntersection) continue;
    const currentCornerDistance = Math.min(
      startIsBend
        ? Math.abs(intersection.x - start.x) + Math.abs(intersection.y - start.y)
        : Number.POSITIVE_INFINITY,
      endIsBend
        ? Math.abs(intersection.x - end.x) + Math.abs(intersection.y - end.y)
        : Number.POSITIVE_INFINITY,
    );
    const usedCornerDistance = Math.min(
      used.startIsBend
        ? Math.abs(intersection.x - used.start.x) + Math.abs(intersection.y - used.start.y)
        : Number.POSITIVE_INFINITY,
      used.endIsBend
        ? Math.abs(intersection.x - used.end.x) + Math.abs(intersection.y - used.end.y)
        : Number.POSITIVE_INFINITY,
    );
    if (sharesTrunk && currentCornerDistance === 0) continue;
    if (currentCornerDistance < ROUTE_CORNER_CLEARANCE
      || usedCornerDistance < ROUTE_CORNER_CLEARANCE) {
      return ROUTE_OVERLAP_PENALTY;
    }
  }
  const endpointDiscount = sharedTrunkDiscount > 0
    ? Math.max(sharedTrunkDiscount, ROUTE_ENDPOINT_TRUNK_DISCOUNT)
    : 0;
  return -Math.max(
    Math.min(segmentLength, sharedLength) * sharedTrunkDiscount,
    Math.min(segmentLength, sharedEndpointLength) * endpointDiscount,
  );
}

function registerRouteUsage(
  points: OrthoweavePoint[],
  relationship: Relationship,
  usage: RoutedSegment[],
): void {
  for (let index = 1; index < points.length; index += 1) {
    usage.push({
      start: points[index - 1],
      end: points[index],
      from: relationship.from,
      to: relationship.to,
      kind: relationship.kind ?? 'association',
      startIsBend: index > 1,
      endIsBend: index < points.length - 1,
    });
  }
}

function routeRelationship(
  relationship: Relationship,
  source: OrthoweaveLayoutNode,
  target: OrthoweaveLayoutNode,
  sourceHeaderHeight: number,
  targetHeaderHeight: number,
  obstacles: RouteObstacle[],
  width: number,
  height: number,
  usage: RoutedSegment[],
  includeRouteLanes = false,
  sharedTrunkDiscount = ROUTE_SHARED_TRUNK_DISCOUNT,
): OrthoweavePoint[] {
  const sourcePorts = endpointPorts(source, sourceHeaderHeight).filter((port) => obstacles.every((obstacle) =>
    !pointInsideObstacle(port.boundary, obstacle)
    && !pointInsideObstacle(port.exit, obstacle)
    && !segmentIntersectsObstacle(port.boundary, port.exit, obstacle)));
  const targetPorts = endpointPorts(target, targetHeaderHeight).filter((port) => obstacles.every((obstacle) =>
    !pointInsideObstacle(port.boundary, obstacle)
    && !pointInsideObstacle(port.exit, obstacle)
    && !segmentIntersectsObstacle(port.boundary, port.exit, obstacle)));
  if (sourcePorts.length === 0 || targetPorts.length === 0) {
    throw new Error(`No clear endpoint ports for ${relationship.id}.`);
  }
  const xValues = [12, width - 12, ...sourcePorts.map(({ exit }) => exit.x), ...targetPorts.map(({ exit }) => exit.x)];
  const yValues = [12, height - 12, ...sourcePorts.map(({ exit }) => exit.y), ...targetPorts.map(({ exit }) => exit.y)];
  for (const obstacle of obstacles) {
    xValues.push(obstacle.x, obstacle.x + obstacle.width);
    yValues.push(obstacle.y, obstacle.y + obstacle.height);
  }
  const sharedXValues: number[] = [];
  const sharedYValues: number[] = [];
  for (const segment of usage) {
    const sharesTrunk = segment.kind === (relationship.kind ?? 'association');
    if (sharesTrunk) {
      if (segment.start.x === segment.end.x) sharedXValues.push(segment.start.x);
      else sharedYValues.push(segment.start.y);
    } else if (includeRouteLanes) {
      xValues.push(segment.start.x, segment.end.x);
      yValues.push(segment.start.y, segment.end.y);
    }
  }
  const corridorCoordinates = (values: number[], maximum: number): number[] => {
    const base = [...new Set(values.map(quantize))];
    return [...new Set(base.flatMap((value) => [
      value - ROUTE_LANE_CLEARANCE,
      value,
      value + ROUTE_LANE_CLEARANCE,
    ]).map(quantize))]
      .filter((value) => value >= 0 && value <= maximum)
      .sort((first, second) => first - second);
  };
  const xs = [...new Set([...corridorCoordinates(xValues, width), ...sharedXValues])]
    .sort((first, second) => first - second);
  const ys = [...new Set([...corridorCoordinates(yValues, height), ...sharedYValues])]
    .sort((first, second) => first - second);
  const xIndex = new Map(xs.map((value, index) => [value, index]));
  const yIndex = new Map(ys.map((value, index) => [value, index]));
  const vertexCount = xs.length * ys.length;
  const allowed = new Uint8Array(vertexCount);
  const vertex = (column: number, row: number): number => (row * xs.length) + column;
  for (let row = 0; row < ys.length; row += 1) {
    for (let column = 0; column < xs.length; column += 1) {
      const candidate = { x: xs[column], y: ys[row] };
      if (obstacles.every((obstacle) => !pointInsideObstacle(candidate, obstacle))) {
        allowed[vertex(column, row)] = 1;
      }
    }
  }
  const targetPortsByVertex = new Map<number, number[]>();
  for (let index = 0; index < targetPorts.length; index += 1) {
    const port = targetPorts[index];
    const portVertex = vertex(xIndex.get(port.exit.x)!, yIndex.get(port.exit.y)!);
    targetPortsByVertex.set(portVertex, [...(targetPortsByVertex.get(portVertex) ?? []), index]);
  }
  const stateCount = vertexCount * 3;
  const distances = new Float64Array(stateCount);
  distances.fill(Number.POSITIVE_INFINITY);
  const previous = new Int32Array(stateCount);
  previous.fill(-1);
  const seedPortByState = new Int16Array(stateCount);
  seedPortByState.fill(-1);
  const heap: QueueEntry[] = [];
  for (let index = 0; index < sourcePorts.length; index += 1) {
    const port = sourcePorts[index];
    const portVertex = vertex(xIndex.get(port.exit.x)!, yIndex.get(port.exit.y)!);
    if (!allowed[portVertex]) continue;
    const state = (portVertex * 3) + port.axis;
    const cost = Math.abs(port.boundary.x - port.exit.x)
      + Math.abs(port.boundary.y - port.exit.y)
      + routeConflictPenalty(
        port.boundary,
        port.exit,
        relationship,
        usage,
        false,
        false,
        sharedTrunkDiscount,
      );
    if (cost < distances[state]) {
      distances[state] = cost;
      previous[state] = -2;
      seedPortByState[state] = index;
      pushQueue(heap, { state, cost });
    }
  }
  let bestGoalState = -1;
  let bestGoalPort = -1;
  let bestGoalCost = Number.POSITIVE_INFINITY;
  while (heap.length > 0) {
    const current = popQueue(heap)!;
    if (current.cost !== distances[current.state]) continue;
    if (current.cost >= bestGoalCost) break;
    const currentVertex = Math.floor(current.state / 3);
    const direction = current.state % 3;
    const row = Math.floor(currentVertex / xs.length);
    const column = currentVertex % xs.length;
    const currentPoint = { x: xs[column], y: ys[row] };
    for (const portIndex of targetPortsByVertex.get(currentVertex) ?? []) {
      const port = targetPorts[portIndex];
      const goalCost = current.cost
        + Math.abs(port.boundary.x - port.exit.x)
        + Math.abs(port.boundary.y - port.exit.y)
        + (direction === port.axis ? 0 : ROUTE_BEND_PENALTY)
        + routeConflictPenalty(
          port.exit,
          port.boundary,
          relationship,
          usage,
          direction !== port.axis,
          false,
          sharedTrunkDiscount,
        );
      if (goalCost < bestGoalCost) {
        bestGoalCost = goalCost;
        bestGoalState = current.state;
        bestGoalPort = portIndex;
      }
    }
    const neighbors: Array<[number, number, 1 | 2]> = [
      [column - 1, row, 1],
      [column + 1, row, 1],
      [column, row - 1, 2],
      [column, row + 1, 2],
    ];
    for (const [nextColumn, nextRow, nextDirection] of neighbors) {
      if (nextColumn < 0 || nextColumn >= xs.length || nextRow < 0 || nextRow >= ys.length) continue;
      const nextVertex = vertex(nextColumn, nextRow);
      if (!allowed[nextVertex]) continue;
      const nextPoint = { x: xs[nextColumn], y: ys[nextRow] };
      if (obstacles.some((obstacle) => segmentIntersectsObstacle(currentPoint, nextPoint, obstacle))) continue;
      const segmentLength = Math.abs(nextPoint.x - currentPoint.x) + Math.abs(nextPoint.y - currentPoint.y);
      const nextState = (nextVertex * 3) + nextDirection;
      const nextCost = current.cost
        + segmentLength
        + (direction === nextDirection ? 0 : ROUTE_BEND_PENALTY)
        + routeConflictPenalty(
          currentPoint,
          nextPoint,
          relationship,
          usage,
          direction !== nextDirection,
          false,
          sharedTrunkDiscount,
        );
      if (nextCost >= distances[nextState]) continue;
      distances[nextState] = nextCost;
      previous[nextState] = current.state;
      pushQueue(heap, { state: nextState, cost: nextCost });
    }
  }
  if (bestGoalState < 0 || bestGoalPort < 0) throw new Error(`Could not route ${relationship.id}.`);
  const reversedPoints: OrthoweavePoint[] = [];
  let cursor = bestGoalState;
  while (cursor >= 0) {
    const currentVertex = Math.floor(cursor / 3);
    reversedPoints.push({
      x: xs[currentVertex % xs.length],
      y: ys[Math.floor(currentVertex / xs.length)],
    });
    if (previous[cursor] === -2) break;
    cursor = previous[cursor];
  }
  const sourcePortIndex = seedPortByState[cursor];
  if (sourcePortIndex < 0) throw new Error(`Could not recover the source port for ${relationship.id}.`);
  const sourcePort = sourcePorts[sourcePortIndex];
  const targetPort = targetPorts[bestGoalPort];
  const points = simplifyRoutePoints([
    sourcePort.boundary,
    sourcePort.exit,
    ...reversedPoints.reverse(),
    targetPort.exit,
    targetPort.boundary,
  ]);
  const hasConflict = points.slice(1).some((end, index) => routeConflictPenalty(
    points[index],
    end,
    relationship,
    usage,
    false,
    false,
    sharedTrunkDiscount,
  ) > 0);
  if (hasConflict && !includeRouteLanes) {
    return routeRelationship(
      relationship,
      source,
      target,
      sourceHeaderHeight,
      targetHeaderHeight,
      obstacles,
      width,
      height,
      usage,
      true,
      sharedTrunkDiscount,
    );
  }
  registerRouteUsage(points, relationship, usage);
  const explicitPortPoints = [...points];
  if (explicitPortPoints[1].x !== sourcePort.exit.x || explicitPortPoints[1].y !== sourcePort.exit.y) {
    explicitPortPoints.splice(1, 0, sourcePort.exit);
  }
  const targetExit = explicitPortPoints[explicitPortPoints.length - 2];
  if (targetExit.x !== targetPort.exit.x || targetExit.y !== targetPort.exit.y) {
    explicitPortPoints.splice(explicitPortPoints.length - 1, 0, targetPort.exit);
  }
  return orthogonalize(explicitPortPoints);
}

function routeSemanticRelationships(
  relationships: SemanticRelationship[],
  workloads: OrthoweaveLayoutWorkload[],
  platformGroups: OrthoweaveLayoutPlatformGroup[],
  nodes: OrthoweaveLayoutNode[],
  width: number,
  height: number,
  focusIds: ReadonlySet<string>,
): OrthoweaveLayoutRoute[] {
  const frameNodes: OrthoweaveLayoutNode[] = [
    ...workloads.map(({ id, x, y, width: frameWidth, height: frameHeight }) => ({
      id, x, y, width: frameWidth, height: frameHeight,
    })),
    ...platformGroups.map(({ id, x, y, width: frameWidth, height: frameHeight }) => ({
      id, x, y, width: frameWidth, height: frameHeight,
    })),
  ];
  const endpointById = new Map([...nodes, ...frameNodes].map((node) => [node.id, node]));
  const frameById = new Map([...workloads, ...platformGroups].map((frame) => [frame.id, frame]));
  const endpointOwner = (node: OrthoweaveLayoutNode): string | undefined => node.ownerId
    ?? node.platformGroupId
    ?? (frameById.has(node.id) ? node.id : undefined);
  const headerHeightById = new Map<string, number>([
    ...workloads.map(({ id }) => [id, WORKLOAD_HEADER_HEIGHT] as const),
    ...platformGroups.map(({ id }) => [id, PLATFORM_GROUP_HEADER_HEIGHT] as const),
  ]);
  const routePriority = (relationship: Relationship): number => relationship.kind === 'data-flow'
    ? 0
    : relationship.kind === 'integration' ? 1 : 2;
  const routeDistance = (relationship: Relationship): number => {
    const source = endpointById.get(relationship.from);
    const target = endpointById.get(relationship.to);
    if (!source || !target) return 0;
    return Math.abs((source.x + (source.width / 2)) - (target.x + (target.width / 2)))
      + Math.abs((source.y + (source.height / 2)) - (target.y + (target.height / 2)));
  };
  const ordered: SemanticRelationship[] = [];
  for (const priority of [0, 1, 2]) {
    const families = Map.groupBy(
      relationships.filter((relationship) => routePriority(relationship) === priority),
      (relationship) => relationship.from,
    );
    for (const [, family] of [...families]
      .sort(([firstId, first], [secondId, second]) => second.length - first.length
        || firstId.localeCompare(secondId))) {
      ordered.push(...family
        .sort((first, second) => routeDistance(second) - routeDistance(first)
          || first.id.localeCompare(second.id)));
    }
  }
  const usage: RoutedSegment[] = [];
  const routes = ordered.map((relationship): OrthoweaveLayoutRoute => {
    const source = endpointById.get(relationship.from);
    const target = endpointById.get(relationship.to);
    if (!source || !target) {
      throw new Error(`Cannot route semantic relationship ${relationship.id}.`);
    }
    const allowedOwners = new Set([endpointOwner(source), endpointOwner(target)].filter(Boolean));
    const obstacles: RouteObstacle[] = [
      ...[...frameById.values()]
        .filter(({ id }) => !allowedOwners.has(id))
        .map((frame) => expandObstacle(`frame:${frame.id}`, frame)),
      ...nodes
        .filter((node) => node.id !== source.id && node.id !== target.id)
        .filter((node) => {
          const owner = endpointOwner(node);
          return !owner || allowedOwners.has(owner);
        })
        .map((node) => expandObstacle(
          `node:${node.id}`,
          node,
          focusIds.has(node.id) ? FOCUS_ROUTE_CLEARANCE : ROUTE_CLEARANCE,
        )),
      ...[...frameById.values()]
        .filter(({ id }) => allowedOwners.has(id))
        .map((frame) => expandObstacle(`title:${frame.id}`, frame.titleBounds)),
    ];
    const routeCandidate = (sharedTrunkDiscount: number) => {
      const candidateUsage = [...usage];
      const points = routeRelationship(
        relationship,
        source,
        target,
        headerHeightById.get(source.id) ?? 0,
        headerHeightById.get(target.id) ?? 0,
        obstacles,
        width,
        height,
        candidateUsage,
        false,
        sharedTrunkDiscount,
      );
      return { points, addedUsage: candidateUsage.slice(usage.length) };
    };
    let candidate = routeCandidate(ROUTE_SHARED_TRUNK_DISCOUNT);
    const detourLimit = Math.max(
      ROUTE_MAX_DETOUR_FLOOR,
      routeDistance(relationship) * ROUTE_MAX_DETOUR_RATIO,
    );
    if (routePointLength(candidate.points) > detourLimit
      || routePointLength(candidate.points) >= ROUTE_MAX_LENGTH) {
      const undiscounted = routeCandidate(0);
      if (routePointLength(undiscounted.points) < routePointLength(candidate.points)) {
        candidate = undiscounted;
      }
    }
    usage.push(...candidate.addedUsage);
    const { points } = candidate;
    const labelSize = routeLabelSize(relationship);
    const fallback = longestSegmentMidpoint([points]);
    return {
      id: relationship.id,
      from: relationship.from,
      to: relationship.to,
      kind: relationship.kind,
      sections: [points],
      label: {
        x: quantize(fallback.x - (labelSize.width / 2)),
        y: quantize(fallback.y - (labelSize.height / 2)),
        width: quantize(labelSize.width),
        height: quantize(labelSize.height),
      },
    };
  });
  return routes.sort((first, second) => first.id.localeCompare(second.id));
}

export function buildOrthoweaveElkGraph(
  ontology: Ontology,
  options: OrthoweaveLayoutOptions = {},
): ElkNode {
  const entityById = new Map(ontology.entityTypes.map((entity) => [entity.id, entity]));
  const containment = ontology.relationships
    .filter((relationship) => relationship.kind === 'containment')
    .sort((first, second) => first.id.localeCompare(second.id));
  const ownerIds = [...new Set(containment.map((relationship) => relationship.to))].sort();
  const ownedIds = new Set(containment.map((relationship) => relationship.from));
  const semantic = semanticRelationships(ontology);
  const semanticEndpointIds = new Set(semantic.flatMap((relationship) => [relationship.from, relationship.to]));

  const workloads: ElkNode[] = ownerIds.map((ownerId) => ({
    id: ownerId,
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.padding': `[top=${WORKLOAD_HEADER_HEIGHT + WORKLOAD_PADDING},left=${WORKLOAD_PADDING},bottom=${WORKLOAD_PADDING},right=${WORKLOAD_PADDING}]`,
      'elk.spacing.nodeNode': '32',
      'elk.layered.spacing.nodeNodeBetweenLayers': '42',
      'elk.portConstraints': 'FREE',
    },
    children: containment
      .filter((relationship) => relationship.to === ownerId)
      .map((relationship) => entityById.get(relationship.from))
      .filter((entity) => entity !== undefined)
      .sort((first, second) => first.id.localeCompare(second.id))
      .map((entity) => elkItemNode(entity.id, entity.name, options)),
  }));

  const standaloneNodes = ontology.entityTypes
    .filter((entity) => !ownedIds.has(entity.id) && !ownerIds.includes(entity.id) && semanticEndpointIds.has(entity.id))
    .sort((first, second) => first.id.localeCompare(second.id))
    .map((entity) => elkItemNode(entity.id, entity.name, options));
  const standaloneById = new Map(standaloneNodes.map((node) => [node.id, node]));
  const groups = options.groups ?? [];
  const groupedPlatformIds = new Set<string>(groups.flatMap(({ memberIds }) => [...memberIds]));
  const ungroupedPlatformNodes = standaloneNodes.filter(({ id }) => !groupedPlatformIds.has(id));
  const platformGroups: ElkNode[] = groups.map((group) => ({
    id: group.id,
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.padding': `[top=${PLATFORM_GROUP_HEADER_HEIGHT + PLATFORM_GROUP_PADDING},left=${PLATFORM_GROUP_PADDING},bottom=${PLATFORM_GROUP_PADDING},right=${PLATFORM_GROUP_PADDING}]`,
      'elk.spacing.nodeNode': '32',
      'elk.layered.spacing.nodeNodeBetweenLayers': '42',
      'elk.portConstraints': 'FREE',
    },
    children: group.memberIds.map((id) => {
      const node = standaloneById.get(id);
      if (!node) throw new Error(`Platform group ${group.id} references unavailable node ${id}.`);
      return node;
    }),
  }));

  return {
    id: 'orthoweave',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.padding': '[top=32,left=32,bottom=32,right=32]',
      'elk.spacing.nodeNode': '40',
      'elk.layered.spacing.nodeNodeBetweenLayers': '72',
      'elk.spacing.edgeNode': '20',
      'elk.layered.spacing.edgeNodeBetweenLayers': '26',
      'elk.spacing.edgeEdge': '10',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
      'elk.spacing.edgeLabel': '12',
      'elk.spacing.labelNode': '20',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.compaction.postCompaction.strategy': 'EDGE_LENGTH',
      'elk.layered.mergeEdges': 'false',
      'elk.randomSeed': '1',
    },
    children: [...workloads, ...platformGroups, ...ungroupedPlatformNodes],
    edges: semantic.map((relationship) => ({
      id: relationship.id,
      sources: [relationship.from],
      targets: [relationship.to],
    })),
  };
}

export async function computeOrthoweaveLayout(
  ontology: Ontology,
  options: OrthoweaveLayoutOptions = {},
): Promise<OrthoweaveLayout> {
  const elk = new ELK();
  const graph = await elk.layout(buildOrthoweaveElkGraph(ontology, options));
  const entityById = new Map(ontology.entityTypes.map((entity) => [entity.id, entity]));
  const ownerIds = new Set(
    ontology.relationships
      .filter((relationship) => relationship.kind === 'containment')
      .map((relationship) => relationship.to),
  );
  const semanticById = new Map(semanticRelationships(ontology).map((relationship) => [relationship.id, relationship]));
  const titleFittedCompounds = (graph.children ?? []).map((node) => {
    if (!ownerIds.has(node.id)) return node;
    const workload = entityById.get(node.id);
    if (!workload) throw new Error(`Missing workload title for ${node.id}.`);
    return fitWorkloadTitle(packWorkloadChildren(node), workload.name);
  });
  const placement = placeTopLevelCompounds(titleFittedCompounds, ontology);
  const topLevelNodes = placement.nodes;
  const platformGroupIds = new Set<string>((options.groups ?? []).map(({ id }) => id));
  const workloads = topLevelNodes
    .filter((node) => ownerIds.has(node.id))
    .map((node): OrthoweaveLayoutWorkload => {
      const x = quantize(node.x);
      const y = quantize(node.y);
      const width = quantize(node.width);
      return {
        id: node.id,
        x,
        y,
        width,
        height: quantize(node.height),
        titleBounds: {
          id: `${node.id}:title`,
          x,
          y,
          width,
          height: WORKLOAD_HEADER_HEIGHT,
        },
      };
    })
    .sort((first, second) => first.id.localeCompare(second.id));
  const platformGroups = topLevelNodes
    .filter((node) => platformGroupIds.has(node.id))
    .map((node): OrthoweaveLayoutPlatformGroup => {
      const x = quantize(node.x);
      const y = quantize(node.y);
      const width = quantize(node.width);
      return {
        id: node.id,
        x,
        y,
        width,
        height: quantize(node.height),
        titleBounds: {
          id: `${node.id}:title`,
          x,
          y,
          width,
          height: PLATFORM_GROUP_HEADER_HEIGHT,
        },
      };
    })
    .sort((first, second) => first.id.localeCompare(second.id));
  const nodes = topLevelNodes
    .flatMap((node) => ownerIds.has(node.id)
      ? absoluteNodes(node, { x: 0, y: 0 })
      : platformGroupIds.has(node.id)
        ? absoluteNodes(node, { x: 0, y: 0 }).map(({ id, x, y, width, height }) => ({
          id,
          x,
          y,
          width,
          height,
          platformGroupId: node.id,
        }))
      : [{
        id: node.id,
        x: quantize(node.x),
        y: quantize(node.y),
        width: quantize(node.width),
        height: quantize(node.height),
      }])
    .filter((node) => entityById.has(node.id) && !ownerIds.has(node.id))
    .sort((first, second) => first.id.localeCompare(second.id));
  const unlabeledRoutes = routeSemanticRelationships(
    [...semanticById.values()],
    workloads,
    platformGroups,
    nodes,
    placement.width,
    placement.height,
    new Set(options.focusEntityIds ?? []),
  );
  const routes = placeOrthoweaveRouteLabels(
    ontology,
    { width: placement.width, height: placement.height, workloads, platformGroups, nodes },
    unlabeledRoutes,
    options,
  );

  return {
    width: placement.width,
    height: placement.height,
    workloads,
    platformGroups,
    nodes,
    routes,
  };
}

export const ORTHOWEAVE_LAYOUT_CONSTANTS = {
  workloadHeaderHeight: WORKLOAD_HEADER_HEIGHT,
  workloadPadding: WORKLOAD_PADDING,
  workloadTitleLeftInset: WORKLOAD_TITLE_LEFT_INSET,
  workloadTitleRightPadding: WORKLOAD_TITLE_RIGHT_PADDING,
  workloadTitleCharacterWidth: WORKLOAD_TITLE_CHARACTER_WIDTH,
  platformGroupHeaderHeight: PLATFORM_GROUP_HEADER_HEIGHT,
  platformGroupPadding: PLATFORM_GROUP_PADDING,
  routeClearance: ROUTE_CLEARANCE,
  routeBendPenalty: ROUTE_BEND_PENALTY,
  routeFocusClearance: FOCUS_ROUTE_CLEARANCE,
  routeCanvasInset: 12,
  routeLaneClearance: ROUTE_LANE_CLEARANCE,
} as const;