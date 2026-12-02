import {exchangeReady,openPhotoExchange} from './support/browser-ui'
import {browserControl} from './support/browser-ui'
import { test, expect } from '@playwright/test'

test('P1-09: Free monthly quota accepts three signed creates, rejects fourth without deleting local ciphertext',async({browser})=>{
  const ctx=await browser.newContext()
  const page=await ctx.newPage()
  try{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/assignments')
    await page.getByTestId('assignment-header-more').click()
    await page.getByRole('button',{name:'Настройки заданий',exact:true}).click()
    await expect(page.getByRole('dialog',{name:'Настройки заданий'}))
      .toContainText('0 / 3',{timeout:20000})
    await page.getByRole('button',{name:'Закрыть'}).click()

    // Use genuine encrypted signed Local-First creation and durable outbox,
    // but avoid extra list/refresh requests which would incorrectly test
    // technical 40/min API throttling instead of monthly entitlements.
    for(const count of [1,2,3,4]){
      const outcome=await page.evaluate(async n=>{
        const mod=await import('/src/features/assignments/application/assignment-outbox.ts')
        const id=await mod.queueAssignmentCreation({
          title:n===4?'FOURTH-ENCRYPTED-LOCAL-DRAFT':'Quota test '+n,
          instructions:'Local-First ciphertext',photoGoal:null,
        })
        await mod.flushAssignmentOutbox()
        const op=(await mod.listAssignmentOperations()).find(x=>
          x.kind==='create'&&JSON.parse(x.contract).assignmentId===id)
        return {state:op?.state,lastError:op?.lastError??null}
      },count)
      if(count<=3)expect(outcome).toEqual({state:'sent',lastError:null})
      else expect(outcome).toEqual({state:'conflict',lastError:'api.http_403'})
    }
    await page.reload()
    await page.getByTestId('assignment-header-more').click()
    await page.getByRole('button',{name:'Настройки заданий',exact:true}).click()
    await expect(page.getByRole('dialog',{name:'Настройки заданий'}))
      .toContainText('3 / 3',{timeout:20000})
    await page.getByRole('button',{name:'Закрыть'}).click()
    const rejected=await page.evaluate(async()=>{
      const mod=await import('/src/features/assignments/application/assignment-outbox.ts')
      const [usage,operations,local]=await Promise.all([
        mod.listServerAssignmentUsage(),
        mod.listAssignmentOperations(),mod.listLocalAssignmentDrafts(),
      ])
      const draft=local.find(x=>operations.some(op=>
        op.kind==='create'&&op.state==='conflict'
          &&JSON.parse(op.contract).assignmentId===x.id))
      return {
        used:usage.used,remaining:usage.remaining,
        hasEncryptedDraft:!!draft,
        leakedPlaintext:local.some(x=>JSON.stringify(x).includes(
          'FOURTH-ENCRYPTED-LOCAL-DRAFT')),
      }
    })
    expect(rejected).toEqual({
      used:3,remaining:0,hasEncryptedDraft:true,leakedPlaintext:false,
    })
  }finally{await ctx.close()}
})

test('two browser identities: key-only account, encrypted camera photo, Garage recovery', async ({browser}) => {
  const first = await browser.newContext({permissions:['camera']})
  const deviceA = await first.newPage()
  const second = await browser.newContext()
  const deviceB = await second.newPage()
  try {
    await deviceA.goto('/settings')
    await deviceA.getByRole('button',{name:'Создать ключ'}).click()
    const keyField = deviceA.locator('#generated-key')
    await expect(keyField).toHaveValue(/^PB2\./)
    const recoveryKey=await keyField.inputValue()
    expect(recoveryKey.length).toBeGreaterThan(40)
    await deviceA.getByLabel('Я сохранил ключ восстановления').check()
    await deviceA.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(deviceA.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()

    // The app shell is already loaded. Capture and navigate while the network
    // is genuinely unavailable. There is no Service Worker yet, so this tests
    // local-first interactions, not an unsupported cold offline page reload.
    await first.setOffline(true)
    await deviceA.getByRole('link',{name:'Камера',exact:true}).click()
    await expect(deviceA.locator('video')).toBeVisible()
    await expect.poll(()=>deviceA.locator('video').evaluate(el=>(el as HTMLVideoElement).videoWidth))
      .toBeGreaterThan(0)
    await deviceA.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(deviceA.getByText(/Зашифровано и сохранено локально/)).toBeVisible()
    await deviceA.getByRole('link',{name:'Browser',exact:true}).click()
    await deviceA.getByTestId('browser-tab-personal').click()
    const localPhoto=deviceA.getByTestId(/^browser-row-photo:/)
    await expect(localPhoto).toHaveAttribute('data-sync-state','queued')
    await first.setOffline(false)
    await browserControl(deviceA,'Синхронизировать')
    await deviceA.getByTestId('browser-tab-personal').click()
    await expect(localPhoto).toHaveAttribute('data-sync-state','synced',{timeout:30000})

    // Retrieve the opaque ID through the genuine authenticated endpoint.
    const photoId=await deviceA.evaluate(async()=>{
      const response=await fetch('/photos/v1',{credentials:'same-origin',cache:'no-store'})
      if(!response.ok)throw new Error('cloud.list_unavailable')
      const body=await response.json() as {items:Array<{photoId:string}>}
      return body.items[0]?.photoId
    })
    expect(photoId).toMatch(/^[a-f0-9-]{36}$/)

    // New browser profile has independent IndexedDB and browser session.
    await deviceB.goto('/settings')
    await deviceB.locator('#recovery-key').fill(recoveryKey)
    await deviceB.getByRole('button',{name:'Восстановить',exact:true}).click()
    await expect(deviceB.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await deviceB.goto('/browser')
    await deviceB.getByTestId('browser-tab-personal').click()
    const remotePhoto=deviceB.getByTestId('browser-row-photo:'+photoId)
    await expect(remotePhoto).toBeVisible()
    await remotePhoto.getByTestId('browser-file-menu-toggle').click()
    await deviceB.getByTestId('browser-file-menu-panel').getByRole('link',{name:'Полный просмотр файла '+photoId}).click()
    const image=deviceB.getByTestId('file-viewer-image')
    await expect(image).toBeVisible()
    await expect.poll(()=>image.evaluate(el=>(el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0)

    // Confirm repeated reload never needs the Recovery Key again on a trusted device.
    await deviceB.reload()
    await expect(image).toBeVisible()
    await expect.poll(()=>image.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await deviceB.goto('/browser')
    await deviceB.getByTestId('browser-tab-personal').click()
    await expect(remotePhoto).toBeVisible()

    // A new unrelated anonymous account has no access to the first account's media.
    const third=await browser.newContext()
    const outsider=await third.newPage()
    try {
      await outsider.goto('/settings')
      await outsider.getByRole('button',{name:'Создать ключ'}).click()
      const otherKey=await outsider.locator('#generated-key').inputValue()
      await outsider.getByLabel('Я сохранил ключ восстановления').check()
      await outsider.getByRole('button',{name:'Завершить регистрацию'}).click()
      await expect(outsider.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
      const status=await outsider.evaluate(async id=>
        (await fetch('/photos/v1/'+encodeURIComponent(id)+'/receipt',{credentials:'same-origin'})).status,
      photoId)
      expect(status).toBe(404)
      // No recovery key or other sensitive material is printed in diagnostics.
      void otherKey
    }finally { await third.close() }
  } finally {
    await first.close()
    await second.close()
  }
})


test('P1-03: signed recipient key, manual fingerprint, E2EE grant and revoke',async({browser})=>{
  const recipientContext=await browser.newContext()
  const ownerContext=await browser.newContext({permissions:['camera']})
  const outsiderContext=await browser.newContext()
  const recipient=await recipientContext.newPage()
  const owner=await ownerContext.newPage()
  const outsider=await outsiderContext.newPage()

  async function enroll(page:typeof recipient):Promise<string>{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await expect(page.locator('#generated-key')).toHaveValue(/^PB2\./)
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/settings?section=access')
    const uuid=(await page.locator('.foundation-card code').first().textContent())?.trim()
    expect(uuid).toMatch(/^[a-f0-9-]{36}$/)
    await page.goto('/browser')
    await exchangeReady(page)
    return uuid!
  }

  try{
    const recipientId=await enroll(recipient)
    const ownerId=await enroll(owner)

    await owner.getByRole('navigation',{name:'Главная навигация'}).getByRole('link',{name:'Камера',exact:true}).click()
    await expect.poll(()=>owner.locator('video').evaluate(el=>(el as HTMLVideoElement).videoWidth))
      .toBeGreaterThan(0)
    await owner.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(owner.getByText(/Зашифровано и сохранено локально/)).toBeVisible()
    await owner.getByRole('link',{name:'Browser',exact:true}).click()
    await browserControl(owner,'Синхронизировать')
    await owner.getByTestId('browser-tab-personal').click()
    await expect(owner.getByTestId(/^browser-row-photo:/)).toHaveAttribute('data-sync-state','synced',{timeout:30000})

    // First-contact safety verification is explicit; there is no silent TOFU.
    await openPhotoExchange(owner)
    await owner.locator('#recipient-account-id').fill(recipientId)
    await owner.getByRole('button',{name:'Проверить ключ'}).click()
    await expect(owner.getByText('Отпечаток получателя',{exact:true})).toBeVisible()
    await owner.getByLabel('Я сверил отпечаток получателя').check()
    await owner.getByRole('button',{name:'Подтвердить отпечаток',exact:true}).click()
    await expect(owner.getByText('Ключ получателя подтверждён')).toBeVisible()
    // Grant construction must remain local-first after the peer's fingerprint
    // has been explicitly pinned. Outbox stores encrypted key envelopes only.
    await ownerContext.setOffline(true)
    await owner.getByRole('button',{name:'Передать',exact:true}).first().click()
    await expect(owner.getByText(/ · queued/).first()).toBeVisible()
    await ownerContext.setOffline(false)
    await owner.reload() // IndexedDB outbox survives a normal online reload.
    await openPhotoExchange(owner)
    await expect(owner.getByText(/ · sent/).first()).toBeVisible({timeout:30000})

    await openPhotoExchange(recipient)
    await recipient.getByRole('button',{name:'Обновить полученные'}).click()
    await expect(recipient.getByRole('button',{name:'Ключ отправителя'})).toBeVisible()
    await recipient.getByRole('button',{name:'Ключ отправителя'}).click()
    await expect(recipient.getByText('Отпечаток отправителя',{exact:true})).toBeVisible()
    await recipient.getByLabel('Я сверил отпечаток отправителя').check()
    await recipient.getByRole('button',{name:'Подтвердить отправителя'}).click()
    await recipient.getByRole('button',{name:'Открыть полученное'}).click()
    const decrypted=recipient.getByTestId('browser-preview').locator('img')
    await expect(decrypted).toBeVisible()
    await expect.poll(()=>decrypted.evaluate(el=>(el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0)

    const grantId=await recipient.evaluate(async()=>{
      const response=await fetch('/shares/v1/received',{credentials:'same-origin'})
      if(!response.ok)throw Error('grant list unavailable')
      const data=await response.json() as {items:Array<{grantId:string}>}
      return data.items[0]?.grantId
    })
    expect(grantId).toMatch(/^[a-f0-9-]{36}$/)

    await enroll(outsider)
    const outsiderStatus=await outsider.evaluate(async(id)=>
      (await fetch('/shares/v1/grants/'+id,{credentials:'same-origin'})).status,grantId)
    expect(outsiderStatus).toBe(404)

    await owner.getByRole('button',{name:'Отозвать'}).click()
    await expect(owner.getByText('Дальнейшее серверное чтение отозвано')).toBeVisible()
    const denied=await recipient.evaluate(async(id)=>
      (await fetch('/shares/v1/grants/'+id,{credentials:'same-origin'})).status,grantId)
    expect(denied).toBe(410)
    // The existing decrypted copy is not retroactively erased.
    await expect(decrypted).toBeVisible()
    // Do not log or expose Recovery Keys, raw DEKs, or S3 access secrets.
    void ownerId
  }finally{
    await recipientContext.close()
    await ownerContext.close()
    await outsiderContext.close()
  }
})


test('P1-04: A creates encrypted assignment, B accepts and submits a photo grant, A decrypts',async({browser})=>{
  test.setTimeout(120_000)
  const ownerCtx=await browser.newContext()
  const contributorCtx=await browser.newContext({permissions:['camera']})
  const outsiderCtx=await browser.newContext()
  const A=await ownerCtx.newPage()
  const B=await contributorCtx.newPage()
  const C=await outsiderCtx.newPage()

  async function register(page:typeof A):Promise<string>{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await expect(page.locator('#generated-key')).toHaveValue(/^PB2\./)
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/settings?section=access')
    const id=(await page.locator('.foundation-card code').first().textContent())?.trim()??''
    expect(id).toMatch(/^[a-f0-9-]{36}$/)
    await page.goto('/browser')
    await exchangeReady(page)
    return id
  }
  try{
    const AId=await register(A)
    const BId=await register(B)

    // Test operator represents the explicit out-of-band fingerprint check;
    // production UI MUST NOT silently pin first-contact keys.
    await A.evaluate(async id=>{
      const modulePath='/src/features/sharing/key-directory.ts'
      const m=await import(modulePath)
      const {directory}=await m.inspectPeer(id)
      await m.confirmPeer(id,directory.safetyFingerprint)
    },BId)
    await B.evaluate(async id=>{
      const modulePath='/src/features/sharing/key-directory.ts'
      const m=await import(modulePath)
      const {directory}=await m.inspectPeer(id)
      await m.confirmPeer(id,directory.safetyFingerprint)
    },AId)

    const assignmentId=await A.evaluate(async()=>{
      const modulePath='/src/features/assignments/application/assignment-outbox.ts'
      const m=await import(modulePath)
      const id=await m.queueAssignmentCreation({
        title:'Thirty private photos',
        instructions:'Capture 30 encrypted photographs',
        photoGoal:30,
      })
      await m.flushAssignmentOutbox()
      const local=(await m.listLocalAssignmentDrafts()).find((a:{id:string})=>a.id===id)
      if(local?.state!=='sent')throw new Error('assignment.create_unconfirmed')
      return id
    })
    expect(assignmentId).toMatch(/^[a-f0-9-]{36}$/)
    await A.evaluate(async({assignmentId,recipientId})=>{
      const modulePath='/src/features/assignments/application/assignment-outbox.ts'
      const m=await import(modulePath)
      await m.queueAssignmentInvitation(assignmentId,recipientId)
      await m.flushAssignmentOutbox()
      const ops=await m.listAssignmentOperations()
      if(!ops.some((o:{kind:string;state:string})=>o.kind==='invite'&&o.state==='sent'))
        throw new Error('assignment.invite_not_confirmed')
    },{assignmentId,recipientId:BId})

    const title=await B.evaluate(async({assignmentId,ownerId})=>{
      const modulePath='/src/features/assignments/application/assignment-outbox.ts'
      const cryptoPath='/src/features/assignments/infrastructure/assignment-crypto.ts'
      const keysPath='/src/features/sharing/key-directory.ts'
      const m=await import(modulePath)
      const cryptoModule=await import(cryptoPath)
      const keys=await import(keysPath)
      const invite=(await m.listAssignmentInvites()).find((a:{assignmentId:string})=>a.assignmentId===assignmentId)
      if(!invite)throw Error('assignment.invite_missing')
      await m.verifyAssignmentInvite(invite)
      await m.queueAssignmentAcceptance(invite)
      await m.flushAssignmentOutbox()
      const listing=(await m.listServerAssignments()).items.find((a:{assignmentId:string})=>a.assignmentId===assignmentId)
      if(!listing)throw Error('assignment.not_visible_after_accept')
      const contract=JSON.parse(invite.contract)
      const own=await keys.ensureOwnExchangeKey()
      const details=await cryptoModule.openRecipientAssignment(own.privateKey,{
        assignmentId,inviteId:invite.inviteId,ownerAccountId:ownerId,
        recipientAccountId:own.directory.accountId,
        role:'contributor',expiresAt:invite.expiresAt,
      },contract.envelope,listing.privateEnvelope)
      return details.title
    },{assignmentId,ownerId:AId})
    expect(title).toBe('Thirty private photos')

    // B captures without network; no plaintext or photo stored in device gallery.
    await contributorCtx.setOffline(true)
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Камера',exact:true}).click()
    await expect.poll(()=>B.locator('video').evaluate(el=>(el as HTMLVideoElement).videoWidth))
      .toBeGreaterThan(0)
    await B.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(B.getByText(/Зашифровано и сохранено локально/)).toBeVisible()
    await contributorCtx.setOffline(false)
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Browser',exact:true}).click()
    await browserControl(B,'Синхронизировать')
    await expect(B.locator('[data-testid^="browser-row-photo:"]').first())
      .toHaveAttribute('data-sync-state','synced',{timeout:30000})

    const {grantId,photoId}=await B.evaluate(async recipientId=>{
      const photosPath='/src/features/photo-sync/application/p1-photo.ts'
      const sharePath='/src/features/sharing/grant-flow.ts'
      const photos=await import(photosPath)
      const share=await import(sharePath)
      const photo=(await photos.listLocalPhotos()).find((p:{state:string})=>p.state==='synced')
      if(!photo)throw new Error('assignment.no_synced_photo')
      const grantId=await share.queueRecipientGrant(photo.photoId,recipientId)
      await share.flushRecipientGrants()
      const grant=(await share.listOutgoingGrants()).find((g:{id:string})=>g.id===grantId)
      if(grant?.state!=='sent')throw new Error('assignment.photo_grant_unconfirmed')
      return {grantId,photoId:photo.photoId}
    },AId)
    await B.evaluate(async({assignmentId,grantId,photoId})=>{
      const modulePath='/src/features/assignments/application/assignment-outbox.ts'
      const m=await import(modulePath)
      await m.queueAssignmentSubmission(assignmentId,photoId,grantId)
      await m.flushAssignmentOutbox()
      if(!(await m.listAssignmentOperations()).some(
        (o:{kind:string;state:string})=>o.kind==='submit'&&o.state==='sent'))
        throw new Error('assignment.submit_unconfirmed')
    },{assignmentId,grantId,photoId})

    const submission=await A.evaluate(async id=>{
      const modulePath='/src/features/assignments/application/assignment-outbox.ts'
      const sharePath='/src/features/sharing/grant-flow.ts'
      const m=await import(modulePath)
      const shared=await import(sharePath)
      const items=await m.listAssignmentSubmissions(id)
      if(items.length!==1)throw new Error('assignment.submission_count_mismatch')
      const blob=await shared.readReceivedPhoto(items[0].photoGrantId)
      if(blob.size<128)throw new Error('assignment.decryption_failed')
      return items[0]
    },assignmentId)
    expect(submission.photoId).toBe(photoId)
    expect(submission.photoGrantId).toBe(grantId)

    await register(C)
    const unauthorized=await C.evaluate(async id=>{
      const r=await fetch('/assignments/v1/'+id+'/submissions',{credentials:'same-origin'})
      return r.status
    },assignmentId)
    expect(unauthorized).toBe(404)

    await B.evaluate(async id=>{
      const sharePath='/src/features/sharing/grant-flow.ts'
      const share=await import(sharePath)
      await share.revokeOutgoingGrant(id)
    },grantId)
    const afterRevoke=await A.evaluate(async id=>{
      const modulePath='/src/features/assignments/application/assignment-outbox.ts'
      const m=await import(modulePath)
      return (await m.listAssignmentSubmissions(id)).length
    },assignmentId)
    expect(afterRevoke).toBe(0)
  }finally{
    await ownerCtx.close()
    await contributorCtx.close()
    await outsiderCtx.close()
  }
})


test('P1-04: real assignment UI creates, invites, accepts and delivers encrypted photo',async({browser})=>{
  test.setTimeout(150_000)
  const aCtx=await browser.newContext()
  const bCtx=await browser.newContext({
    permissions:['camera','geolocation'],
    geolocation:{latitude:41.647849,longitude:41.639411,accuracy:6},
  })
  const A=await aCtx.newPage(),B=await bCtx.newPage()
  async function enroll(page:typeof A):Promise<string>{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/settings?section=access')
    const id=(await page.locator('.foundation-card code').first().textContent())?.trim()??''
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    await page.goto('/browser')
    await exchangeReady(page)
    return id
  }
  try{
    const aId=await enroll(A)
    const bId=await enroll(B)

    await A.goto('/assignments')
    await A.getByRole('button',{name:'Новое задание',exact:true}).click()
    await A.locator('#assignment-title').fill('Thirty camera images')
    await A.locator('#assignment-instructions').fill('Send encrypted photos')
    await A.getByRole('tab',{name:'Файлы',exact:true}).click()
    await A.locator('#assignment-goal').fill('30')
    await A.getByTestId('assignment-editor-save').click()
    const assignmentId=await A.evaluate(async()=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      const row=(await m.listLocalAssignmentDrafts()).at(-1)
      if(!row)throw Error('qa.photo_assignment_not_durable')
      await m.flushAssignmentOutbox()
      return row.id
    })
    expect(assignmentId).toMatch(/^[0-9a-f-]{36}$/)
    // Regression: identity proof can replace the Session object without an
    // account/device change. That must not wipe the selected assignment.
    await A.evaluate(async()=>{
      const identity=await import('/src/features/identity/application/session.ts')
      const current=identity.requireSession()
      identity.activeSession.value={...current,online:true}
      // Local-first resume MAY legally return an offline session if the
      // browser's cookie/proof was not authenticated. Before asserting a
      // real protected 200, explicitly complete the existing signed device
      // proof (no mocks, local-only online flag or API bypass).
      await identity.resumeExistingDevice()
      await identity.reauthenticate()
    })
    // Explicitly assert the real API session, not merely client online=true.
    await expect.poll(()=>A.evaluate(async()=>{
      const result=await fetch('/identity/v2/me',{credentials:'same-origin'})
      return result.status
    }),{timeout:20000}).toBe(200)
    await A.goto('/assignments/'+assignmentId+'/edit')
    await A.getByRole('tab',{name:'Участники'}).click()
    await A.getByRole('button',{name:/Добавить участника/}).click()
    const invite=A.getByRole('dialog',{name:'Добавить участника'})
    await invite.locator('#editor-recipient-id').fill(bId)
    await invite.getByRole('button',{name:'Проверить ключ исполнителя'}).click()
    await invite.getByLabel('Я независимо сверил отпечаток').check()
    await invite.getByRole('button',{name:'Подтвердить ключ'}).click()
    await invite.getByRole('button',{name:'Отправить подписанное приглашение'}).click()
    await A.evaluate(async()=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      await m.flushAssignmentOutbox()
    })

    await B.goto('/assignments')
    await expect(B.getByText('Приглашения',{exact:true})).toBeVisible()
    await B.getByRole('button',{name:'Ключ владельца'}).click()
    await expect(B.getByText('Отпечаток владельца задания')).toBeVisible()
    await B.getByLabel('Я сверил отпечаток владельца').check()
    await B.getByRole('button',{name:'Подтвердить владельца'}).click()
    await B.getByRole('button',{name:'Принять задание'}).click()
    await expect(B.getByTestId('assignment-card-'+assignmentId).locator('.task-title'))
      .toBeVisible({timeout:20000})

    // navigator.onLine can be true during an actual API outage. A degraded
    // online refresh must retain only previously verified private ciphertext
    // and explicitly mark server authority/receipts as stale.
    await B.route('**/assignments/v1',route=>route.fulfill({
      status:503,contentType:'application/json',body:'{"error":"synthetic outage"}',
    }))
    await B.route('**/assignments/v1/invites/received',route=>route.fulfill({
      status:503,contentType:'application/json',body:'{"error":"synthetic outage"}',
    }))
    await B.route('**/shares/v1/keys/*',route=>route.fulfill({
      status:503,contentType:'application/json',body:'{"error":"synthetic key-directory outage"}',
    }))
    await B.reload()
    await expect(B.getByTestId('assignment-card-'+assignmentId).locator('.task-title'))
      .toBeVisible()
    // Even with the key directory unavailable, a cached owner-signed policy
    // can bind a local-only camera capture. The server will validate later.
    const outageBinding=await B.evaluate(async id=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      return m.signedCaptureBinding(id)
    },assignmentId)
    expect(outageBinding.policyHash).toMatch(/^[0-9a-f]{64}$/)
    await B.unroute('**/assignments/v1')
    await B.unroute('**/assignments/v1/invites/received')
    await B.unroute('**/shares/v1/keys/*')

    // Verify assignment policy while online and cache its signed snapshot.
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Камера',exact:true}).click()
    if(!await B.getByTestId('camera-assignment-panel').isVisible())await B.getByTestId('camera-open-assignment').click()
    await expect(B.locator('#camera-assignment option[value="'+assignmentId+'"]'))
      .toHaveCount(1,{timeout:20000})
    await B.locator('#camera-assignment').selectOption(assignmentId)
    await B.locator('#camera-category').selectOption('custom')
    const cameraCategory='Репортаж'
    await B.getByLabel('Название категории').fill(cameraCategory)
    await B.locator('#camera-description').fill('PRIVATE-E2E-METADATA-NOT-FOR-SERVER')
    await B.getByTestId('camera-sheet-close').click()
    await B.getByTestId('camera-gps-pill').click()
    await B.getByTestId('camera-gps-locate').click()
    await expect(B.getByTestId('camera-gps-settings-status'))
      .toContainText('±',{timeout:12000})
    await B.getByTestId('camera-sheet-close').click()
    await expect(B.getByTestId('camera-gps-pill')).toContainText('GPS ±')
    // Camera captures after network loss, using the independently verified
    // signed policy and durable encrypted v2 photo contract.
    await bCtx.setOffline(true)
    await expect.poll(()=>B.locator('video').evaluate(el=>(el as HTMLVideoElement).videoWidth))
      .toBeGreaterThan(0)
    await B.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(B.getByText(/Зашифровано и сохранено локально/)).toBeVisible()
    const captured=await B.evaluate(async()=>{
      const photos=await import('/src/features/photo-sync/application/p1-photo.ts')
      const [row]=await photos.listLocalPhotos()
      if(!row)throw new Error('capture.not_local')
      const parsed=JSON.parse(photos.signedPhotoContract(row))
      const encrypted=JSON.stringify(row)+photos.signedPhotoContract(row)
      const metadata=await photos.readLocalPhotoMetadata(row.photoId)
      return {
        photoId:row.photoId,
        assignmentId:row.capture?.assignmentId,policyHash:row.capture?.policyHash,
        version:parsed.version,signedCapture:parsed.capture,
        metadata,
        plaintextLeaked:encrypted.includes('PRIVATE-E2E-METADATA-NOT-FOR-SERVER')
          ||encrypted.includes('41.647849'),
      }
    })
    expect(captured.plaintextLeaked).toBe(false)
    expect(captured.metadata.category).toBe(cameraCategory)
    expect(captured.metadata.description).toBe('PRIVATE-E2E-METADATA-NOT-FOR-SERVER')
    expect(captured.metadata.gps.latitude).toBe(41.647849)
    expect(captured.metadata.gps.longitude).toBe(41.639411)
    expect(captured.assignmentId).toBe(assignmentId)
    expect(captured.version).toBe(2)
    expect(captured.policyHash).toMatch(/^[0-9a-f]{64}$/)
    expect(captured.signedCapture.assignmentId).toBe(assignmentId)

    // Warm SPA navigation must work without HTTP after a previously accepted
    // signed assignment was cached. This is NOT a cold offline document reload.
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Задания',exact:true}).click()
    const offlineCard=B.getByTestId('assignment-card-'+assignmentId)
    await expect(offlineCard.locator('.task-title')).toContainText('Thirty camera images')
    await offlineCard.locator('.task-title').click()
    await B.getByRole('button',{name:'Открыть задание',exact:true}).click()
    await B.getByRole('button',{name:'Участники и материалы',exact:true}).click()
    await expect(B.getByText('Локально ожидают отправки: 1 · не включены в прогресс'))
      .toBeVisible()

    // Owner changes the goal AFTER B's offline capture but BEFORE B can
    // reserve it. Revision 1 ciphertext must remain valid historically.
    await A.goto('/assignments')
    const ownerCard=A.getByTestId('assignment-card-'+assignmentId)
    await ownerCard.locator('.task-title').click()
    await A.getByRole('button',{name:'Открыть задание',exact:true}).click()
    await A.getByRole('button',{name:'Участники и материалы',exact:true}).click()
    await A.locator('#assignment-edited-goal').fill('45')
    await A.getByRole('button',{name:'Подписать новые правила'}).click()
    await expect(A.getByText('Версия правил: 2')).toBeVisible({timeout:20000})
    await bCtx.setOffline(false)
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Browser',exact:true}).click()
    await browserControl(B,'Синхронизировать')
    await expect.poll(()=>B.evaluate(async photoId=>{
      const photos=await import('/src/features/photo-sync/application/p1-photo.ts')
      return (await photos.listLocalPhotos()).find(row=>row.photoId===photoId)?.state
    },captured.photoId),{timeout:30000}).toBe('synced')
    const cloudMetadata=await B.evaluate(async photoId=>{
      const photos=await import('/src/features/photo-sync/application/p1-photo.ts')
      return photos.readCloudPhotoMetadata(photoId)
    },captured.photoId)
    expect(cloudMetadata.description).toBe('PRIVATE-E2E-METADATA-NOT-FOR-SERVER')
    expect(cloudMetadata.gps.longitude).toBe(41.639411)
    expect(cloudMetadata.category).toBe(cameraCategory)
    await B.goto('/assignments')
    await B.getByTestId('assignment-card-'+assignmentId).locator('.task-title').click()
    await B.getByRole('button',{name:'Открыть задание',exact:true}).click()
    await B.getByRole('button',{name:'Участники и материалы',exact:true}).click()
    await B.getByRole('button',{name:'Проверить ключ владельца'}).click()
    await expect(B.getByText('Владелец подтверждён')).toBeVisible()
    await expect(B.getByRole('button',{name:'Отправить в задание'}).first()).toBeEnabled()
    await B.getByRole('button',{name:'Отправить в задание'}).first().click()
    await expect.poll(()=>B.evaluate(async()=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      await m.flushAssignmentOutbox()
      return (await m.listAssignmentOperations()).filter(op=>op.kind==='submit'&&op.state==='sent').length
    }),{timeout:40000}).toBe(1)

    // Prove server acknowledgement and owner-side E2EE decryption. The
    // encrypted metadata remains private while the historical signed policy
    // revision continues to authorize this already captured photograph.
    const delivered=await A.evaluate(async id=>{
      const assignments=await import('/src/features/assignments/application/assignment-outbox.ts')
      const sharing=await import('/src/features/sharing/grant-flow.ts')
      const submissions=await assignments.listAssignmentSubmissions(id)
      if(submissions.length!==1)throw Error('qa.assignment_submission_count')
      const image=await sharing.readReceivedPhoto(submissions[0].photoGrantId)
      const server=(await assignments.listServerAssignments()).items.find(row=>row.assignmentId===id)
      return {photoId:submissions[0].photoId,size:image.size,
        confirmed:server?.confirmedPhotoCount}
    },assignmentId)
    expect(delivered).toEqual({photoId:captured.photoId,size:expect.any(Number),confirmed:1})
    expect(delivered.size).toBeGreaterThan(128)

    void aId
  } finally { await aCtx.close();await bCtx.close() }
})
