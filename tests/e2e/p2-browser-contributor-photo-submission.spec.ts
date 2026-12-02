import {exchangeReady} from './support/browser-ui'
import {test,expect} from '@playwright/test'

// Hard route navigation mounts Vue before the asynchronous verified login proof.
// This QA gate checks the SAME locally unsealed device and genuine server auth.
// A locked, revoked, wrong-account or persistently offline device must NOT pass.
async function awaitVerifiedSubmissionSession(
  page:import('@playwright/test').Page,
  expected:{accountId:string;deviceId:string},
):Promise<void>{
  await expect.poll(()=>page.evaluate(async expected=>{
    const auth=await import('/src/features/identity/application/session.ts')
    const current=auth.activeSession.value
    if(!current)return 'device-unsealing'
    if(current.accountId!==expected.accountId||current.deviceId!==expected.deviceId)
      throw Error('qa408.wrong_local_account_or_device')
    if(!current.online)return 'signed-login-pending'
    const response=await fetch('/identity/v2/me',{
      credentials:'same-origin',cache:'no-store',
    })
    if(!response.ok)return 'server-session-'+response.status
    const proof=await response.json() as {accountId:string;deviceId:string}
    if(proof.accountId!==expected.accountId||proof.deviceId!==expected.deviceId)
      throw Error('qa408.wrong_server_account_or_device')
    return 'verified'
  },expected),{timeout:30000}).toBe('verified')
}

test('P2 contributor: signed imported Photo MediaFile receipt requires scoped E2EE, owner decrypt and revoke',async({browser})=>{
  test.setTimeout(210000)
  const ownerCtx=await browser.newContext()
  const contributorCtx=await browser.newContext()
  const owner=await ownerCtx.newPage()
  const contributor=await contributorCtx.newPage()
  async function enroll(page:typeof owner):Promise<{accountId:string;deviceId:string}>{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    const identity=await page.evaluate(async()=>{
      const auth=await import('/src/features/identity/application/session.ts')
      const current=auth.requireSession()
      if(!current.online)throw Error('qa408.initial_login_not_proven')
      return {accountId:current.accountId,deviceId:current.deviceId}
    })
    await page.goto('/browser')
    await exchangeReady(page,25000)
    await awaitVerifiedSubmissionSession(page,identity)
    return identity
  }
  try{
    const ownerIdentity=await enroll(owner)
    const contributorIdentity=await enroll(contributor)
    const ownerId=ownerIdentity.accountId
    const contributorId=contributorIdentity.accountId
    const imported=await contributor.evaluate(async()=>{
      const canvas=document.createElement('canvas')
      canvas.width=160;canvas.height=110
      const ctx=canvas.getContext('2d')!
      ctx.fillStyle='#c82329';ctx.fillRect(0,0,160,110)
      ctx.fillStyle='#202bc8';ctx.fillRect(12,13,30,26)
      const blob=await new Promise<Blob>((resolve,reject)=>{
        canvas.toBlob(x=>x?resolve(x):reject(Error('jpeg_failed')),
          'image/jpeg',0.95)
      })
      const media=await import('/src/features/media/application/media-outbox.ts')
      const mediaId=await media.enqueueEncryptedMedia(
        new File([blob],'P2-CONTRIBUTOR-PRIVATE-ORIGINAL.jpg',{type:'image/jpeg'}),
        undefined,{
          category:'Photo report',description:'Personal imported P2 photo',
          tags:['submission-only'],
        })
      await media.synchronizeMedia()
      return {mediaId,plainBytes:blob.size}
    })
    await expect.poll(()=>contributor.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.state
    },imported.mediaId),{timeout:30000}).toBe('synced')

    await owner.goto('/assignments')
    await awaitVerifiedSubmissionSession(owner,ownerIdentity)
    await owner.getByRole('button',{name:'Новое задание',exact:true}).click()
    await owner.locator('#assignment-title')
      .fill('Signed P2 imported photo assignment')
    await owner.locator('#assignment-instructions')
      .fill('Explicit participant consent, not verified camera capture')
    await owner.getByTestId('assignment-editor-save').click()
    const assignmentId=await owner.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const row=(await a.listLocalAssignmentDrafts()).at(-1)
      if(!row)throw Error('qa408.assignment_not_durable')
      return row.id
    })
    await owner.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
    })
    expect(assignmentId).toMatch(/^[0-9a-f-]{36}$/)

    // A↔B is established by an independently confirmed key fingerprint.
    await owner.goto('/assignments/'+assignmentId+'/edit')
    await awaitVerifiedSubmissionSession(owner,ownerIdentity)
    await expect(owner.getByTestId('fieldwork-assignment-editor')).toBeVisible()
    await owner.getByRole('tab',{name:'Участники'}).click()
    await owner.getByRole('button',{name:/Добавить участника/}).click()
    const inviteSheet=owner.getByRole('dialog',{name:'Добавить участника'})
    await inviteSheet.locator('#editor-recipient-id').fill(contributorId)
    await inviteSheet.getByRole('button',{name:'Проверить ключ исполнителя'}).click()
    await inviteSheet.getByLabel('Я независимо сверил отпечаток').check()
    await inviteSheet.getByRole('button',{name:'Подтвердить ключ'}).click()
    await inviteSheet.getByRole('button',{name:'Отправить подписанное приглашение'})
      .click()
    await expect(owner.getByText(/Подписанное приглашение в очереди:/))
      .toBeVisible({timeout:20000})
    await owner.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
    })

    await contributor.goto('/assignments')
    await awaitVerifiedSubmissionSession(contributor,contributorIdentity)
    await expect(contributor.getByText('Приглашения',{exact:true})).toBeVisible()
    await contributor.getByRole('button',{name:'Ключ владельца'}).click()
    await contributor.getByLabel('Я сверил отпечаток владельца').check()
    await contributor.getByRole('button',{name:'Подтвердить владельца'}).click()
    await contributor.getByRole('button',{name:'Принять задание'}).click()
    await expect.poll(()=>contributor.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      return (await a.listAssignmentOperations()).filter(x=>x.kind==='accept'
        &&JSON.parse(x.contract).assignmentId===id).at(-1)?.state
    },assignmentId),{timeout:45000}).toBe('sent')
    await contributor.getByTestId('assignment-card-'+assignmentId)
      .locator('.task-title').click()
    await contributor.getByRole('button',{name:'Открыть задание',exact:true}).click()
    await contributor.getByRole('button',{name:'Участники и материалы',exact:true}).click()
    await contributor.getByRole('button',{name:'Проверить ключ владельца'}).click()
    await expect(contributor.getByText('Владелец подтверждён')).toBeVisible()

    const mediaRow=contributor.locator('.photo-row')
      .filter({hasText:imported.mediaId.slice(0,8)})
    await expect(mediaRow).toContainText('Фото P2')
    await expect(mediaRow).toContainText('Личный медиафайл')
    contributor.once('dialog',d=>d.accept())
    await mediaRow.getByRole('button',{name:'Отправить медиа в задание'}).click()
    await expect.poll(()=>contributor.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const sent=(await a.listAssignmentOperations())
        .filter(x=>x.kind==='media-submit'&&x.state==='sent')
      return sent.length
    }),{timeout:40000}).toBe(1)

    const signed=await contributor.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const ops=await a.listAssignmentOperations()
      const receipt=ops.find(x=>x.kind==='media-submit'&&x.state==='sent')!
      const d=JSON.parse(receipt.contract)
      const g=await import('/src/features/media/application/media-grants.ts')
      const grants=await g.listOutgoingMediaGrants()
      const grant=grants.find(x=>x.id===d.mediaGrantId)!
      return {receipt:d,grant:JSON.parse(grant.contract),grantState:grant.state,
        privateLeak:JSON.stringify(grant).includes('submission-only')}
    },assignmentId)
    expect(signed).toMatchObject({
      receipt:{version:3,assignmentId,mediaId:imported.mediaId,
        kind:'photo',contributorAccountId:contributorId},
      grant:{version:2,scope:'read',assignmentId,
        mediaId:imported.mediaId,recipientAccountId:ownerId},
      grantState:'sent',privateLeak:false,
    })
    expect(signed.receipt.captureContract).toBeUndefined()
    expect(signed.receipt.captureSignature).toBeUndefined()

    await owner.goto('/assignments')
    await awaitVerifiedSubmissionSession(owner,ownerIdentity)
    // Contributor's HTTP 201 is not proof the owner can read the signed
    // receipt. First assert real owner-scoped HTTP readback, no mock ACK.
    const serverReceipt=await owner.evaluate(async id=>{
      const response=await fetch('/assignments/v1/'+id+'/media-submissions',{
        credentials:'same-origin',cache:'no-store',
      })
      if(!response.ok)return {status:response.status,count:-1}
      const data=await response.json() as {items:unknown[]}
      return {status:response.status,count:data.items.length}
    },assignmentId)
    expect(serverReceipt).toEqual({status:200,count:1})
    await owner.getByTestId('assignment-card-'+assignmentId)
      .locator('.task-title').click()
    await owner.getByRole('button',{name:'Открыть задание',exact:true}).click()
    await owner.getByRole('button',{name:'Участники и материалы',exact:true}).click()
    // A silently skipped refresh is now an explicit failure: unlike a toast,
    // an actual authenticated endpoint response proves the request ran.
    const [mediaListResponse]=await Promise.all([
      owner.waitForResponse(response=>response.request().method()==='GET'
        &&new URL(response.url()).pathname
          ==='/assignments/v1/'+assignmentId+'/media-submissions',
        {timeout:20000}),
      owner.getByRole('button',{name:'Обновить материалы'}).click(),
    ])
    expect(mediaListResponse.status()).toBe(200)
    const item=owner.getByTestId('assignment-media-submission')
    await expect(item).toHaveCount(1,{timeout:20000})
    await expect(item).toContainText('Фото P2')
    await expect(item).toContainText('Личный файл · передан вручную')
    const count=await owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const rows=await a.listServerAssignments()
      const selected=rows.items.find(x=>x.assignmentId===id)
      return {photos:selected?.confirmedPhotoCount,
        submissions:(await a.listAssignmentMediaSubmissions(id)).items.map(v=>({
          kind:v.mediaType,captured:v.capturedInAssignment,
        }))}
    },assignmentId)
    expect(count).toEqual({photos:1,
      submissions:[{kind:'photo',captured:false}]})
    await item.getByRole('button',{name:'Открыть медиа задания'}).click()
    await expect(owner.getByTestId('assignment-decrypted-private-metadata'))
      .toContainText('Теги: submission-only',{timeout:30000})
    await expect(owner.getByTestId('assignment-decrypted-private-metadata'))
      .toContainText('Категория: Photo report')

    // Revocation blocks new ciphertext/DEK retrieval, but preserves the
    // contributor's original and does not rewrite private metadata.
    await contributor.evaluate(async grantId=>{
      const g=await import('/src/features/media/application/media-grants.ts')
      await g.revokeMediaGrant(grantId)
    },signed.receipt.mediaGrantId)
    await owner.getByRole('button',{name:'Обновить материалы'}).click()
    await expect(owner.getByTestId('assignment-media-submission')).toHaveCount(0)
    const after=await owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const page=await a.listServerAssignments()
      return page.items.find(x=>x.assignmentId===id)?.confirmedPhotoCount
    },assignmentId)
    expect(after).toBe(0)
    const remains=await contributor.evaluate(async id=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      return (await m.listLocalMedia()).find(x=>x.mediaId===id)?.state
    },imported.mediaId)
    expect(remains).toBe('synced')
  }finally{
    await ownerCtx.close()
    await contributorCtx.close()
  }
})
