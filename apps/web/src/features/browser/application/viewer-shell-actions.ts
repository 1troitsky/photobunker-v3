import {shallowRef} from 'vue'

/**
 * Single Shell Header's volatile callback to the currently authenticated
 * File Viewer. The shared Shell never stores a Blob, filename, key, GPS or
 * MediaFile plaintext. The Viewer registers/unregisters on lifecycle events.
 *
 * Missing callbacks disable their respective actions.
 */
export type ViewerShellActions={
  download:()=>void
  share?:()=>void
  copyPhoto?:()=>void
  photo?:{edit?:()=>void;editInfo?:()=>void;info:()=>void;publish:()=>void;fullscreen:()=>void}
  // Editor actions are callbacks only. The Shell never receives photo/audio
  // buffers or editor draft metadata, and never changes E2EE permissions.
  editor?:{cancel:()=>void;save:()=>void;canSave:boolean;photoWorkspace:boolean;undo:()=>void;redo:()=>void;canUndo:boolean;canRedo:boolean}
}
export const viewerShellActions=shallowRef<ViewerShellActions|null>(null)

export function setViewerShellActions(next:ViewerShellActions|null):void{
  viewerShellActions.value=next
}
