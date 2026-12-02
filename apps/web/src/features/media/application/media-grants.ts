import Dexie,{type Table} from 'dexie'
import {activeSession,requireSession} from '../../identity/application/session'
import {jsonApi,readCiphertext} from '../../identity/infrastructure/api'
import {
  b64,unb64,random,exchangeKey,exportECDHPublic,
  importSigner,importSpki,sign,verify,withTransientOwnerDEK,
} from '../../identity/infrastructure/crypto'
import {sha} from '../../local-storage/infrastructure/cipher'
import {signedViewMode,signedShareAllowed} from '../../assignments/domain/assignment-file-access'
import {
  ensureOwnExchangeKey,pinnedPeer,
} from '../../sharing/key-directory'
import {listLocalMedia,verifyReceipt,readLocalMedia,enqueueEncryptedMedia,flushMediaOutbox,readCloudMediaGrantSource,readCloudMedia,type CloudMediaGrantSource} from './media-outbox'
import {makeBrowserFolderThumbnail} from '../../browser/application/browser-folder-thumbnail'
import {assertAssignmentPhotoPreview,stripAssignmentPhotoPreviewMetadata,makeAssignmentVideoStill,makeAssignmentAudioTile,ASSIGNMENT_PREVIEW_FILENAME,ASSIGNMENT_PREVIEW_MAX_BYTES} from '../domain/assignment-photo-preview'
import {requireSafeDerivativeCandidate} from './safe-derivatives'
import type {MediaReceipt} from './media-outbox'
import {
  decryptMediaChunksWithDEK,validateMediaContract,
} from '../domain/media-crypto'
import type {MediaContract,MediaMetadata,MediaType} from '../domain/media-crypto'

const enc=new TextEncoder()
const GRANT_DOMAIN='pb3.media-grant.v1\n'
const SCOPED_GRANT_DOMAIN='pb3.media-grant.v2\n'
const SAFE_GRANT_DOMAIN='pb3.media-grant.v3\n'
const PREVIEW_GRANT_DOMAIN='pb3.media-grant.v4\n'
const MEMBER_GRANT_DOMAIN='pb3.media-grant.v5\n'
const CURATOR_GRANT_DOMAIN='pb3.media-grant.v6\n'
const CURATOR_PREVIEW_DOMAIN='pb3.media-grant.v7\n'
const REVOKE_DOMAIN='pb3.media-revoke.v1\n'
const URI='/media-shares/v1'
/**
 * The backend enforces `expiresAt <= server_now + 24h`. Signing the
 * client-side exact +24h boundary is rejected if the device clock leads
 * the server by even a millisecond. Reserve five minutes for ordinary
 * clock drift, request latency and encryption/signing; never widen the
 * server's TTL or alter an already-signed grant during retry.
 *
 * This is a bounded mitigation, not authoritative time sync: devices
 * whose clocks are more than five minutes fast may still receive 422.
 */
export const MEDIA_GRANT_MAX_TTL_MS=86400000
export const MEDIA_GRANT_CLOCK_MARGIN_MS=5*60000
export function mediaGrantExpiry(
  mediaExpiresAt:number,createdAtMs:number,assignmentAccessUntil?:number|null,
):number{
  if(!Number.isSafeInteger(createdAtMs)||createdAtMs<=0
    ||!Number.isSafeInteger(mediaExpiresAt)||mediaExpiresAt<=0
    ||assignmentAccessUntil!=null
      &&(!Number.isSafeInteger(assignmentAccessUntil)
        ||assignmentAccessUntil<=0))
    throw Error('media_grant.invalid_expiry_bounds')
  const expiresAt=Math.min(
    mediaExpiresAt,
    createdAtMs+MEDIA_GRANT_MAX_TTL_MS-MEDIA_GRANT_CLOCK_MARGIN_MS,
    assignmentAccessUntil??Number.POSITIVE_INFINITY,
  )
  if(expiresAt<=createdAtMs)
    throw Error('media_grant.assignment_access_expired')
  return expiresAt
}
export type MediaEnvelope={
  ephemeralSpki:string;salt:string;iv:string;ciphertext:string
}
export type MediaGrantContract={
  version:1|2|3|4|5|6|7;grantId:string;mediaId:string
  ownerAccountId:string;recipientAccountId:string
  assignmentId?:string
  sourceMediaId?:string;sourceContractHash?:string
  recipientKeyDigest:string;mediaContractHash:string
  scope:'read'|'safe_read'|'preview_read';expiresAt:number;envelope:MediaEnvelope
}
export type OutgoingMediaGrant={
  id:string;ownerAccountId:string;recipientAccountId:string
  mediaId:string;contract:string;signature:string
  state:'queued'|'retry'|'sent'|'conflict';lastError?:string
  captureProof?:{contract:string;signature:string}
  membershipProof?:import('../../assignments/application/assignment-outbox').GrantMembershipProof
}
export type ReceivedMediaGrant={
  grantId:string;mediaId:string;ownerAccountId:string
  mediaType:MediaType;expiresAt:number;scope?:'read'|'safe_read'|'preview_read';assignmentId?:string
}
type RecipientDetail={
  grantId:string;mediaId:string;ownerAccountId:string
  ownerAccountSpki:string;expiresAt:number
  contract:string;signature:string
  mediaContract:string;receipt:MediaReceipt
}
class MediaGrantDb extends Dexie{
  grants!:Table<OutgoingMediaGrant,string>
  constructor(){
    super('pb3-encrypted-media-grant-outbox-v1')
    this.version(1).stores({
      grants:'&id,ownerAccountId,recipientAccountId,state',
    })
  }
}
const db=new MediaGrantDb()
function same(session:ReturnType<typeof requireSession>):void{
  if(activeSession.value!==session)throw Error('identity.changed')
}
function wrappingInfo(scope:{
  ownerAccountId:string;recipientAccountId:string
  mediaId:string;grantId:string;expiresAt:number;mediaContractHash:string
  assignmentId?:string;sourceMediaId?:string;sourceContractHash?:string;memberGrant?:boolean;curatorGrant?:boolean
}):string{
  const {assignmentId,sourceMediaId,sourceContractHash,memberGrant,curatorGrant,...base}=scope
  if(curatorGrant&&assignmentId&&sourceMediaId&&sourceContractHash)return 'pb3.media-recipient-dek.v7\n'+JSON.stringify({version:7,scope:'preview_read',...base,assignmentId,sourceMediaId,sourceContractHash})
  if(curatorGrant&&assignmentId)return 'pb3.media-recipient-dek.v6\n'+JSON.stringify({version:6,scope:'read',...base,assignmentId})
  if(memberGrant&&assignmentId)
    return 'pb3.media-recipient-dek.v5\n'+JSON.stringify({version:5,scope:'read',...base,assignmentId})
  if(assignmentId&&sourceMediaId&&sourceContractHash)
    return 'pb3.media-recipient-dek.v4\n'+JSON.stringify({
      version:4,scope:'preview_read',...base,assignmentId,sourceMediaId,sourceContractHash,
    })
  if(sourceMediaId&&sourceContractHash)
    return 'pb3.media-recipient-dek.v3\n'+JSON.stringify({
      version:3,scope:'safe_read',...base,sourceMediaId,sourceContractHash,
    })
  return assignmentId
    ?'pb3.media-recipient-dek.v2\n'+JSON.stringify({
      version:2,scope:'read',...base,assignmentId,
    })
    :'pb3.media-recipient-dek.v1\n'+JSON.stringify({
      version:1,scope:'read',...base,
    })
}
export function parseMediaGrantContract(input:unknown):MediaGrantContract{
  if(!input||typeof input!=='object'||Array.isArray(input))
    throw Error('media_grant.invalid_scope')
  const c=input as MediaGrantContract
  if(Object.keys(c).sort().join('|')!==[
    'version','grantId','mediaId','ownerAccountId','recipientAccountId',
    ...(c.version===2||c.version===4||c.version===5||c.version===6||c.version===7?['assignmentId']:[]),
    ...(c.version===3||c.version===4||c.version===7?['sourceMediaId','sourceContractHash']:[]),
    'recipientKeyDigest','mediaContractHash','scope','expiresAt','envelope',
  ].sort().join('|')
    ||(c.version!==1&&c.version!==2&&c.version!==3&&c.version!==4&&c.version!==5&&c.version!==6&&c.version!==7)
    ||c.scope!==((c.version===4||c.version===7)?'preview_read':c.version===3?'safe_read':'read')
    ||(c.version===3||c.version===4||c.version===7
      ?typeof c.sourceMediaId!=='string'
        ||!/^([0-9a-f]{8}-[0-9a-f-]{27,})$/.test(c.sourceMediaId)
        ||c.sourceMediaId===c.mediaId
        ||typeof c.sourceContractHash!=='string'
        ||!/^[a-f0-9]{64}$/.test(c.sourceContractHash)
      :c.sourceMediaId!==undefined||c.sourceContractHash!==undefined)
    ||(c.version===2||c.version===4||c.version===5||c.version===6||c.version===7
      ?typeof c.assignmentId!=='string'
        ||!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/.test(c.assignmentId)
      :c.assignmentId!==undefined)
    ||!Number.isSafeInteger(c.expiresAt)||c.expiresAt<=0
    ||!/^([0-9a-f]{8}-[0-9a-f-]{27,})$/.test(c.grantId)
    ||!/^([0-9a-f]{8}-[0-9a-f-]{27,})$/.test(c.mediaId)
    ||!/^([0-9a-f]{8}-[0-9a-f-]{27,})$/.test(c.ownerAccountId)
    ||!/^([0-9a-f]{8}-[0-9a-f-]{27,})$/.test(c.recipientAccountId)
    ||!/^[a-f0-9]{64}$/.test(c.recipientKeyDigest)
    ||!/^[a-f0-9]{64}$/.test(c.mediaContractHash))
    throw Error('media_grant.invalid_scope')
  const envelope=c.envelope
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)
    ||Object.keys(envelope).sort().join('|')!=='ciphertext|ephemeralSpki|iv|salt'
    ||typeof envelope.ephemeralSpki!=='string'
    ||typeof envelope.salt!=='string'
    ||typeof envelope.iv!=='string'
    ||typeof envelope.ciphertext!=='string'
    ||unb64(envelope.salt,16).length!==16
    ||unb64(envelope.iv,12).length!==12
    ||unb64(envelope.ciphertext,48).length!==48)
    throw Error('media_grant.invalid_envelope')
  return c
}

/**
 * Called ONLY after a visible, independently fingerprint-confirmed recipient
 * has been explicitly selected; no ACL follows from assignment membership.
 */
export async function queueMediaRecipientGrant(
  mediaId:string,recipientAccountId:string,assignmentId?:string,
  maxExpiresAt?:number|null,safeSourceMediaId?:string,
):Promise<string>{
  return queueGrant(mediaId,recipientAccountId,assignmentId,maxExpiresAt,safeSourceMediaId)
}
async function queueGrant(
  mediaId:string,recipientAccountId:string,assignmentId?:string,
  maxExpiresAt?:number|null,safeSourceMediaId?:string,
  previewSource?:{mediaId:string;contractHash:string},memberGrant=false,
  cloudSource?:CloudMediaGrantSource,cloudPreviewSource?:CloudMediaGrantSource,curatorGrant=false,
):Promise<string>{
  const session=requireSession()
  if(session.accountId===recipientAccountId)
    throw Error('media_grant.cannot_share_self')
  if(safeSourceMediaId&&assignmentId)
    throw Error('media_grant.safe_not_assignment')
  const candidate=safeSourceMediaId
    ?await requireSafeDerivativeCandidate(safeSourceMediaId,mediaId):null
  const peer=await pinnedPeer(recipientAccountId)
  const membership=assignmentId?await (await import('../../assignments/application/assignment-outbox')).prepareGrantMembership(assignmentId,recipientAccountId):undefined
  const local=await listLocalMedia()
  const localRow=local.find(x=>x.mediaId===mediaId)
  const row=cloudSource??localRow
  if(cloudSource&&(cloudSource.mediaId!==mediaId||candidate||previewSource
    ||assignmentId!==undefined&&!memberGrant&&!curatorGrant))throw Error('media_grant.invalid_scope')
  const sourceId=previewSource?.mediaId??safeSourceMediaId
  const localSource=sourceId?local.find(x=>x.mediaId===sourceId):null
  const source=cloudPreviewSource??localSource
  if(cloudPreviewSource&&(!previewSource||cloudPreviewSource.mediaId!==sourceId
    ||(curatorGrant?cloudPreviewSource.ownerAssignmentId!==null:cloudPreviewSource.ownerAssignmentId!==assignmentId)
    ||cloudPreviewSource.assignmentIds.length!==1||cloudPreviewSource.assignmentIds[0]!==assignmentId))
    throw Error('assignment.preview_source_invalid')
  if(previewSource&&(!assignmentId||!source||(!cloudPreviewSource&&localSource?.state!=='synced')||!row
    ||!['photo','video','audio'].includes(source.mediaType)||row.mediaType!=='photo'||source.mediaId===row.mediaId
    ||row.plainBytes>ASSIGNMENT_PREVIEW_MAX_BYTES
    ||previewSource.contractHash!==await sha(enc.encode(JSON.stringify(source.contract)))))
    throw Error('assignment.preview_source_invalid')
  if(candidate&&(!source||localSource?.state!=='synced'
    ||row?.mediaType!=='photo'||source.mediaType!=='photo'))
    throw Error('media_grant.safe_photos_must_be_synced')
  if(!row||(!cloudSource&&localRow?.state!=='synced')||row.expiresAt<=Date.now())
    throw Error('media_grant.media_must_be_synced')
  validateMediaContract(row.contract,{
    accountId:session.accountId,mediaId,
  })
  const grantId=crypto.randomUUID()
  const mediaContractHash=await sha(enc.encode(JSON.stringify(row.contract)))
  // Reconcile #63's bounded clock margin with the newer v3 Safe source
  // ceiling. Preserve immutable signed bytes and exact replay on retry.
  const createdAtMs=Date.now()
  const expiresAt=mediaGrantExpiry(
    Math.min(row.expiresAt,source?source.expiresAt:Number.POSITIVE_INFINITY),
    createdAtMs,assignmentId?maxExpiresAt:null,
  )
  const scope={
    ownerAccountId:session.accountId,recipientAccountId,
    mediaId,grantId,expiresAt,mediaContractHash,
    ...(assignmentId?{assignmentId}:{}),
    ...(candidate?{
      sourceMediaId:candidate.sourceMediaId,
      sourceContractHash:candidate.sourceContractHash,
    }:previewSource?{sourceMediaId:previewSource.mediaId,sourceContractHash:previewSource.contractHash}:{}),
  }
  const info=wrappingInfo({...scope,memberGrant,curatorGrant})
  const pair=await crypto.subtle.generateKey(
    {name:'ECDH',namedCurve:'P-256'},true,['deriveBits'])
  const ephemeralSpki=await exportECDHPublic(pair.publicKey)
  const salt=random(16),iv=random(12)
  const derived=await exchangeKey(pair.privateKey,peer.exchangeSpki,info,salt)
  const ciphertext=await withTransientOwnerDEK(
    session.pkg,mediaId,String(row.expiresAt),row.contract.wrappedDEK,
    async raw=>b64(await crypto.subtle.encrypt({
      name:'AES-GCM',iv,additionalData:enc.encode(info),tagLength:128,
    },derived,raw)))
  const contract:MediaGrantContract={
    version:curatorGrant?(previewSource?7:6):memberGrant?5:previewSource?4:candidate?3:assignmentId?2:1,grantId,mediaId,
    ownerAccountId:session.accountId,recipientAccountId,
    ...(assignmentId?{assignmentId}:{}),
    ...(candidate?{
      sourceMediaId:candidate.sourceMediaId,
      sourceContractHash:candidate.sourceContractHash,
    }:previewSource?{sourceMediaId:previewSource.mediaId,sourceContractHash:previewSource.contractHash}:{}),
    recipientKeyDigest:peer.descriptorHash,mediaContractHash,
    scope:previewSource?'preview_read':candidate?'safe_read':'read',expiresAt,
    envelope:{ephemeralSpki,salt:b64(salt),iv:b64(iv),ciphertext},
  }
  const json=JSON.stringify(contract)
  const signature=await sign(await importSigner(session.pkg.accountPkcs8),
    (curatorGrant?(previewSource?CURATOR_PREVIEW_DOMAIN:CURATOR_GRANT_DOMAIN):memberGrant?MEMBER_GRANT_DOMAIN:previewSource?PREVIEW_GRANT_DOMAIN:candidate?SAFE_GRANT_DOMAIN:
      assignmentId?SCOPED_GRANT_DOMAIN:GRANT_DOMAIN)+json)
  const membershipProof=await membership?.(grantId,json)
  same(session)
  await db.grants.put({
    id:grantId,ownerAccountId:session.accountId,
    recipientAccountId,mediaId,contract:json,signature,state:'queued',
    ...(membershipProof?{membershipProof}:{}),
    ...(assignmentId&&!previewSource&&!memberGrant&&!curatorGrant&&localRow?.capture?{captureProof:{...localRow.capture}}:{}),
  })
  void flushMediaGrants()
  return grantId
}
/**
 * A source-bound safe_read only exposes the distinct owner-reviewed derivative
 * MediaFile DEK. It cannot mint an original DEK or a public anonymous token.
 */
export async function queueMediaSafeRecipientGrant(
  sourceMediaId:string,safeMediaId:string,recipientAccountId:string,
):Promise<string>{
  return queueMediaRecipientGrant(
    safeMediaId,recipientAccountId,undefined,undefined,sourceMediaId)
}
/** Explicit online owner-to-confirmed-member preview creation. The original
 * DEK is never wrapped for the recipient. Call only after a visible user
 * action; membership never creates a grant automatically. */
export async function queueAssignmentMemberMediaGrant(
  assignmentId:string,mediaId:string,recipientAccountId:string,
):Promise<string>{
  const session=requireSession()
  if(!session.online||!navigator.onLine||session.accountId===recipientAccountId)
    throw Error('media_grant.online_acl_required')
  const a=await import('../../assignments/application/assignment-outbox')
  const item=await a.getServerAssignmentForEdit(assignmentId)
  if(item.ownerAccountId!==session.accountId||item.state!=='active'
    ||!a.assignmentFilesOpenAt(item,Date.now())||signedViewMode(item)!=='full')
    throw Error('assignment.view_restricted')
  if(!signedShareAllowed(item))throw Error('assignment.share_disabled')
  await pinnedPeer(recipientAccountId)
  const roster=await a.listAssignmentParticipants(assignmentId)
  if(!roster.some(x=>x.recipientAccountId===recipientAccountId&&(x.role==='contributor'||x.role==='viewer'||x.role==='curator')&&x.state==='accepted'))
    throw Error('assignment.preview_member_required')
  const row=(await listLocalMedia()).find(x=>x.mediaId===mediaId)
  const scopes=await import('../../assignments/application/assignment-edit-guard')
  if(!row||!scopes.assignmentEditScopes(row).includes(assignmentId))
    throw Error('assignment.preview_source_invalid')
  same(session)
  return queueGrant(mediaId,recipientAccountId,assignmentId,
    Math.min(item.filesAccessUntil??Infinity,item.assignmentAccessUntil??Infinity,row.expiresAt),
    undefined,undefined,true)
}
/** Explicit cloud-only grant. Re-fetch scope at the moment of sending, never
 * infer personal ownership from missing local data or an expired catalog alias. */
export async function queueCloudMediaRecipientGrant(mediaId:string,recipientAccountId:string):Promise<string>{
  const session=requireSession()
  const source=await readCloudMediaGrantSource(mediaId)
  same(session)
  if(source.assignmentIds.length===0)
    return queueGrant(mediaId,recipientAccountId,undefined,undefined,undefined,undefined,false,source)
  if(source.assignmentIds.length!==1||source.ownerAssignmentId!==source.assignmentIds[0])
    throw Error('assignment.view_restricted')
  const assignmentId=source.ownerAssignmentId
  const a=await import('../../assignments/application/assignment-outbox')
  const item=await a.getServerAssignmentForEdit(assignmentId)
  if(item.ownerAccountId!==session.accountId||item.state!=='active'
    ||!a.assignmentFilesOpenAt(item,Date.now())||signedViewMode(item)!=='full')
    throw Error('assignment.view_restricted')
  if(!signedShareAllowed(item))throw Error('assignment.share_disabled')
  await pinnedPeer(recipientAccountId)
  const roster=await a.listAssignmentParticipants(assignmentId)
  if(!roster.some(x=>x.recipientAccountId===recipientAccountId&&(x.role==='contributor'||x.role==='viewer'||x.role==='curator')&&x.state==='accepted'))
    throw Error('assignment.preview_member_required')
  same(session)
  return queueGrant(mediaId,recipientAccountId,assignmentId,
    Math.min(item.filesAccessUntil??Infinity,item.assignmentAccessUntil??Infinity,source.expiresAt),
    undefined,undefined,true,source)
}
export async function queueAssignmentPhotoPreview(
  assignmentId:string,sourceMediaId:string,recipientAccountId:string,
):Promise<{mediaId:string;grantId:string}>{
  const session=requireSession()
  if(!session.online||!navigator.onLine||session.accountId===recipientAccountId)
    throw Error('media_grant.online_acl_required')
  const a=await import('../../assignments/application/assignment-outbox')
  const item=await a.getServerAssignmentForEdit(assignmentId)
  if(item.ownerAccountId!==session.accountId||item.state!=='active'
    ||!a.assignmentFilesOpenAt(item,Date.now()))throw Error('assignment.preview_source_invalid')
  if(signedViewMode(item)==='none')throw Error('assignment.view_restricted')
  if(!signedShareAllowed(item))throw Error('assignment.share_disabled')
  await pinnedPeer(recipientAccountId)
  const roster=await a.listAssignmentParticipants(assignmentId)
  if(!roster.some(x=>x.recipientAccountId===recipientAccountId&&(x.role==='contributor'||x.role==='viewer'||x.role==='curator')&&x.state==='accepted'))
    throw Error('assignment.preview_member_required')
  same(session)
  const local=await listLocalMedia()
  const localSource=local.find(x=>x.mediaId===sourceMediaId)
  const cloudSource=localSource?undefined:await readCloudMediaGrantSource(sourceMediaId)
  const source=localSource??cloudSource
  if(!source||localSource&&localSource.state!=='synced'||!['photo','video','audio'].includes(source.mediaType)
    ||source.expiresAt<=Date.now())throw Error('assignment.preview_source_invalid')
  const scope=await import('../../assignments/application/assignment-edit-guard')
  if(localSource&&!scope.assignmentEditScopes(localSource).includes(assignmentId)
    ||cloudSource&&(cloudSource.ownerAssignmentId!==assignmentId||cloudSource.assignmentIds.length!==1
      ||cloudSource.assignmentIds[0]!==assignmentId))
    throw Error('assignment.preview_source_invalid')
  same(session)
  // Audio previews intentionally contain only a generic type glyph.
  // No original metadata, sound, waveform, data chunks or DEK is read.
  const image=await (async()=>{
    if(source.mediaType==='audio')return makeAssignmentAudioTile(()=>same(session))
    const original=cloudSource?await readCloudMedia(sourceMediaId):await readLocalMedia(sourceMediaId)
    return source.mediaType==='video'
      ?makeAssignmentVideoStill(original.blob,()=>same(session))
      :makeBrowserFolderThumbnail(original.blob,80)
  })()
  const tiny=await stripAssignmentPhotoPreviewMetadata(image)
  await assertAssignmentPhotoPreview(tiny)
  same(session)
  const expiresAtLimit=Math.min(item.filesAccessUntil??Infinity,item.assignmentAccessUntil??Infinity,source.expiresAt)
  const mediaId=await enqueueEncryptedMedia(new File([tiny],ASSIGNMENT_PREVIEW_FILENAME,{type:'image/jpeg'}),
    undefined,{},()=>same(session),undefined,undefined,expiresAtLimit)
  await flushMediaOutbox()
  same(session)
  const grantId=await queueGrant(mediaId,recipientAccountId,assignmentId,expiresAtLimit,
    undefined,{mediaId:sourceMediaId,contractHash:await sha(enc.encode(JSON.stringify(source.contract)))},
    false,undefined,cloudSource)
  return {mediaId,grantId}
}
export async function listOutgoingMediaGrants():Promise<OutgoingMediaGrant[]>{
  const session=requireSession()
  return db.grants.where('ownerAccountId').equals(session.accountId).toArray()
}

let running:Promise<void>|null=null
let rerun=false
export function flushMediaGrants():Promise<void>{
  if(running){rerun=true;return running}
  running=(async()=>{
    do{
      rerun=false;await flushPass()
    }while(rerun&&activeSession.value?.online&&navigator.onLine)
  })().finally(()=>{running=null})
  return running
}
async function flushPass():Promise<void>{
  const session=activeSession.value
  if(!session?.online||!navigator.onLine)return
  const grants=await db.grants.where('ownerAccountId')
    .equals(session.accountId).toArray()
  for(const g of grants.filter(x=>x.state==='queued'||x.state==='retry')){
    if(activeSession.value!==session)return
    try{
      await jsonApi(URI+'/grants','POST',{
        contract:g.contract,signature:g.signature,
        ...(g.captureProof?{captureContract:g.captureProof.contract,captureSignature:g.captureProof.signature}:{}),
        ...(g.membershipProof??{}),
      })
      same(session)
      await db.grants.update(g.id,{state:'sent',lastError:undefined})
    }catch(error){
      const reason=error instanceof Error?error.message:'media_grant.network_error'
      await db.grants.update(g.id,{
        state:/^api\.http_(401|403|409|410|422)$/.test(reason)
          ?'conflict':'retry',
        lastError:/^api\.http_\d+$/.test(reason)
          ?reason:'media_grant.retry_required',
      })
      if(!navigator.onLine)return
    }
  }
}
export function attachMediaGrantLifecycle():()=>void{
  const run=()=>{void flushMediaGrants()}
  window.addEventListener('online',run)
  document.addEventListener('visibilitychange',run)
  return()=>{
    window.removeEventListener('online',run)
    document.removeEventListener('visibilitychange',run)
  }
}
export async function listReceivedMediaGrantPage(after?:string):Promise<{items:ReceivedMediaGrant[];nextCursor:string|null}>{
  const session=requireSession()
  if(!session.online||!navigator.onLine)throw Error('media_grant.online_acl_required')
  const result=await jsonApi<{items:ReceivedMediaGrant[];nextCursor:string|null}>(
    URI+'/received'+(after?'?after='+encodeURIComponent(after):''))
  same(session)
  return result
}
export async function listReceivedMediaGrants():Promise<ReceivedMediaGrant[]>{
  return (await listReceivedMediaGrantPage()).items
}

export async function readReceivedMediaGrant(grantId:string,expected?:ReceivedMediaGrant):Promise<{
  blob:Blob;metadata:MediaMetadata
}>{
  const session=requireSession()
  if(!session.online)throw Error('media_grant.online_acl_required')
  const detail=await jsonApi<RecipientDetail>(
    URI+'/grants/'+encodeURIComponent(grantId))
  same(session)
  if(!detail||detail.grantId!==grantId
    ||typeof detail.contract!=='string'
    ||typeof detail.signature!=='string'
    ||typeof detail.mediaContract!=='string'
    ||detail.mediaContract.length>80000)
    throw Error('media_grant.invalid_scope')
  const contract=parseMediaGrantContract(JSON.parse(detail.contract))
  if(JSON.stringify(contract)!==detail.contract
    ||contract.grantId!==grantId
    ||contract.mediaId!==detail.mediaId
    ||contract.ownerAccountId!==detail.ownerAccountId
    ||contract.recipientAccountId!==session.accountId
    ||contract.expiresAt!==detail.expiresAt
    ||contract.expiresAt<=Date.now())
    throw Error('media_grant.invalid_scope')
  if(expected&&(expected.grantId!==grantId||expected.mediaId!==contract.mediaId
    ||expected.ownerAccountId!==contract.ownerAccountId||expected.expiresAt!==contract.expiresAt
    ||(expected.scope??'read')!==contract.scope||expected.assignmentId!==contract.assignmentId))
    throw Error('media_grant.invalid_scope')
  const peer=await pinnedPeer(contract.ownerAccountId)
  if(peer.accountSpki!==detail.ownerAccountSpki
    ||!await verify(await importSpki(peer.accountSpki),
      (contract.version===7?CURATOR_PREVIEW_DOMAIN:contract.version===6?CURATOR_GRANT_DOMAIN:contract.version===5?MEMBER_GRANT_DOMAIN:contract.version===4?PREVIEW_GRANT_DOMAIN:contract.version===3?SAFE_GRANT_DOMAIN:
        contract.version===2?SCOPED_GRANT_DOMAIN:GRANT_DOMAIN)
        +detail.contract,detail.signature))
    throw Error('media_grant.unauthenticated_owner')
  const own=await ensureOwnExchangeKey()
  same(session)
  if(own.directory.descriptorHash!==contract.recipientKeyDigest)
    throw Error('media_grant.wrong_recipient_key')
  if(await sha(enc.encode(detail.mediaContract))!==contract.mediaContractHash)
    throw Error('media_grant.media_contract_changed')
  const media=JSON.parse(detail.mediaContract) as MediaContract
  validateMediaContract(media,{
    accountId:contract.ownerAccountId,mediaId:contract.mediaId,
  })
  if(JSON.stringify(media)!==detail.mediaContract
    ||media.expiresAt<=Date.now()
    ||contract.expiresAt>media.expiresAt
    ||((contract.version===3||contract.version===4||contract.version===7)&&media.mediaType!=='photo')
    ||((contract.version===4||contract.version===7)&&media.plainBytes>ASSIGNMENT_PREVIEW_MAX_BYTES))
    throw Error('media_grant.invalid_media_contract')
  if(expected&&expected.mediaType!==media.mediaType)throw Error('media_grant.invalid_media_contract')
  await verifyReceipt(media,detail.receipt)
  const info=wrappingInfo({
    ownerAccountId:contract.ownerAccountId,
    recipientAccountId:contract.recipientAccountId,
    mediaId:contract.mediaId,grantId,
    expiresAt:contract.expiresAt,
    mediaContractHash:contract.mediaContractHash,
    ...(contract.version===2||contract.version===4||contract.version===5||contract.version===6||contract.version===7?{assignmentId:contract.assignmentId}:{}),
    ...(contract.version===5?{memberGrant:true}:{}),
    ...((contract.version===6||contract.version===7)?{curatorGrant:true}:{}),
    ...(contract.version===3||contract.version===4||contract.version===7?{
      sourceMediaId:contract.sourceMediaId,
      sourceContractHash:contract.sourceContractHash,
    }:{}),
  })
  const env=contract.envelope
  const derived=await exchangeKey(
    own.privateKey,env.ephemeralSpki,info,unb64(env.salt,16))
  const bytes=new Uint8Array(await crypto.subtle.decrypt({
    name:'AES-GCM',iv:unb64(env.iv,12),
    additionalData:enc.encode(info),tagLength:128,
  },derived,unb64(env.ciphertext,48)))
  if(bytes.length!==32){bytes.fill(0);throw Error('media_grant.invalid_dek')}
  let dek:CryptoKey
  try{
    dek=await crypto.subtle.importKey('raw',bytes,
      {name:'AES-GCM'},false,['decrypt'])
  }finally{bytes.fill(0)}
  const chunks:Blob[]=[]
  for(const chunk of media.chunks){
    same(session)
    // Explicit server re-authorization per physical chunk, including
    // after a pending revoke or underlying expiration.
    const response=await readCiphertext(
      URI+'/grants/'+encodeURIComponent(grantId)
        +'/chunks/'+encodeURIComponent(chunk.chunkId))
    if(response.blob.size!==chunk.bytes
      ||response.digest!==chunk.sha256
      ||await sha(new Uint8Array(await response.blob.arrayBuffer()))!==chunk.sha256)
      throw Error('media_grant.ciphertext_corrupt')
    chunks.push(response.blob)
  }
  same(session)
  const result=await decryptMediaChunksWithDEK(media,chunks,dek,()=>same(session))
  if(contract.version===4||contract.version===7){
    await assertAssignmentPhotoPreview(result.blob,result.metadata)
    same(session)
  }
  return result
}
export async function revokeMediaGrant(grantId:string):Promise<void>{
  const session=requireSession()
  if(!session.online)throw Error('media_grant.online_acl_required')
  const row=await db.grants.get(grantId)
  if(!row||row.ownerAccountId!==session.accountId||row.state!=='sent')
    throw Error('media_grant.not_confirmed')
  const command=JSON.stringify({
    version:1,grantId,operationId:crypto.randomUUID(),
  })
  const signature=await sign(await importSigner(session.pkg.accountPkcs8),
    REVOKE_DOMAIN+command)
  await jsonApi(URI+'/grants/'+encodeURIComponent(grantId)+'/revoke',
    'POST',{command,signature})
  same(session)
  await db.grants.update(grantId,{
    state:'conflict',lastError:'media_grant.revoked',
  })
}

export type MediaReviewDecision='approved'|'changes_requested'
const REVIEW_DOMAIN='pb3.assignment-media-review.v1\n'
type ReviewReceipt={contract:string;signature:string}
export async function canReviewAssignmentGrant(row:ReceivedMediaGrant):Promise<boolean>{
  if(!row.assignmentId||!activeSession.value?.online||!navigator.onLine)return false
  const session=requireSession()
  const a=await import('../../assignments/application/assignment-outbox')
  const invite=(await a.listAssignmentInvites()).find(x=>x.assignmentId===row.assignmentId
    &&x.state==='accepted')
  if(!invite)return false
  await a.verifyAssignmentInvite(invite)
  same(session)
  return JSON.parse(invite.contract).role==='curator'
}
async function verifyReviewReceipt(receipt:ReviewReceipt,rawGrant:string,spki:string):Promise<MediaReviewDecision>{
  const grant=parseMediaGrantContract(JSON.parse(rawGrant))
  const c=JSON.parse(receipt.contract)
  if(![4,5,6,7].includes(grant.version)||c.version!==1||c.grantId!==grant.grantId
    ||c.assignmentId!==grant.assignmentId||c.reviewerAccountId!==grant.recipientAccountId
    ||c.grantContractHash!==await sha(enc.encode(rawGrant))
    ||!['approved','changes_requested'].includes(c.decision)
    ||Object.keys(c).sort().join('|')!==['assignmentId','decision','grantContractHash','grantId','reviewerAccountId','version'].sort().join('|')
    ||!await verify(await importSpki(spki),REVIEW_DOMAIN+receipt.contract,receipt.signature))
    throw Error('assignment.invalid_review')
  return c.decision as MediaReviewDecision
}
export async function submitAssignmentMediaReview(row:ReceivedMediaGrant,decision:MediaReviewDecision):Promise<MediaReviewDecision>{
  const session=requireSession()
  if(!['approved','changes_requested'].includes(decision)||!await canReviewAssignmentGrant(row))
    throw Error('assignment.review_role_required')
  const path=URI+'/grants/'+encodeURIComponent(row.grantId)
  const detail=await jsonApi<RecipientDetail>(path)
  const grant=parseMediaGrantContract(JSON.parse(detail.contract))
  const owner=await pinnedPeer(row.ownerAccountId)
  if(![4,5,6,7].includes(grant.version)||grant.grantId!==row.grantId||grant.mediaId!==row.mediaId
    ||grant.ownerAccountId!==row.ownerAccountId||grant.recipientAccountId!==session.accountId
    ||grant.assignmentId!==row.assignmentId||grant.expiresAt!==row.expiresAt
    ||grant.expiresAt<=Date.now()||grant.scope!==(row.scope??'read')
    ||owner.accountSpki!==detail.ownerAccountSpki
    ||!await verify(await importSpki(owner.accountSpki),
      (grant.version===7?CURATOR_PREVIEW_DOMAIN:grant.version===6?CURATOR_GRANT_DOMAIN:grant.version===4?PREVIEW_GRANT_DOMAIN:MEMBER_GRANT_DOMAIN)+detail.contract,detail.signature))
    throw Error('assignment.invalid_review')
  const contract=JSON.stringify({version:1,grantId:grant.grantId,assignmentId:grant.assignmentId,
    reviewerAccountId:session.accountId,grantContractHash:await sha(enc.encode(detail.contract)),decision})
  const signature=await sign(await importSigner(session.pkg.accountPkcs8),REVIEW_DOMAIN+contract)
  same(session)
  const receipt=await jsonApi<ReviewReceipt>(path+'/review','POST',{contract,signature})
  same(session)
  if(receipt.contract!==contract)throw Error('assignment.invalid_review')
  return verifyReviewReceipt(receipt,detail.contract,session.pkg.accountSpki)
}
export async function readOutgoingMediaReview(row:OutgoingMediaGrant):Promise<MediaReviewDecision|null>{
  const session=requireSession()
  if(row.ownerAccountId!==session.accountId||!session.online)throw Error('assignment.invalid_review')
  try{
    const receipt=await jsonApi<ReviewReceipt>(URI+'/grants/'+encodeURIComponent(row.id)+'/review')
    const peer=await pinnedPeer(row.recipientAccountId)
    const result=await verifyReviewReceipt(receipt,row.contract,peer.accountSpki)
    same(session)
    return result
  }catch(e){if(e instanceof Error&&e.message==='api.http_404')return null;throw e}
}
export async function readOwnMediaReview(row:ReceivedMediaGrant):Promise<MediaReviewDecision|null>{
  const session=requireSession()
  if(!await canReviewAssignmentGrant(row))return null
  const path=URI+'/grants/'+encodeURIComponent(row.grantId)
  try{
    const detail=await jsonApi<RecipientDetail>(path)
    const receipt=await jsonApi<ReviewReceipt>(path+'/review')
    const grant=parseMediaGrantContract(JSON.parse(detail.contract))
    const peer=await pinnedPeer(row.ownerAccountId)
    if(grant.grantId!==row.grantId||grant.mediaId!==row.mediaId||grant.assignmentId!==row.assignmentId
      ||grant.recipientAccountId!==session.accountId||grant.ownerAccountId!==row.ownerAccountId
      ||!await verify(await importSpki(peer.accountSpki),(grant.version===7?CURATOR_PREVIEW_DOMAIN:grant.version===6?CURATOR_GRANT_DOMAIN:grant.version===4?PREVIEW_GRANT_DOMAIN:MEMBER_GRANT_DOMAIN)+detail.contract,detail.signature))
      throw Error('assignment.invalid_review')
    const result=await verifyReviewReceipt(receipt,detail.contract,session.pkg.accountSpki)
    same(session)
    return result
  }catch(e){if(e instanceof Error&&e.message==='api.http_404')return null;throw e}
}

/** Explicit second recipient for an already acknowledged report. The server
 * independently verifies the live report, parent grant and curator role. */
export async function queueContributorCuratorGrant(assignmentId:string,mediaId:string,curatorId:string,previewOnly=false):Promise<string>{
  const session=requireSession()
  if(!session.online||!navigator.onLine)throw Error('media_grant.online_acl_required')
  const a=await import('../../assignments/application/assignment-outbox')
  const item=(await a.listAllServerAssignments()).find(x=>x.assignmentId===assignmentId)
  if(!item||item.ownerAccountId===session.accountId||item.state!=='active'||!a.assignmentFilesOpenAt(item,Date.now())
    ||(previewOnly?signedViewMode(item)==='none':signedViewMode(item)!=='full')||!signedShareAllowed(item))throw Error('assignment.view_restricted')
  const invite=(await a.listAssignmentInvites()).find(x=>x.assignmentId===assignmentId&&x.state==='accepted')
  if(!invite)throw Error('assignment.capture_role_required')
  await a.verifyAssignmentInvite(invite)
  if(JSON.parse(invite.contract).role!=='contributor')throw Error('assignment.capture_role_required')
  await pinnedPeer(curatorId)
  const proof=await jsonApi<{submissionContract:string;submissionSignature:string;parentContract:string;parentSignature:string}>(
    '/assignments/v1/'+encodeURIComponent(assignmentId)+'/report-source/'+encodeURIComponent(mediaId)+'?curatorId='+encodeURIComponent(curatorId))
  same(session)
  const receipt=JSON.parse(proof.submissionContract)
  const p=parseMediaGrantContract(JSON.parse(proof.parentContract))
  const key=await importSpki(session.pkg.accountSpki)
  if(![1,2,3,4].includes(receipt.version)||receipt.assignmentId!==assignmentId
    ||receipt.contributorAccountId!==session.accountId||receipt.mediaId!==mediaId
    ||receipt.mediaGrantId!==p.grantId||receipt.mediaContractHash!==p.mediaContractHash
    ||p.version!==2||p.ownerAccountId!==session.accountId||p.assignmentId!==assignmentId
    ||p.mediaId!==mediaId||p.recipientAccountId!==item.ownerAccountId||p.expiresAt<=Date.now()
    ||!await verify(key,a.mediaSubmissionSigningDomain(receipt.version)+proof.submissionContract,proof.submissionSignature)
    ||!await verify(key,SCOPED_GRANT_DOMAIN+proof.parentContract,proof.parentSignature))
    throw Error('assignment.confirmed_report_required')
  const local=(await listLocalMedia()).find(x=>x.mediaId===mediaId&&x.state==='synced')
  const cloud=local?undefined:await readCloudMediaGrantSource(mediaId)
  const source=local??cloud
  if(!source||!['photo','video','audio'].includes(source.mediaType)||source.expiresAt<=Date.now()
    ||cloud&&(cloud.ownerAssignmentId!==null||cloud.assignmentIds.length!==1||cloud.assignmentIds[0]!==assignmentId)
    ||p.mediaContractHash!==await sha(enc.encode(JSON.stringify(source.contract))))throw Error('assignment.preview_source_invalid')
  same(session)
  const limit=Math.min(p.expiresAt,item.filesAccessUntil??Infinity,item.assignmentAccessUntil??Infinity,source.expiresAt)
  if(!previewOnly)return queueGrant(mediaId,curatorId,assignmentId,limit,
    undefined,undefined,false,cloud,undefined,true)
  const image=await (async()=>{
    if(source.mediaType==='audio')return makeAssignmentAudioTile(()=>same(session))
    const original=cloud?await readCloudMedia(mediaId):await readLocalMedia(mediaId)
    return source.mediaType==='video'?makeAssignmentVideoStill(original.blob,()=>same(session)):makeBrowserFolderThumbnail(original.blob,80)
  })()
  const tiny=await stripAssignmentPhotoPreviewMetadata(image)
  await assertAssignmentPhotoPreview(tiny)
  same(session)
  const derivative=await enqueueEncryptedMedia(new File([tiny],ASSIGNMENT_PREVIEW_FILENAME,{type:'image/jpeg'}),
    undefined,{},()=>same(session),undefined,undefined,Math.min(limit,source.expiresAt))
  await flushMediaOutbox()
  same(session)
  return queueGrant(derivative,curatorId,assignmentId,limit,undefined,
    {mediaId,contractHash:p.mediaContractHash},false,undefined,cloud,true)
}

export type OwnerReportReview={grantId:string;reviewerAccountId:string;decision:MediaReviewDecision;previewOnly?:true}
/** Verify both independent signatures against pinned keys, not a server
 * status label. A receipt cannot be substituted across reports or grants. */
export async function listOwnerReportReviews(assignmentId:string,entry:import('../../assignments/application/assignment-outbox').AssignmentMediaSubmission):Promise<OwnerReportReview[]>{
  const session=requireSession()
  if(!session.online||!navigator.onLine)throw Error('media_grant.online_acl_required')
  const a=await import('../../assignments/application/assignment-outbox')
  const owner=await a.getServerAssignmentForEdit(assignmentId)
  if(owner.ownerAccountId!==session.accountId)throw Error('assignment.invalid_review')
  const roster=await a.listAssignmentParticipants(assignmentId)
  const contributor=await pinnedPeer(entry.contributorAccountId)
  const result:OwnerReportReview[]=[]
  let after:string|null=null
  for(let i=0;i<100;i++){
    const page:{items:Array<ReviewReceipt&{grantId:string;grantContract:string;grantSignature:string}>;nextCursor:string|null}
      =await jsonApi('/assignments/v1/'+encodeURIComponent(assignmentId)+'/media-submissions/'+encodeURIComponent(entry.submissionId)+'/reviews'+(after?'?after='+encodeURIComponent(after):''))
    same(session)
    if(!Array.isArray(page.items)||page.items.length>50)throw Error('assignment.invalid_review')
    let previous=after
    for(const row of page.items){
      const g=parseMediaGrantContract(JSON.parse(row.grantContract))
      if((g.version!==6&&g.version!==7)||g.grantId!==row.grantId||(previous!==null&&g.grantId<=previous)
        ||g.assignmentId!==assignmentId||(g.version===7?g.sourceMediaId!==entry.mediaId||g.sourceContractHash!==entry.mediaContractHash:g.mediaId!==entry.mediaId||g.mediaContractHash!==entry.mediaContractHash)
        ||g.ownerAccountId!==entry.contributorAccountId||g.expiresAt<=Date.now()
        ||!roster.some(x=>x.recipientAccountId===g.recipientAccountId&&x.role==='curator'&&x.state==='accepted')
        ||!await verify(await importSpki(contributor.accountSpki),(g.version===7?CURATOR_PREVIEW_DOMAIN:CURATOR_GRANT_DOMAIN)+row.grantContract,row.grantSignature))
        throw Error('assignment.invalid_review')
      const peer=await pinnedPeer(g.recipientAccountId)
      const decision=await verifyReviewReceipt(row,row.grantContract,peer.accountSpki)
      same(session)
      result.push({grantId:g.grantId,reviewerAccountId:g.recipientAccountId,decision,...(g.version===7?{previewOnly:true as const}:{})})
      previous=g.grantId
    }
    if(page.nextCursor===null)return result
    if(typeof page.nextCursor!=='string'||!/^[a-f0-9-]{36}$/.test(page.nextCursor)
      ||(after!==null&&page.nextCursor<=after)||(previous!==null&&page.nextCursor<previous))throw Error('assignment.invalid_review')
    after=page.nextCursor
  }
  throw Error('assignment.invalid_review')
}
