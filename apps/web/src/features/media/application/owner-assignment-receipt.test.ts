import 'fake-indexeddb/auto'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {activeSession} from '../../identity/application/session'
import type {Session} from '../../identity/application/session'
import {freshPackage,newSigning} from '../../identity/infrastructure/crypto'
import {sha} from '../../local-storage/infrastructure/cipher'
import {enqueueEncryptedMedia,flushMediaOutbox,listLocalMedia,readLocalMedia} from './media-outbox'
import type {MediaContract} from '../domain/media-crypto'

const mocks=vi.hoisted(()=>({jsonApi:vi.fn()}))
vi.mock('../../identity/infrastructure/api',async importOriginal=>({
  ...await importOriginal<typeof import('../../identity/infrastructure/api')>(),
  jsonApi:mocks.jsonApi,
}))
afterEach(()=>{activeSession.value=null;mocks.jsonApi.mockReset();vi.unstubAllGlobals()})
async function fixture(){
  // Node's navigator has no browser online flag. Explicitly model offline
  // enqueue, then drain that pass before enabling the mocked transport.
  vi.stubGlobal('navigator',{onLine:false})
  const accountId=crypto.randomUUID(),assignmentId=crypto.randomUUID()
  const {pkg}=await freshPackage(accountId)
  const deviceKey=(await newSigning(false)).privateKey
  const session={accountId,deviceId:crypto.randomUUID(),pkg,online:false,device:{deviceKey}} as Session
  activeSession.value=session
  const now=Date.now()
  const id=await enqueueEncryptedMedia(new File([new Uint8Array(2048).fill(17)],'PRIVATE.wav',{type:'audio/wav'}),{
    assignmentId,ownerAccountId:accountId,contributorAccountId:accountId,
    policyRevision:2,policyHash:'a'.repeat(64),mediaType:'audio',
    startedAt:now-1000,finishedAt:now,
  })
  await flushMediaOutbox()
  const local=(await listLocalMedia())[0]!
  expect(local.ownerAssignmentState).toBe('queued')
  expect(local.capture?.signature).toBeTruthy()
  expect(JSON.stringify(local)).not.toContain('PRIVATE.wav')
  return {session,id,assignmentId,local}
}
function network(assignmentId:string,id:string,outcome:'ok'|'retry'|'conflict'){
  mocks.jsonApi.mockImplementation(async(path:string,_method:string,body:Record<string,unknown>)=>{
    if(path==='/media/v1/reserve'){
      const c=JSON.parse(body.contract as string) as MediaContract
      const receipt={mediaId:c.mediaId,operationId:c.operationId,mediaType:c.mediaType,
        expiresAt:c.expiresAt,chunks:c.chunks.map(x=>({chunkId:x.chunkId,index:x.index,sha256:x.sha256,bytes:x.bytes}))}
      return {state:'active',receipt:{...receipt,receiptHash:await sha(new TextEncoder().encode(JSON.stringify(receipt)))}}
    }
    if(path==='/assignments/v1/'+assignmentId+'/owned-media'){
      expect(JSON.parse(body.contract as string)).toMatchObject({assignmentId,mediaId:id})
      expect(typeof body.signature).toBe('string')
      if(outcome==='retry')throw Error('api.http_503')
      if(outcome==='conflict')throw Error('api.http_409')
      return {assignmentId,mediaId:id,unchanged:false}
    }
    throw Error('unexpected path '+path)
  })
}
describe('Owner assignment receipt separate from encrypted media upload',()=>{
  it('stores and registers imports without manufacturing a capture assertion',async()=>{
    const f=await fixture()
    const imported=await enqueueEncryptedMedia(new File([new Uint8Array(2048).fill(31)],'import.wav',{type:'audio/wav'}),
      undefined,{description:'private import'},()=>{},{
        assignmentId:f.assignmentId,ownerAccountId:f.session.accountId,
        policyRevision:2,policyHash:'a'.repeat(64),mediaType:'audio',
      })
    await flushMediaOutbox()
    const row=(await listLocalMedia()).find(x=>x.mediaId===imported)!
    expect(row.capture).toBeUndefined()
    expect(row.ownerAssignmentState).toBe('queued')
    const proof=row.assignmentImport!
    expect(JSON.parse(proof.contract)).toMatchObject({source:'import',mediaId:imported,assignmentId:f.assignmentId})
    expect(JSON.parse(proof.contract)).not.toHaveProperty('startedAt')
    expect(JSON.stringify(row)).not.toContain('private import')
    network(f.assignmentId,imported,'ok')
    vi.stubGlobal('navigator',{onLine:true})
    activeSession.value={...f.session,online:true}
    await flushMediaOutbox()
    expect((await listLocalMedia()).find(x=>x.mediaId===imported)).toMatchObject({state:'synced',ownerAssignmentState:'synced'})
    expect(mocks.jsonApi.mock.calls.some(c=>c[0]==='/assignments/v1/'+f.assignmentId+'/owned-media'
      &&c[2].contract===proof.contract&&c[2].signature===proof.signature)).toBe(true)
  })
  it('registers exact signed proof once after ciphertext receipt',async()=>{
    const f=await fixture()
    network(f.assignmentId,f.id,'ok')
    vi.stubGlobal('navigator',{onLine:true})
    activeSession.value={...f.session,online:true}
    await flushMediaOutbox()
    expect((await listLocalMedia())[0]).toMatchObject({state:'synced',ownerAssignmentState:'synced'})
    await flushMediaOutbox()
    expect(mocks.jsonApi.mock.calls.filter(c=>String(c[0]).endsWith('/owned-media'))).toHaveLength(1)
  })
  it('retries transient assignment registration without reuploading the already synced file',async()=>{
    const f=await fixture()
    network(f.assignmentId,f.id,'retry')
    vi.stubGlobal('navigator',{onLine:true})
    activeSession.value={...f.session,online:true}
    await flushMediaOutbox()
    expect((await listLocalMedia())[0]).toMatchObject({state:'synced',ownerAssignmentState:'retry'})
    network(f.assignmentId,f.id,'ok')
    await flushMediaOutbox()
    expect((await listLocalMedia())[0]).toMatchObject({state:'synced',ownerAssignmentState:'synced'})
    expect(mocks.jsonApi.mock.calls.filter(c=>c[0]==='/media/v1/reserve')).toHaveLength(1)
  })
  it('preserves an independently encrypted original after permanent assignment rejection',async()=>{
    const f=await fixture()
    network(f.assignmentId,f.id,'conflict')
    vi.stubGlobal('navigator',{onLine:true})
    activeSession.value={...f.session,online:true}
    await flushMediaOutbox()
    const row=(await listLocalMedia())[0]!
    expect(row).toMatchObject({state:'synced',ownerAssignmentState:'conflict'})
    expect(row.chunks).toHaveLength(f.local.chunks.length)
    expect(new Uint8Array(await (await readLocalMedia(f.id)).blob.arrayBuffer())).toEqual(new Uint8Array(2048).fill(17))
  })
})
