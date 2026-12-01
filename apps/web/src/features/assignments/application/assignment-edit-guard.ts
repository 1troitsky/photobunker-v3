import {activeSession,requireSession} from '../../identity/application/session'
import {sameSessionDevice} from '../../identity/application/session-device'
import {signedEditAllowed} from '../domain/assignment-file-access'
import type {AssignmentCatalogBinding} from '../domain/assignment-file-number'

type ScopedFile={assignmentId?:unknown;capture?:unknown;assignmentImport?:unknown;assignmentCatalogBinding?:AssignmentCatalogBinding}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

/** Unverified routing hints can only ADD a restriction, not grant authority.
 * Malformed known bindings fail closed. Signature authority is fetched below. */
export function assignmentEditScopes(...rows:(ScopedFile|null|undefined)[]):string[]{
  const result=new Set<string>()
  const add=(id:unknown)=>{
    if(id===undefined)return
    result.add(typeof id==='string'&&uuid.test(id)?id:'invalid')
  }
  for(const row of rows){
    if(!row)continue
    add(row.assignmentId);add(row.assignmentCatalogBinding?.assignmentId)
    for(const proof of [row.capture,row.assignmentImport]){
      if(proof===undefined)continue
      try{
        if(!proof||typeof proof!=='object')throw Error()
        const c='contract' in proof?JSON.parse(String(proof.contract)):proof
        if(!c||typeof c!=='object'||!('assignmentId' in c))throw Error()
        add(c.assignmentId)
      }catch{result.add('invalid')}
    }
  }
  return [...result].sort()
}

export async function requireAssignmentEditing(ids:readonly string[]):Promise<void>{
  if(!ids.length)return
  if(ids.some(id=>!uuid.test(id)))throw Error('assignment.edit_disabled')
  const session=requireSession()
  // Lazy import avoids cyclic initialization from the Media outbox.
  const a=await import('./assignment-outbox')
  const online=session.online&&(typeof navigator==='undefined'||navigator.onLine!==false)
  const rows=online?await a.listAllServerAssignments():await a.listCachedAssignmentSnapshots()
  if(!sameSessionDevice(session,activeSession.value))throw Error('identity.changed')
  for(const id of ids){
    const item=rows.find(row=>row.assignmentId===id)
    if(!item||item.state!=='active'||!a.assignmentFilesOpenAt(item,Date.now())||!signedEditAllowed(item))
      throw Error('assignment.edit_disabled')
  }
}
