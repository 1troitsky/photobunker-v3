import {chooseEncryptedFile,openImportSheet} from './helpers/browser-import'
import {test,expect,type Page} from '@playwright/test'
test('Cloud-only P2 grant after device recovery shares manifest keys without fetching original data',async({browser})=>{
  test.setTimeout(420000)
  const contexts=await Promise.all([browser.newContext(),browser.newContext(),browser.newContext()])
  const [origin,recipient,recovered]=await Promise.all(contexts.map(c=>c.newPage()))
  async function enroll(page:Page){
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    const key=await page.locator('#generated-key').inputValue()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    const identity=await page.evaluate(async()=>{
      const s=await import('/src/features/identity/application/session.ts')
      await s.reauthenticate()
      const k=await import('/src/features/sharing/key-directory.ts')
      const own=await k.ensureOwnExchangeKey()
      return {id:s.requireSession().accountId,fingerprint:own.directory.safetyFingerprint}
    })
    return {...identity,key}
  }
  try{
    const owner=await enroll(origin),peer=await enroll(recipient)
    await recipient.evaluate(async({id,fingerprint})=>{
      const k=await import('/src/features/sharing/key-directory.ts')
      await k.confirmPeer(id,fingerprint)
    },{id:owner.id,fingerprint:owner.fingerprint})
    const mediaId=await origin.evaluate(async()=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      return m.enqueueEncryptedMedia(new File([new Uint8Array(8192).fill(49)],'CLOUD-ONLY.wav',{type:'audio/wav'}))
    })
    await expect.poll(()=>origin.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      await m.flushMediaOutbox()
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.state
    },mediaId),{timeout:45000}).toBe('synced')
    const dataIds=await origin.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)!.contract.chunks.filter(c=>c.kind==='data').map(c=>c.chunkId)
    },mediaId)
    await recovered.goto('/settings')
    await recovered.locator('#recovery-key').fill(owner.key)
    await recovered.getByRole('button',{name:'Восстановить',exact:true}).click()
    await expect(recovered.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await recovered.evaluate(async({id,fingerprint})=>{
      const s=await import('/src/features/identity/application/session.ts')
      await s.reauthenticate()
      const k=await import('/src/features/sharing/key-directory.ts')
      await k.confirmPeer(id,fingerprint)
    },{id:peer.id,fingerprint:peer.fingerprint})
    let dataReads=0
    await recovered.route('**/media/v1/'+mediaId+'/chunks/**',route=>{
      if(dataIds.some(id=>route.request().url().endsWith('/'+id))){dataReads++;return route.abort()}
      return route.continue()
    })
    await recovered.goto('/browser')
    await recovered.getByTestId('browser-tab-personal').click()
    const row=recovered.getByTestId('browser-row-media:'+mediaId)
    await expect(row).toBeVisible({timeout:30000})
    await expect(row).toHaveAttribute('data-location','cloud')
    await row.getByTestId('browser-file-menu-toggle').click()
    await recovered.getByTestId('browser-media-share-action').click()
    const sheet=recovered.getByTestId('browser-media-share-sheet')
    await expect(sheet).toBeVisible()
    await sheet.locator('#media-share-peer-id').fill(peer.id)
    await sheet.getByRole('button',{name:'Проверить получателя медиа'}).click()
    const action=sheet.getByTestId('media-cloud-share-source').getByRole('button',{name:'Передать медиа',exact:true})
    await expect(action).toBeEnabled({timeout:30000})
    await action.click()
    await expect(sheet.getByText(/Разрешение сохранено:/)).toBeVisible({timeout:30000})
    const sent=await recovered.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const grant=(await g.listOutgoingMediaGrants()).find(x=>x.mediaId===id)!
      return {id:grant.id,state:grant.state,version:JSON.parse(grant.contract).version,local:(await m.listLocalMedia()).length}
    },mediaId)
    expect(sent).toMatchObject({state:'sent',version:1,local:0})
    expect(dataReads).toBe(0)
    const received=await recipient.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const file=await g.readReceivedMediaGrant(id)
      const bytes=new Uint8Array(await file.blob.arrayBuffer())
      return {name:file.metadata.fileName,length:bytes.length,valid:bytes.every(b=>b===49)}
    },sent.id)
    expect(received).toEqual({name:'CLOUD-ONLY.wav',length:8192,valid:true})
    await recovered.getByTestId('browser-media-share-close').click()
    // Viewing is an explicit separate action. It may read the original,
    // unlike the manifest-only Browser share above.
    await recovered.unroute('**/media/v1/'+mediaId+'/chunks/**')
    await row.getByTestId('browser-file-menu-toggle').click()
    await recovered.getByRole('link',{name:'Полный просмотр файла '+mediaId}).click()
    await expect(recovered.getByTestId('file-viewer-audio')).toBeVisible({timeout:30000})
    await expect(recovered.getByTestId('viewer-action-share')).toBeEnabled()
    await recovered.getByTestId('viewer-action-share').click()
    const viewerShare=recovered.getByTestId('viewer-share-sheet')
    await expect(viewerShare).toBeVisible()
    await expect(viewerShare.getByTestId('media-share-panel')).toBeVisible()
    await recovered.keyboard.press('Escape')
    await expect(viewerShare).toBeHidden()

    // Existing owner-to-member policy must apply to a recovered device
    // exactly as on the capturing device. Never downgrade to a personal v1.
    const assignmentId=await origin.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const id=await a.queueAssignmentCreation({title:'Cloud assignment',instructions:'',photoGoal:1,
        initialPolicy:{allowedMedia:['photo','video','audio'],videoGoal:1,audioGoal:1,numberFiles:true,requiredCategory:false,
          descriptionMinLength:0,requiredGps:false,photoAdvanced:{allowedCategories:[],requiredTags:[]},
          videoAdvanced:{allowedCategories:[],requiredTags:[]},audioAdvanced:{allowedCategories:[],requiredTags:[]}}})
      await a.flushAssignmentOutbox()
      return id
    })
    await expect.poll(()=>origin.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      return (await a.listAllServerAssignments()).some(x=>x.assignmentId===id&&x.policyRevision>=2)
    },assignmentId),{timeout:30000}).toBe(true)
    await origin.evaluate(async({peerId,fingerprint})=>{
      const k=await import('/src/features/sharing/key-directory.ts')
      await k.confirmPeer(peerId,fingerprint)
    },{peerId:peer.id,fingerprint:peer.fingerprint})
    await origin.evaluate(async({id,peerId})=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.queueAssignmentInvitation(id,peerId,'curator');await a.flushAssignmentOutbox()
    },{id:assignmentId,peerId:peer.id})
    await expect.poll(()=>recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentInvites()).some(x=>x.assignmentId===id)
    },assignmentId),{timeout:30000}).toBe(true)
    await recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.queueAssignmentAcceptance((await a.listAssignmentInvites()).find(x=>x.assignmentId===id)!)
      await a.flushAssignmentOutbox()
    },assignmentId)
    await expect.poll(()=>origin.evaluate(async({id,peerId})=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentParticipants(id)).some(x=>x.recipientAccountId===peerId&&x.state==='accepted'&&x.role==='curator')
    },{id:assignmentId,peerId:peer.id}),{timeout:30000}).toBe(true)
    await expect.poll(()=>recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.listAllServerAssignments()
      const policies=await a.listVerifiedCapturePolicies()
      try{await a.signedMediaCaptureIntent(id,'photo',Date.now());return 'unexpected_capture'}
      catch(e){return {listed:policies.some(x=>x.assignmentId===id),error:e instanceof Error?e.message:String(e)}}
    },assignmentId),{timeout:30000}).toEqual({listed:false,error:'assignment.capture_role_required'})
    const photo=await origin.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const c=document.createElement('canvas');c.width=320;c.height=240
      const ctx=c.getContext('2d')!;ctx.fillStyle='#aa0000';ctx.fillRect(0,0,320,240)
      const blob=await new Promise<Blob>((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('jpeg_failed')),'image/jpeg'))
      const at=Date.now(),capture=await a.signedMediaCaptureIntent(id,'photo',at)
      return m.enqueueEncryptedMedia(new File([blob],'CLOUD-ASSIGNMENT.jpg',{type:'image/jpeg'}),
        {...capture,finishedAt:Math.max(Date.now(),at+1)},{description:'secret'})
    },assignmentId)
    await expect.poll(()=>origin.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      await m.flushMediaOutbox()
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.ownerAssignmentState
    },photo),{timeout:45000}).toBe('synced')
    const openAssignmentShare=async(mediaId=photo)=>{
      await recovered.goto('/browser?assignmentId='+assignmentId)
      const row=recovered.getByTestId('browser-row-media:'+mediaId)
      await expect(row).toBeVisible({timeout:30000})
      await expect(row).toHaveAttribute('data-location','cloud')
      await row.getByTestId('browser-file-menu-toggle').click()
      await recovered.getByTestId('browser-media-share-action').click()
      await sheet.locator('#media-share-peer-id').fill(peer.id)
      await sheet.getByRole('button',{name:'Проверить получателя медиа'}).click()
      await expect(sheet.getByTestId('media-cloud-share-source')).toBeVisible({timeout:30000})
    }
    await openAssignmentShare()
    await expect(action).toBeEnabled({timeout:30000})
    await action.click()
    await expect(sheet.getByText(/Разрешение сохранено:/)).toBeVisible({timeout:30000})
    const full=await recovered.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const row=(await g.listOutgoingMediaGrants()).find(x=>x.mediaId===id)!
      return {id:row.id,state:row.state,contract:JSON.parse(row.contract)}
    },photo)
    expect(full).toMatchObject({state:'sent',contract:{version:5,assignmentId,mediaId:photo}})
    const fullSize=await recipient.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const image=await createImageBitmap((await g.readReceivedMediaGrant(id)).blob)
      const size=[image.width,image.height];image.close();return size
    },full.id)
    expect(fullSize).toEqual([320,240])
    await recipient.goto('/browser?assignmentId='+assignmentId)
    await recipient.getByTestId('browser-received-'+full.id).click({timeout:30000})
    const review=recipient.getByTestId('assignment-curator-review')
    await expect(review).toBeVisible({timeout:30000})
    recipient.once('dialog',d=>d.accept())
    await review.getByRole('button',{name:'Принять материал',exact:true}).click()
    await expect(review.getByRole('status')).toHaveText('Принято куратором',{timeout:30000})
    const outgoing=sheet.locator('.photo-row').filter({hasText:full.id.slice(0,8)})
    await outgoing.getByRole('button',{name:'Решение куратора',exact:true}).click()
    await expect(outgoing.getByText('Принято куратором',{exact:true})).toBeVisible()
    await recipient.reload()
    await recipient.getByTestId('browser-received-'+full.id).click({timeout:30000})
    await expect(recipient.getByTestId('assignment-curator-review').getByRole('status')).toHaveText('Принято куратором',{timeout:30000})
    await origin.goto('/assignments/'+assignmentId+'/edit')
    await expect(origin.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    const edit=origin.getByTestId('fieldwork-assignment-editor')
    await edit.getByRole('tab',{name:'Правила',exact:true}).click()
    await edit.locator('[name="thumbnailsOnly"]').check()
    await origin.getByTestId('assignment-editor-save').click()
    await expect.poll(()=>origin.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const p=await import('/src/features/assignments/domain/assignment-file-access.ts')
      const s=await import('/src/features/identity/application/session.ts')
      if(!s.activeSession.value?.online)return 'proof_pending'
      try{return p.signedViewMode(await a.getServerAssignmentForEdit(id))}
      catch(error){
        if(error instanceof Error&&error.message==='assignment.offline')return 'proof_pending'
        throw error
      }
    },assignmentId),{timeout:30000}).toBe('preview')
    await expect.poll(()=>recipient.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,full.id)).toBe(410)
    await openAssignmentShare()
    await expect(action).toBeDisabled()
    const preview=sheet.getByTestId('media-send-assignment-preview')
    await expect(preview).toBeEnabled({timeout:30000})
    recovered.once('dialog',d=>d.accept())
    await preview.click()
    await expect(sheet.getByText('Доступ к превью подтверждён сервером.',{exact:true})).toBeVisible({timeout:45000})
    const tiny=await recovered.evaluate(async source=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const grant=(await g.listOutgoingMediaGrants()).find(x=>JSON.parse(x.contract).sourceMediaId===source)!
      return {id:grant.id,state:grant.state,contract:JSON.parse(grant.contract),
        originalCached:(await m.listLocalMedia()).some(x=>x.mediaId===source)}
    },photo)
    expect(tiny).toMatchObject({state:'sent',contract:{version:4,sourceMediaId:photo,assignmentId},originalCached:false})
    const tinySize=await recipient.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const r=await g.readReceivedMediaGrant(id)
      const image=await createImageBitmap(r.blob)
      const value={width:image.width,height:image.height,name:r.metadata.fileName,description:r.metadata.description??null}
      image.close();return value
    },tiny.id)
    expect(tinySize).toEqual({width:80,height:80,name:'preview.jpg',description:null})
    await recovered.getByTestId('browser-media-share-close').click()

    // A real decodable WebM becomes a distinct, still-only JPEG grant.
    // The recovered device has no local copy of the video.
    const video=await origin.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240
      const ctx=canvas.getContext('2d')!;ctx.fillStyle='#1567a0';ctx.fillRect(0,0,320,240)
      const stream=canvas.captureStream(12)
      const parts:Blob[]=[]
      try{
        const recorder=new MediaRecorder(stream,{mimeType:'video/webm'})
        const finished=new Promise<Blob>((resolve,reject)=>{
          recorder.ondataavailable=e=>{if(e.data.size)parts.push(e.data)}
          recorder.onerror=()=>reject(Error('recording_failed'))
          recorder.onstop=()=>resolve(new Blob(parts,{type:'video/webm'}))
        })
        const at=Date.now(),capture=await a.signedMediaCaptureIntent(id,'video',at)
        recorder.start()
        for(let i=0;i<8;i++){
          ctx.fillStyle=i%2?'#1567a0':'#2277b0';ctx.fillRect(0,0,320,240)
          await new Promise(resolve=>setTimeout(resolve,85))
        }
        recorder.stop()
        const blob=await finished
        return m.enqueueEncryptedMedia(new File([blob],'PRIVATE-VIDEO.webm',{type:'video/webm'}),
          {...capture,finishedAt:Math.max(Date.now(),at+1)},{description:'video secret'})
      }finally{stream.getTracks().forEach(track=>track.stop())}
    },assignmentId)
    await expect.poll(()=>origin.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      await m.flushMediaOutbox()
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.ownerAssignmentState
    },video),{timeout:45000}).toBe('synced')
    await openAssignmentShare(video)
    await expect(action).toBeDisabled()
    await expect(preview).toBeEnabled({timeout:30000})
    recovered.once('dialog',d=>d.accept())
    await preview.click()
    await expect(sheet.getByText('Доступ к превью подтверждён сервером.',{exact:true})).toBeVisible({timeout:45000})
    const videoStill=await recovered.evaluate(async source=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const row=(await g.listOutgoingMediaGrants()).find(x=>JSON.parse(x.contract).sourceMediaId===source)!
      return {id:row.id,state:row.state,contract:JSON.parse(row.contract),
        originalCached:(await m.listLocalMedia()).some(x=>x.mediaId===source)}
    },video)
    expect(videoStill).toMatchObject({state:'sent',contract:{version:4,scope:'preview_read',sourceMediaId:video,assignmentId},originalCached:false})
    expect(videoStill.contract.mediaId).not.toBe(video)
    const result=await recipient.evaluate(async grantId=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const r=await g.readReceivedMediaGrant(grantId)
      const image=await createImageBitmap(r.blob)
      try{return {mime:r.blob.type,width:image.width,height:image.height,name:r.metadata.fileName,
        description:r.metadata.description??null}}
      finally{image.close()}
    },videoStill.id)
    expect(result).toEqual({mime:'image/jpeg',width:80,height:80,name:'preview.jpg',description:null})
    await recovered.getByTestId('browser-media-share-close').click()

    // Audio preview must not fetch even a single source chunk (metadata
    // included). A minimal valid WAV fixture is independently encrypted.
    const audio=await origin.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const data=new Uint8Array(16044),v=new DataView(data.buffer)
      const ascii=(at:number,s:string)=>data.set(new TextEncoder().encode(s),at)
      ascii(0,'RIFF');v.setUint32(4,data.length-8,true);ascii(8,'WAVE')
      ascii(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true)
      v.setUint32(24,8000,true);v.setUint32(28,16000,true);v.setUint16(32,2,true);v.setUint16(34,16,true)
      ascii(36,'data');v.setUint32(40,16000,true)
      const at=Date.now(),capture=await a.signedMediaCaptureIntent(id,'audio',at)
      return m.enqueueEncryptedMedia(new File([data],'PRIVATE-RECORDING.wav',{type:'audio/wav'}),
        {...capture,finishedAt:Math.max(Date.now(),at+1)},{description:'audio secret'})
    },assignmentId)
    await expect.poll(()=>origin.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      await m.flushMediaOutbox()
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.ownerAssignmentState
    },audio),{timeout:45000}).toBe('synced')
    let audioReads=0
    await openAssignmentShare(audio)
    await recovered.route('**/media/v1/'+audio+'/chunks/**',route=>{audioReads++;return route.abort()})
    await expect(action).toBeDisabled()
    await expect(preview).toBeEnabled({timeout:30000})
    recovered.once('dialog',d=>d.accept())
    await preview.click()
    await expect(sheet.getByText('Доступ к превью подтверждён сервером.',{exact:true})).toBeVisible({timeout:45000})
    const audioTile=await recovered.evaluate(async source=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const row=(await g.listOutgoingMediaGrants()).find(x=>JSON.parse(x.contract).sourceMediaId===source)!
      return {id:row.id,state:row.state,contract:JSON.parse(row.contract),
        originalCached:(await m.listLocalMedia()).some(x=>x.mediaId===source)}
    },audio)
    expect(audioTile).toMatchObject({state:'sent',contract:{version:4,scope:'preview_read',sourceMediaId:audio,assignmentId},originalCached:false})
    expect(audioTile.contract.mediaId).not.toBe(audio)
    expect(audioReads).toBe(0)
    const audioResult=await recipient.evaluate(async grantId=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const r=await g.readReceivedMediaGrant(grantId)
      const image=await createImageBitmap(r.blob)
      try{return {mime:r.blob.type,width:image.width,height:image.height,name:r.metadata.fileName,
        description:r.metadata.description??null}}
      finally{image.close()}
    },audioTile.id)
    expect(audioResult).toEqual({mime:'image/jpeg',width:80,height:80,name:'preview.jpg',description:null})
    await recovered.getByTestId('browser-media-share-close').click()
    const setSharing=async(allowed:boolean)=>{
      await origin.goto('/assignments/'+assignmentId+'/edit')
      await expect(origin.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
      await edit.getByRole('tab',{name:'Правила',exact:true}).click()
      const toggle=edit.locator('[name="allowShare"]')
      await expect(toggle).toBeEnabled()
      await expect(toggle).toBeChecked({checked:!allowed})
      await toggle.setChecked(allowed)
      await origin.getByTestId('assignment-editor-save').click()
      await expect.poll(()=>origin.evaluate(async id=>{
        const a=await import('/src/features/assignments/application/assignment-outbox.ts')
        const p=await import('/src/features/assignments/domain/assignment-file-access.ts')
        const s=await import('/src/features/identity/application/session.ts')
        if(!s.activeSession.value?.online)return 'proof_pending'
        try{const item=await a.getServerAssignmentForEdit(id)
          return {allowed:p.signedShareAllowed(item),version:JSON.parse(item.policyAmendmentContract!).version,
            view:p.signedViewMode(item)}
        }catch(error){
          if(error instanceof Error&&error.message==='assignment.offline')return 'proof_pending'
          throw error
        }
      },assignmentId),{timeout:30000}).toEqual({allowed,version:12,view:'preview'})
    }
    await setSharing(false)
    await openAssignmentShare(photo)
    await expect(action).toBeDisabled()
    await expect(preview).toBeDisabled()
    const denied=await recovered.evaluate(async({id,photo,peerId})=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      try{await g.queueAssignmentPhotoPreview(id,photo,peerId);return 'unexpected_success'}
      catch(e){return e instanceof Error?e.message:String(e)}
    },{id:assignmentId,photo,peerId:peer.id})
    expect(denied).toBe('assignment.share_disabled')
    await recovered.getByTestId('browser-media-share-close').click()
    // Existing scoped read remains authorized by the separate viewing rule.
    await expect.poll(()=>recipient.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,tiny.id)).toBe(200)
    await setSharing(true)
    await openAssignmentShare(photo)
    await expect(action).toBeDisabled()
    await expect(preview).toBeEnabled({timeout:30000})
    // Change an accepted curator to Viewer using the actual Native editor.
    await origin.goto('/assignments/'+assignmentId+'/edit')
    await expect(origin.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await edit.getByRole('tab',{name:'Участники',exact:true}).click()
    const member=edit.getByTestId('editor-participant-'+peer.id)
    await expect(member).toContainText('Куратор',{timeout:30000})
    await member.getByRole('button').click()
    await origin.getByTestId('assignment-member-role').selectOption('viewer')
    origin.once('dialog',d=>d.accept())
    await origin.getByTestId('assignment-member-role-save').click()
    await expect.poll(()=>recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const i=(await a.listAssignmentInvites()).find(x=>x.assignmentId===id)
      return i?{state:i.state,role:i.role}:null
    },assignmentId),{timeout:30000}).toEqual({state:'pending',role:'viewer'})
    await expect.poll(()=>recipient.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,tiny.id)).toBe(410)
    await recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.queueAssignmentAcceptance((await a.listAssignmentInvites()).find(x=>x.assignmentId===id)!)
      await a.flushAssignmentOutbox()
    },assignmentId)
    await expect.poll(()=>origin.evaluate(async({id,peerId})=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentParticipants(id)).some(x=>x.recipientAccountId===peerId&&x.state==='accepted'&&x.role==='viewer')
    },{id:assignmentId,peerId:peer.id}),{timeout:30000}).toBe(true)
    // Reacceptance cannot revive old keys or scoped grants.
    await expect.poll(()=>recipient.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,tiny.id)).toBe(410)
    await recovered.getByTestId('browser-media-share-close').click()
    await openAssignmentShare(photo)
    await expect(preview).toBeEnabled({timeout:30000})
    recovered.once('dialog',d=>d.accept())
    await preview.click()
    await expect(sheet.getByText('Доступ к превью подтверждён сервером.',{exact:true})).toBeVisible({timeout:45000})
    const newPreview=await recovered.evaluate(async({source,oldId})=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      return (await g.listOutgoingMediaGrants()).find(x=>x.id!==oldId&&x.state==='sent'&&JSON.parse(x.contract).sourceMediaId===source)?.id
    },{source:photo,oldId:tiny.id})
    expect(newPreview).toBeTruthy()
    await recipient.goto('/browser?assignmentId='+assignmentId)
    await recipient.getByTestId('browser-received-'+newPreview).click({timeout:30000})
    await expect(recipient.getByTestId('received-image')).toBeVisible({timeout:30000})
    await expect(recipient.getByTestId('assignment-curator-review')).toHaveCount(0)
    // Remove the viewer, cache the signed denial, and reinvite the same
    // recipient through the Native member sheet under a distinct UUID.
    const oldInviteId=await recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentInvites()).find(x=>x.assignmentId===id)!.inviteId
    },assignmentId)
    await origin.reload()
    await edit.getByRole('tab',{name:'Участники',exact:true}).click()
    await member.getByRole('button').click()
    origin.once('dialog',d=>d.accept())
    await origin.getByRole('button',{name:'Исключить участника',exact:true}).click()
    const removed=edit.getByTestId('editor-removed-'+oldInviteId)
    await expect(removed).toBeVisible({timeout:30000})
    await expect.poll(()=>recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.listAssignmentRemovalNotices()
      return (await a.listLocallyRevokedAssignmentIds()).has(id)
    },assignmentId),{timeout:30000}).toBe(true)
    await removed.getByRole('button').click()
    await origin.getByTestId('assignment-member-role').selectOption('contributor')
    origin.once('dialog',d=>d.accept())
    await origin.getByTestId('assignment-member-reinvite').click()
    await expect.poll(()=>recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const row=(await a.listAssignmentInvites()).find(x=>x.assignmentId===id)
      return row?{id:row.inviteId,state:row.state,role:row.role}:null
    },assignmentId),{timeout:30000}).toMatchObject({state:'pending',role:'contributor'})
    await recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const row=(await a.listAssignmentInvites()).find(x=>x.assignmentId===id)!
      if(!(await a.listLocallyRevokedAssignmentIds()).has(id))throw Error('denial cleared before consent')
      await a.queueAssignmentAcceptance(row);await a.flushAssignmentOutbox()
    },assignmentId)
    await expect.poll(()=>recipient.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const row=(await a.listAssignmentInvites()).find(x=>x.assignmentId===id)
      await a.listAssignmentRemovalNotices()
      const history=await a.listCachedVerifiedAssignmentRemovals()
      return {id:row?.inviteId,state:row?.state,blocked:(await a.listLocallyRevokedAssignmentIds()).has(id),
        oldRemoval:history.some(x=>x.verified&&x.proof.assignmentId===id)}
    },assignmentId),{timeout:30000}).toMatchObject({state:'accepted',blocked:false,oldRemoval:true})
    await expect.poll(()=>recipient.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,newPreview)).toBe(410)
  }finally{await Promise.all(contexts.map(c=>c.close()))}
})

test('Contributor report v6: three identities, signed curator decision and owner receipt',async({browser})=>{
  test.setTimeout(360000)
  const contexts=await Promise.all([browser.newContext(),browser.newContext(),browser.newContext(),browser.newContext()])
  const [owner,contributor,curator,recoveredContributor]=await Promise.all(contexts.map(c=>c.newPage()))
  async function enroll(page:Page){
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    const key=await page.locator('#generated-key').inputValue()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    const identity=await page.evaluate(async()=>{
      const s=await import('/src/features/identity/application/session.ts')
      await s.reauthenticate()
      const k=await import('/src/features/sharing/key-directory.ts')
      return {id:s.requireSession().accountId,fingerprint:(await k.ensureOwnExchangeKey()).directory.safetyFingerprint}
    })
    return {...identity,key}
  }
  try{
    const O=await enroll(owner),C=await enroll(contributor),R=await enroll(curator)
    for(const [page,peers] of [[owner,[C,R]],[contributor,[O,R]],[curator,[O,C]]] as const)
      await page.evaluate(async peers=>{
        const k=await import('/src/features/sharing/key-directory.ts')
        for(const peer of peers)await k.confirmPeer(peer.id,peer.fingerprint)
      },peers)
    await owner.goto('/assignments')
    await owner.getByRole('button',{name:'Новое задание',exact:true}).click()
    await owner.locator('#assignment-title').fill('Three account report')
    await owner.getByRole('tab',{name:'Файлы',exact:true}).click()
    await owner.locator('#assignment-goal').fill('1')
    await owner.getByTestId('assignment-editor-save').click()
    const card=owner.getByTestId(/^assignment-card-/).filter({hasText:'Three account report'})
    await expect(card).toBeVisible()
    const assignmentId=(await card.getAttribute('data-testid'))!.slice('assignment-card-'.length)
    await expect.poll(()=>owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAllServerAssignments()).some(x=>x.assignmentId===id)
    },assignmentId)).toBe(true)
    await card.locator('.task-title').click()
    await owner.getByTestId('edit-assignment-from-menu').click()
    const editor=owner.getByTestId('fieldwork-assignment-editor')
    await editor.getByRole('tab',{name:'Участники',exact:true}).click()
    for(const [person,role] of [[C,'contributor'],[R,'curator']] as const){
      await editor.getByRole('button',{name:/Добавить участника/}).click()
      const sheet=owner.getByRole('dialog',{name:'Добавить участника'})
      await sheet.getByTestId('assignment-invite-role').selectOption(role)
      await sheet.locator('#editor-recipient-id').fill(person.id)
      await sheet.getByRole('button',{name:'Проверить ключ исполнителя'}).click()
      await sheet.getByRole('button',{name:'Отправить подписанное приглашение'}).click()
      await expect(sheet.getByRole('button',{name:'Отправить подписанное приглашение'})).toBeHidden()
      await sheet.getByRole('button',{name:'✕'}).click()
    }
    for(const page of [contributor,curator]){
      await page.goto('/assignments')
      await page.getByRole('button',{name:'Ключ владельца',exact:true}).click()
      await page.getByRole('button',{name:'Принять задание',exact:true}).click()
      await expect(page.getByTestId('assignment-card-'+assignmentId)).toBeVisible()
    }
    async function openMaterials(page:Page){
      await page.goto('/assignments')
      await page.getByTestId('assignment-card-'+assignmentId).locator('.task-title').click()
      await page.getByRole('button',{name:'Открыть задание',exact:true}).click()
      await page.getByRole('button',{name:'Участники и материалы',exact:true}).click()
    }
    await expect.poll(()=>owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentParticipants(id)).filter(x=>x.state==='accepted').length
    },assignmentId),{timeout:30000}).toBe(2)
    const jpeg=await contributor.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=160;canvas.height=120
      const ctx=canvas.getContext('2d')!;ctx.fillStyle='#124456';ctx.fillRect(0,0,160,120)
      return canvas.toDataURL('image/jpeg').split(',')[1]
    })
    await contributor.goto('/browser')
    const upload=await openImportSheet(contributor)
    await chooseEncryptedFile(upload.getByTestId('media-import-file'),{
      name:'REPORT.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpeg,'base64'),
    })
    const media=await contributor.evaluate(async()=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      return (await m.listLocalMedia())[0]!.mediaId
    })
    await expect.poll(()=>contributor.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      await m.flushMediaOutbox()
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.state
    },media),{timeout:45000}).toBe('synced')
    await openMaterials(contributor)
    await contributor.getByRole('button',{name:'Проверить ключ владельца',exact:true}).click()
    contributor.once('dialog',d=>d.accept())
    await contributor.getByRole('button',{name:'Отправить медиа в задание',exact:true}).click()
    await expect(contributor.getByTestId('share-report-curator-'+media)).toBeVisible({timeout:30000})
    const parent=await contributor.evaluate(async mediaId=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      return (await g.listOutgoingMediaGrants()).find(x=>x.mediaId===mediaId&&x.state==='sent')!.id
    },media)
    await recoveredContributor.goto('/settings')
    await recoveredContributor.locator('#recovery-key').fill(C.key)
    await recoveredContributor.getByRole('button',{name:'Восстановить',exact:true}).click()
    await expect(recoveredContributor.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await recoveredContributor.evaluate(async peers=>{
      const s=await import('/src/features/identity/application/session.ts')
      await s.reauthenticate()
      const k=await import('/src/features/sharing/key-directory.ts')
      for(const peer of peers)await k.confirmPeer(peer.id,peer.fingerprint)
    },[O,R])
    const empty=await recoveredContributor.evaluate(async()=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const g=await import('/src/features/media/application/media-grants.ts')
      return [(await m.listLocalMedia()).length,(await a.listAssignmentOperations()).length,(await g.listOutgoingMediaGrants()).length]
    })
    expect(empty).toEqual([0,0,0])
    const originalChunks=await contributor.evaluate(async mediaId=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      const file=(await m.listLocalMedia()).find(row=>row.mediaId===mediaId)!
      return file.contract.chunks.filter(chunk=>chunk.kind==='data').map(chunk=>chunk.chunkId)
    },media)
    let originalReads=0,grantChunkReads=0,issuingFullGrant=false
    await recoveredContributor.route('**/media/v1/'+media+'/chunks/**',route=>{
      if(issuingFullGrant)grantChunkReads++
      if(originalChunks.includes(route.request().url().split('/').pop()!)){originalReads++;return route.abort()}
      return route.continue()
    })
    async function shareRecoveredReport(previewOnly:boolean){
      await recoveredContributor.goto('/browser?assignmentId='+assignmentId)
      const row=recoveredContributor.getByTestId('browser-row-media:'+media)
      await row.getByTestId('browser-file-menu-toggle').click()
      await recoveredContributor.getByTestId('browser-media-share-action').click()
      const sheet=recoveredContributor.getByTestId('browser-media-share-sheet')
      await sheet.locator('#media-share-peer-id').fill(R.id)
      await sheet.getByRole('button',{name:'Проверить получателя медиа'}).click()
      issuingFullGrant=!previewOnly
      recoveredContributor.once('dialog',dialog=>dialog.accept())
      await sheet.getByTestId(previewOnly?'media-cloud-report-preview':'media-cloud-report-full').click()
      await expect(sheet.getByText('Доступ к отчёту подтверждён сервером.',{exact:true})).toBeVisible()
      return recoveredContributor.evaluate(async({version,source})=>{
        const g=await import('/src/features/media/application/media-grants.ts')
        const rows=await g.listOutgoingMediaGrants()
        return rows.find(row=>{
          const c=JSON.parse(row.contract)
          return row.state==='sent'&&c.version===version&&(c.sourceMediaId??c.mediaId)===source
        })!.id
      },{version:previewOnly?7:6,source:media})
    }
    const child=await shareRecoveredReport(false)
    await expect.poll(()=>recoveredContributor.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      await g.flushMediaGrants();return (await g.listOutgoingMediaGrants()).find(x=>x.id===id)?.state
    },child),{timeout:30000}).toBe('sent')
    expect(originalReads).toBe(0)
    expect(grantChunkReads).toBe(0)
    await recoveredContributor.unroute('**/media/v1/'+media+'/chunks/**')
    await curator.goto('/browser?assignmentId='+assignmentId)
    await curator.getByTestId('browser-received-'+child).click({timeout:30000})
    const review=curator.getByTestId('assignment-curator-review')
    await expect(review).toBeVisible({timeout:30000})
    curator.once('dialog',d=>d.accept())
    await review.getByRole('button',{name:'На доработку',exact:true}).click()
    await expect(review.getByRole('status')).toHaveText('На доработку',{timeout:30000})
    const result=await owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const g=await import('/src/features/media/application/media-grants.ts')
      const page=await a.listAssignmentMediaSubmissions(id)
      return {count:page.items.length,reviews:await g.listOwnerReportReviews(id,page.items[0]!)}
    },assignmentId)
    expect(result).toEqual({count:1,reviews:[{grantId:child,reviewerAccountId:R.id,decision:'changes_requested'}]})
    await owner.goto('/assignments/'+assignmentId+'/edit')
    await expect(owner.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await owner.getByTestId('fieldwork-assignment-editor').getByRole('tab',{name:'Правила',exact:true}).click()
    await owner.locator('[name="thumbnailsOnly"]').check()
    await owner.getByTestId('assignment-editor-save').click()
    await expect.poll(()=>owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const p=await import('/src/features/assignments/domain/assignment-file-access.ts')
      return p.signedViewMode(await a.getServerAssignmentForEdit(id))
    },assignmentId),{timeout:30000}).toBe('preview')
    await expect.poll(()=>curator.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,child)).toBe(410)
    const tiny=await shareRecoveredReport(true)
    await expect.poll(()=>recoveredContributor.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      await g.flushMediaGrants()
      return (await g.listOutgoingMediaGrants()).find(x=>x.id===id)?.state
    },tiny),{timeout:30000}).toBe('sent')
    const preview=await curator.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const detail=await g.readReceivedMediaGrant(id)
      const image=await createImageBitmap(detail.blob)
      const result={width:image.width,height:image.height,mime:detail.blob.type,name:detail.metadata.fileName}
      image.close();return result
    },tiny)
    expect(preview).toEqual({width:80,height:80,mime:'image/jpeg',name:'preview.jpg'})
    await curator.goto('/browser?assignmentId='+assignmentId)
    await curator.getByTestId('browser-received-'+tiny).click({timeout:30000})
    await expect(review).toBeVisible({timeout:30000})
    curator.once('dialog',d=>d.accept())
    await review.getByRole('button',{name:'Принять материал',exact:true}).click()
    await expect(review.getByRole('status')).toHaveText('Принято куратором',{timeout:30000})
    const previewResult=await owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const g=await import('/src/features/media/application/media-grants.ts')
      const page=await a.listAssignmentMediaSubmissions(id)
      return {count:page.items.length,reviews:await g.listOwnerReportReviews(id,page.items[0]!)}
    },assignmentId)
    expect(previewResult).toEqual({count:1,reviews:[{grantId:tiny,reviewerAccountId:R.id,decision:'approved',previewOnly:true}]})
    await openMaterials(owner)
    await owner.getByRole('button',{name:'Обновить материалы',exact:true}).click()
    await owner.getByTestId('owner-report-reviews').click()
    await expect(owner.getByTestId('owner-report-review')).toContainText('Принято куратором')
    await contributor.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      await g.revokeMediaGrant(id)
    },parent)
    await expect.poll(()=>curator.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,child)).toBe(410)
    await expect.poll(()=>curator.evaluate(async id=>(await fetch('/media-shares/v1/grants/'+id,{headers:{Accept:'application/json'}})).status,tiny)).toBe(410)
  }finally{await Promise.all(contexts.map(c=>c.close()))}
})
