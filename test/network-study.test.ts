import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildNetworkStudy,
  computeLayout,
  NETWORK_STUDY_CONSTANTS,
  OPTIMIZATION_CONSTANTS,
  optimizeNetworkDeterministically,
  segmentIntersectsObstacle,
  type NetworkStudy,
} from '../src/index.js';
import { FIXTURE_GRAPH } from './fixture-graph.js';
import { FIXTURE_LAYOUT_OPTIONS } from './fixture-layout-options.js';

let study: NetworkStudy;

describe('Orthoweave global network study', () => {
  beforeAll(async () => {
    const layout = await computeLayout(FIXTURE_GRAPH, FIXTURE_LAYOUT_OPTIONS);
    study = buildNetworkStudy(FIXTURE_GRAPH, layout, FIXTURE_LAYOUT_OPTIONS);
  }, 300_000);

  it('covers every semantic demand with legal bounded-stretch candidates', () => {
    const semanticIds = FIXTURE_GRAPH.edges
      .filter(({ kind }) => kind === 'association' || kind === 'integration' || kind === 'data-flow')
      .map(({ id }) => id)
      .sort();

    expect(study.demands.map(({ id }) => id)).toEqual(semanticIds);
    expect(study.demands).toHaveLength(130);
    expect(Object.keys(study.candidatesByDemand).sort()).toEqual(semanticIds);
    expect(study.graph.vertices.length).toBeGreaterThan(0);
    expect(study.graph.edges.length).toBeGreaterThan(0);

    const obstacleById = new Map(study.graph.obstacles.map((obstacle) => [obstacle.id, obstacle]));
    for (const demand of study.demands) {
      const candidates = study.candidatesByDemand[demand.id];
      expect(candidates.length, `${demand.id} candidate count`).toBeGreaterThanOrEqual(
        NETWORK_STUDY_CONSTANTS.minimumCandidatesPerDemand,
      );
      expect(candidates.length, `${demand.id} candidate count`).toBeLessThanOrEqual(
        NETWORK_STUDY_CONSTANTS.maximumCandidatesPerDemand,
      );
      for (const candidate of candidates) {
        expect(candidate.stretch, `${candidate.id} stretch`).toBeLessThanOrEqual(
          NETWORK_STUDY_CONSTANTS.maximumCandidateStretch,
        );
        expect(candidate.length).toBe(candidate.segments.reduce((total, segment) => total + segment.length, 0));
        const illegalCrossing = candidate.segments.flatMap((segment) =>
          demand.blockedObstacleIds.map((obstacleId) => ({ segment, obstacleId })))
          .find(({ segment, obstacleId }) => segmentIntersectsObstacle(
            segment.start,
            segment.end,
            obstacleById.get(obstacleId)!,
          ));
        for (const segment of candidate.segments) {
          expect(segment.length, `${candidate.id} zero-length segment`).toBeGreaterThan(0);
          expect(
            segment.start.x === segment.end.x || segment.start.y === segment.end.y,
            `${candidate.id} diagonal segment`,
          ).toBe(true);
        }
        expect(illegalCrossing, `${candidate.id} has an illegal obstacle crossing`).toBeUndefined();
      }
    }
  }, 30_000);

  it('selects one globally optimized path per demand within the stretch budget', async () => {
    const solution = optimizeNetworkDeterministically(study);
    const repeatedSolution = optimizeNetworkDeterministically(study);

    expect(solution.status).not.toBe('Infeasible');
    expect(solution.selectedCandidates).toHaveLength(130);
    expect(new Set(solution.selectedCandidates.map(({ demandId }) => demandId)).size).toBe(130);
    expect(solution.maximumStretch).toBeLessThanOrEqual(2);
    expect(solution.p95Stretch).toBeLessThanOrEqual(
      OPTIMIZATION_CONSTANTS.p95StretchLimit,
    );
    expect(solution.modelTypedUnionInk).toBeCloseTo(solution.metrics.typedUnionInk, 5);
    expect(solution.modelTypedSingletonInk).toBeCloseTo(solution.metrics.typedSingletonInk, 5);
    expect(repeatedSolution).toEqual(solution);
  }, 240_000);
});
