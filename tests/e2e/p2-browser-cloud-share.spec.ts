import {test,expect,type Page} from '@playwright/test'
test('Cloud-only P2 grant after device recovery shares manifest keys without fetching original data',async({browser})=>{
  test.setTimeout(150000)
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
  }finally{await Promise.all(contexts.map(c=>c.close()))}
})
