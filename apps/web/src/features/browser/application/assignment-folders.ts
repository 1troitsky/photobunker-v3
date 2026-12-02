import {activeSession,requireSession} from '../../identity/application/session'
import {ensureOwnExchangeKey} from '../../sharing/key-directory'
import {
  assignmentFilesOpenAt,schedulePermitsAt,assignmentPrivateCacheScope,cachePrivateAssignment,effectiveAssignmentEnvelope,listAllServerAssignments,
  listAssignmentInvites,listCachedAssignmentSnapshots,listCachedAssignmentInvites,
  listLocalAssignmentDrafts,listLocallyRevokedAssignmentIds,readCachedPrivateAssignment,verifyAssignmentInvite,
} from '../../assignments/application/assignment-outbox'
import {openOwnerAssignment,openRecipientAssignment} from '../../assignments/infrastructure/assignment-crypto'
import type {AssignmentInviteEnvelope} from '../../assignments/infrastructure/assignment-crypto'

import {signedNumberFiles} from '../../assignments/domain/assignment-file-number'
import {signedImportAllowed} from '../../assignments/domain/assignment-import-policy'

export type BrowserAssignmentFolder={id:string;name:string;canImport?:boolean;numberFiles?:boolean;filesOpen?:boolean}

export async function listBrowserAssignmentFolders(fresh=false):Promise<BrowserAssignmentFolder[]>{
  const session=requireSession()
  const [list,invites,drafts]=await Promise.all([
    fresh?listAllServerAssignments():listCachedAssignmentSnapshots(),
    fresh?listAssignmentInvites():listCachedAssignmentInvites(),
    listLocalAssignmentDrafts(),
  ])
  const folders=new Map<string,BrowserAssignmentFolder>()
  const contributorFolders=new Set<string>()
  for(const item of list){
    try{
      const scope=assignmentPrivateCacheScope(item)
      let data
      if(item.ownerAccountId===session.accountId){
        data=await openOwnerAssignment(session.pkg,item.assignmentId,item.privateEnvelope,
          effectiveAssignmentEnvelope(item))
      }else{
        const invite=invites.find(row=>row.assignmentId===item.assignmentId&&row.state==='accepted')
        if(!invite)continue
        await verifyAssignmentInvite(invite,!fresh)
        data=await readCachedPrivateAssignment(item.assignmentId,scope)
        if(!data&&fresh){
          const own=await ensureOwnExchangeKey()
          const {envelope}=JSON.parse(invite.contract) as {envelope:AssignmentInviteEnvelope}
          data=await openRecipientAssignment(own.privateKey,{
            assignmentId:item.assignmentId,inviteId:invite.inviteId,
            ownerAccountId:item.ownerAccountId,recipientAccountId:session.accountId,
            role:'contributor',expiresAt:invite.expiresAt,
          },envelope,effectiveAssignmentEnvelope(item))
          await cachePrivateAssignment(item.assignmentId,scope,data)
        }
        contributorFolders.add(item.assignmentId)
      }
      if(data)folders.set(item.assignmentId,{id:item.assignmentId,name:data.title,
        numberFiles:signedNumberFiles(item),filesOpen:assignmentFilesOpenAt(item,Date.now()),
        canImport:item.ownerAccountId===session.accountId&&item.state==='active'
          &&assignmentFilesOpenAt(item,Date.now())&&schedulePermitsAt(item,Date.now())&&signedImportAllowed(item)})
    }catch{/* A private title is visible only after successful authentication and decryption. */}
  }
  for(const draft of drafts){
    if(draft.state==='sent'||folders.has(draft.id))continue
    const data=await openOwnerAssignment(session.pkg,draft.id,draft.privateEnvelope).catch(()=>null)
    if(data)folders.set(draft.id,{id:draft.id,name:data.title})
  }
  const denied=contributorFolders.size?await listLocallyRevokedAssignmentIds():new Set<string>()
  if(activeSession.value!==session)throw Error('identity.changed')
  return [...folders.values()].filter(folder=>!contributorFolders.has(folder.id)||!denied.has(folder.id))
    .sort((a,b)=>a.name.localeCompare(b.name,'ru',{numeric:true}))
}
