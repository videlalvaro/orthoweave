import type { LayoutOptions } from '../src/index.js';

export const FIXTURE_LAYOUT_OPTIONS = {
  groups: [
    { id: 'shared-connectivity', label: 'Shared connectivity', memberIds: ['connection', 'gateway'] },
    { id: 'storage-foundation', label: 'Storage foundation', memberIds: ['one-lake'] },
  ],
  focusNodeIds: ['plan', 'semantic-model', 'ontology', 'lakehouse', 'eventhouse'],
  compactNodeIds: [
    'ml-experiment',
    'ml-model',
    'sql-database',
    'cosmos-db-database',
    'warehouse',
    'sql-endpoint',
    'datamart',
    'mirrored-database',
    'mirrored-warehouse',
    'mirrored-catalog',
    'mirrored-azure-databricks-catalog',
    'report',
    'dataflow',
    'scorecard',
  ],
} as const satisfies LayoutOptions;