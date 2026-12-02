import Dexie, { type Table } from 'dexie'
import { activeSession, requireSession, signPhotoContract } from '../../identity/application/session'
import { jsonApi, putCiphertext, readCiphertext } from '../../identity/infrastructure/api'
import { unwrapAssetDEK, wrapAssetDEK } from '../../identity/infrastructure/crypto'
import { decryptAsset, encryptAsset, sha } from '../../local-storage/infrastructure/cipher'
import type { CipherManifest, Scope } from '../../local-storage/domain/contracts'
import {catalogAssignmentBinding,type AssignmentCatalogBinding} from '../../assignments/domain/assignment-file-number'
import {appendBoundedUuidPage} from '../../assignments/application/bounded-uuid-pages'
import type { SignedCaptureBinding } from '../../assignments/application/assignment-outbox'
import { preparePhotoMetadata, parsePhotoMetadata } from '../domain/capture-metadata'
import { newSignedExpiry } from '../../media/application/retention-hint'
import type { CaptureMetadataInput, PhotoMetadata } from '../domain/capture-metadata'
import {readOwnerContent} from '../../local-storage/application/private-content-revision'
import {normalizeManualCoordinates,prepareMediaPrivateFields,type ManualCoordinates} from '../../media/domain/media-crypto'

export type {
  GPSFix as EncryptedGpsPoint,CaptureMetadataInput as PrivateCaptureFields,
  PhotoMetadata as PhotoPrivateMetadata,
} from '../domain/capture-metadata'

export type PhotoStatus = 'queued'|'retry'|'synced'|'conflict'
export type StoredAsset = {
  assetId:string
  kind:'master'|'metadata'
  manifest:CipherManifest
  blob:Blob // ciphertext ONLY
  sha256:string
}
export type StoredPhoto = {
  key:string
  accountId:string
  photoId:string
  operationId:string
  createdAt:number
  expiresAt:number
  state:PhotoStatus
  lastError?:string
  capture?:SignedCaptureBinding
  assignmentCatalogBinding?:AssignmentCatalogBinding
  assets:StoredAsset[]
}

class PhotoDatabase extends Dexie {
  photos!:Table<StoredPhoto,string>
  constructor(){
    super('pb3-encrypted-photo-outbox-v1')
    this.version(1).stores({
      photos:'&key, accountId, [accountId+createdAt], [accountId+state]',
    })
  }
}
const db=new PhotoDatabase()
const enc=new TextEncoder()

function scope():Scope {
  const s=requireSession()
  return {accountId:s.accountId,deviceId:s.deviceId,generation:0}
}
function requireSame(session:ReturnType<typeof requireSession>):void {
  if(activeSession.value!==session)throw new Error('identity.account_changed')
}
function path(photoId:string):string {
  return '/photos/v1/'+encodeURIComponent(photoId)
}
async function makeAsset(kind:'master'|'metadata',plaintext:Blob,
  photoId:string,expiresAt:number):Promise<StoredAsset> {
  const session=requireSession()
  const assetId=crypto.randomUUID()
  const wrapped=await wrapAssetDEK(session.pkg,assetId,String(expiresAt))
  const key=await unwrapAssetDEK(session.pkg,assetId,String(expiresAt),wrapped)
  const localKey=[session.accountId,photoId,assetId,crypto.randomUUID()].join('/')
  const encrypted=await encryptAsset(
    scope(),photoId,assetId,kind,1,expiresAt,plaintext,key,wrapped,'idb-blob',localKey,
    ()=>requireSame(session),
  )
  return {
    assetId,kind,manifest:encrypted.manifest,blob:encrypted.blob,
    sha256:await sha(new Uint8Array(await encrypted.blob.arrayBuffer())),
  }
}

export async function captureEncrypted(
  jpeg:Blob,capture?:SignedCaptureBinding,fields?:CaptureMetadataInput,
  // Volatile caller consent/context; throwing aborts the atomic new write.
  assertCurrent:()=>void=()=>{},
):Promise<StoredPhoto> {
  assertCurrent()
  const session=requireSession()
  if (jpeg.type!=='image/jpeg'||jpeg.size<128||jpeg.size>10*1024*1024)
    throw new Error('capture.invalid_jpeg')
  const photoId=crypto.randomUUID()
  const operationId=crypto.randomUUID()
  const createdAt=capture?.capturedAt??Date.now()
  if(capture &&(createdAt>Date.now()+120000||createdAt<Date.now()-120000))
    throw new Error('assignment.capture_clock_invalid')
  // A fresh, own-account server entitlement may conservatively select 29/89
  // paid days. Cold/offline capture still signs 13 days without awaiting GET.
  // Immutable expiry is chosen BEFORE wrapping encrypted media DEKs.
  const expiresAt=newSignedExpiry(createdAt,session)
  // All optional category/description/GPS fields stay *inside* the
  // AEAD-encrypted metadata asset. The server sees only ciphertext length and
  // hash, never plaintext coordinates, labels or free text.
  // Normalize before any crypto or durable write; sensitive fields then
  // exist only in the authenticated encrypted metadata asset.
  const metadata= new Blob([enc.encode(JSON.stringify(
    preparePhotoMetadata(createdAt,capture,fields),
  ))],{type:'application/json'})
  const main=await makeAsset('master',jpeg,photoId,expiresAt)
  const detail=await makeAsset('metadata',metadata,photoId,expiresAt)
  requireSame(session)
  const stored:StoredPhoto={
    key:session.accountId+'/'+photoId,accountId:session.accountId,
    photoId,operationId,createdAt,expiresAt,state:'queued',
    ...(capture?{capture}:{}),assets:[main,detail],
  }
  // Durable, atomic ciphertext before any attempt to contact the server.
  assertCurrent()
  await db.transaction('rw',db.photos,async()=>{
    assertCurrent()
    await db.photos.put(stored)
    assertCurrent()
  })
  void flushOutbox()
  return stored
}

export async function listLocalPhotos():Promise<StoredPhoto[]> {
  const s=requireSession()
  return db.photos.where('accountId').equals(s.accountId).reverse().sortBy('createdAt')
}
/** Call only after an authenticated permanent-delete receipt. */
export async function forgetDeletedPhoto(photoId:string):Promise<void>{
  const s=requireSession()
  await db.transaction('rw',db.photos,async()=>{
    requireSame(s)
    await db.photos.delete(s.accountId+'/'+photoId)
  })
}

function serverManifest(m:CipherManifest):Omit<CipherManifest,'backend'|'storageKey'> {
  const {backend: _backend,storageKey:_storageKey,...server}=m
  void _backend
  void _storageKey
  return server
}

export function signedPhotoContract(p:StoredPhoto):string {
  const assets=p.assets.map(a=>({
    assetId:a.assetId,kind:a.kind,revision:1,bytes:a.blob.size,
    sha256:a.sha256,manifest:serverManifest(a.manifest),
  })).sort((a,b)=>a.assetId.localeCompare(b.assetId))
  return JSON.stringify({
    version:p.capture?2:1,photoId:p.photoId,operationId:p.operationId,
    expiresAt:p.expiresAt,assets,
    ...(p.capture?{capture:p.capture}:{}),
  })
}

let running:Promise<void>|null=null
let rerunRequested=false
export function flushOutbox():Promise<void> {
  if(running){
    // A later authenticated session may have arrived during the first upload.
    // Queue a new pass instead of silently returning the stale in-flight one.
    rerunRequested=true
    return running
  }
  running=(async()=>{
    do {
      rerunRequested=false
      await flushLoop()
    } while(rerunRequested && activeSession.value?.online && navigator.onLine)
  })().finally(()=>{running=null})
  return running
}
async function flushLoop():Promise<void> {
  const s=activeSession.value
  if(!s?.online||typeof navigator!=='undefined'&&!navigator.onLine)return
  const photos=await db.photos.where('accountId').equals(s.accountId).toArray()
  for(const row of photos.filter(p=>p.state!=='synced'&&p.state!=='conflict')){
    if(activeSession.value!==s)return
    try{
      const contract=signedPhotoContract(row)
      const signature=await signPhotoContract(contract)
      const reserve=await jsonApi<{state:string}>( '/photos/v1/reserve','POST',{contract,signature})
      if(reserve.state!=='active'){
        for(const asset of row.assets){
          requireSame(s)
          await putCiphertext(path(row.photoId)+'/objects/'+asset.assetId,asset.blob)
        }
        await jsonApi(path(row.photoId)+'/finalize','POST',{operationId:row.operationId})
      }
      requireSame(s)
      await db.photos.update(row.key,{state:'synced',lastError:undefined})
    }catch(error){
      // Never delete ciphertext on failed HTTP, offline, quota or session reset.
      const failure=error instanceof Error?error.message:'sync.network_error'
      const conflict=/http_(401|403|409|410|413|422)/.test(failure)
      await db.photos.update(row.key,{
        state:conflict?'conflict':'retry',
        lastError:/^api\.http_\d+$/.test(failure)?failure:'sync.retry_required',
      })
      if(!navigator.onLine)return
    }
  }
}
export function attachOutboxLifecycle():()=>void {
  const run=()=>{void flushOutbox()}
  window.addEventListener('online',run)
  document.addEventListener('visibilitychange',run)
  run()
  return ()=>{window.removeEventListener('online',run);document.removeEventListener('visibilitychange',run)}
}

export async function readLocalPhoto(photoId:string):Promise<Blob> {
  const s=requireSession()
  const row=await db.photos.get(s.accountId+'/'+photoId)
  if(!row||row.expiresAt<=Date.now())throw new Error('photo.not_available')
  const asset=row.assets.find(a=>a.kind==='master')
  if(!asset)throw new Error('photo.missing_master')
  const key=await unwrapAssetDEK(s.pkg,asset.assetId,String(row.expiresAt),asset.manifest.wrappedDEK)
  return decryptAsset(asset.manifest,asset.blob,key,scope(),()=>requireSame(s))
}

async function parsePrivateMetadata(blob:Blob):Promise<PhotoMetadata>{
  const content=JSON.parse(await blob.text()) as unknown
  return parsePhotoMetadata(content)
}

export type PhotoDetailsEdit={
  fileName:string;description:string;category:string;tags:string[]
  coordinates:ManualCoordinates|null|'capture'
}
type PhotoDetails=PhotoMetadata&{fileName?:string;coordinates?:ManualCoordinates}
async function withPhotoEdits(photoId:string,base:PhotoMetadata,fresh:boolean):Promise<PhotoDetails>{
  if(base.assignmentCapture?.ownerAccountId!==requireSession().accountId)return base
  let edit:PhotoDetailsEdit|undefined
  try{edit=await readOwnerContent<PhotoDetailsEdit>('photo',photoId,fresh)}
  catch(e){
    if(e instanceof Error&&/^api\.http_(401|403|404|409|410)$/.test(e.message))return base
    throw e
  }
  if(!edit)return base
  if(typeof edit.fileName!=='string'||!edit.fileName.toLowerCase().endsWith('.jpg')
    ||edit.fileName.length>160||/[\x00-\x1f\x7f/\\]/u.test(edit.fileName)
    ||typeof edit.description!=='string'||typeof edit.category!=='string'||!Array.isArray(edit.tags))
    throw Error('photo.invalid_detail_revision')
  const fields=prepareMediaPrivateFields({category:edit.category,description:edit.description,tags:edit.tags})
  return {...base,fileName:edit.fileName,category:fields.category,description:fields.description,tags:fields.tags,
    gps:edit.coordinates==='capture'?base.gps:undefined,
    coordinates:edit.coordinates&&edit.coordinates!=='capture'?normalizeManualCoordinates(edit.coordinates):undefined}
}

/** Decrypt private metadata only on the identity owner's device. */
export async function readLocalPhotoMetadata(photoId:string,fresh=false):Promise<PhotoDetails>{
  const session=requireSession()
  const row=await db.photos.get(session.accountId+'/'+photoId)
  if(!row||row.expiresAt<=Date.now())throw new Error('photo.not_available')
  const asset=row.assets.find(a=>a.kind==='metadata')
  if(!asset)throw new Error('photo.missing_metadata')
  const key=await unwrapAssetDEK(session.pkg,asset.assetId,
    String(row.expiresAt),asset.manifest.wrappedDEK)
  const plaintext=await decryptAsset(asset.manifest,asset.blob,key,scope(),
    ()=>requireSame(session))
  requireSame(session)
  return withPhotoEdits(photoId,await parsePrivateMetadata(plaintext),fresh)
}

export interface CloudPhoto {photoId:string;expiresAt:number;metadataAssetId:string|null;assignmentId?:string;assignmentFileNumber?:number}
export async function listCloudPhotos(after?:string,assignmentId?:string):Promise<{items:CloudPhoto[];nextCursor:string|null}> {
  const s=requireSession()
  if(!s.online)throw new Error('identity.offline')
  const query=new URLSearchParams()
  if(after)query.set('after',after)
  if(assignmentId)query.set('assignmentId',assignmentId)
  const page=await jsonApi<{items:CloudPhoto[];nextCursor:string|null}>('/photos/v1'+(query.size?'?'+query.toString():''))
  requireSame(s)
  // Cache only validated opaque assignment aliases alongside an existing
  // local ciphertext row. No filename/plaintext or cloud-only data is stored.
  const checked=appendBoundedUuidPage([],page,after??null,row=>row.photoId)
  await db.transaction('rw',db.photos,async()=>{
    requireSame(s)
    for(const row of checked.items)
      await db.photos.update(s.accountId+'/'+row.photoId,{assignmentCatalogBinding:catalogAssignmentBinding(row)})
    requireSame(s)
  })
  return page
}

type CloudManifest={
  photoId:string;expiresAt:number
  assets:Array<{
    assetId:string;kind:string;revision:number;bytes:number;sha256:string
    manifest:Omit<CipherManifest,'backend'|'storageKey'>
  }>
}
async function readCloudAsset(
  photoId:string,kind:'master'|'metadata',
):Promise<Blob> {
  const s=requireSession()
  if(!s.online)throw new Error('identity.offline')
  const result=await jsonApi<CloudManifest>(path(photoId)+'/manifests')
  if(result.photoId!==photoId||result.expiresAt<=Date.now())throw new Error('photo.expired')
  const asset=result.assets.find(a=>a.kind===kind)
  if(!asset)throw new Error('photo.missing_'+kind)
  const download=await readCiphertext(path(photoId)+'/objects/'+asset.assetId)
  const digest=await sha(new Uint8Array(await download.blob.arrayBuffer()))
  if(digest!==asset.sha256||download.digest!==asset.sha256||download.blob.size!==asset.bytes)
    throw new Error('photo.invalid_ciphertext')
  const manifest:CipherManifest={
    ...asset.manifest, backend:'idb-blob',
    storageKey:[s.accountId,photoId,asset.assetId,asset.assetId].join('/'),
  }
  const key=await unwrapAssetDEK(s.pkg,asset.assetId,String(result.expiresAt),manifest.wrappedDEK)
  requireSame(s)
  return decryptAsset(manifest,download.blob,key,scope(),()=>requireSame(s))
}

export async function readCloudPhoto(photoId:string):Promise<Blob>{
  return readCloudAsset(photoId,'master')
}

export async function readCloudPhotoMetadata(photoId:string):Promise<PhotoDetails>{
  return withPhotoEdits(photoId,await parsePrivateMetadata(await readCloudAsset(photoId,'metadata')),true)
}
