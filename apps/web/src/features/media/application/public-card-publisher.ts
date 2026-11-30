import Dexie,{type Table} from 'dexie'
import {reauthenticate,requireSession} from '../../identity/application/session'
import {b64,importSigner,importSpki,random,sign,verify} from '../../identity/infrastructure/crypto'
import {jsonApi,putCiphertext} from '../../identity/infrastructure/api'
import {prepareSafePublicJpeg} from './public-card-safe-jpeg'
import type {PreparedSafePublicJpeg} from './public-card-safe-jpeg'
import {decodePublicBytes,encodePublicBytes,publicHash,publicCardAAD,publishedFieldNames,PUBLIC_CARD_DOMAIN} from './public-card-crypto'
import type {PublicCardContract,PublicCardPayload} from './public-card-crypto'
import {validPublicPolicyFields,type PublicationSource} from './public-card-policy'
import {parsePublicCardFields,type PublicCardFields} from './public-card-fields'

type Draft={id:string;accountId:string;sourceId:string;sourceKind:'photo'|'media';contract:string;signature:string;cipher:Blob;secretIv:Uint8Array<ArrayBuffer>;secret:Uint8Array<ArrayBuffer>;state:'queued'|'active'|'revoked'}
class Publications extends Dexie{
  cards!:Table<Draft,string>
  constructor(){super('pb3-encrypted-public-card-outbox-v1');this.version(1).stores({cards:'&id,accountId,[accountId+sourceId]'})}
}
const db=new Publications()
const enc=new TextEncoder()
const ownerCapabilityAAD=(id:string)=>enc.encode(PUBLIC_CARD_DOMAIN+'owner-capability\n'+id)
export {prepareSafePublicJpeg}
export type {PreparedSafePublicJpeg}
function same(s:ReturnType<typeof requireSession>):void{
  const current=requireSession()
  if(current.accountId!==s.accountId||current.deviceId!==s.deviceId||current.pkg.akek!==s.pkg.akek)throw Error('identity.changed')
}
async function wrapKey(s:ReturnType<typeof requireSession>):Promise<CryptoKey>{
  const {unb64}=await import('../../identity/infrastructure/crypto')
  return crypto.subtle.importKey('raw',unb64(s.pkg.akek,32),'AES-GCM',false,['encrypt','decrypt'])
}
export async function readPublicationSource(kind:'photo'|'media',sourceId:string):Promise<PublicationSource>{
  const session=requireSession()
  const source=await jsonApi<PublicationSource>('/public-cards/v1/source/'+kind+'/'+sourceId)
  same(session)
  if(!/^[a-f0-9]{64}$/.test(source.sourceContractHash)
    ||!/^[a-f0-9]{64}$/.test(source.hash)||typeof source.enabled!=='boolean'
    ||(source.submittedPhoto!==undefined&&typeof source.submittedPhoto!=='boolean')
    ||typeof source.ceilingEnabled!=='boolean'||typeof source.assignmentReady!=='boolean'
    ||!validPublicPolicyFields(source.fields)||!validPublicPolicyFields(source.ceilingFields)
    ||!validPublicPolicyFields(source.fileDefaults)||!Number.isSafeInteger(source.expiresAt)||source.expiresAt<=Date.now())
    throw Error('public_card.assignment_or_ttl')
  return source
}
export async function preparePublication(input:{sourceKind:'photo'|'media';sourceId:string;prepared:PreparedSafePublicJpeg;name:string;description:string;fields?:PublicCardFields;expiresAt:number;allowDownload:boolean;reviewedSha256:string;reviewedPolicyHash:string}):Promise<string>{
  const s=requireSession()
  if(input.reviewedSha256!==input.prepared.sha256||await publicHash(new Uint8Array(await input.prepared.blob.arrayBuffer()))!==input.reviewedSha256)throw Error('public_card.review_changed')
  if(!Number.isSafeInteger(input.expiresAt)||input.expiresAt<=Date.now()||input.expiresAt>Date.now()+86400000)throw Error('public_card.invalid_expiry')
  // Bind to the signed source actually confirmed by the server; never infer
  // publication authority from a Viewer URL, cached thumbnail or recipient grant.
  const source=await readPublicationSource(input.sourceKind,input.sourceId)
  same(s)
  const fields=parsePublicCardFields(input.fields??{})
  const description=input.description.slice(0,2000)
  const selected=publishedFieldNames(description,fields)
  if(!source.enabled||source.hash!==input.reviewedPolicyHash||selected.some(field=>!source.fields[field]))
    throw Error('public_card.policy_changed')
  if(source.submittedPhoto&&input.allowDownload)throw Error('public_card.policy_changed')
  const expiresAt=Math.min(input.expiresAt,source.expiresAt)
  const id=crypto.randomUUID(),token=b64(random(32)),rawKey=random(32),iv=random(12)
  const context={cardId:id,sourceContractHash:source.sourceContractHash,expiresAt,allowDownload:input.allowDownload}
  const key=await crypto.subtle.importKey('raw',rawKey,'AES-GCM',false,['encrypt'])
  const jpeg=encodePublicBytes(new Uint8Array(await input.prepared.blob.arrayBuffer()))
  const content={name:input.name.slice(0,160),description,jpeg}
  const payload:PublicCardPayload=Object.keys(fields).length
    ?{version:2,...content,fields}
    :{version:1,...content}
  const plain=enc.encode(JSON.stringify(payload))
  let cipher:ArrayBuffer
  try{cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:publicCardAAD(context)},key,plain)}finally{plain.fill(0)}
  const secretIv=random(12),localKey=await wrapKey(s)
  const secret=enc.encode(JSON.stringify({token,key:b64(rawKey)}));rawKey.fill(0)
  let sealed:Uint8Array<ArrayBuffer>
  try{sealed=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:secretIv,additionalData:ownerCapabilityAAD(id)},localKey,secret))}finally{secret.fill(0)}
  const c:PublicCardContract={version:2,cardId:id,accountId:s.accountId,sourceKind:input.sourceKind,sourceId:input.sourceId,sourceContractHash:context.sourceContractHash,tokenHash:await publicHash(enc.encode(token)),expiresAt,bytes:cipher.byteLength,sha256:await publicHash(new Uint8Array(cipher)),iv:b64(iv),width:input.prepared.width,height:input.prepared.height,allowDownload:input.allowDownload,ownerEnvelope:{iv:b64(secretIv),ciphertext:b64(sealed)},policyHash:source.hash,fields:selected}
  const contract=JSON.stringify(c),signature=await sign(await importSigner(s.pkg.accountPkcs8),PUBLIC_CARD_DOMAIN+contract)
  same(s)
  await db.cards.add({id,accountId:s.accountId,sourceId:input.sourceId,sourceKind:input.sourceKind,contract,signature,cipher:new Blob([cipher],{type:'application/octet-stream'}),secretIv,secret:sealed,state:'queued'})
  same(s)
  return id
}
export async function sendPublication(id:string):Promise<string>{
  const session=await reauthenticate()
  const row=await db.cards.get(id)
  same(session)
  if(!row||row.accountId!==session.accountId||row.state==='revoked')
    throw Error('public_card.unavailable')
  if(row.state==='queued'){
    const reservation=await jsonApi<{state:'pending'|'active'}>('/public-cards/v1/reserve','POST',
      {contract:row.contract,signature:row.signature})
    same(session)
    if(reservation.state==='pending'){
      await putCiphertext('/public-cards/v1/owned/'+id+'/payload',row.cipher)
      same(session)
    }else if(reservation.state!=='active')throw Error('public_card.unavailable')
    await db.cards.update(id,{state:'active'})
  }
  same(session)
  return readPublicationLink(id)
}
export async function readPublicationLink(id:string):Promise<string>{
  const s=requireSession()
  // Owner-only encrypted capability backup is signed and independently
  // recoverable using the SAME account AKEK after Recovery Key restoration.
  const remote=await jsonApi<{contract:string;signature:string}>('/public-cards/v1/owned/'+id);same(s)
  if(!await verify(await importSpki(s.pkg.accountSpki),PUBLIC_CARD_DOMAIN+remote.contract,remote.signature))throw Error('public_card.invalid_signature')
  const c=JSON.parse(remote.contract) as PublicCardContract
  if(c.cardId!==id||c.accountId!==s.accountId||c.expiresAt<=Date.now())throw Error('public_card.unavailable')
  const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:decodePublicBytes(c.ownerEnvelope.iv,12),additionalData:ownerCapabilityAAD(id)},await wrapKey(s),decodePublicBytes(c.ownerEnvelope.ciphertext,512)))
  try{
    const secret=JSON.parse(new TextDecoder().decode(plain)) as {token:string;key:string};same(s)
    return location.origin+'/p/'+secret.token+'#key='+secret.key
  }finally{plain.fill(0)}
}
type PublicationEntry={id:string;state:Draft['state']|'pending'|'expired'|'blocked';canRetry:boolean}
export async function listPublications(kind:'photo'|'media',sourceId:string):Promise<{entries:PublicationEntry[];confirmed:boolean}>{
  const session=requireSession()
  const rows=await db.cards.where('[accountId+sourceId]').equals([session.accountId,sourceId]).toArray()
  same(session)
  const entries=new Map<string,PublicationEntry>()
  for(const row of rows){
    if(row.sourceKind!==kind)continue
    const {expiresAt}=JSON.parse(row.contract) as PublicCardContract
    const state=expiresAt<=Date.now()&&row.state!=='revoked'?'expired':row.state
    entries.set(row.id,{id:row.id,state,canRetry:state==='queued'})
  }
  let remote
  try{
    remote=await jsonApi<{items:Array<{id:string;state:'pending'|'active'|'revoked'|'blocked';expiresAt:number}>}>(
      '/public-cards/v1/owned/'+kind+'/'+sourceId)
  }catch{
    same(session)
    return {entries:[...entries.values()],confirmed:false}
  }
  same(session)
  for(const item of remote.items){
    const state=item.expiresAt<=Date.now()&&item.state!=='revoked'?'expired':item.state
    entries.set(item.id,{id:item.id,state,canRetry:state==='pending'&&!!entries.get(item.id)?.canRetry})
  }
  return {entries:[...entries.values()],confirmed:true}
}
export async function revokePublication(id:string):Promise<void>{
  await reauthenticate();const s=requireSession()
  const signature=await sign(await importSigner(s.pkg.accountPkcs8),'pb3.public-card-revoke.v1\n'+id)
  await jsonApi('/public-cards/v1/owned/'+id+'/revoke','POST',{signature});same(s)
  await db.cards.update(id,{state:'revoked'})
}
