import type { OrthoweaveLayoutRoute, OrthoweavePoint } from './layout-engine.js';

export interface OrthoweaveNetworkCorridor {
  id: string;
  start: OrthoweavePoint;
  end: OrthoweavePoint;
  demandIds: string[];
  traffic: number;
  kinds: OrthoweaveLayoutRoute['kind'][];
}

export interface OrthoweaveNetworkMetrics {
  demandCount: number;
  routedSegments: number;
  bends: number;
  semanticLength: number;
  logicalCorridors: number;
  unionInk: number;
  singletonCorridors: number;
  singletonInk: number;
  sharedInk: number;
  reuseRatio: number;
  typedUnionInk: number;
  typedSingletonInk: number;
  physicalTrafficCorridors: number;
  typedTrafficCorridors: number;
}

interface CollinearInterval {
  minimum: number;
  maximum: number;
  demandId: string;
}

interface CollinearGroup {
  horizontal: boolean;
  coordinate: number;
  intervals: CollinearInterval[];
}

function segmentLength(start: OrthoweavePoint, end: OrthoweavePoint): number {
  return Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
}

function demandSignature(demandIds: string[]): string {
  return demandIds.join('|');
}

export function buildOrthoweaveNetworkCorridors(
  routes: OrthoweaveLayoutRoute[],
  options: {
    partitionByKind?: boolean;
    mergeByTrafficTier?: boolean;
    preserveKindMembership?: boolean;
  } = {},
): OrthoweaveNetworkCorridor[] {
  const groups = new Map<string, CollinearGroup>();
  const kindByDemandId = new Map(routes.map((route) => [route.id, route.kind]));
  for (const route of routes) {
    for (const section of route.sections) {
      for (let index = 1; index < section.length; index += 1) {
        const start = section[index - 1];
        const end = section[index];
        const horizontal = start.y === end.y;
        if (!horizontal && start.x !== end.x) {
          throw new Error(`Route ${route.id} contains a diagonal segment.`);
        }
        const coordinate = horizontal ? start.y : start.x;
        const minimum = horizontal ? Math.min(start.x, end.x) : Math.min(start.y, end.y);
        const maximum = horizontal ? Math.max(start.x, end.x) : Math.max(start.y, end.y);
        if (minimum === maximum) throw new Error(`Route ${route.id} contains a zero-length segment.`);
        const kindPrefix = options.partitionByKind ? `${route.kind}:` : '';
        const key = `${kindPrefix}${horizontal ? 'h' : 'v'}:${coordinate}`;
        const group = groups.get(key) ?? { horizontal, coordinate, intervals: [] };
        group.intervals.push({ minimum, maximum, demandId: route.id });
        groups.set(key, group);
      }
    }
  }

  const corridors: OrthoweaveNetworkCorridor[] = [];
  for (const [groupId, group] of [...groups].sort(([first], [second]) => first.localeCompare(second))) {
    const breakpoints = [...new Set(group.intervals.flatMap(({ minimum, maximum }) => [minimum, maximum]))]
      .sort((first, second) => first - second);
    const atomic = breakpoints.slice(1).map((maximum, index) => {
      const minimum = breakpoints[index];
      const demandIds = [...new Set(group.intervals
        .filter((interval) => interval.minimum <= minimum && interval.maximum >= maximum)
        .map(({ demandId }) => demandId))].sort();
      const kinds = [...new Set(demandIds.map((demandId) => kindByDemandId.get(demandId)!).filter(Boolean))]
        .sort();
      return { minimum, maximum, demandIds, traffic: demandIds.length, kinds };
    }).filter(({ demandIds }) => demandIds.length > 0);
    if (atomic.length === 0) continue;

    let current = { ...atomic[0] };
    const pushCorridor = (): void => {
      const start = group.horizontal
        ? { x: current.minimum, y: group.coordinate }
        : { x: group.coordinate, y: current.minimum };
      const end = group.horizontal
        ? { x: current.maximum, y: group.coordinate }
        : { x: group.coordinate, y: current.maximum };
      corridors.push({
        id: `${groupId}:${current.minimum}:${current.maximum}`,
        start,
        end,
        demandIds: current.demandIds,
        traffic: current.traffic,
        kinds: current.kinds,
      });
    };
    for (const next of atomic.slice(1)) {
      const trafficTier = (traffic: number): number => Math.min(traffic, 3);
      const mergeSignature = (interval: typeof current): string => options.mergeByTrafficTier
        ? `${trafficTier(interval.traffic)}${options.preserveKindMembership ? `:${interval.kinds.join('|')}` : ''}`
        : demandSignature(interval.demandIds);
      if (next.minimum === current.maximum
        && mergeSignature(next) === mergeSignature(current)) {
        current.maximum = next.maximum;
        current.traffic = Math.max(current.traffic, next.traffic);
        current.demandIds = [...new Set([...current.demandIds, ...next.demandIds])].sort();
        current.kinds = [...new Set([...current.kinds, ...next.kinds])].sort();
      } else {
        pushCorridor();
        current = { ...next };
      }
    }
    pushCorridor();
  }
  return corridors;
}

export function measureOrthoweaveRouteNetwork(
  routes: OrthoweaveLayoutRoute[],
): OrthoweaveNetworkMetrics {
  const corridors = buildOrthoweaveNetworkCorridors(routes);
  const typedCorridors = buildOrthoweaveNetworkCorridors(routes, { partitionByKind: true });
  const physicalTrafficCorridors = buildOrthoweaveNetworkCorridors(routes, {
    mergeByTrafficTier: true,
    preserveKindMembership: true,
  });
  const typedTrafficCorridors = buildOrthoweaveNetworkCorridors(routes, {
    partitionByKind: true,
    mergeByTrafficTier: true,
  });
  const semanticLength = routes.reduce((total, route) => total + route.sections.reduce(
    (routeTotal, section) => routeTotal + section.slice(1).reduce(
      (sectionTotal, end, index) => sectionTotal + segmentLength(section[index], end),
      0,
    ),
    0,
  ), 0);
  const routedSegments = routes.reduce((total, route) => total
    + route.sections.reduce((routeTotal, section) => routeTotal + Math.max(0, section.length - 1), 0), 0);
  const bends = routes.reduce((total, route) => total
    + route.sections.reduce((routeTotal, section) => routeTotal + Math.max(0, section.length - 2), 0), 0);
  const unionInk = corridors.reduce((total, corridor) => total + segmentLength(corridor.start, corridor.end), 0);
  const singletonCorridors = corridors.filter(({ demandIds }) => demandIds.length === 1);
  const singletonInk = singletonCorridors.reduce(
    (total, corridor) => total + segmentLength(corridor.start, corridor.end),
    0,
  );
  const typedUnionInk = typedCorridors.reduce(
    (total, corridor) => total + segmentLength(corridor.start, corridor.end),
    0,
  );
  const typedSingletonInk = typedCorridors
    .filter(({ demandIds }) => demandIds.length === 1)
    .reduce((total, corridor) => total + segmentLength(corridor.start, corridor.end), 0);
  return {
    demandCount: routes.length,
    routedSegments,
    bends,
    semanticLength,
    logicalCorridors: corridors.length,
    unionInk,
    singletonCorridors: singletonCorridors.length,
    singletonInk,
    sharedInk: unionInk - singletonInk,
    reuseRatio: unionInk === 0 ? 0 : semanticLength / unionInk,
    typedUnionInk,
    typedSingletonInk,
    physicalTrafficCorridors: physicalTrafficCorridors.length,
    typedTrafficCorridors: typedTrafficCorridors.length,
  };
}
