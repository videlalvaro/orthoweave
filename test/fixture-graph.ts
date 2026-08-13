import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { EdgeKind, GraphInput } from '../src/index.js';

interface FixtureOntology {
  entityTypes: Array<{ id: string; name: string }>;
  relationships: Array<{
    id: string;
    name: string;
    from: string;
    to: string;
    kind?: EdgeKind;
  }>;
}

const ontology = JSON.parse(
  readFileSync(resolve(process.cwd(), 'test/fixtures/dense-compound-graph.json'), 'utf8'),
) as FixtureOntology;

export const FIXTURE_GRAPH = {
  nodes: ontology.entityTypes.map(({ id, name }) => ({ id, label: name })),
  edges: ontology.relationships.map(({ id, name, from, to, kind }) => ({
    id,
    label: name,
    source: from,
    target: to,
    kind: kind ?? 'association',
  })),
} satisfies GraphInput;