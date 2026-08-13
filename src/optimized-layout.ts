import type {
  OrthoweaveLayoutOptions,
  OrthoweaveOntology as Ontology,
} from './internal-types.js';
import {
  computeOrthoweaveLayout,
  placeOrthoweaveRouteLabels,
  type OrthoweaveLayout,
} from './layout-engine.js';
import { measureOrthoweaveRouteNetwork } from './route-network.js';
import { optimizeOrthoweaveNetworkDeterministically } from './route-optimizer.js';
import { buildOrthoweaveNetworkStudy } from './route-study.js';

export interface OrthoweaveQualityGates {
  minimumUnionInkReduction?: number;
  minimumSingletonInkReduction?: number;
  minimumPaintedCorridorReduction?: number;
  maximumP95Stretch?: number;
  maximumStretch?: number;
}

function reduction(baseline: number, optimized: number): number {
  return baseline === 0 ? 0 : 1 - (optimized / baseline);
}

export function optimizeOrthoweaveLayout(
  ontology: Ontology,
  baselineLayout: OrthoweaveLayout,
  options: OrthoweaveLayoutOptions = {},
  qualityGates: OrthoweaveQualityGates = {},
): OrthoweaveLayout {
  const baselineMetrics = measureOrthoweaveRouteNetwork(baselineLayout.routes);
  const study = buildOrthoweaveNetworkStudy(ontology, baselineLayout, options);
  const solution = optimizeOrthoweaveNetworkDeterministically(study);
  const baselineRouteIds = baselineLayout.routes.map(({ id }) => id).sort();
  const selectedRouteIds = solution.selectedRoutes.map(({ id }) => id).sort();
  const failures: string[] = [];
  if (selectedRouteIds.length !== baselineRouteIds.length
    || !selectedRouteIds.every((id, index) => id === baselineRouteIds[index])) {
    failures.push('demandCoverage');
  }
  if (qualityGates.minimumUnionInkReduction !== undefined
    && reduction(baselineMetrics.unionInk, solution.metrics.unionInk)
      < qualityGates.minimumUnionInkReduction) {
    failures.push('unionInkReduction');
  }
  if (qualityGates.minimumSingletonInkReduction !== undefined
    && reduction(baselineMetrics.singletonInk, solution.metrics.singletonInk)
      < qualityGates.minimumSingletonInkReduction) {
    failures.push('singletonInkReduction');
  }
  if (qualityGates.minimumPaintedCorridorReduction !== undefined
    && reduction(
      baselineMetrics.typedTrafficCorridors,
      solution.metrics.physicalTrafficCorridors,
    ) < qualityGates.minimumPaintedCorridorReduction) {
    failures.push('paintedCorridorReduction');
  }
  if (qualityGates.maximumP95Stretch !== undefined
    && solution.p95Stretch > qualityGates.maximumP95Stretch) {
    failures.push('p95Stretch');
  }
  if (qualityGates.maximumStretch !== undefined
    && solution.maximumStretch > qualityGates.maximumStretch) {
    failures.push('maximumStretch');
  }
  if (failures.length > 0) {
    throw new Error(`Optimized Orthoweave layout failed quality gates: ${failures.join(', ')}.`);
  }
  const routes = placeOrthoweaveRouteLabels(ontology, baselineLayout, solution.selectedRoutes, options);
  return { ...baselineLayout, routes };
}

export async function computeOptimizedOrthoweaveLayout(
  ontology: Ontology,
  options: OrthoweaveLayoutOptions = {},
  qualityGates: OrthoweaveQualityGates = {},
): Promise<OrthoweaveLayout> {
  return optimizeOrthoweaveLayout(
    ontology,
    await computeOrthoweaveLayout(ontology, options),
    options,
    qualityGates,
  );
}
