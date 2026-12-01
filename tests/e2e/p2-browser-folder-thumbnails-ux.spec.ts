import {openImportSheet} from './helpers/browser-import'
import {browserHeader} from './support/browser-ui'
import {test,expect,type Page} from '@playwright/test'

test('Browser v3: real offline E2EE folder thumbnail has no persistent plaintext cache',async({page,context})=>{
  test.setTimeout(140000)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser')
  await expect(page.getByTestId('browser-header-add')).toBeEnabled()

  await browserHeader(page,'folder')
  await page.getByTestId('browser-folder-name').fill('Encrypted covers')
  await page.getByRole('button',{name:'Создать папку',exact:true}).click()
  await expect(page.getByRole('button',{name:'Encrypted covers',exact:true}))
    .toBeVisible()

  // Real, browser-generated PNG bytes, rather than a fake MIME label on a
  // random byte buffer; the Web decoder must render the private preview.
  const png=await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=96;c.height=96
    const ctx=c.getContext('2d')!
    for(let x=0;x<96;x+=3){
      ctx.fillStyle='hsl('+((x*17)%360)+' 80% 45%)'
      ctx.fillRect(x,0,3,96)
    }
    ctx.fillStyle='#fff';ctx.fillRect(2,2,12,12)
    return c.toDataURL('image/png').split(',')[1]!
  })
  expect(Buffer.from(png,'base64').length).toBeGreaterThan(128)
  await context.setOffline(true)
  await browserHeader(page,'upload')
  await openImportSheet(page.getByTestId('media-import-file').page())
    await page.getByTestId('media-import-file').setInputFiles({
    name:'LOCAL-ONLY-PRIVATE-COVER.png',mimeType:'image/png',
    buffer:Buffer.from(png,'base64'),
  })
  const row=page.locator('[data-testid^="browser-row-media:"]')
  await expect(row).toHaveCount(1,{timeout:30000})
  const id=await page.evaluate(async()=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    const rows=await m.listLocalMedia()
    return rows.find(row=>row.mediaType==='photo')!.mediaId
  })
  // Successful import automatically closes the sheet (placeImportedMedia).
  await expect(page.getByTestId('browser-import-sheet-close')).toHaveCount(0)
  await page.getByTestId('browser-tab-personal').click()
  await expect(page.getByTestId('browser-tab-personal')).toHaveAttribute('aria-selected','true')
  await expect(row).toHaveCount(1)
  await page.getByTestId('browser-tab-assignments').click()
  await expect(row).toHaveCount(0)
  // All shows the personal section card, not its collapsed contents.
  await page.getByTestId('browser-tab-active').click()
  await expect(row).toHaveCount(0)
  await page.getByTestId('browser-tab-personal').click()
  await expect(row).toHaveCount(1)
  // Approved Browser v3: moving a file is performed via its own Actions menu.
  await row.getByTestId('browser-file-menu-toggle').click()
  const menu=page.getByTestId('browser-file-menu-panel')
  await expect(menu).toBeVisible()
  await menu.getByRole('button',{name:'Переместить',exact:true}).click()
  await page.locator('#browser-move-destination').selectOption({label:'Encrypted covers'})
  await page.getByRole('dialog',{name:'Переместить'}).getByRole('button',{name:'Переместить',exact:true}).click()
  // A successful move opens the destination folder in the real Browser.
  await expect(page.getByTestId('browser-current-folder')).toHaveText('Encrypted covers')
  await expect(row).toHaveCount(1)
  await page.getByTestId('browser-tab-active').click()
  await expect(row).toHaveCount(0)

  const folder=page.locator('article.browser-entry').filter({
    has:page.getByRole('button',{name:'Encrypted covers',exact:true}),
  })
  const thumb=folder.getByTestId('browser-folder-thumb')
  await expect(thumb).toBeVisible({timeout:30000})
  await expect(folder.locator('.browser-folder-cover-cell')).toHaveCount(4)
  const objectURL=await thumb.getAttribute('src')
  expect(objectURL).toMatch(/^blob:/)
  await expect.poll(()=>thumb.evaluate(
    node=>(node as HTMLImageElement).naturalWidth),{
    timeout:20000,
  }).toBe(96)
  // Never store an objectURL, source filename, original photo, thumbnail or
  // decrypted metadata in browser localStorage to fake persistence.
  const plaintext=await page.evaluate(()=>Object.values(localStorage).join(' '))
  expect(plaintext).not.toContain('LOCAL-ONLY-PRIVATE-COVER')
  expect(plaintext).not.toContain(objectURL!)

  await page.evaluate(()=>{
    const revoked:string[]=[]
    const original=URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL=(url:string)=>{
      revoked.push(url);original(url)
    }
    ;(window as Window&{__folderThumbnailRevoked?:string[]}).__folderThumbnailRevoked=revoked
  })
  await page.getByRole('button',{name:'Encrypted covers',exact:true}).click()
  await expect(thumb).toHaveCount(0)
  await expect(row).toHaveCount(1)
  const fileThumb=row.getByTestId('browser-file-thumb')
  await expect(fileThumb).toBeVisible()
  expect(await fileThumb.getAttribute('src')).toBe(objectURL)
  // One objectURL is shared between the folder cover and the authenticated
  // file row, then explicitly revoked when leaving Browser entirely.
  await page.locator('.shell-dock a[href="/camera"]').click()
  await page.waitForFunction(url=>
    (window as Window&{__folderThumbnailRevoked?:string[]})
      .__folderThumbnailRevoked?.includes(url),objectURL)
  // A cold offline page.goto is BLOCKED BY DESIGN until Signed PWA
  // acceptance. Restore the network for this explicit document navigation,
  // then prove that the original local E2EE bytes are still intact.
  await context.setOffline(false)
  await page.goto('/browser')
  await expect(page.getByTestId('browser-header-add')).toBeEnabled()
  const recovered=await page.evaluate(async mediaId=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    const media=await m.readLocalMedia(mediaId)
    return {name:media.metadata.fileName,mime:media.blob.type,bytes:media.blob.size}
  },id)
  expect(recovered).toMatchObject({
    name:'LOCAL-ONLY-PRIVATE-COVER.png',mime:'image/png',
  })
  expect(recovered.bytes).toBeGreaterThan(0)
})


test('Native photo Viewer opens dedicated editor and retains real encrypted original',async({page,context})=>{
  test.setTimeout(140000)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await context.setOffline(true)
  const id=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas')
    canvas.width=160;canvas.height=100
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='#ba4422';ctx.fillRect(0,0,80,100)
    ctx.fillStyle='#1144aa';ctx.fillRect(80,0,80,100)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('jpeg_failed')),'image/jpeg',.92))
    const {enqueueEncryptedMedia}=await import('/src/features/media/application/media-outbox.ts')
    return enqueueEncryptedMedia(new File([blob],'NATIVE-ORIGINAL.jpg',{type:'image/jpeg'}))
  })
  await context.setOffline(false)
  const viewer='/browser/file/media/'+id
  await page.goto(viewer)
  await expect(page.getByTestId('file-viewer-image')).toBeVisible()
  await expect(page.getByTestId('native-viewer-actions')).toBeVisible()
  await page.getByTestId('viewer-header-more').click()
  await expect(page.getByTestId('viewer-action-edit-info')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('viewer-header-more')).toHaveAttribute('aria-expanded','false')
  await page.getByTestId('viewer-action-edit').click()
  await expect(page).toHaveURL(new RegExp('/edit\\?tab=media$'))
  await expect(page.getByTestId('native-editor-actions')).toBeVisible()
  await expect(page.getByTestId('file-editor-tabs')).toHaveCount(0)
  await expect(page.locator('.shell-dock')).toHaveCount(0)
  const tools=page.locator('.native-photo-tools')
  await expect(tools.locator('button')).toHaveCount(5)
  await expect(page.getByTestId('file-viewer-photo-live-preview')).toBeVisible()
  await context.setOffline(true)
  await page.getByTestId('file-viewer-rotate-right').click()
  await expect(page.getByTestId('file-viewer-photo-undo')).toBeEnabled()
  await page.getByTestId('file-viewer-photo-undo').click()
  await expect(page.getByTestId('file-viewer-photo-redo')).toBeEnabled()
  await page.getByTestId('file-viewer-photo-redo').click()
  await expect(page.getByTestId('editor-shell-save')).toBeEnabled()
  await page.getByTestId('editor-shell-save').click()
  await expect(page).toHaveURL(new RegExp(viewer+'$'),{timeout:30000})
  const result=await page.evaluate(async originalId=>{
    const media=await import('/src/features/media/application/media-outbox.ts')
    const rows=await media.listLocalMedia()
    const source=await media.readLocalMedia(originalId)
    const derived=rows.find(row=>row.mediaId!==originalId)
    if(!derived)throw Error('missing encrypted derivative')
    const output=await media.readLocalMedia(derived.mediaId)
    const original=await createImageBitmap(source.blob)
    const rotated=await createImageBitmap(output.blob)
    const result={count:rows.length,name:source.metadata.fileName,original:[original.width,original.height],copy:[rotated.width,rotated.height]}
    original.close();rotated.close()
    return result
  },id)
  expect(result).toEqual({count:2,name:'NATIVE-ORIGINAL.jpg',original:[160,100],copy:[100,160]})
})


test('Assignment owner photo edit stays in encrypted assignment after offline reconnect, original and progress preserved',async({page,context})=>{
  test.setTimeout(180000)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/assignments')
  await page.getByRole('button',{name:'Новое задание',exact:true}).click()
  await page.getByTestId('assignment-create').locator('[name="name"]').fill('Retained photo edit')
  await page.getByTestId('assignment-editor-save').click()
  await expect(page).toHaveURL(/\/assignments$/)
  let assignmentId=''
  await expect.poll(async()=>{
    const id=await page.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      const row=(await a.listAllServerAssignments())[0]
      return row&&row.policyRevision>=2?row.assignmentId:''
    })
    assignmentId=id
    return id
  },{timeout:45000}).not.toBe('')
  const sourceId=await page.evaluate(async(id)=>{
    const a=await import('/src/features/assignments/application/assignment-outbox.ts')
    const m=await import('/src/features/media/application/media-outbox.ts')
    const canvas=document.createElement('canvas')
    canvas.width=160;canvas.height=100
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='#ba4422';ctx.fillRect(0,0,80,100)
    ctx.fillStyle='#1144aa';ctx.fillRect(80,0,80,100)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('jpeg_failed')),'image/jpeg',.92))
    const start=Date.now()
    const capture=await a.signedMediaCaptureIntent(id,'photo',start)
    return m.enqueueEncryptedMedia(new File([blob],'ASSIGNMENT-ORIGINAL.jpg',{type:'image/jpeg'}),{...capture,finishedAt:Math.max(Date.now(),start+1)})
  },assignmentId)
  await expect.poll(async()=>page.evaluate(async({id,source})=>{
    const a=await import('/src/features/assignments/application/assignment-outbox.ts')
    const m=await import('/src/features/media/application/media-outbox.ts')
    await m.flushMediaOutbox()
    return {count:(await a.listAllServerAssignments()).find(x=>x.assignmentId===id)?.confirmedPhotoCount,
      status:(await m.listLocalMedia()).find(x=>x.mediaId===source)?.ownerAssignmentState}
  },{id:assignmentId,source:sourceId}),{timeout:45000}).toEqual({count:1,status:'synced'})
  const viewer='/browser/file/media/'+sourceId
  await page.goto(viewer)
  await expect(page.getByTestId('file-viewer-image')).toBeVisible()
  await expect(page.getByTestId('viewer-action-edit')).toBeEnabled()
  await page.getByTestId('viewer-action-edit').click()
  await expect(page).toHaveURL(/\/edit\?tab=media$/)
  await expect(page.getByTestId('file-viewer-photo-live-preview')).toBeVisible()
  await context.setOffline(true)
  await page.getByTestId('file-viewer-rotate-right').click()
  await expect(page.getByTestId('editor-shell-save')).toBeEnabled()
  await page.getByTestId('editor-shell-save').click()
  await expect(page).toHaveURL(new RegExp(viewer+'$'),{timeout:30000})
  const pending=await page.evaluate(async(source)=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    const copy=(await m.listLocalMedia()).find(x=>x.mediaId!==source)
    if(!copy?.assignmentEdit)throw Error('missing signed edit')
    const original=await createImageBitmap((await m.readLocalMedia(source)).blob)
    const derived=await createImageBitmap((await m.readLocalMedia(copy.mediaId)).blob)
    const result={id:copy.mediaId,state:copy.ownerAssignmentState,
      proof:JSON.parse(copy.assignmentEdit.contract),original:[original.width,original.height],
      copy:[derived.width,derived.height]}
    original.close();derived.close()
    return result
  },sourceId)
  expect(pending).toMatchObject({state:'queued',proof:{assignmentId,sourceMediaId:sourceId,source:'edit'},original:[160,100],copy:[100,160]})
  await context.setOffline(false)
  await expect.poll(async()=>page.evaluate(async({id,source,copy})=>{
    const a=await import('/src/features/assignments/application/assignment-outbox.ts')
    const m=await import('/src/features/media/application/media-outbox.ts')
    await m.flushMediaOutbox()
    const cloud=(await m.listCloudMedia()).items
    return {count:(await a.listAllServerAssignments()).find(x=>x.assignmentId===id)?.confirmedPhotoCount,
      state:(await m.listLocalMedia()).find(x=>x.mediaId===copy)?.ownerAssignmentState,
      original:cloud.find(x=>x.mediaId===source)?.assignmentId,
      derivative:cloud.find(x=>x.mediaId===copy)?.assignmentId,
      numbers:cloud.filter(x=>x.mediaId===source||x.mediaId===copy).map(x=>x.assignmentFileNumber).sort()}
  },{id:assignmentId,source:sourceId,copy:pending.id}),{timeout:45000}).toEqual({
    count:1,state:'synced',original:assignmentId,derivative:assignmentId,numbers:[1,2],
  })
  await page.goto('/browser?assignmentId='+assignmentId)
  await expect(page.getByText(assignmentId+'-0001.jpg',{exact:true})).toBeVisible({timeout:30000})
  await expect(page.getByText(assignmentId+'-0002.jpg',{exact:true})).toBeVisible({timeout:30000})
})


test('Native assignment replacement rule signs v10 and replaces only after real encrypted ACK',async({page,context})=>{
  test.setTimeout(180000)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/assignments')
  await page.getByRole('button',{name:'Новое задание',exact:true}).click()
  const create=page.getByTestId('assignment-create')
  await create.locator('[name="name"]').fill('Replace original')
  await create.getByRole('tab',{name:'Правила',exact:true}).click()
  const toggle=create.locator('[name="replaceOriginal"]')
  await expect(toggle).toBeEnabled({timeout:30000})
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await page.getByTestId('assignment-editor-save').click()
  await expect(page).toHaveURL(/\/assignments$/)
  let id=''
  await expect.poll(async()=>{
    const found=await page.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      const row=(await a.listAllServerAssignments())[0]
      if(!row?.policyAmendmentContract)return null
      const p=JSON.parse(row.policyAmendmentContract)
      return {id:row.assignmentId,version:p.version,replaceOriginal:p.replaceOriginal}
    })
    id=found?.id??''
    return found
  },{timeout:45000}).toMatchObject({version:10,replaceOriginal:true})
  await page.goto('/assignments/'+id+'/edit')
  const edit=page.getByTestId('fieldwork-assignment-editor')
  await edit.getByRole('tab',{name:'Правила',exact:true}).click()
  await expect(edit.locator('[name="replaceOriginal"]')).toBeChecked()
  const source=await page.evaluate(async(assignmentId)=>{
    const a=await import('/src/features/assignments/application/assignment-outbox.ts')
    const m=await import('/src/features/media/application/media-outbox.ts')
    const canvas=document.createElement('canvas')
    canvas.width=160;canvas.height=100
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='#ba4422';ctx.fillRect(0,0,80,100)
    ctx.fillStyle='#1144aa';ctx.fillRect(80,0,80,100)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('jpeg_failed')),'image/jpeg',.92))
    const start=Date.now()
    const capture=await a.signedMediaCaptureIntent(assignmentId,'photo',start)
    return m.enqueueEncryptedMedia(new File([blob],'REPLACE-ORIGINAL.jpg',{type:'image/jpeg'}),
      {...capture,finishedAt:Math.max(Date.now(),start+1)})
  },id)
  await expect.poll(async()=>page.evaluate(async(sourceId)=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    await m.flushMediaOutbox()
    return (await m.listLocalMedia()).find(x=>x.mediaId===sourceId)?.ownerAssignmentState
  },source),{timeout:45000}).toBe('synced')
  await page.goto('/browser/file/media/'+source)
  await expect(page.getByTestId('file-viewer-image')).toBeVisible()
  await expect(page.getByTestId('viewer-action-edit')).toBeEnabled()
  await page.getByTestId('viewer-action-edit').click()
  await expect(page).toHaveURL(/\/edit\?tab=media$/)
  await expect(page.getByTestId('file-viewer-photo-live-preview')).toBeVisible()
  await context.setOffline(true)
  await page.getByTestId('file-viewer-rotate-right').click()
  await expect(page.getByTestId('editor-shell-save')).toBeEnabled()
  page.once('dialog',dialog=>dialog.accept())
  await page.getByTestId('editor-shell-save').click()
  await expect(page).toHaveURL(/\/browser\/file\/media\/[a-f0-9-]{36}$/,{timeout:30000})
  const pending=await page.evaluate(async(sourceId)=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    const rows=await m.listLocalMedia()
    const old=rows.find(x=>x.mediaId===sourceId)!
    const next=rows.find(x=>x.mediaId!==sourceId)!
    const original=await createImageBitmap((await m.readLocalMedia(sourceId)).blob)
    const derived=await createImageBitmap((await m.readLocalMedia(next.mediaId)).blob)
    const result={id:next.mediaId,state:next.ownerAssignmentState,proof:JSON.parse(next.assignmentEdit!.contract),
      original:[original.width,original.height],copy:[derived.width,derived.height],ttlPreserved:next.expiresAt<=old.expiresAt}
    original.close();derived.close()
    return result
  },source)
  expect(pending).toMatchObject({state:'queued',proof:{source:'replace',sourceMediaId:source,assignmentId:id},
    original:[160,100],copy:[100,160],ttlPreserved:true})
  expect(pending.id).not.toBe(source)
  await context.setOffline(false)
  // No manual sync/second Save: app lifecycle must deliver signed work.
  await expect.poll(async()=>page.evaluate(async({source,next})=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    const rows=await m.listLocalMedia()
    return {old:rows.some(x=>x.mediaId===source),state:rows.find(x=>x.mediaId===next)?.ownerAssignmentState}
  },{source,next:pending.id}),{timeout:45000}).toEqual({old:false,state:'synced'})
  const result=await page.evaluate(async({assignmentId,source,next})=>{
    const a=await import('/src/features/assignments/application/assignment-outbox.ts')
    const m=await import('/src/features/media/application/media-outbox.ts')
    const {jsonApi}=await import('/src/features/identity/infrastructure/api.ts')
    const cloud=(await m.listCloudMedia()).items
    let gone=false
    try{await jsonApi('/media/v1/'+source+'/manifests')}catch(e){gone=e instanceof Error&&e.message==='api.http_410'}
    return {count:(await a.listAllServerAssignments()).find(x=>x.assignmentId===assignmentId)?.confirmedPhotoCount,
      gone,old:cloud.some(x=>x.mediaId===source),number:cloud.find(x=>x.mediaId===next)?.assignmentFileNumber,
      assignment:cloud.find(x=>x.mediaId===next)?.assignmentId}
  },{assignmentId:id,source,next:pending.id})
  expect(result).toEqual({count:1,gone:true,old:false,number:1,assignment:id})
  await page.goto('/browser?assignmentId='+id)
  await expect(page.getByText(id+'-0001.jpg',{exact:true})).toHaveCount(1)
  await expect(page.getByText(id+'-0002.jpg',{exact:true})).toHaveCount(0)
})


test('Assignment preview v4 shares only independently encrypted 80px pixels with accepted member',async({browser})=>{
  test.setTimeout(180000)
  const a=await browser.newContext(),b=await browser.newContext()
  const owner=await a.newPage(),member=await b.newPage()
  async function enroll(page:Page){
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    return page.evaluate(async()=>{
      const s=await import('/src/features/identity/application/session.ts')
      await s.reauthenticate()
      const k=await import('/src/features/sharing/key-directory.ts')
      const own=await k.ensureOwnExchangeKey()
      return {id:s.requireSession().accountId,fingerprint:own.directory.safetyFingerprint}
    })
  }
  try{
    const own=await enroll(owner),peer=await enroll(member)
    await owner.evaluate(async peer=>{
      const k=await import('/src/features/sharing/key-directory.ts')
      await k.confirmPeer(peer.id,peer.fingerprint)
    },peer)
    await member.evaluate(async own=>{
      const k=await import('/src/features/sharing/key-directory.ts')
      await k.confirmPeer(own.id,own.fingerprint)
    },own)
    const id=await owner.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const id=await a.queueAssignmentCreation({title:'Encrypted 80px preview',instructions:'',photoGoal:1,
        initialPolicy:{allowedMedia:['photo'],videoGoal:null,audioGoal:null,numberFiles:true,requiredCategory:false,
          descriptionMinLength:0,requiredGps:false,photoAdvanced:{allowedCategories:[],requiredTags:[]}}})
      await a.flushAssignmentOutbox()
      return id
    })
    await expect.poll(()=>owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      return (await a.listAllServerAssignments()).some(x=>x.assignmentId===id&&x.policyRevision>=2)
    },id),{timeout:30000}).toBe(true)
    await owner.evaluate(async({id,peerId})=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.queueAssignmentInvitation(id,peerId)
      await a.flushAssignmentOutbox()
    },{id,peerId:peer.id})
    await expect.poll(()=>member.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentInvites()).some(x=>x.assignmentId===id)
    },id),{timeout:30000}).toBe(true)
    await member.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const invite=(await a.listAssignmentInvites()).find(x=>x.assignmentId===id)!
      await a.queueAssignmentAcceptance(invite)
      await a.flushAssignmentOutbox()
    },id)
    await expect.poll(()=>owner.evaluate(async({id,peerId})=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await a.listAssignmentParticipants(id)).some(x=>x.recipientAccountId===peerId&&x.state==='accepted')
    },{id,peerId:peer.id}),{timeout:30000}).toBe(true)
    const original=await owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240
      const ctx=canvas.getContext('2d')!;ctx.fillStyle='#a40000';ctx.fillRect(0,0,320,240)
      const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('jpeg_failed')),'image/jpeg'))
      const at=Date.now(),capture=await a.signedMediaCaptureIntent(id,'photo',at)
      return m.enqueueEncryptedMedia(new File([blob],'SECRET-original.jpg',{type:'image/jpeg'}),
        {...capture,finishedAt:Math.max(Date.now(),at+1)},{description:'SECRET metadata',tags:['private']})
    },id)
    await expect.poll(()=>owner.evaluate(async original=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      await m.flushMediaOutbox()
      return (await m.listLocalMedia()).find(x=>x.mediaId===original)?.ownerAssignmentState
    },original),{timeout:45000}).toBe('synced')
    // Exercise the actual Native Browser file menu and protected share sheet.
    await owner.goto('/browser?assignmentId='+id)
    const row=owner.getByTestId('browser-row-media:'+original)
    await expect(row).toBeVisible({timeout:30000})
    await row.getByTestId('browser-file-menu-toggle').click()
    await owner.getByTestId('browser-media-share-action').click()
    const sheet=owner.getByTestId('browser-media-share-sheet')
    await expect(sheet).toBeVisible()
    await sheet.locator('#media-share-peer-id').fill(peer.id)
    await sheet.getByRole('button',{name:'Проверить получателя медиа'}).click()
    const fullAction=sheet.getByRole('button',{name:'Передать медиа',exact:true})
    await expect(fullAction).toBeEnabled({timeout:30000})
    await fullAction.click()
    await expect(sheet.getByText(/Разрешение сохранено:/)).toBeVisible({timeout:30000})
    const fullId=await owner.evaluate(async()=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const row=(await g.listOutgoingMediaGrants()).find(x=>JSON.parse(x.contract).version===5)
      if(!row||row.state!=='sent')throw Error('full_grant_not_confirmed')
      return row.id
    })
    const full=await member.evaluate(async id=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const data=await g.readReceivedMediaGrant(id)
      const bitmap=await createImageBitmap(data.blob)
      const size=[bitmap.width,bitmap.height];bitmap.close()
      return size
    },fullId)
    expect(full).toEqual([320,240])
    await member.goto('/browser?assignmentId='+id)
    const fullRow=member.getByTestId('browser-received-'+fullId)
    await expect(fullRow).toBeVisible({timeout:30000})
    await fullRow.click()
    const incomingViewer=member.getByTestId('browser-received-viewer')
    const incomingImage=incomingViewer.getByTestId('received-image')
    await expect(incomingImage).toBeVisible({timeout:30000})
    await expect.poll(()=>incomingImage.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(320)
    await expect(incomingViewer.getByText('SECRET-original.jpg')).toBeVisible()
    // Switch the signed ceiling using the actual Native Rules controls.
    await owner.goto('/assignments/'+id+'/edit')
    const edit=owner.getByTestId('fieldwork-assignment-editor')
    await edit.getByRole('tab',{name:'Правила',exact:true}).click()
    await expect(edit.locator('[name="viewAllowed"]')).toBeChecked()
    await edit.locator('[name="thumbnailsOnly"]').check()
    await owner.getByTestId('assignment-editor-save').click()
    const waitMode=async(mode:string)=>expect.poll(async()=>owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const p=await import('/src/features/assignments/domain/assignment-file-access.ts')
      const s=await import('/src/features/identity/application/session.ts')
      // A full route navigation initially exposes only the sealed local
      // package. Poll the signed server policy only after online proof.
      if(!s.activeSession.value?.online)return 'proof_pending'
      try{return p.signedViewMode(await a.getServerAssignmentForEdit(id))}
      catch(error){
        if(error instanceof Error&&error.message==='assignment.offline')return 'proof_pending'
        throw error
      }
    },id),{timeout:30000}).toBe(mode)
    await waitMode('preview')
    await expect.poll(()=>member.evaluate(async grantId=>
      (await fetch('/media-shares/v1/grants/'+grantId,{headers:{Accept:'application/json'}})).status,fullId)).toBe(410)
    await expect(incomingViewer).toBeHidden({timeout:15000})
    await expect(fullRow).toHaveCount(0,{timeout:20000})
    await owner.goto('/browser?assignmentId='+id)
    await expect(row).toBeVisible({timeout:30000})
    await row.getByTestId('browser-file-menu-toggle').click()
    await owner.getByTestId('browser-media-share-action').click()
    await sheet.locator('#media-share-peer-id').fill(peer.id)
    await sheet.getByRole('button',{name:'Проверить получателя медиа'}).click()
    const previewAction=sheet.getByTestId('media-send-assignment-preview')
    await expect(previewAction).toBeEnabled({timeout:30000})
    await expect(fullAction).toBeDisabled()
    owner.once('dialog',d=>d.accept())
    await previewAction.click()
    await expect(sheet.getByText('Доступ к превью подтверждён сервером.',{exact:true})).toBeVisible({timeout:45000})
    const grant=await owner.evaluate(async({original,peerId})=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const m=await import('/src/features/media/application/media-outbox.ts')
      const rows=await m.listLocalMedia()
      const outgoing=(await g.listOutgoingMediaGrants()).find(x=>x.recipientAccountId===peerId&&JSON.parse(x.contract).scope==='preview_read')!
      const source=rows.find(x=>x.mediaId===original)!,preview=rows.find(x=>x.mediaId===outgoing.mediaId)!
      return {mediaId:outgoing.mediaId,grantId:outgoing.id,state:outgoing.state,contract:JSON.parse(outgoing.contract),
        independent:source.contract.wrappedDEK.ciphertext!==preview.contract.wrappedDEK.ciphertext,
        ttlBounded:preview.expiresAt<=source.expiresAt,
        originalChunk:source.contract.chunks[0]!.chunkId}
    },{id,original,peerId:peer.id})
    expect(grant).toMatchObject({state:'sent',independent:true,ttlBounded:true,contract:{
      version:4,scope:'preview_read',sourceMediaId:original,assignmentId:id,
    }})
    expect(grant.mediaId).not.toBe(original)
    const received=await member.evaluate(async grant=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      const result=await g.readReceivedMediaGrant(grant.grantId)
      const image=await createImageBitmap(result.blob)
      const manifest=await fetch('/media/v1/'+grant.contract.sourceMediaId+'/manifests',{headers:{Accept:'application/json'}})
      const chunk=await fetch('/media-shares/v1/grants/'+grant.grantId+'/chunks/'+grant.originalChunk,{headers:{Accept:'application/json'}})
      const output={size:[image.width,image.height],name:result.metadata.fileName,
        description:result.metadata.description??null,tags:result.metadata.tags??[],
        originalManifest:manifest.status,originalChunk:chunk.status}
      image.close()
      return output
    },grant)
    expect(received).toEqual({size:[80,80],name:'preview.jpg',description:null,tags:[],
      originalManifest:404,originalChunk:404})
    await member.reload()
    const previewRow=member.getByTestId('browser-received-'+grant.grantId)
    await expect(previewRow).toBeVisible({timeout:30000})
    await expect(fullRow).toHaveCount(0)
    await previewRow.click()
    await expect(incomingImage).toBeVisible({timeout:30000})
    await expect.poll(()=>incomingImage.evaluate(el=>({w:(el as HTMLImageElement).naturalWidth,h:(el as HTMLImageElement).naturalHeight}))).toEqual({w:80,h:80})
    await expect(incomingViewer.getByText('SECRET metadata')).toHaveCount(0)
    await expect(incomingViewer.getByRole('button',{name:'Скачать'})).toHaveCount(0)
    await owner.goto('/assignments/'+id+'/edit')
    await edit.getByRole('tab',{name:'Правила',exact:true}).click()
    await expect(edit.locator('[name="thumbnailsOnly"]')).toBeChecked()
    await edit.locator('[name="viewAllowed"]').uncheck()
    await owner.getByTestId('assignment-editor-save').click()
    await waitMode('none')
    await expect.poll(()=>member.evaluate(async grantId=>
      (await fetch('/media-shares/v1/grants/'+grantId,{headers:{Accept:'application/json'}})).status,grant.grantId)).toBe(410)
    await expect(incomingViewer).toBeHidden({timeout:15000})
    await expect(previewRow).toHaveCount(0,{timeout:20000})
    await owner.reload()
    await edit.getByRole('tab',{name:'Правила',exact:true}).click()
    await expect(edit.locator('[name="viewAllowed"]')).not.toBeChecked()
    await expect(edit.locator('[name="thumbnailsOnly"]')).toBeHidden()
    await edit.locator('[name="viewAllowed"]').check()
    await owner.getByTestId('assignment-editor-save').click()
    await waitMode('full')
    await expect.poll(()=>member.evaluate(async grantId=>
      (await fetch('/media-shares/v1/grants/'+grantId,{headers:{Accept:'application/json'}})).status,grant.grantId)).toBe(200)
    await owner.evaluate(async({id,peerId})=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const person=(await a.listAssignmentParticipants(id)).find(x=>x.recipientAccountId===peerId)!
      await a.queueAssignmentMemberRemoval(id,person)
      await a.flushAssignmentOutbox()
    },{id,peerId:peer.id})
    await expect.poll(()=>member.evaluate(async grantId=>
      (await fetch('/media-shares/v1/grants/'+grantId,{headers:{Accept:'application/json'}})).status,
      grant.grantId),{timeout:30000}).toBe(410)
  }finally{await a.close();await b.close()}
})
