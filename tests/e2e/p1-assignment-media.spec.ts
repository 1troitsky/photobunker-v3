import {expect,test,type Page} from '@playwright/test'
import {exchangeReady} from './support/browser-ui'

type Identity={accountId:string;deviceId:string}

async function enroll(page:Page):Promise<Identity>{
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator(
    '[data-testid="shell-status-link"][data-session-state="online"]',
  )).toBeVisible()
  const identity=await page.evaluate(async()=>{
    const m=await import('/src/features/identity/application/session.ts')
    const current=m.requireSession()
    if(!current.online)throw Error('qa.p1_media_login_unproved')
    return {accountId:current.accountId,deviceId:current.deviceId}
  })
  await page.goto('/browser')
  await exchangeReady(page,25_000)
  return identity
}

async function waitForIdentity(page:Page,expected:Identity):Promise<void>{
  await expect.poll(()=>page.evaluate(async wanted=>{
    const {activeSession}=await import('/src/features/identity/application/session.ts')
    const current=activeSession.value
    if(current&&(current.accountId!==wanted.accountId
      ||current.deviceId!==wanted.deviceId))throw Error('qa.p1_media_wrong_identity')
    return current?.online===true
  },expected),{timeout:30_000}).toBe(true)
}

test('P1-13: owner-signed video/audio policy, fingerprint-confirmed contributor grants and server-authoritative assignment receipts',async({browser})=>{
  test.setTimeout(240_000)
  const ownerContext=await browser.newContext()
  const contributorContext=await browser.newContext()
  const owner=await ownerContext.newPage()
  const contributor=await contributorContext.newPage()
  try{
    const ownerIdentity=await enroll(owner)
    const contributorIdentity=await enroll(contributor)

    const mediaIds=await contributor.evaluate(async()=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      const audio=await m.enqueueEncryptedMedia(new File([
        new Uint8Array(8192).fill(0x31),
      ],'ASSIGNMENT-PRIVATE-AUDIO.wav',{type:'audio/wav'}))
      const video=await m.enqueueEncryptedMedia(new File([
        new Uint8Array(12288).fill(0x52),
      ],'ASSIGNMENT-PRIVATE-VIDEO.webm',{type:'video/webm'}))
      await m.synchronizeMedia()
      return {audio,video}
    })
    await expect.poll(()=>contributor.evaluate(async()=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      return (await m.listLocalMedia()).filter(row=>row.state==='synced').length
    }),{timeout:30_000}).toBe(2)

    await owner.goto('/assignments')
    await waitForIdentity(owner,ownerIdentity)
    await owner.getByRole('button',{name:'Новое задание',exact:true}).click()
    await owner.locator('#assignment-title').fill('Media v3 opt-in assignment')
    await owner.locator('#assignment-instructions').fill('Signed E2EE video and audio')
    await owner.getByRole('tab',{name:'Файлы',exact:true}).click()
    await owner.locator('#assignment-create-video').check()
    await owner.locator('#assignment-create-video-goal').fill('2')
    await owner.locator('#assignment-create-audio').check()
    await owner.locator('#assignment-create-audio-goal').fill('1')
    await owner.getByTestId('assignment-editor-save').click()

    const assignmentId=await owner.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const policy=(await a.listAssignmentOperations()).find(operation=>{
        if(operation.kind!=='policy')return false
        const body=JSON.parse(operation.contract)
        return body.videoGoal===2&&body.audioGoal===1
      })
      if(!policy)throw Error('qa.p1_media_policy_not_durable')
      await a.flushAssignmentOutbox()
      return JSON.parse(policy.contract).assignmentId as string
    })
    expect(assignmentId).toMatch(/^[0-9a-f-]{36}$/)
    await expect.poll(()=>owner.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      const row=(await a.listAllServerAssignments())
        .find(item=>item.assignmentId===id)
      if(!row)return null
      return {media:a.signedAllowedAssignmentMedia(row),
        goals:a.signedPolicyGoals(row),revision:row.policyRevision}
    },assignmentId),{timeout:60_000}).toEqual({
      media:['photo','video','audio'],
      goals:{photoGoal:null,videoGoal:2,audioGoal:1},revision:2,
    })

    await owner.goto('/assignments/'+assignmentId+'/edit')
    await waitForIdentity(owner,ownerIdentity)
    await owner.getByRole('tab',{name:'Участники'}).click()
    await owner.getByRole('button',{name:/Добавить участника/}).click()
    const invite=owner.getByRole('dialog',{name:'Добавить участника'})
    await invite.locator('#editor-recipient-id').fill(contributorIdentity.accountId)
    await invite.getByRole('button',{name:'Проверить ключ исполнителя'}).click()
    await invite.getByLabel('Я независимо сверил отпечаток').check()
    await invite.getByRole('button',{name:'Подтвердить ключ'}).click()
    await invite.getByRole('button',{
      name:'Отправить подписанное приглашение',
    }).click()
    await expect(owner.getByTestId(
      'editor-participant-'+contributorIdentity.accountId,
    )).toContainText('Приглашён')
    await owner.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
    })

    await contributor.goto('/assignments')
    await waitForIdentity(contributor,contributorIdentity)
    await expect(contributor.getByText('Приглашения',{exact:true})).toBeVisible()
    await contributor.getByRole('button',{name:'Ключ владельца'}).click()
    await contributor.getByLabel('Я сверил отпечаток владельца').check()
    await contributor.getByRole('button',{name:'Подтвердить владельца'}).click()
    await contributor.getByRole('button',{name:'Принять задание'}).click()
    await expect.poll(()=>contributor.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      return (await a.listAssignmentOperations()).filter(operation=>
        operation.kind==='accept'
        &&JSON.parse(operation.contract).assignmentId===id).at(-1)?.state
    },assignmentId),{timeout:45_000}).toBe('sent')

    const recipientRosterStatus=await contributor.evaluate(async id=>
      (await fetch('/assignments/v1/'+id+'/participants')).status,assignmentId)
    expect(recipientRosterStatus).toBe(404)
    await contributor.getByTestId('assignment-card-'+assignmentId)
      .locator('.task-title').click()
    await contributor.getByRole('button',{name:'Открыть задание',exact:true}).click()
    await contributor.getByRole('button',{
      name:'Участники и материалы',exact:true,
    }).click()
    await contributor.getByRole('button',{name:'Проверить ключ владельца'}).click()
    await expect(contributor.getByText('Владелец подтверждён')).toBeVisible()
    contributor.on('dialog',dialog=>dialog.accept())
    const submit=contributor.getByRole('button',{
      name:'Отправить медиа в задание',
    })
    await expect(submit).toHaveCount(2,{timeout:20_000})
    await submit.first().click()
    await submit.last().click()
    await expect.poll(()=>contributor.evaluate(async()=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      return (await a.listAssignmentOperations()).filter(operation=>
        operation.kind==='media-submit'&&operation.state==='sent').length
    }),{timeout:45_000}).toBe(2)

    const receipts=await expect.poll(()=>owner.evaluate(async input=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const row=(await a.listAllServerAssignments())
        .find(item=>item.assignmentId===input.id)
      if(!row)return null
      const page=await a.listAssignmentMediaSubmissions(input.id)
      return {video:row.confirmedVideoCount,audio:row.confirmedAudioCount,
        kinds:page.items.map(item=>item.mediaType).sort(),
        scoped:page.items.every(item=>typeof item.mediaGrantId==='string'
          &&item.mediaGrantId.length>0),
        contributor:page.items.every(item=>
          item.contributorAccountId===input.contributorId)}
    },{id:assignmentId,contributorId:contributorIdentity.accountId}),
    {timeout:45_000}).toEqual({video:1,audio:1,
      kinds:['audio','video'],scoped:true,contributor:true})
    void receipts

    const localIntegrity=await contributor.evaluate(async ids=>{
      const m=await import('/src/features/media/application/media-outbox.ts')
      const rows=await m.listLocalMedia()
      return {bothRemain:[ids.audio,ids.video].every(id=>
        rows.some(row=>row.mediaId===id&&row.state==='synced')),
        namesLeak:JSON.stringify(rows).includes('ASSIGNMENT-PRIVATE-')}
    },mediaIds)
    expect(localIntegrity).toEqual({bothRemain:true,namesLeak:false})
  }finally{
    await ownerContext.close().catch(()=>{})
    await contributorContext.close().catch(()=>{})
  }
})
