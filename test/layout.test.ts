import { beforeAll, describe, expect, it } from 'vitest';
import {
  computeLayout,
  LAYOUT_CONSTANTS,
  measureRouteNetwork,
} from '../src/index.js';
import { FIXTURE_GRAPH } from './fixture-graph.js';
import { FIXTURE_LAYOUT_OPTIONS } from './fixture-layout-options.js';

let layout: Awaited<ReturnType<typeof computeLayout>>;

function segmentIntersectsRectangle(
  start: { x: number; y: number },
  end: { x: number; y: number },
  rectangle: { x: number; y: number; width: number; height: number },
): boolean {
  if (start.x === end.x) {
    return start.x > rectangle.x
      && start.x < rectangle.x + rectangle.width
      && Math.max(start.y, end.y) > rectangle.y
      && Math.min(start.y, end.y) < rectangle.y + rectangle.height;
  }
  return start.y > rectangle.y
    && start.y < rectangle.y + rectangle.height
    && Math.max(start.x, end.x) > rectangle.x
    && Math.min(start.x, end.x) < rectangle.x + rectangle.width;
}

function routeLength(sections: { x: number; y: number }[][]): number {
  return sections.reduce((total, section) => total + section.slice(1).reduce(
    (sectionTotal, end, index) => sectionTotal
      + Math.abs(end.x - section[index].x)
      + Math.abs(end.y - section[index].y),
    0,
  ), 0);
}

function sharedPrefixLength(
  first: { x: number; y: number }[],
  second: { x: number; y: number }[],
): number {
  let total = 0;
  for (let index = 1; index < Math.min(first.length, second.length); index += 1) {
    const firstStart = first[index - 1];
    const secondStart = second[index - 1];
    if (firstStart.x !== secondStart.x || firstStart.y !== secondStart.y) break;
    const firstEnd = first[index];
    const secondEnd = second[index];
    const firstHorizontal = firstStart.y === firstEnd.y;
    const secondHorizontal = secondStart.y === secondEnd.y;
    if (firstHorizontal !== secondHorizontal) break;
    const overlap = firstHorizontal
      ? Math.max(0, Math.min(Math.max(firstStart.x, firstEnd.x), Math.max(secondStart.x, secondEnd.x))
        - Math.max(Math.min(firstStart.x, firstEnd.x), Math.min(secondStart.x, secondEnd.x)))
      : Math.max(0, Math.min(Math.max(firstStart.y, firstEnd.y), Math.max(secondStart.y, secondEnd.y))
        - Math.max(Math.min(firstStart.y, firstEnd.y), Math.min(secondStart.y, secondEnd.y)));
    total += overlap;
    if (firstEnd.x !== secondEnd.x || firstEnd.y !== secondEnd.y) break;
  }
  return total;
}

function sharedSegmentLength(
  firstStart: { x: number; y: number },
  firstEnd: { x: number; y: number },
  secondStart: { x: number; y: number },
  secondEnd: { x: number; y: number },
): number {
  const firstHorizontal = firstStart.y === firstEnd.y;
  const secondHorizontal = secondStart.y === secondEnd.y;
  if (firstHorizontal !== secondHorizontal) return 0;
  if (firstHorizontal) {
    if (firstStart.y !== secondStart.y
      || Math.sign(firstEnd.x - firstStart.x) !== Math.sign(secondEnd.x - secondStart.x)) return 0;
    return Math.max(0, Math.min(Math.max(firstStart.x, firstEnd.x), Math.max(secondStart.x, secondEnd.x))
      - Math.max(Math.min(firstStart.x, firstEnd.x), Math.min(secondStart.x, secondEnd.x)));
  }
  if (firstStart.x !== secondStart.x
    || Math.sign(firstEnd.y - firstStart.y) !== Math.sign(secondEnd.y - secondStart.y)) return 0;
  return Math.max(0, Math.min(Math.max(firstStart.y, firstEnd.y), Math.max(secondStart.y, secondEnd.y))
    - Math.max(Math.min(firstStart.y, firstEnd.y), Math.min(secondStart.y, secondEnd.y)));
}

function displayName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

describe('Orthoweave ELK layout', () => {
  beforeAll(async () => {
    layout = await computeLayout(FIXTURE_GRAPH, FIXTURE_LAYOUT_OPTIONS);
  }, 180_000);

  it('packs workload neighborhoods into a balanced two-dimensional poster', async () => {
    const routeLengths = new Map(layout.routes.map((route) => [route.id, routeLength(route.sections)]));
    const totalRouteLength = [...routeLengths.values()].reduce((total, length) => total + length, 0);
    const averageRouteLength = totalRouteLength / routeLengths.size;
    const longestRouteLength = Math.max(...routeLengths.values());

    expect(layout.width / layout.height).toBeLessThanOrEqual(2);
    expect(averageRouteLength).toBeLessThan(1_100);
    expect(longestRouteLength).toBeLessThan(4_000);
    expect(routeLengths.get('ontology-uses-lakehouse-data')).toBeLessThan(1_600);
    const nodeById = new Map(FIXTURE_GRAPH.nodes.map((node) => [node.id, node]));
    for (const compound of layout.compounds) {
      const title = displayName(nodeById.get(compound.id)?.label ?? compound.id);
      const minimumTitleWidth = LAYOUT_CONSTANTS.workloadTitleLeftInset
        + (title.length * LAYOUT_CONSTANTS.workloadTitleCharacterWidth)
        + LAYOUT_CONSTANTS.workloadTitleRightPadding;
      expect(compound.width, `${title} title width`).toBeGreaterThanOrEqual(minimumTitleWidth);
      const members = layout.nodes.filter(({ compoundId }) => compoundId === compound.id);
      const firstRowY = Math.min(...members.map(({ y }) => y));
      const lastRowBottom = Math.max(...members.map(({ y, height }) => y + height));
      const expectedColumnCount = members.length <= 3 ? members.length : members.length === 4 ? 2 : 3;
      const expectedRowCount = Math.ceil(members.length / expectedColumnCount);
      expect(new Set(members.map(({ y }) => y)).size, `${title} aligned rows`).toBe(expectedRowCount);
      expect(
        new Set(members.map(({ x, width }) => x + (width / 2))).size,
        `${title} aligned columns`,
      ).toBe(expectedColumnCount);
      expect(
        firstRowY - compound.y - LAYOUT_CONSTANTS.workloadHeaderHeight,
        `${title} top body padding`,
      ).toBe(LAYOUT_CONSTANTS.workloadPadding);
      expect(
        compound.y + compound.height - lastRowBottom,
        `${title} bottom body padding`,
      ).toBe(LAYOUT_CONSTANTS.workloadPadding);
    }
  });

  it('places the highly connected OneLake foundation nearest the page center', () => {
    const oneLakeConnections = FIXTURE_GRAPH.edges.filter(
      ({ source, target, kind }) => (source === 'one-lake' || target === 'one-lake')
        && (kind === 'association' || kind === 'integration' || kind === 'data-flow'),
    );
    const frames = [...layout.compounds, ...layout.groups];
    const centerX = layout.width / 2;
    const centerY = layout.height / 2;
    const centerDistance = (frame: (typeof frames)[number]): number =>
      Math.abs(frame.x + (frame.width / 2) - centerX)
        + Math.abs(frame.y + (frame.height / 2) - centerY);
    const storageFoundation = layout.groups.find(({ id }) => id === 'storage-foundation');

    expect(oneLakeConnections).toHaveLength(12);
    expect(storageFoundation).toBeDefined();
    expect(centerDistance(storageFoundation!)).toBe(Math.min(...frames.map(centerDistance)));
  });

  it('routes every semantic edge orthogonally without crossing cards or workload titles', async () => {
    const semanticIds = FIXTURE_GRAPH.edges
      .filter(({ kind }) => kind === 'association' || kind === 'integration' || kind === 'data-flow')
      .map(({ id }) => id)
      .sort();

    expect(layout.routes.map(({ id }) => id)).toEqual(semanticIds);
    expect(layout.compounds).toHaveLength(9);
    expect(layout.groups.map(({ id }) => id)).toEqual(
      FIXTURE_LAYOUT_OPTIONS.groups.map(({ id }) => id),
    );
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);

    for (const group of layout.groups) {
      const members = layout.nodes.filter(({ groupId }) => groupId === group.id);
      expect(members.map(({ id }) => id).sort()).toEqual(
        [...FIXTURE_LAYOUT_OPTIONS.groups.find(({ id }) => id === group.id)!.memberIds].sort(),
      );
      for (const member of members) {
        expect(member.x, `${member.id} escapes ${group.id} on the left`).toBeGreaterThanOrEqual(
          group.x + LAYOUT_CONSTANTS.platformGroupPadding,
        );
        expect(member.y, `${member.id} escapes ${group.id} above the header`).toBeGreaterThanOrEqual(
          group.y + LAYOUT_CONSTANTS.platformGroupHeaderHeight
            + LAYOUT_CONSTANTS.platformGroupPadding,
        );
        expect(member.x + member.width, `${member.id} escapes ${group.id} on the right`).toBeLessThanOrEqual(
          group.x + group.width - LAYOUT_CONSTANTS.platformGroupPadding,
        );
        expect(member.y + member.height, `${member.id} escapes ${group.id} at the bottom`).toBeLessThanOrEqual(
          group.y + group.height - LAYOUT_CONSTANTS.platformGroupPadding,
        );
      }
    }

    for (const route of layout.routes) {
      for (const section of route.sections) {
        for (let index = 1; index < section.length; index += 1) {
          const start = section[index - 1];
          const end = section[index];
          expect(end, `${route.id} has a zero-length segment`).not.toEqual(start);
          expect(start.x === end.x || start.y === end.y, `${route.id} has a diagonal segment`).toBe(true);
          for (const workload of [...layout.compounds, ...layout.groups]) {
            expect(
              segmentIntersectsRectangle(start, end, workload.titleBounds),
              `${route.id} crosses ${workload.id}'s title`,
            ).toBe(false);
          }
          for (const node of layout.nodes) {
            if (node.id === route.from || node.id === route.to) continue;
            expect(
              segmentIntersectsRectangle(start, end, node),
              `${route.id} crosses ${node.id}`,
            ).toBe(false);
          }
        }
      }
    }
  });

  it('freezes the sequential-routing network baseline for global optimization', () => {
    const metrics = measureRouteNetwork(layout.routes);

    expect(metrics).toMatchObject({
      demandCount: 130,
      routedSegments: 1_030,
      bends: 900,
      semanticLength: 116_571,
      unionInk: 52_034,
      singletonInk: 24_136.5,
      typedUnionInk: 54_476,
      typedSingletonInk: 27_506.5,
      typedTrafficCorridors: 529,
    });
    expect(metrics.reuseRatio).toBeCloseTo(2.24, 2);
  });

  it('shares route trunks before bifurcating high-degree relationships', () => {
    const dataPipelineRoutes = layout.routes
      .filter(({ from }) => from === 'data-pipeline')
      .map(({ sections }) => sections[0]);
    const routesBySourcePort = Map.groupBy(dataPipelineRoutes, (route) =>
      `${route[0].x},${route[0].y}:${route[1].x},${route[1].y}`);
    const largestSourceTrunk = [...routesBySourcePort.values()]
      .sort((first, second) => second.length - first.length)[0];
    const sharedLengths = largestSourceTrunk.flatMap((first, firstIndex) => largestSourceTrunk
      .slice(firstIndex + 1)
      .map((second) => sharedPrefixLength(first, second)))
      .sort((first, second) => first - second);

    expect(dataPipelineRoutes.length).toBeGreaterThanOrEqual(8);
    expect(largestSourceTrunk.length).toBeGreaterThanOrEqual(5);
    expect(sharedLengths[Math.floor(sharedLengths.length / 2)]).toBeGreaterThanOrEqual(48);
  });

  it('reuses same-kind corridors across unrelated relationships', () => {
    let sharedRoutePairs = 0;
    let totalSharedLength = 0;
    for (let firstIndex = 0; firstIndex < layout.routes.length; firstIndex += 1) {
      const first = layout.routes[firstIndex];
      for (const second of layout.routes.slice(firstIndex + 1)) {
        const sharesEndpoint = first.from === second.from || first.from === second.to
          || first.to === second.from || first.to === second.to;
        if (sharesEndpoint || first.kind !== second.kind) continue;
        let pairSharedLength = 0;
        for (let firstSegment = 1; firstSegment < first.sections[0].length; firstSegment += 1) {
          for (let secondSegment = 1; secondSegment < second.sections[0].length; secondSegment += 1) {
            pairSharedLength += sharedSegmentLength(
              first.sections[0][firstSegment - 1],
              first.sections[0][firstSegment],
              second.sections[0][secondSegment - 1],
              second.sections[0][secondSegment],
            );
          }
        }
        if (pairSharedLength === 0) continue;
        sharedRoutePairs += 1;
        totalSharedLength += pairSharedLength;
      }
    }

    expect(sharedRoutePairs).toBeGreaterThanOrEqual(100);
    expect(totalSharedLength).toBeGreaterThanOrEqual(20_000);
  });

  it('returns identical quantized geometry for identical ontology input', async () => {
    const repeatedLayout = await computeLayout(FIXTURE_GRAPH, FIXTURE_LAYOUT_OPTIONS);
    expect(repeatedLayout).toEqual(layout);
  }, 240_000);
});