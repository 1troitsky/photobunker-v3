import Dexie, { type Table } from 'dexie'
import { activeSession, requireSession } from '../identity/application/session'
import { jsonApi, readCiphertext } from '../identity/infrastructure/api'
import {
  b64, unb64, random, exchangeKey, exportECDHPublic,
  importSigner, sign, verify, importSpki, withTransientOwnerDEK,
} from '../identity/infrastructure/crypto'
import { decryptAsset, sha } from '../local-storage/infrastructure/cipher'
import type { CipherManifest } from '../local-storage/domain/contracts'
import { listLocalPhotos } from '../photo-sync/application/p1-photo'
import { parsePhotoMetadata } from '../photo-sync/domain/capture-metadata'
import type { PhotoMetadata } from '../photo-sync/domain/capture-metadata'
import { ensureOwnExchangeKey, pinnedPeer, inspectPeer } from './key-directory'

const encoder=new TextEncoder()
const grantDomain='pb3.photo-grant.v1\n'
const scopedGrantDomain='pb3.photo-grant.v2\n'
const revokeDomain='pb3.photo-revoke.v1\n'
const path='/shares/v1'

export type RecipientPhoto={
  grantId:string;photoId:string;ownerAccountId:string;expiresAt:number;assignmentId?:string
}
export type Envelope={
  assetId:string;ephemeralSpki:string;salt:string;iv:string;ciphertext:string
}
export type GrantContract={
  version:1|2;grantId:string;photoId:string
  ownerAccountId:string;recipientAccountId:string
  assignmentId?:string
  recipientKeyDigest:string;scope:'read';expiresAt:number
  assets:Envelope[]
}
export type OutgoingGrant={
  id:string;ownerAccountId:string;recipientAccountId:string;photoId:string
  contract:string;signature:string;state:'queued'|'retry'|'sent'|'conflict'
  lastError?:string
  membershipProof?:import('../assignments/application/assignment-outbox').GrantMembershipProof
}

class GrantOutbox extends Dexie {
  grants!:Table<OutgoingGrant,string>
  constructor(){
    super('pb3-encrypted-grant-outbox-v1')
    this.version(1).stores({grants:'&id, ownerAccountId, recipientAccountId, state'})
  }
}
const db=new GrantOutbox()

function still(s:ReturnType<typeof requireSession>):void {
  if(activeSession.value!==s)throw new Error('identity.changed')
}

function wrapInfo(context:{
  ownerAccountId:string;recipientAccountId:string;photoId:string;grantId:string
  assetId:string;expiresAt:number;assignmentId?:string
}):string {
  const {assignmentId,...base}=context
  return assignmentId
    ?'pb3.recipient-dek.v2\n'+JSON.stringify({
      version:2,scope:'read',...base,assignmentId,
    })
    :'pb3.recipient-dek.v1\n'+JSON.stringify({
      version:1,scope:'read',...base,
    })
}

export async function queueRecipientGrant(
  photoId:string,recipientAccountId:string,assignmentId?:string,
  maxExpiresAt?:number|null,
):Promise<string> {
  const s=requireSession()
  if(s.accountId===recipientAccountId)throw new Error('share.cannot_share_self')
  // Only explicitly, independently fingerprint-confirmed peers may receive keys.
  const peer=await pinnedPeer(recipientAccountId)
  const membership=assignmentId?await (await import('../assignments/application/assignment-outbox')).prepareGrantMembership(assignmentId,recipientAccountId):undefined
  const row=(await listLocalPhotos()).find(r=>r.photoId===photoId)
  if(!row || row.state!=='synced'||row.expiresAt<=Date.now()){
    throw new Error('share.photo_must_be_synced')
  }
  const grantId=crypto.randomUUID()
  const expiresAt=Math.min(row.expiresAt,Date.now()+86400000,
    assignmentId&&maxExpiresAt!=null?maxExpiresAt:Number.POSITIVE_INFINITY)
  if(expiresAt<=Date.now())throw Error('share.assignment_access_expired')
  const assets:Envelope[]=[]
  for(const asset of [...row.assets].sort((a,b)=>a.assetId.localeCompare(b.assetId))){
    still(s)
    const scope={
      ownerAccountId:s.accountId,recipientAccountId,photoId,grantId,
      assetId:asset.assetId,expiresAt,
      ...(assignmentId?{assignmentId}:{}),
    }
    const info=wrapInfo(scope)
    const ephemeral=await crypto.subtle.generateKey(
      {name:'ECDH',namedCurve:'P-256'},true,['deriveBits'])
    const ephemeralSpki=await exportECDHPublic(ephemeral.publicKey)
    const salt=random(16),iv=random(12)
    const derived=await exchangeKey(ephemeral.privateKey,peer.exchangeSpki,info,salt)
    const ciphertext=await withTransientOwnerDEK(
      s.pkg,asset.assetId,String(row.expiresAt),asset.manifest.wrappedDEK,
      async raw=>b64(await crypto.subtle.encrypt({
        name:'AES-GCM',iv,additionalData:encoder.encode(info),tagLength:128,
      },derived,raw)))
    assets.push({
      assetId:asset.assetId,ephemeralSpki,salt:b64(salt),
      iv:b64(iv),ciphertext,
    })
  }
  const contract:GrantContract={
    version:assignmentId?2:1,grantId,photoId,ownerAccountId:s.accountId,
    recipientAccountId,...(assignmentId?{assignmentId}:{}),
    recipientKeyDigest:peer.descriptorHash,
    scope:'read',expiresAt,assets,
  }
  const json=JSON.stringify(contract)
  const signature=await sign(await importSigner(s.pkg.accountPkcs8),
    (assignmentId?scopedGrantDomain:grantDomain)+json)
  const membershipProof=await membership?.(grantId,json)
  still(s)
  const draft:OutgoingGrant={
    id:grantId,ownerAccountId:s.accountId,recipientAccountId,photoId,
    contract:json,signature,state:'queued',...(membershipProof?{membershipProof}:{}),
  }
  await db.transaction('rw',db.grants,async()=>{await db.grants.put(draft)})
  void flushRecipientGrants()
  return grantId
}

export async function listOutgoingGrants():Promise<OutgoingGrant[]> {
  const s=requireSession()
  return db.grants.where('ownerAccountId').equals(s.accountId).toArray()
}

let running:Promise<void>|null=null
let rerun=false
export function flushRecipientGrants():Promise<void> {
  if(running){rerun=true;return running}
  running=(async()=>{
    do{
      rerun=false
      await flushOnce()
    }while(rerun&&activeSession.value?.online&&navigator.onLine)
  })().finally(()=>{running=null})
  return running
}
async function flushOnce():Promise<void> {
  const s=activeSession.value
  if(!s?.online||!navigator.onLine)return
  const drafts=await db.grants.where('ownerAccountId').equals(s.accountId).toArray()
  for(const d of drafts.filter(x=>x.state==='queued'||x.state==='retry')){
    if(activeSession.value!==s)return
    try{
      await jsonApi(path+'/grants','POST',{contract:d.contract,signature:d.signature,...(d.membershipProof??{})})
      still(s)
      await db.grants.update(d.id,{state:'sent',lastError:undefined})
    }catch(error){
      const message=error instanceof Error?error.message:'share.network_error'
      await db.grants.update(d.id,{
        state:/http_(401|403|409|410|422)/.test(message)?'conflict':'retry',
        lastError:/^api\.http_\d+$/.test(message)?message:'share.retry_required',
      })
      if(!navigator.onLine)return
    }
  }
}
export function attachShareLifecycle():()=>void {
  const run=()=>{void flushRecipientGrants()}
  window.addEventListener('online',run)
  document.addEventListener('visibilitychange',run)
  return()=>{window.removeEventListener('online',run);document.removeEventListener('visibilitychange',run)}
}

export async function listReceivedPhotoGrantPage(after?:string):Promise<{items:RecipientPhoto[];nextCursor:string|null}> {
  const s=requireSession()
  if(!s.online||!navigator.onLine)throw new Error('share.online_acl_required')
  const response=await jsonApi<{items:RecipientPhoto[];nextCursor:string|null}>(path+'/received'+(after?'?after='+encodeURIComponent(after):''))
  still(s)
  return response
}
export async function listReceivedGrants():Promise<RecipientPhoto[]> {
  return (await listReceivedPhotoGrantPage()).items
}

type ReceivedAsset={
  assetId:string;kind:string;bytes:number;sha256:string
  manifest:Omit<CipherManifest,'backend'|'storageKey'>
}
type ReceivedDetail={
  grantId:string;photoId:string;ownerAccountId:string;ownerAccountSpki:string
  expiresAt:number;contract:string;signature:string;assets:ReceivedAsset[]
}

async function readReceivedAsset(grantId:string,kind:'master'|'metadata',expected?:RecipientPhoto):Promise<Blob> {
  const s=requireSession()
  if(!s.online)throw new Error('share.online_acl_required')
  const detail=await jsonApi<ReceivedDetail>(path+'/grants/'+encodeURIComponent(grantId))
  const contract=JSON.parse(detail.contract) as GrantContract
  if((contract.version!==1&&contract.version!==2)
    ||contract.scope!=='read'
    ||(contract.version===2
      ?typeof contract.assignmentId!=='string'
        ||!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/.test(contract.assignmentId)
      :contract.assignmentId!==undefined)
    ||Object.keys(contract).sort().join('|')!==[
      'version','grantId','photoId','ownerAccountId','recipientAccountId',
      ...(contract.version===2?['assignmentId']:[]),
      'recipientKeyDigest','scope','expiresAt','assets',
    ].sort().join('|')
    ||contract.grantId!==grantId||contract.photoId!==detail.photoId
    ||contract.ownerAccountId!==detail.ownerAccountId
    ||contract.recipientAccountId!==s.accountId
    ||contract.expiresAt!==detail.expiresAt||contract.expiresAt<=Date.now()){
    throw new Error('share.invalid_signed_scope')
  }
  if(expected&&(expected.grantId!==grantId||expected.photoId!==contract.photoId
    ||expected.ownerAccountId!==contract.ownerAccountId||expected.expiresAt!==contract.expiresAt
    ||expected.assignmentId!==contract.assignmentId))throw Error('share.invalid_signed_scope')
  const peer=await pinnedPeer(contract.ownerAccountId)
  // Signed identity directory pinned to a fingerprint; no silent TOFU.
  if(peer.accountSpki!==detail.ownerAccountSpki
    ||!await verify(await importSpki(peer.accountSpki),
      (contract.version===2?scopedGrantDomain:grantDomain)
        +detail.contract,detail.signature)){
    throw new Error('share.unauthenticated_owner')
  }
  const own=await ensureOwnExchangeKey()
  if(own.directory.descriptorHash!==contract.recipientKeyDigest)
    throw new Error('share.wrong_recipient_key')
  const asset=detail.assets.find(a=>a.kind===kind)
  if(!asset)throw new Error('share.missing_asset')
  const envelope=contract.assets.find(e=>e.assetId===asset.assetId)
  const actualIds=detail.assets.map(a=>a.assetId).sort()
  const authorizedIds=contract.assets.map(a=>a.assetId).sort()
  if(!envelope||actualIds.length!==authorizedIds.length
    ||new Set(actualIds).size!==actualIds.length
    ||actualIds.some((id,i)=>id!==authorizedIds[i]))
    throw new Error('share.missing_asset_envelopes')

  const info=wrapInfo({
    ownerAccountId:contract.ownerAccountId,
    recipientAccountId:contract.recipientAccountId,
    photoId:contract.photoId,grantId,assetId:asset.assetId,
    expiresAt:contract.expiresAt,
    ...(contract.version===2?{assignmentId:contract.assignmentId}:{}),
  })
  const wrappingKey=await exchangeKey(
    own.privateKey,envelope.ephemeralSpki,info,unb64(envelope.salt,16))
  const bytes=new Uint8Array(await crypto.subtle.decrypt({
    name:'AES-GCM',iv:unb64(envelope.iv,12),
    additionalData:encoder.encode(info),tagLength:128,
  },wrappingKey,unb64(envelope.ciphertext,48)))
  if(bytes.byteLength!==32){bytes.fill(0);throw new Error('share.invalid_dek')}
  let dek:CryptoKey
  try{
    dek=await crypto.subtle.importKey('raw',bytes,{name:'AES-GCM'},false,['decrypt'])
  }finally{bytes.fill(0)}

  // Check active ACL at the server again on the actual physical object read.
  const downloaded=await readCiphertext(path+'/grants/'+encodeURIComponent(grantId)
    +'/objects/'+encodeURIComponent(asset.assetId))
  if(downloaded.blob.size!==asset.bytes
    ||await sha(new Uint8Array(await downloaded.blob.arrayBuffer()))!==asset.sha256
    ||downloaded.digest!==asset.sha256)throw new Error('share.ciphertext_corrupt')
  still(s)
  const manifest:CipherManifest={
    ...asset.manifest,backend:'idb-blob',
    storageKey:[contract.ownerAccountId,contract.photoId,asset.assetId,asset.assetId].join('/'),
  }
  const clear=await decryptAsset(manifest,downloaded.blob,dek,
    {accountId:contract.ownerAccountId,deviceId:s.deviceId,generation:0},()=>still(s))
  still(s)
  return clear
}

/** Photo grants already carry independent envelopes for master AND metadata. */
export async function readReceivedPhoto(grantId:string,expected?:RecipientPhoto):Promise<Blob>{
  const blob=await readReceivedAsset(grantId,'master',expected)
  return new Blob([await blob.arrayBuffer()],{type:'image/jpeg'})
}
export async function readReceivedPhotoMetadata(grantId:string,expected?:RecipientPhoto):Promise<PhotoMetadata>{
  const blob=await readReceivedAsset(grantId,'metadata',expected)
  return parsePhotoMetadata(JSON.parse(await blob.text()) as unknown)
}

export async function revokeOutgoingGrant(grantId:string):Promise<void> {
  const s=requireSession()
  if(!s.online)throw new Error('share.online_acl_required')
  const draft=await db.grants.get(grantId)
  if(!draft||draft.ownerAccountId!==s.accountId||draft.state!=='sent')
    throw new Error('share.not_confirmed')
  const command=JSON.stringify({version:1,grantId,operationId:crypto.randomUUID()})
  const signature=await sign(await importSigner(s.pkg.accountPkcs8),revokeDomain+command)
  await jsonApi(path+'/grants/'+encodeURIComponent(grantId)+'/revoke',
    'POST',{command,signature})
  still(s)
  await db.grants.update(grantId,{state:'conflict',lastError:'share.revoked'})
}

export async function candidateOwnerFingerprint(ownerId:string):Promise<{
  fingerprint:string;confirmed:boolean
}> {
  const {directory,confirmed}=await inspectPeer(ownerId)
  return {fingerprint:directory.safetyFingerprint,confirmed}
}
