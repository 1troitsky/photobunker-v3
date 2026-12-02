import 'fake-indexeddb/auto'
import {afterEach,describe,it,expect,vi} from 'vitest'
import {activeSession} from '../../identity/application/session'
import type {Session} from '../../identity/application/session'
import {freshPackage,newSigning,importSigner,sign} from '../../identity/infrastructure/crypto'
import {
  enqueueEncryptedMedia,listLocalMedia,readLocalMedia,readLocalMediaMetadata,
  classifyMediaSyncFailure,applyConfirmedOwnerReplacements,
} from './media-outbox'
import {sha} from '../../local-storage/infrastructure/cipher'

afterEach(()=>{activeSession.value=null})
async function identity(){
  const accountId=crypto.randomUUID()
  const {pkg}=await freshPackage(accountId)
  const signer=await newSigning(false)
  activeSession.value={
    accountId,deviceId:crypto.randomUUID(),pkg,online:false,
    device:{deviceKey:signer.privateKey},
  } as Session
  return accountId
}
describe('P1-10 offline media outbox security',()=>{
  it('continues real local encryption through an equivalent Session clone',async()=>{
    await identity()
    const before={...activeSession.value!,online:true}
    activeSession.value=before
    const bytes=new Uint8Array(8192).fill(47)
    const task=enqueueEncryptedMedia(new File([bytes],'SESSION-CONTINUITY.wav',{type:'audio/wav'}))
    // An actual online/offline update replaces only the Session wrapper.
    activeSession.value={...before,online:false}
    const id=await task
    const rows=await listLocalMedia()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.state).toBe('queued')
    expect(JSON.stringify(rows[0])).not.toContain('SESSION-CONTINUITY')
    expect(new Uint8Array(await (await readLocalMedia(id)).blob.arrayBuffer())).toEqual(bytes)
  })
  it.each(['account','device id','device key','key package','logout'] as const)(
    'rejects in-flight encryption after a real %s boundary',async boundary=>{
      await identity()
      const before=activeSession.value!
      const replacement=await newSigning(false)
      const task=enqueueEncryptedMedia(new File([new Uint8Array(8192)],'BOUNDARY.wav',{type:'audio/wav'}))
      activeSession.value=boundary==='logout'?null:{...before,
        ...(boundary==='account'?{accountId:crypto.randomUUID()}:{}),
        ...(boundary==='device id'?{deviceId:crypto.randomUUID()}:{}),
        ...(boundary==='device key'?{device:{...before.device,deviceKey:replacement.privateKey}}:{}),
        ...(boundary==='key package'?{pkg:{...before.pkg,revision:before.pkg.revision+1}}:{}),
      }
      await expect(task).rejects.toThrow('identity.account_changed')
      activeSession.value=before
      expect(await listLocalMedia()).toHaveLength(0)
    },
  )
  it('aborts the IndexedDB transaction if identity is lost after ciphertext put',async()=>{
    await identity()
    const before=activeSession.value!
    let checks=0
    await expect(enqueueEncryptedMedia(new File([new Uint8Array(8192)],'ATOMIC.wav',{type:'audio/wav'}),undefined,{},()=>{
      if(++checks===4)activeSession.value=null
    })).rejects.toThrow('identity.account_changed')
    activeSession.value=before
    expect(await listLocalMedia()).toHaveLength(0)
  })
  it('recovers the same encrypted chunks when IndexedDB rejects Blob storage',async()=>{
    await identity()
    const write=IDBObjectStore.prototype.put
    let binaryChunks=0
    const storage=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,value,key){
      if(this.name==='files'){
        const chunks=value.chunks as {blob:Blob|ArrayBuffer}[]
        if(chunks.some(chunk=>chunk.blob instanceof Blob))
          throw new DOMException('Error preparing Blob/File data to be stored in object store','UnknownError')
        binaryChunks=chunks.filter(chunk=>chunk.blob instanceof ArrayBuffer).length
      }
      return write.call(this,value,key)
    })
    try{
      const plain=new Uint8Array(2048).fill(74)
      const id=await enqueueEncryptedMedia(new File([plain],'private.wav',{type:'audio/wav'}))
      const [row]=await listLocalMedia()
      expect(binaryChunks).toBe(2)
      for(const chunk of row!.chunks)
        expect(await sha(new Uint8Array(await chunk.blob.arrayBuffer()))).toBe(chunk.sha256)
      const opened=await readLocalMedia(id)
      expect(new Uint8Array(await opened.blob.arrayBuffer())).toEqual(plain)
      expect((await readLocalMediaMetadata(id)).fileName).toBe('private.wav')
    }finally{storage.mockRestore()}
  })
  it('durably persists ONLY ciphertext for selected audio, while offline; decrypts by account key',async()=>{
    const accountId=await identity()
    const bytes=new Uint8Array(2048).fill(112)
    const file=new File([bytes],'PRIVATE-FIRST-VOICE-RECORDING.wav',
      {type:'audio/wav'})
    const id=await enqueueEncryptedMedia(file)
    const rows=await listLocalMedia()
    expect(rows).toHaveLength(1)
    const row=rows[0]!
    expect(row.mediaId).toBe(id)
    expect(row.accountId).toBe(accountId)
    expect(row.state).toBe('queued')
    expect(row.chunks).toHaveLength(2)
    expect(row.signature.length).toBeGreaterThan(50)
    expect(JSON.stringify(row)).not.toContain('PRIVATE-FIRST-VOICE')
    expect(JSON.stringify(row.contract)).not.toContain('audio/wav')
    for(const part of row.chunks){
      const raw=new TextDecoder().decode(await part.blob.arrayBuffer())
      expect(raw).not.toContain('PRIVATE-FIRST-VOICE')
    }
    const read=await readLocalMedia(id)
    const only=await readLocalMediaMetadata(id)
    expect(only.fileName).toBe(file.name)
    expect(only.mime).toBe('audio/wav')
    expect(read.metadata.fileName).toBe(file.name)
    expect(read.blob.type).toBe('audio/wav')
    expect(new Uint8Array(await read.blob.arrayBuffer())).toEqual(bytes)
  })
  it('durably queues an independent signed assignment edit without capture or import provenance',async()=>{
    const accountId=await identity()
    const sourceMediaId=crypto.randomUUID(),assignmentId=crypto.randomUUID()
    const name='PRIVATE-EDITED-PHOTO.jpg'
    const id=await enqueueEncryptedMedia(new File([new Uint8Array(2048).fill(17)],name,{type:'image/jpeg'}),
      undefined,{},()=>{},undefined,{assignmentId,ownerAccountId:accountId,
        sourceMediaId,policyRevision:2,policyHash:'a'.repeat(64),mediaType:'photo'})
    const row=(await listLocalMedia())[0]!
    expect(row.mediaId).toBe(id)
    expect(row.capture).toBeUndefined()
    expect(row.assignmentImport).toBeUndefined()
    expect(row.ownerAssignmentState).toBe('queued')
    expect(JSON.parse(row.assignmentEdit!.contract)).toMatchObject({source:'edit',sourceMediaId,assignmentId,mediaId:id})
    expect(JSON.stringify(row)).not.toContain(name)
    const read=await readLocalMedia(id)
    expect(read.assignmentEdit).toEqual(row.assignmentEdit)
    expect(read.metadata.fileName).toBe(name)
  })
  it('queues replacement intent with explicit signature domain and no expiry extension',async()=>{
    const accountId=await identity(),assignmentId=crypto.randomUUID()
    const source=await enqueueEncryptedMedia(new File([new Uint8Array(2048)],'SOURCE.jpg',{type:'image/jpeg'}))
    const row=(await listLocalMedia()).find(x=>x.mediaId===source)!
    const sourceContractHash=await sha(new TextEncoder().encode(JSON.stringify(row.contract)))
    const id=await enqueueEncryptedMedia(new File([new Uint8Array(2048)],'EDIT.jpg',{type:'image/jpeg'}),
      undefined,{},()=>{},undefined,{assignmentId,ownerAccountId:accountId,sourceMediaId:source,
        policyRevision:3,policyHash:'a'.repeat(64),mediaType:'photo',replacement:{
          sourceContractHash,sourceExpiresAt:row.expiresAt,
        }})
    const rows=await listLocalMedia()
    const next=rows.find(x=>x.mediaId===id)!
    expect(rows).toHaveLength(2)
    expect(next.expiresAt).toBeLessThanOrEqual(row.expiresAt)
    expect(JSON.parse(next.assignmentEdit!.contract)).toMatchObject({source:'replace',sourceMediaId:source,sourceContractHash})
    expect(next.ownerAssignmentState).toBe('queued')
    expect((await readLocalMedia(source)).metadata.fileName).toBe('SOURCE.jpg')
  })
  it('purges local originals only after exact account-signed positive replacement receipts',async()=>{
    const accountId=await identity()
    const session=activeSession.value!
    const assignmentId=crypto.randomUUID()
    const source=await enqueueEncryptedMedia(new File([new Uint8Array(2048)],'SOURCE.jpg',{type:'image/jpeg'}))
    const unrelated=await enqueueEncryptedMedia(new File([new Uint8Array(2048)],'OTHER.jpg',{type:'image/jpeg'}))
    const row=(await listLocalMedia()).find(x=>x.mediaId===source)!
    const c={version:1,assignmentId,ownerAccountId:accountId,source:'replace',
      policyRevision:2,policyHash:'a'.repeat(64),mediaId:crypto.randomUUID(),
      mediaContractHash:'b'.repeat(64),mediaType:'photo',sourceMediaId:source,
      sourceContractHash:await sha(new TextEncoder().encode(JSON.stringify(row.contract)))}
    const contract=JSON.stringify(c)
    const receipt={sourceMediaId:source,mediaId:c.mediaId,assignmentId,originalLogicallyDeleted:true,
      contract,contractHash:await sha(new TextEncoder().encode(contract)),
      signature:await sign(await importSigner(session.pkg.accountPkcs8),'pb3.assignment-owned-replace.v1\n'+contract)}
    expect(await applyConfirmedOwnerReplacements({items:[]},[source,unrelated])).toEqual([])
    await expect(applyConfirmedOwnerReplacements({items:[{...receipt,signature:'bad'}]},[source])).rejects.toThrow()
    await expect(applyConfirmedOwnerReplacements({items:[receipt,receipt]},[source,unrelated])).rejects.toThrow()
    await expect(applyConfirmedOwnerReplacements({items:[receipt]},[unrelated])).rejects.toThrow()
    expect(await listLocalMedia()).toHaveLength(2)
    expect(await applyConfirmedOwnerReplacements({items:[receipt]},[source,unrelated])).toEqual([source])
    expect(await applyConfirmedOwnerReplacements({items:[receipt]},[source])).toEqual([])
    await expect(readLocalMedia(source)).rejects.toThrow('media.not_available')
    expect((await listLocalMedia()).map(x=>x.mediaId)).toEqual([unrelated])
  })
  it('cannot load or decrypt another account local media',async()=>{
    await identity()
    const id=await enqueueEncryptedMedia(new File([
      new Uint8Array(200).fill(9)],'hidden.jpg',{type:'image/jpeg'}))
    await identity()
    expect(await listLocalMedia()).toHaveLength(0)
    await expect(readLocalMedia(id)).rejects.toThrow('media.not_available')
    await expect(readLocalMediaMetadata(id))
      .rejects.toThrow('media.not_available')
  })
})


describe('Issue #260 atomic consent cancellation',()=>{
  it.each([2,3,4])('rejects at guard %i after real encryption, with no durable row',async cancelAt=>{
    await identity()
    let checks=0
    const assertCurrent=()=>{
      if(++checks===cancelAt)throw Error('camera.gps_consent_changed')
    }
    await expect(enqueueEncryptedMedia(new File([new Uint8Array(1024)],'private.jpg',{type:'image/jpeg'}),undefined,{},assertCurrent))
      .rejects.toThrow('camera.gps_consent_changed')
    expect(await listLocalMedia()).toHaveLength(0)
    expect(checks).toBe(cancelAt)
  })
})

describe('Issue #200 — resumable encrypted outbox error semantics',()=>{
  it('keeps all ciphertext retryable during a live S3 upload lease or transport failure',()=>{
    expect(classifyMediaSyncFailure(Error('api.http_503')))
      .toEqual({state:'retry',lastError:'api.http_503'})
    expect(classifyMediaSyncFailure(Error('api.http_502')))
      .toEqual({state:'retry',lastError:'api.http_502'})
    expect(classifyMediaSyncFailure(Error('api.http_429')))
      .toEqual({state:'retry',lastError:'api.http_429'})
    expect(classifyMediaSyncFailure(Error('media.network_lost')))
      .toEqual({state:'retry',lastError:'media.retry_required'})
  })
  it('never converts a permanent revoked/expired/signed-contract rejection into success',()=>{
    for(const status of [403,409,410,413,422])
      expect(classifyMediaSyncFailure(Error('api.http_'+status)))
        .toEqual({state:'conflict',lastError:'api.http_'+status})
  })
})
