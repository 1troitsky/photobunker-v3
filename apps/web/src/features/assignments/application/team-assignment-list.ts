import {activeSession,requireSession} from '../../identity/application/session'
import {openOwnerAssignment} from '../infrastructure/assignment-crypto'
import {
  effectiveAssignmentEnvelope,listAllServerAssignments,listCachedAssignmentSnapshots,
  listLocalAssignmentDrafts,signedAssignmentSchedule,
} from './assignment-outbox'
import type {AssignmentListing} from './assignment-outbox'

export type TeamAssignmentRow={id:string;title:string;status:string}

export async function listTeamAssignments(teamId:string,fresh=false):Promise<TeamAssignmentRow[]>{
  const session=requireSession()
  const [snapshots,pending]=await Promise.all([
    fresh?listAllServerAssignments():listCachedAssignmentSnapshots(),
    listLocalAssignmentDrafts(),
  ])
  const rows=new Map<string,TeamAssignmentRow>()
  const owned=new Map<string,AssignmentListing>()
  for(const item of snapshots){
    if(item.ownerAccountId===session.accountId)owned.set(item.assignmentId,item)
  }
  for(const item of pending){
    if(item.state==='sent'||owned.has(item.id))continue
    const data=await openOwnerAssignment(session.pkg,item.id,item.privateEnvelope).catch(()=>null)
    if(data?.version===3&&data.teamId===teamId)
      rows.set(item.id,{id:item.id,title:data.title,status:item.state==='conflict'?'Не принято':'В очереди'})
  }
  for(const item of owned.values()){
    const data=await openOwnerAssignment(session.pkg,item.assignmentId,item.privateEnvelope,
      effectiveAssignmentEnvelope(item)).catch(()=>null)
    if(data?.version!==3||data.teamId!==teamId)continue
    const schedule=signedAssignmentSchedule(item)
    const status=item.state==='finished'?'Завершено'
      :schedule.startsAt>Date.now()?'Запланировано':'В работе'
    rows.set(item.assignmentId,{id:item.assignmentId,title:data.title,status})
  }
  if(activeSession.value!==session)throw Error('identity.changed')
  return [...rows.values()].sort((a,b)=>a.title.localeCompare(b.title))
}
