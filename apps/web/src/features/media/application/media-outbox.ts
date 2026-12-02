import Dexie,{type Table} from 'dexie'
import { activeSession, requireSession, reauthenticate } from '../../identity/application/session'
import {sameSessionDevice} from '../../identity/application/session-device'
import { jsonApi, putCiphertext, readCiphertext } from '../../identity/infrastructure/api'
import { importSigner, importSpki, sign, verify } from '../../identity/infrastructure/crypto'
import { sha } from '../../local-storage/infrastructure/cipher'
import {catalogAssignmentBinding,type AssignmentCatalogBinding} from '../../assignments/domain/assignment-file-number'
import {appendBoundedUuidPage} from '../../assignments/application/bounded-uuid-pages'
import { newSignedExpiry } from './retention-hint'
import { recordingBounds } from '../domain/recording-limits'
import {
  encryptMediaFile,decryptMediaChunks,decryptMediaMetadataOnly,validateMediaContract,
} from '../domain/media-crypto'
import type {
  MediaContract,MediaMetadata,StoredMediaChunk,MediaType,MediaPrivateFields,
} from '../domain/media-crypto'

export type MediaCaptureIntent={
  assignmentId:string;ownerAccountId:string;contributorAccountId:string
  policyRevision:number;policyHash:string
  mediaType:'photo'|'video'|'audio';startedAt:number;finishedAt:number
}
export type OwnerMediaImportIntent={
  assignmentId:string;ownerAccountId:string;policyRevision:number;policyHash:string;mediaType:MediaType
}
export type OwnerMediaEditIntent=OwnerMediaImportIntent&{sourceMediaId:string
  replacement?:{sourceContractHash:string;sourceExpiresAt:number}}
export type SignedMediaCapture={
  contract:string;signature:string
}
export type MediaState='queued'|'retry'|'synced'|'conflict'
export type StoredMedia={
  key:string;accountId:string;mediaId:string
  operationId:string;createdAt:number;expiresAt:number
  mediaType:MediaType;plainBytes:number
  state:MediaState;lastError?:string
  contract:MediaContract;signature:string
  capture?:SignedMediaCapture // signed opaque assignment scope, never raw GPS
  assignmentImport?:SignedMediaCapture // distinct signed import, not capture provenance
  assignmentEdit?:SignedMediaCapture // signed retained derivative, never counted as capture
  assignmentCatalogBinding?:AssignmentCatalogBinding
  ownerAssignmentState?:MediaState
  ownerAssignmentError?:string
  chunks:StoredMediaChunk[] // each Blob is AES-GCM ciphertext, never raw media
}
export type CloudMedia={
  mediaId:string;mediaType:MediaType;plainBytes:number;expiresAt:number
  assignmentId?:string;assignmentFileNumber?:number
}
export type MediaReceipt={
  mediaId:string;operationId:string;mediaType:MediaType;expiresAt:number
  chunks:Array<{chunkId:string;index:number;sha256:string;bytes:number}>
  receiptHash:string
}
// Some WebKit data stores reject Blob/File values even when IndexedDB can
// persist binary records. Both representations contain identical ciphertext.
type DiskChunk=Omit<StoredMediaChunk,'blob'>&{blob:Blob|ArrayBuffer}
type DiskMedia=Omit<StoredMedia,'chunks'>&{chunks:DiskChunk[]}
function chunkBlob(chunk:DiskChunk):Blob{
  return chunk.blob instanceof ArrayBuffer
    ?new Blob([chunk.blob],{type:'application/octet-stream'}):chunk.blob
}
class MediaDb extends Dexie{
  files!:Table<DiskMedia,string>
  constructor(){
    super('pb3-encrypted-media-outbox-v1')
    this.version(1).stores({
      files:'&key,accountId,[accountId+createdAt],[accountId+state]',
    })
  }
}
const db=new MediaDb()
function same(session:ReturnType<typeof requireSession>):void{
  if(!sameSessionDevice(session,activeSession.value))throw Error('identity.account_changed')
}
function apiPath(mediaId:string):string{
  return '/media/v1/'+encodeURIComponent(mediaId)
}
export async function verifyReceipt(contract:MediaContract,receipt:MediaReceipt):Promise<void>{
  const publicReceipt={
    mediaId:contract.mediaId,
    operationId:contract.operationId,
    mediaType:contract.mediaType,
    expiresAt:contract.expiresAt,
    chunks:contract.chunks.map(c=>({
      chunkId:c.chunkId,index:c.index,sha256:c.sha256,bytes:c.bytes,
    })),
  }
  if(!receipt||JSON.stringify({...publicReceipt,receiptHash:receipt.receiptHash})
      !==JSON.stringify(receipt)
    ||receipt.receiptHash!==await sha(
      new TextEncoder().encode(JSON.stringify(publicReceipt))))
    throw Error('media.receipt_invalid')
}

/**
 * The selected file never enters OS gallery from our code and no plaintext
 * filename, MIME or content is persisted. Offline creation is durable before
 * an optional network flush; an unapproved quota cannot erase the local row.
 */
export async function enqueueEncryptedMedia(
  file:File,capture?:MediaCaptureIntent,privateFields:MediaPrivateFields={},
  // Volatile caller consent/context; throwing aborts the atomic new write.
  assertCurrent:()=>void=()=>{},
  assignmentImport?:OwnerMediaImportIntent,
  assignmentEdit?:OwnerMediaEditIntent,
  expiresAtLimit?:number,
):Promise<string>{
  assertCurrent()
  if([capture,assignmentImport,assignmentEdit].filter(Boolean).length>1)throw Error('assignment.conflicting_source')
  if(capture&&privateFields.coordinates)throw Error('media.capture_coordinates_invalid')
  const session=requireSession()
  const createdAt=Date.now()
  // Authenticated, short-lived paid policy is an optional synchronous hint.
  // Never await network here: the encrypted offline outbox comes first.
  const replacement=assignmentEdit?.replacement
  if(replacement&&(!Number.isSafeInteger(replacement.sourceExpiresAt)
    ||replacement.sourceExpiresAt<=createdAt||! /^[a-f0-9]{64}$/.test(replacement.sourceContractHash)))
    throw Error('assignment.invalid_edit_intent')
  if(expiresAtLimit!==undefined&&(!Number.isSafeInteger(expiresAtLimit)||expiresAtLimit<=createdAt))
    throw Error('media.invalid_expiry_limit')
  const expiresAt=Math.min(newSignedExpiry(createdAt,session),replacement?.sourceExpiresAt??Number.POSITIVE_INFINITY,
    expiresAtLimit??Number.POSITIVE_INFINITY)
  const {contract,chunks}=await encryptMediaFile(
    file,session.pkg,expiresAt,()=>same(session),
    privateFields,capture?.startedAt??createdAt)
  same(session)
  const signed=JSON.stringify(contract)
  const signature=await sign(session.device.deviceKey,'pb3.media.v1\n'+signed)
  let proof:SignedMediaCapture|undefined
  if(capture){
    if(capture.contributorAccountId!==session.accountId
      ||capture.mediaType!==contract.mediaType
      ||!Number.isSafeInteger(capture.policyRevision)
      ||capture.policyRevision<(capture.mediaType==='photo'?1:2)
      ||capture.policyRevision>1001
      ||!/^[a-f0-9]{64}$/.test(capture.policyHash)
      ||!Number.isSafeInteger(capture.startedAt)
      ||capture.startedAt<1500000000000
      ||!Number.isSafeInteger(capture.finishedAt)
      ||capture.finishedAt<=capture.startedAt
      // A capture's signed duration is client-declared (not hardware proof).
      // Enforce the agreed per-kind ceiling at the same boundary as the API:
      // photo 180s (legacy), video 300s, audio 3000s.
      ||capture.finishedAt-capture.startedAt>(
        capture.mediaType==='photo'?180_000:
        recordingBounds(capture.mediaType).maxMs
      )
      ||capture.finishedAt>Date.now()+120000)
      throw Error('media.invalid_capture_intent')
    const contractHash=await sha(new TextEncoder().encode(signed))
    const captureContract=JSON.stringify({
      version:1,assignmentId:capture.assignmentId,
      ownerAccountId:capture.ownerAccountId,
      contributorAccountId:session.accountId,
      policyRevision:capture.policyRevision,policyHash:capture.policyHash,
      mediaId:contract.mediaId,mediaContractHash:contractHash,
      mediaType:contract.mediaType,
      startedAt:capture.startedAt,finishedAt:capture.finishedAt,
    })
    const captureSignature=await sign(
      await importSigner(session.pkg.accountPkcs8),
      'pb3.assignment-media-capture.v1\n'+captureContract)
    proof={contract:captureContract,signature:captureSignature}
  }
  let importProof:SignedMediaCapture|undefined
  if(assignmentImport){
    if(assignmentImport.ownerAccountId!==session.accountId
      ||assignmentImport.mediaType!==contract.mediaType
      ||!Number.isSafeInteger(assignmentImport.policyRevision)
      ||assignmentImport.policyRevision<1||assignmentImport.policyRevision>1001
      ||! /^[a-f0-9]{64}$/.test(assignmentImport.policyHash)
      ||! /^[a-f0-9-]{36}$/.test(assignmentImport.assignmentId))
      throw Error('assignment.invalid_import_intent')
    const claim=JSON.stringify({version:1,assignmentId:assignmentImport.assignmentId,
      ownerAccountId:session.accountId,source:'import',
      policyRevision:assignmentImport.policyRevision,policyHash:assignmentImport.policyHash,
      mediaId:contract.mediaId,mediaContractHash:await sha(new TextEncoder().encode(signed)),
      mediaType:contract.mediaType})
    importProof={contract:claim,signature:await sign(await importSigner(session.pkg.accountPkcs8),
      'pb3.assignment-owned-import.v1\n'+claim)}
  }
  let editProof:SignedMediaCapture|undefined
  if(assignmentEdit){
    if(assignmentEdit.ownerAccountId!==session.accountId
      ||contract.mediaType!=='photo'||assignmentEdit.mediaType!=='photo'
      ||!Number.isSafeInteger(assignmentEdit.policyRevision)
      ||assignmentEdit.policyRevision<1||assignmentEdit.policyRevision>1001
      ||! /^[a-f0-9]{64}$/.test(assignmentEdit.policyHash)
      ||! /^[a-f0-9-]{36}$/.test(assignmentEdit.assignmentId)
      ||! /^[a-f0-9-]{36}$/.test(assignmentEdit.sourceMediaId)
      ||assignmentEdit.sourceMediaId===contract.mediaId)
      throw Error('assignment.invalid_edit_intent')
    const claim=JSON.stringify({version:1,assignmentId:assignmentEdit.assignmentId,
      ownerAccountId:session.accountId,source:replacement?'replace':'edit',
      policyRevision:assignmentEdit.policyRevision,policyHash:assignmentEdit.policyHash,
      mediaId:contract.mediaId,mediaContractHash:await sha(new TextEncoder().encode(signed)),
      mediaType:'photo',sourceMediaId:assignmentEdit.sourceMediaId,
      ...(replacement?{sourceContractHash:replacement.sourceContractHash}:{})})
    editProof={contract:claim,signature:await sign(await importSigner(session.pkg.accountPkcs8),
      (replacement?'pb3.assignment-owned-replace.v1\n':'pb3.assignment-owned-edit.v1\n')+claim)}
  }
  same(session)
  const stored:StoredMedia={
    key:session.accountId+'/'+contract.mediaId,
    accountId:session.accountId,
    mediaId:contract.mediaId,operationId:contract.operationId,
    createdAt,expiresAt,mediaType:contract.mediaType,
    plainBytes:contract.plainBytes,
    state:'queued',contract,signature,capture:proof,chunks,
    ...(importProof?{assignmentImport:importProof}:{}),
    ...(editProof?{assignmentEdit:editProof}:{}),
    ...(editProof||importProof||capture?.ownerAccountId===session.accountId?{ownerAssignmentState:'queued' as const}:{}),
  }
  assertCurrent()
  const persist=(row:DiskMedia)=>db.transaction('rw',db.files,async()=>{
    assertCurrent()
    same(session)
    await db.files.put(row)
    assertCurrent()
    same(session)
  })
  try{
    await persist(stored)
  }catch(error){
    if(!(error instanceof Error)||error.name!=='UnknownError'||!/blob/i.test(error.message))throw error
    const binaryChunks=await Promise.all(chunks.map(async chunk=>({
      ...chunk,blob:await chunk.blob.arrayBuffer(),
    })))
    await persist({...stored,chunks:binaryChunks})
  }
  void flushMediaOutbox()
  return contract.mediaId
}
export async function listLocalMedia():Promise<StoredMedia[]>{
  const session=requireSession()
  const rows=await db.files.where('accountId').equals(session.accountId)
    .reverse().sortBy('createdAt')
  return rows.map(row=>({...row,chunks:row.chunks.map(chunk=>({...chunk,blob:chunkBlob(chunk)}))}))
}
/** Call only after an authenticated permanent-delete receipt. */
export async function forgetDeletedMedia(mediaId:string):Promise<void>{
  const session=requireSession()
  await db.transaction('rw',db.files,async()=>{
    same(session)
    await db.files.delete(session.accountId+'/'+mediaId)
  })
}
type OwnerReplacementReceipt={
  sourceMediaId:string;mediaId:string;assignmentId:string;contractHash:string
  contract:string;signature:string;originalLogicallyDeleted:true
}
const replacementUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const replacementDigest=/^[a-f0-9]{64}$/
const replacementFields=['version','assignmentId','ownerAccountId','source','policyRevision','policyHash',
  'mediaId','mediaContractHash','mediaType','sourceMediaId','sourceContractHash'].sort().join('|')

/** Positive owner-signed deletion receipts only. Never infer deletion from
 * absence in a paged catalog, a 404, an upload attempt or an unsigned flag. */
export async function applyConfirmedOwnerReplacements(
  response:unknown,requested:readonly string[],
):Promise<string[]>{
  const session=requireSession()
  const body=response as {items?:unknown}|null
  if(!body||!Array.isArray(body.items)||body.items.length>requested.length
    ||requested.length>100||new Set(requested).size!==requested.length
    ||requested.some(id=>!replacementUuid.test(id)))
    throw Error('assignment.invalid_replacement_receipt')
  const candidates=new Set(requested)
  const seen=new Set<string>()
  const verified:Array<{key:string;id:string;raw:string}>=[]
  const key=await importSpki(session.pkg.accountSpki)
  for(const item of body.items as OwnerReplacementReceipt[]){
    if(!item||typeof item!=='object'||item.originalLogicallyDeleted!==true
      ||!candidates.has(item.sourceMediaId)||seen.has(item.sourceMediaId)
      ||!replacementUuid.test(item.mediaId)||item.sourceMediaId===item.mediaId
      ||!replacementUuid.test(item.assignmentId)||!replacementDigest.test(item.contractHash)
      ||typeof item.contract!=='string'||item.contract.length>4000||typeof item.signature!=='string')
      throw Error('assignment.invalid_replacement_receipt')
    seen.add(item.sourceMediaId)
    const c=JSON.parse(item.contract) as Record<string,unknown>
    if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).sort().join('|')!==replacementFields
      ||JSON.stringify(c)!==item.contract||c.version!==1||c.source!=='replace'||c.mediaType!=='photo'
      ||c.ownerAccountId!==session.accountId||c.assignmentId!==item.assignmentId
      ||c.sourceMediaId!==item.sourceMediaId||c.mediaId!==item.mediaId
      ||typeof c.policyRevision!=='number'||!Number.isSafeInteger(c.policyRevision)||c.policyRevision<1||c.policyRevision>1001
      ||![c.policyHash,c.mediaContractHash,c.sourceContractHash].every(h=>typeof h==='string'&&replacementDigest.test(h))
      ||await sha(new TextEncoder().encode(item.contract))!==item.contractHash
      ||!await verify(key,'pb3.assignment-owned-replace.v1\n'+item.contract,item.signature))
      throw Error('assignment.invalid_replacement_receipt')
    same(session)
    const storageKey=session.accountId+'/'+item.sourceMediaId
    const row=await db.files.get(storageKey)
    if(!row)continue // already removed by an earlier verified reconciliation
    const raw=JSON.stringify(row.contract)
    if(row.accountId!==session.accountId||row.mediaType!=='photo'||row.mediaId!==item.sourceMediaId
      ||await sha(new TextEncoder().encode(raw))!==c.sourceContractHash)
      throw Error('assignment.replacement_source_mismatch')
    verified.push({key:storageKey,id:item.sourceMediaId,raw})
  }
  // Validate the entire batch before any local bytes are removed.
  same(session)
  const removed:string[]=[]
  await db.transaction('rw',db.files,async()=>{
    same(session)
    for(const row of verified){
      const current=await db.files.get(row.key)
      if(!current)continue
      if(current.accountId!==session.accountId||JSON.stringify(current.contract)!==row.raw)
        throw Error('assignment.replacement_source_mismatch')
      await db.files.delete(row.key)
      same(session)
      removed.push(row.id)
    }
    same(session)
  })
  return removed
}

let replacementCheck:{session:ReturnType<typeof requireSession>;task:Promise<string[]>}|null=null
/** Bounded requests, local-first writes unaffected. A disconnected device
 * retains encrypted copies until its own authenticated positive receipt. */
export function reconcileOwnerMediaReplacements():Promise<string[]>{
  const session=activeSession.value
  if(!session?.online||!navigator.onLine)return Promise.resolve([])
  if(replacementCheck&&sameSessionDevice(replacementCheck.session,session))return replacementCheck.task
  const task=(async()=>{
    const rows=await db.files.where('accountId').equals(session.accountId).toArray()
    const ids=rows.filter(row=>row.mediaType==='photo'&&(row.capture||row.assignmentImport||row.assignmentEdit
      ||row.assignmentCatalogBinding)).map(row=>row.mediaId)
    const removed:string[]=[]
    for(let offset=0;offset<ids.length;offset+=100){
      same(session)
      if(!activeSession.value?.online||!navigator.onLine)break
      const batch=ids.slice(offset,offset+100)
      const reply=await jsonApi<unknown>('/media/v1/replacement-receipts','POST',{mediaIds:batch})
      same(session)
      removed.push(...await applyConfirmedOwnerReplacements(reply,batch))
    }
    return removed
  })()
  replacementCheck={session,task}
  const clear=()=>{if(replacementCheck?.task===task)replacementCheck=null}
  void task.then(clear,clear)
  return task
}

export async function listCloudMedia(after?:string):Promise<{
  items:CloudMedia[];nextCursor:string|null
}>{
  const session=requireSession()
  if(!session.online)throw Error('identity.offline')
  if(!after)await reconcileOwnerMediaReplacements()
  same(session)
  const path=after?'/media/v1?after='+encodeURIComponent(after):'/media/v1'
  const result=await jsonApi<{items:CloudMedia[];nextCursor:string|null}>(path)
  same(session)
  const checked=appendBoundedUuidPage([],result,after??null,row=>row.mediaId)
  await db.transaction('rw',db.files,async()=>{
    same(session)
    for(const row of checked.items)
      await db.files.update(session.accountId+'/'+row.mediaId,{assignmentCatalogBinding:catalogAssignmentBinding(row)})
    same(session)
  })
  return result
}
export async function readLocalMedia(mediaId:string):Promise<{
  blob:Blob;metadata:MediaMetadata;capture?:SignedMediaCapture;assignmentImport?:SignedMediaCapture;assignmentEdit?:SignedMediaCapture
}>{
  const session=requireSession()
  const item=await db.files.get(session.accountId+'/'+mediaId)
  if(!item||item.expiresAt<=Date.now())throw Error('media.not_available')
  const result=await decryptMediaChunks(session.pkg,item.contract,
    item.chunks.map(chunkBlob),()=>same(session))
  if(!await db.files.get(item.key))throw Error('media.not_available')
  same(session)
  return {...result,capture:item.capture,assignmentImport:item.assignmentImport,assignmentEdit:item.assignmentEdit}
}
/**
 * Private metadata lookup avoids decrypting data chunks in the Browser.
 * No unencrypted names/keywords are written to IndexedDB or sent in search.
 */
export async function readLocalMediaMetadata(mediaId:string):Promise<MediaMetadata>{
  const session=requireSession()
  const item=await db.files.get(session.accountId+'/'+mediaId)
  same(session)
  if(!item||item.expiresAt<=Date.now())throw Error('media.not_available')
  const part=item.chunks.find(x=>x.kind==='metadata')
  if(!part)throw Error('media.metadata_missing')
  return decryptMediaMetadataOnly(session.pkg,item.contract,chunkBlob(part),
    ()=>same(session))
}
/** Source identity/TTL for an explicitly signed replacement, no new plaintext
 * read. The server rechecks both manifest hashes and assignment ownership. */
export async function ownerReplacementSource(mediaId:string):Promise<{sourceContractHash:string;sourceExpiresAt:number}>{
  const session=requireSession()
  const local=await db.files.get(session.accountId+'/'+mediaId)
  let raw:string,contract:MediaContract
  if(local){
    contract=local.contract;raw=JSON.stringify(contract)
    if(local.state==='conflict')throw Error('assignment.edit_source_rejected')
  }else{
    if(!session.online||!navigator.onLine)throw Error('identity.offline')
    const reply=await jsonApi<{mediaId:string;contract:string;receipt:MediaReceipt}>(apiPath(mediaId)+'/manifests')
    if(reply.mediaId!==mediaId||typeof reply.contract!=='string'||reply.contract.length>80000)
      throw Error('media.manifest_invalid')
    raw=reply.contract;contract=JSON.parse(raw) as MediaContract
    validateMediaContract(contract,{accountId:session.accountId,mediaId})
    await verifyReceipt(contract,reply.receipt)
  }
  validateMediaContract(contract,{accountId:session.accountId,mediaId})
  if(contract.mediaType!=='photo'||contract.expiresAt<=Date.now())throw Error('assignment.edit_source_rejected')
  const sourceContractHash=await sha(new TextEncoder().encode(raw))
  same(session)
  return {sourceContractHash,sourceExpiresAt:contract.expiresAt}
}
export type CloudMediaGrantSource={
  mediaId:string;expiresAt:number;mediaType:MediaType;plainBytes:number;
  contract:MediaContract;assignmentIds:string[];ownerAssignmentId:string|null
}
/** Owner-authenticated, online-only manifest. No original bytes are fetched
 * or cached. Routing hints cannot authorize a grant: creation rechecks scope. */
export async function readCloudMediaGrantSource(mediaId:string):Promise<CloudMediaGrantSource>{
  const session=requireSession()
  if(!session.online||!navigator.onLine)throw Error('identity.offline')
  const response=await jsonApi<{
    mediaId:string;contract:string;signature:string;receipt:MediaReceipt;
    shareAssignmentIds:string[];shareOwnerAssignmentId:string|null
  }>(apiPath(mediaId)+'/manifests?shareSource=1')
  same(session)
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
  if(response.mediaId!==mediaId||typeof response.contract!=='string'||response.contract.length>80000
    ||typeof response.signature!=='string'||!Array.isArray(response.shareAssignmentIds)
    ||response.shareAssignmentIds.some(id=>typeof id!=='string'||!uuid.test(id))
    ||new Set(response.shareAssignmentIds).size!==response.shareAssignmentIds.length
    ||response.shareOwnerAssignmentId!==null&&!response.shareAssignmentIds.includes(response.shareOwnerAssignmentId))
    throw Error('media.manifest_invalid')
  const contract=JSON.parse(response.contract) as MediaContract
  validateMediaContract(contract,{accountId:session.accountId,mediaId})
  if(JSON.stringify(contract)!==response.contract||contract.expiresAt<=Date.now())throw Error('media.manifest_invalid')
  await verifyReceipt(contract,response.receipt)
  same(session)
  return {mediaId,expiresAt:contract.expiresAt,mediaType:contract.mediaType,plainBytes:contract.plainBytes,
    contract,assignmentIds:response.shareAssignmentIds,ownerAssignmentId:response.shareOwnerAssignmentId}
}
export async function readCloudMediaMetadata(mediaId:string):Promise<MediaMetadata>{
  const session=requireSession()
  if(!session.online)throw Error('identity.offline')
  const response=await jsonApi<{
    mediaId:string;contract:string;signature:string;receipt:MediaReceipt
  }>(apiPath(mediaId)+'/manifests')
  same(session)
  if(response.mediaId!==mediaId||typeof response.contract!=='string'
    ||response.contract.length>80000||typeof response.signature!=='string')
    throw Error('media.manifest_invalid')
  const contract=JSON.parse(response.contract) as MediaContract
  validateMediaContract(contract,{accountId:session.accountId,mediaId})
  if(contract.expiresAt<=Date.now())throw Error('media.expired')
  await verifyReceipt(contract,response.receipt)
  // Never request any data chunk for filename/category/tag search.
  const part=contract.chunks.find(x=>x.kind==='metadata')
  if(!part)throw Error('media.metadata_missing')
  same(session)
  const cipher=await readCiphertext(
    apiPath(mediaId)+'/chunks/'+encodeURIComponent(part.chunkId))
  same(session)
  if(cipher.blob.size!==part.bytes||cipher.digest!==part.sha256)
    throw Error('media.chunk_corrupt')
  return decryptMediaMetadataOnly(session.pkg,contract,cipher.blob,
    ()=>same(session))
}

export async function readCloudMedia(mediaId:string):Promise<{
  blob:Blob;metadata:MediaMetadata
}>{
  const session=requireSession()
  if(!session.online)throw Error('identity.offline')
  const response=await jsonApi<{
    mediaId:string;contract:string;signature:string;receipt:MediaReceipt
  }>(apiPath(mediaId)+'/manifests')
  same(session)
  if(response.mediaId!==mediaId
    ||typeof response.contract!=='string'||response.contract.length>80000
    ||typeof response.signature!=='string')
    throw Error('media.manifest_invalid')
  const contract=JSON.parse(response.contract) as MediaContract
  validateMediaContract(contract,{accountId:session.accountId,mediaId})
  if(contract.expiresAt<=Date.now())throw Error('media.expired')
  await verifyReceipt(contract,response.receipt)
  const ciphertext:Blob[]=[]
  for(const part of contract.chunks){
    same(session)
    const result=await readCiphertext(
      apiPath(mediaId)+'/chunks/'+encodeURIComponent(part.chunkId))
    if(result.blob.size!==part.bytes || result.digest!==part.sha256
      ||await sha(new Uint8Array(await result.blob.arrayBuffer()))!==part.sha256)
      throw Error('media.chunk_corrupt')
    ciphertext.push(result.blob)
  }
  same(session)
  // Every individual SHA and AES-GCM AAD is authenticated before this
  // method exposes any plaintext to the application.
  return decryptMediaChunks(session.pkg,contract,ciphertext,()=>same(session))
}
let running:Promise<void>|null=null
let rerun=false
export function flushMediaOutbox():Promise<void>{
  if(running){rerun=true;return running}
  running=(async()=>{
    do{
      rerun=false
      await flushPass()
    }while(rerun&&activeSession.value?.online&&navigator.onLine)
  })().finally(()=>{running=null})
  return running
}
async function flushPass():Promise<void>{
  const session=activeSession.value
  if(!session?.online||!navigator.onLine)return
  const rows=await db.files.where('accountId').equals(session.accountId).toArray()
  for(const row of rows.filter(x=>x.state==='queued'||x.state==='retry')){
    if(!sameSessionDevice(session,activeSession.value)||!activeSession.value?.online)return
    if(row.expiresAt<=Date.now()){
      await db.files.update(row.key,{
        state:'conflict',lastError:'media.expired',
      })
      continue
    }
    try{
      validateMediaContract(row.contract,{
        accountId:session.accountId,mediaId:row.mediaId,
      })
      const accepted=await jsonApi<{state:'active'|'pending';receipt?:MediaReceipt}>(
        '/media/v1/reserve','POST',{
          contract:JSON.stringify(row.contract),signature:row.signature,
        })
      same(session)
      if(accepted.state==='active'){
        if(!accepted.receipt)throw Error('media.receipt_invalid')
        await verifyReceipt(row.contract,accepted.receipt)
        same(session)
      }else if(accepted.state==='pending'){
        for(const part of row.chunks){
          same(session)
          await putCiphertext(
            apiPath(row.mediaId)+'/chunks/'+encodeURIComponent(part.chunkId),
            chunkBlob(part))
          // A switched/revoked account must not proceed with the next signed
          // chunk or finalize after an in-flight response resolves.
          same(session)
        }
        same(session)
        const finish=await jsonApi<{receipt:MediaReceipt}>(
          apiPath(row.mediaId)+'/finalize','POST',
          {operationId:row.operationId})
        same(session)
        await verifyReceipt(row.contract,finish.receipt)
        same(session)
      }else throw Error('media.reserve_invalid')
      same(session)
      await db.files.update(row.key,{state:'synced',lastError:undefined})
    }catch(error){
      await db.files.update(row.key,classifyMediaSyncFailure(error))
      if(!navigator.onLine)return
    }
  }
  // File upload and assignment registration have separate durable outcomes.
  // A denied association must never invalidate an independently saved file.
  const synced=await db.files.where('[accountId+state]').equals([session.accountId,'synced']).toArray()
  for(const row of synced){
    if(!sameSessionDevice(session,activeSession.value)||!activeSession.value?.online||!navigator.onLine)return
    const proof=row.assignmentEdit??row.assignmentImport??row.capture
    if(!proof||row.expiresAt<=Date.now()
      ||row.ownerAssignmentState==='synced'||row.ownerAssignmentState==='conflict')continue
    let claim:{assignmentId?:string;ownerAccountId?:string;contributorAccountId?:string;source?:string;sourceMediaId?:string}
    try{claim=JSON.parse(proof.contract)}catch{continue}
    if(claim.ownerAccountId!==session.accountId
      ||(row.assignmentEdit?!['edit','replace'].includes(claim.source??''):row.assignmentImport?claim.source!=='import':claim.contributorAccountId!==session.accountId))continue
    const id=claim.assignmentId
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)){
      await db.files.update(row.key,{ownerAssignmentState:'conflict',ownerAssignmentError:'assignment.invalid_capture'})
      continue
    }
    if(row.assignmentEdit){
      // Edits made while offline may precede registration of the original.
      // Do not convert a missing prerequisite into an irreversible 409.
      const sourceId=claim.sourceMediaId
      if(typeof sourceId!=='string'||! /^[a-f0-9-]{36}$/.test(sourceId)||sourceId===row.mediaId){
        await db.files.update(row.key,{ownerAssignmentState:'conflict',ownerAssignmentError:'assignment.invalid_edit_intent'})
        continue
      }
      const source=await db.files.get(session.accountId+'/'+sourceId)
      if(source&&source.assignmentCatalogBinding?.assignmentId!==id
        &&source.ownerAssignmentState!=='synced'){
        if(source.state==='conflict'||source.ownerAssignmentState==='conflict'||source.expiresAt<=Date.now()){
          await db.files.update(row.key,{ownerAssignmentState:'conflict',ownerAssignmentError:'assignment.edit_source_rejected'})
        }
        continue
      }
      if(!sameSessionDevice(session,activeSession.value)||!activeSession.value?.online)return
    }
    try{
      same(session)
      const ack=await jsonApi<{mediaId:string;assignmentId:string;unchanged:boolean;
        sourceMediaId?:string;fileNumber?:number;originalLogicallyDeleted?:boolean;contractHash?:string}>(
        '/assignments/v1/'+encodeURIComponent(id)+'/owned-media','POST',proof)
      same(session)
      if(ack.mediaId!==row.mediaId||ack.assignmentId!==id||typeof ack.unchanged!=='boolean')
        throw Error('assignment.invalid_owned_receipt')
      if(claim.source==='replace'){
        if(!claim.sourceMediaId||ack.sourceMediaId!==claim.sourceMediaId
          ||ack.originalLogicallyDeleted!==true||!Number.isSafeInteger(ack.fileNumber)||Number(ack.fileNumber)<1
          ||ack.contractHash!==await sha(new TextEncoder().encode(proof.contract)))
          throw Error('assignment.invalid_owned_receipt')
        // The signed intent and positive commit ACK must agree before erasing
        // the local original. Lost ACK replays exact bytes without reupload.
        await applyConfirmedOwnerReplacements({items:[{
          sourceMediaId:ack.sourceMediaId,mediaId:ack.mediaId,assignmentId:ack.assignmentId,
          contractHash:ack.contractHash,contract:proof.contract,signature:proof.signature,
          originalLogicallyDeleted:true,
        }]},[claim.sourceMediaId])
        same(session)
      }
      await db.files.update(row.key,{ownerAssignmentState:'synced',ownerAssignmentError:undefined,
        ...(claim.source==='replace'?{assignmentCatalogBinding:{assignmentId:id,fileNumber:ack.fileNumber}}:{})})
      // A successful parent receipt may unblock a previously skipped edit.
      rerun=true
    }catch(e){
      if(!sameSessionDevice(session,activeSession.value)||!activeSession.value?.online)return
      const reason=e instanceof Error?e.message:'assignment.owned_media_retry'
      await db.files.update(row.key,{
        ownerAssignmentState:/^api\.http_(403|404|409|410|422)$/.test(reason)?'conflict':'retry',
        ownerAssignmentError:reason,
      })
    }
  }
}
/** Permanent signed/ACL failures never silently resume; transient S3/lease
 * errors keep the original encrypted chunks in IndexedDB for safe replay. */
export function classifyMediaSyncFailure(error:unknown):Pick<StoredMedia,'state'|'lastError'>{
  const reason=error instanceof Error?error.message:'media.network_error'
  return {
    state:/^api\.http_(403|409|410|413|422)$/.test(reason)
      ?'conflict':'retry',
    lastError:/^api\.http_\d+$/.test(reason)?reason:'media.retry_required',
  }
}
export async function synchronizeMedia():Promise<void>{
  if(!activeSession.value?.online)await reauthenticate()
  await flushMediaOutbox()
}
export function attachMediaOutboxLifecycle():()=>void{
  const run=()=>{void flushMediaOutbox().then(()=>reconcileOwnerMediaReplacements()).catch(()=>{/* retain local ciphertext until a verified receipt */})}
  window.addEventListener('online',run)
  document.addEventListener('visibilitychange',run)
  run()
  return()=>{
    window.removeEventListener('online',run)
    document.removeEventListener('visibilitychange',run)
  }
}
