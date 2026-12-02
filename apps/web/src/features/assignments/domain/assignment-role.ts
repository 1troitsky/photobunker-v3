export type AssignmentRole='contributor'|'viewer'|'curator'
export function validAssignmentRole(value:unknown):value is AssignmentRole{return value==='contributor'||value==='viewer'||value==='curator'}
