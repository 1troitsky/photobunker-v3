import Dexie,{type Table} from 'dexie'
import {activeSession,requireSession,type Session} from '../../identity/application/session'
import {jsonApi} from '../../identity/infrastructure/api'
import {b64,digest,hex,importSigner,importSpki,random,sign,unb64,verify} from '../../identity/infrastructure/crypto'

const domain='pb3.private-content-revision.v1\n'
const encoder=new TextEncoder()
const decoder=new TextDecoder('utf-8',{fatal:true})
const hashPattern=/^[a-f0-9]{64}$/
const zero='0'.repeat(64)
type Kind='photo'|'team'
type Envelope={iv:string;ciphertext:string}
type Binding={version:1;kind:Kind;id:string;accountId:string;baseHash:string;revision:number;previousHash:string;epoch:number}
type Contract=Binding&{ownerEnvelope:Envelope;memberEnvelope:Envelope|null}
export type SignedRevision={contract:string;signature:string;hash:string}
export type ContentHead={baseHash:string;ownerId:string;epoch:number;editable:boolean;revision:SignedRevision|null}
type CachedHead=ContentHead&{key:string}
type Edit=SignedRevision&{key:string;accountId:string;kind:Kind;id:string;state:'queued'|'conflict'}
class ContentDB extends Dexie{
  heads!:Table<CachedHead,string>
  edits!:Table<Edit,string>
  constructor(){
    super('pb3-private-content-revisions-v1')
    this.version(1).stores({heads:'&key',edits:'&key,accountId'})
  }
}
const db=new ContentDB()
const path=(kind:Kind,id:string)=>kind==='photo'
  ?'/photos/v1/'+encodeURIComponent(id)+'/details'
  :'/teams/v1/'+encodeURIComponent(id)+'/profile-revision'
const cacheKey=(s:Session,kind:Kind,id:string)=>s.accountId+'/'+kind+'/'+id
const hash=async (v:string)=>hex(await digest(encoder.encode(v)))
const online=(s:Session)=>s.online&&navigator.onLine
function same(s:Session):void{
  const current=activeSession.value
  if(!current||current.accountId!==s.accountId||current.deviceId!==s.deviceId
    ||current.pkg.akek!==s.pkg.akek||current.pkg.accountSpki!==s.pkg.accountSpki
    ||current.pkg.revision!==s.pkg.revision)throw Error('identity.changed')
}
function binding(c:Binding):Binding{
  return {version:1,kind:c.kind,id:c.id,accountId:c.accountId,baseHash:c.baseHash,
    revision:c.revision,previousHash:c.previousHash,epoch:c.epoch}
}
function aad(c:Binding,recipient:'owner'|'member'){
  return encoder.encode(domain+recipient+'\n'+JSON.stringify(binding(c)))
}
async function importKey(raw:Uint8Array<ArrayBuffer>):Promise<CryptoKey>{
  return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
}
async function ownerKey(s:Session):Promise<CryptoKey>{
  const raw=unb64(s.pkg.akek,32)
  try{return await importKey(raw)}finally{raw.fill(0)}
}
async function seal(plain:Uint8Array<ArrayBuffer>,key:CryptoKey,c:Binding,recipient:'owner'|'member'):Promise<Envelope>{
  const iv=random(12)
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(c,recipient)},key,plain)
  return {iv:b64(iv),ciphertext:b64(new Uint8Array(bytes))}
}
async function open<T>(c:Contract,key:CryptoKey,recipient:'owner'|'member'):Promise<T>{
  const envelope=recipient==='owner'?c.ownerEnvelope:c.memberEnvelope
  if(!envelope)throw Error('edit.envelope_missing')
  const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',
    iv:unb64(envelope.iv,12),additionalData:aad(c,recipient)},key,unb64(envelope.ciphertext)))
  try{return JSON.parse(decoder.decode(bytes)) as T}finally{bytes.fill(0)}
}
async function verifyRevision(signed:SignedRevision,kind:Kind,id:string,ownerId:string,baseHash:string,spki:string):Promise<Contract>{
  const c=JSON.parse(signed.contract) as Contract
  if(c.version!==1||c.kind!==kind||c.id!==id||c.accountId!==ownerId||c.baseHash!==baseHash
    ||!Number.isInteger(c.revision)||c.revision<1||!hashPattern.test(c.previousHash)
    ||await hash(signed.contract)!==signed.hash
    ||!await verify(await importSpki(spki),domain+signed.contract,signed.signature))
    throw Error('edit.invalid_revision')
  return c
}
export async function readContentHead(kind:Kind,id:string,fresh=true):Promise<ContentHead|undefined>{
  const s=requireSession(),key=cacheKey(s,kind,id),cached=await db.heads.get(key)
  same(s)
  if(!fresh||!online(s))return cached
  let head:ContentHead
  try{head=await jsonApi<ContentHead>(path(kind,id))}
  catch(e){
    if(e instanceof Error&&/^api\.http_(401|403|404|409|410)$/.test(e.message))throw e
    return cached
  }
  same(s)
  if(head.ownerId!==s.accountId||!hashPattern.test(head.baseHash)
    ||!Number.isInteger(head.epoch)||((kind==='photo')!==(head.epoch===0))
    ||typeof head.editable!=='boolean')throw Error('edit.invalid_head')
  if(head.revision)
    await verifyRevision(head.revision,kind,id,s.accountId,head.baseHash,s.pkg.accountSpki)
  if(cached?.revision){
    const prior=JSON.parse(cached.revision.contract) as Contract
    const next=head.revision&&(JSON.parse(head.revision.contract) as Contract).revision
    if(next===null||next<prior.revision||next===prior.revision&&head.revision?.hash!==cached.revision.hash)
      throw Error('edit.revision_rollback')
  }
  same(s)
  await db.heads.put({...head,key})
  return head
}
export async function readOwnerContent<T>(kind:Kind,id:string,fresh=true):Promise<T|undefined>{
  const s=requireSession()
  const head=await readContentHead(kind,id,fresh)
  const edit=await db.edits.get(cacheKey(s,kind,id))
  if(!head)return undefined
  const signed=edit?.state==='queued'?edit:head.revision
  if(!signed)return undefined
  const contract=await verifyRevision(signed,kind,id,s.accountId,head.baseHash,s.pkg.accountSpki)
  const value=await open<T>(contract,await ownerKey(s),'owner')
  same(s)
  return value
}
export async function readTeamMemberContent<T>(
  signed:SignedRevision|null|undefined,id:string,ownerId:string,baseHash:string,
  spki:string,epoch:number,dek:CryptoKey,
):Promise<T|undefined>{
  if(!signed)return undefined
  const s=requireSession()
  const contract=await verifyRevision(signed,'team',id,ownerId,baseHash,spki)
  if(contract.epoch!==epoch)throw Error('edit.team_epoch_changed')
  const value=await open<T>(contract,dek,'member')
  same(s)
  return value
}
export async function queueContentEdit(
  kind:Kind,id:string,head:ContentHead,value:object,memberKey?:Uint8Array<ArrayBuffer>,
):Promise<void>{
  const s=requireSession(),key=cacheKey(s,kind,id)
  if(!head.editable||head.ownerId!==s.accountId||(kind==='team')!==!!memberKey)
    throw Error('edit.not_allowed')
  const prior=head.revision&&JSON.parse(head.revision.contract) as Contract
  const c:Binding={version:1,kind,id,accountId:s.accountId,baseHash:head.baseHash,
    revision:(prior?.revision??0)+1,previousHash:head.revision?.hash??zero,epoch:head.epoch}
  const plain=encoder.encode(JSON.stringify(value))
  let contract:string
  try{
    contract=JSON.stringify({...c,ownerEnvelope:await seal(plain,await ownerKey(s),c,'owner'),
      memberEnvelope:memberKey?await seal(plain,await importKey(memberKey),c,'member'):null})
  }finally{plain.fill(0)}
  const signature=await sign(await importSigner(s.pkg.accountPkcs8),domain+contract)
  const digest=await hash(contract)
  same(s)
  await db.transaction('rw',db.edits,db.heads,async()=>{
    const pending=await db.edits.get(key)
    if(pending?.state==='queued')throw Error('edit.pending')
    const cached=await db.heads.get(key)
    if(cached?.revision?.hash!==head.revision?.hash||cached?.epoch!==head.epoch)
      throw Error('edit.conflict')
    await db.edits.put({key,accountId:s.accountId,kind,id,contract,signature,hash:digest,state:'queued'})
  })
}
export async function contentEditState(kind:Kind,id:string):Promise<'queued'|'conflict'|'synced'>{
  const s=requireSession()
  const row=await db.edits.get(cacheKey(s,kind,id))
  same(s)
  return row?.state??'synced'
}
let inflight:Promise<void>|undefined
export function flushContentEdits():Promise<void>{
  if(inflight)return inflight
  inflight=(async()=>{
    const s=activeSession.value
    if(!s||!online(s))return
    for(const row of await db.edits.where('accountId').equals(s.accountId).toArray()){
      same(s)
      if(row.state!=='queued')continue
      try{
        const reply=await jsonApi<{hash:string}>(path(row.kind,row.id),'POST',
          {contract:row.contract,signature:row.signature})
        if(reply.hash!==row.hash)throw Error('edit.invalid_receipt')
        same(s)
        await db.transaction('rw',db.heads,db.edits,async()=>{
          await db.heads.update(row.key,{revision:{contract:row.contract,signature:row.signature,hash:row.hash}})
          await db.edits.delete(row.key)
        })
      }catch(e){
        same(s)
        if(e instanceof Error&&/^api\.http_(403|404|409|410|422)$/.test(e.message))
          await db.edits.update(row.key,{state:'conflict'})
      }
    }
  })().finally(()=>{inflight=undefined})
  return inflight
}
