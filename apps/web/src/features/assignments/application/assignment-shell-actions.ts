import {shallowRef} from 'vue'
export const assignmentShellActions=shallowRef<null|{owner:object;search:()=>void;settings:()=>void}>(null)

/** Volatile callbacks only; no assignment fields, identities, signatures or drafts in Shell. */
export const assignmentEditorShellActions=shallowRef<null|{
  owner:object;path:string;busy:boolean;canSave:boolean;save:()=>void;reset:()=>void
}>(null)
export function clearAssignmentEditorShellActions(owner:object):void{
  if(assignmentEditorShellActions.value?.owner===owner)assignmentEditorShellActions.value=null
}
