export type OrthoweaveRelationshipKind =
  | 'association'
  | 'containment'
  | 'dependency'
  | 'integration'
  | 'data-flow';

export interface OrthoweaveLayoutEntity {
  id: string;
  name: string;
}

export interface OrthoweaveLayoutRelationship {
  id: string;
  name: string;
  from: string;
  to: string;
  kind?: OrthoweaveRelationshipKind;
}

export interface OrthoweaveOntology {
  entityTypes: OrthoweaveLayoutEntity[];
  relationships: OrthoweaveLayoutRelationship[];
}

export interface OrthoweaveLayoutGroupDefinition {
  id: string;
  label: string;
  memberIds: readonly string[];
}

export interface OrthoweaveLayoutOptions {
  groups?: readonly OrthoweaveLayoutGroupDefinition[];
  focusEntityIds?: readonly string[];
  compactEntityIds?: readonly string[];
}