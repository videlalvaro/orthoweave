import { describe, expect, it } from 'vitest';
import {
  computeLayout,
  computeOptimizedLayout,
  validateGraph,
  type GraphInput,
} from '../src/index.js';

const graph = {
  nodes: [
    { id: 'orders', label: 'Orders' },
    { id: 'billing', label: 'Billing' },
    { id: 'order-api', label: 'Order API' },
    { id: 'invoice-api', label: 'Invoice API' },
  ],
  edges: [
    { id: 'orders-contain-api', label: 'contains', source: 'order-api', target: 'orders', kind: 'containment' },
    { id: 'billing-contain-api', label: 'contains', source: 'invoice-api', target: 'billing', kind: 'containment' },
    { id: 'orders-call-billing', label: 'creates invoice', source: 'order-api', target: 'invoice-api', kind: 'integration' },
  ],
} as const satisfies GraphInput;

describe('Orthoweave public API', () => {
  it('lays out a neutral compound graph without product-specific options', async () => {
    const layout = await computeLayout(graph);

    expect(layout.compounds.map(({ id }) => id).sort()).toEqual(['billing', 'orders']);
    expect(layout.groups).toEqual([]);
    expect(layout.nodes).toHaveLength(2);
    expect(layout.routes).toHaveLength(1);
    for (const section of layout.routes[0].sections) {
      for (let index = 1; index < section.length; index += 1) {
        const start = section[index - 1];
        const end = section[index];
        expect(start.x === end.x || start.y === end.y).toBe(true);
      }
    }
  });

  it('optimizes a graph without imposing dense-network reduction targets', async () => {
    const layout = await computeOptimizedLayout(graph);

    expect(layout.routes).toHaveLength(1);
  });

  it('applies quality gates only when the caller supplies them', async () => {
    await expect(computeOptimizedLayout(graph, {
      qualityGates: { minimumUnionInkReduction: 0.01 },
    })).rejects.toThrow('unionInkReduction');
  });

  it('rejects unknown edge endpoints before layout', () => {
    expect(() => validateGraph({
      nodes: [{ id: 'known', label: 'Known' }],
      edges: [{
        id: 'invalid',
        label: 'invalid',
        source: 'known',
        target: 'missing',
        kind: 'integration',
      }],
    })).toThrow('Edge invalid references an unknown endpoint.');
  });
});