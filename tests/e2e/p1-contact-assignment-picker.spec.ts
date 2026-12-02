import {exchangeReady} from './support/browser-ui'
import { test, expect } from '@playwright/test'

// Each hard navigation starts asynchronous device unseal + signed reproof.
// Protect real Contacts / Assignment operations with an account+device
// handshake on the actual server, not optimistic Vue mounting or a sleep.
async function awaitVerifiedPickerSession(
  page:import('@playwright/test').Page,
  expected:{accountId:string;deviceId:string},
):Promise<void>{
  await expect.poll(()=>page.evaluate(async expected=>{
    const identity=await import('/src/features/identity/application/session.ts')
    const session=identity.activeSession.value
    if(!session)return 'device-unsealing'
    if(session.accountId!==expected.accountId
      ||session.deviceId!==expected.deviceId)
      throw Error('qa385.wrong_local_account_or_device')
    if(!session.online)return 'signed-login-pending'
    const response=await fetch('/identity/v2/me',{
      credentials:'same-origin',cache:'no-store',
    })
    if(!response.ok)return 'server-session-'+response.status
    const proof=await response.json() as {accountId:string;deviceId:string}
    if(proof.accountId!==expected.accountId||proof.deviceId!==expected.deviceId)
      throw Error('qa385.wrong_server_account_or_device')
    return 'verified'
  },expected),{timeout:30_000}).toBe('verified')
}

test('P1-26: confirmed contact → explicit owner-signed assignment invitation, no implicit access',async({browser})=>{
  test.setTimeout(190000)
  const ctxA=await browser.newContext(),ctxB=await browser.newContext()
  const A=await ctxA.newPage(),B=await ctxB.newPage()
  async function enroll(page:typeof A):Promise<{accountId:string;deviceId:string}>{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    return page.evaluate(async()=>{
      const s=await import('/src/features/identity/application/session.ts')
      const current=s.requireSession()
      return {accountId:current.accountId,deviceId:current.deviceId}
    })
  }
  try{
    const ownerSession=await enroll(A)
    const recipientSession=await enroll(B)
    const recipientId=recipientSession.accountId
    await B.goto('/browser')
    await awaitVerifiedPickerSession(B,recipientSession)
    await exchangeReady(B)

    // Independently fingerprint-confirm a real recipient in the local
    // account-scoped encrypted Contacts book before using the picker.
    await A.goto('/contacts?tab=contacts')
    await awaitVerifiedPickerSession(A,ownerSession)
    await A.getByTestId('contacts-lookup-id').fill(recipientId)
    await A.getByRole('button',{name:'Найти контакт'}).click()
    await A.getByRole('button',{name:'Добавить в контакты'}).click()
    await expect(A.getByTestId('contacts-fingerprint')).toBeVisible()
    await A.getByTestId('contacts-fingerprint-ack').check()
    await A.getByRole('button',{name:'Подтвердить отпечаток'}).click()
    await A.getByTestId('contacts-alias').fill('Trusted photographer')
    await A.getByRole('button',{name:'Добавить в контакты'}).click()
    await expect(A.getByTestId('contacts-row-'+recipientId))
      .toContainText('Trusted photographer')

    await A.goto('/assignments')
    await awaitVerifiedPickerSession(A,ownerSession)
    await A.getByRole('button',{name:'Новое задание'}).click()
    await A.locator('#assignment-title').fill('CONTACT PICKER E2EE ASSIGNMENT')
    await A.locator('#assignment-instructions').fill('Photo assignment')
    await A.getByRole('button',{name:'Создать задание'}).click()
    // First prove the encrypted draft is durable on the correct owner.
    // Never infer a successful save from the modal closing.
    await expect.poll(()=>A.evaluate(async owner=>{
      const outbox=await import(
        '/src/features/assignments/application/assignment-outbox.ts')
      return (await outbox.listLocalAssignmentDrafts())
        .filter(item=>item.ownerAccountId===owner).length
    },ownerSession.accountId),{timeout:25_000}).toBe(1)
    const localAssignmentId=await A.evaluate(async owner=>{
      const outbox=await import(
        '/src/features/assignments/application/assignment-outbox.ts')
      const drafts=(await outbox.listLocalAssignmentDrafts())
        .filter(item=>item.ownerAccountId===owner)
      if(drafts.length!==1)throw Error('qa385.owner_draft_not_unique')
      return drafts[0]!.id
    },ownerSession.accountId)
    await A.evaluate(async()=>{
      const outbox=await import(
        '/src/features/assignments/application/assignment-outbox.ts')
      await outbox.flushAssignmentOutbox()
    })
    // The real signed ACK is distinct from the optimistic local E2EE row.
    await expect.poll(()=>A.evaluate(async id=>{
      const outbox=await import(
        '/src/features/assignments/application/assignment-outbox.ts')
      const verified=await outbox.listAllServerAssignments()
      return verified.some(row=>row.assignmentId===id)
    },localAssignmentId),{timeout:45_000}).toBe(true)
    const assignmentId=localAssignmentId
    expect(assignmentId).toMatch(/^[0-9a-f-]{36}$/)
    await A.goto('/assignments/'+assignmentId+'/edit')
    await awaitVerifiedPickerSession(A,ownerSession)
    await expect(A.getByTestId('fieldwork-assignment-editor')).toBeVisible()
    await A.getByRole('tab',{name:'Участники'}).click()
    await A.getByRole('button',{name:/Добавить участника/}).click()
    const inviteSheet=A.getByRole('dialog',{name:'Добавить участника'})
    const chosen=inviteSheet.getByRole('button',{name:/Trusted photographer/})
    await expect(chosen).toContainText('Trusted photographer',{timeout:20000})

    // Contact selection is a local UI action, not a signed invite/grant.
    const before=await A.evaluate(async id=>{
      const res=await fetch('/assignments/v1/'+id+'/participants')
      const data=await res.json()
      return {http:res.status,count:data.items?.length}
    },assignmentId)
    expect(before).toEqual({http:200,count:0})
    await chosen.click()
    await expect(A.locator('#editor-recipient-id')).toHaveValue(recipientId)
    await expect(A.getByText('Контакт выбран, ключ подтверждён. Приглашение ещё не отправлено.'))
      .toBeVisible({timeout:15000})
    const stillBefore=await A.evaluate(async id=>{
      const res=await fetch('/assignments/v1/'+id+'/participants')
      const data=await res.json()
      return data.items?.length
    },assignmentId)
    expect(stillBefore).toBe(0)
    await A.getByRole('button',{name:'Отправить подписанное приглашение'}).click()
    await expect(A.getByTestId('editor-participant-'+recipientId))
      .toContainText('Приглашён',{timeout:20000})
    await A.evaluate(async()=>{
      const outbox=await import(
        '/src/features/assignments/application/assignment-outbox.ts')
      await outbox.flushAssignmentOutbox()
    })

    await B.goto('/assignments')
    await awaitVerifiedPickerSession(B,recipientSession)
    await expect(B.getByText('Приглашения',{exact:true})).toBeVisible({timeout:20000})
    await B.getByRole('button',{name:'Ключ владельца'}).click()
    await B.getByLabel('Я сверил отпечаток владельца').check()
    await B.getByRole('button',{name:'Подтвердить владельца'}).click()
    await B.getByRole('button',{name:'Принять задание'}).click()
    await expect(B.getByTestId('assignment-card-'+assignmentId).locator('.task-title'))
      .toContainText('CONTACT PICKER E2EE ASSIGNMENT',{timeout:20000})
    // The mere contact selection did not provide a media DEK.
    const mediaGrants=await B.evaluate(async()=>{
      const m=await import('/src/features/sharing/grant-flow.ts')
      return (await m.listReceivedGrants()).length
    })
    expect(mediaGrants).toBe(0)
    // The accepted recipient has an authenticated offline-capture policy
    // snapshot before exclusion. This is what must be invalidated.
    const beforeRemovalCache=await B.evaluate(async id=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      return (await m.listCachedAssignmentSnapshots())
        .some(item=>item.assignmentId===id)
    },assignmentId)
    expect(beforeRemovalCache).toBe(true)

    // V-24: owner revokes the same accepted invitation using an immutable
    // owner-account-signed operation, not a local UI-only roster flag.
    await A.reload()
    await awaitVerifiedPickerSession(A,ownerSession)
    await A.getByRole('tab',{name:'Участники'}).click()
    const participant=A.getByTestId('editor-participant-'+recipientId)
    await expect(participant).toContainText('Исполнитель',{timeout:20000})
    A.on('dialog',dialog=>dialog.accept())
    await participant.locator('button').click()
    await A.getByRole('dialog',{name:'Участник задания'})
      .getByRole('button',{name:'Исключить участника'}).click()
    await expect(A.getByText('Исключение подписано и принято сервером.'))
      .toBeVisible({timeout:25000})
    const signedRemoval=await A.evaluate(async id=>{
      const membership=await import('/src/features/assignments/application/assignment-outbox.ts')
      const roster=await membership.listAssignmentParticipants(id)
      const removed=roster.find(p=>p.state==='removed')
      return {count:roster.length,state:removed?.state,
        signed:!!removed?.removalContract&&!!removed?.removalSignature}
    },assignmentId)
    expect(signedRemoval).toEqual({count:1,state:'removed',signed:true})
    await expect.poll(()=>B.evaluate(async id=>{
      const [list,inbox]=await Promise.all([
        fetch('/assignments/v1',{headers:{Accept:'application/json'}}),
        fetch('/assignments/v1/invites/received',{
          headers:{Accept:'application/json'},
        }),
      ])
      const [items,received]=await Promise.all([list.json(),inbox.json()])
      return {visible:items.items?.some((x:{assignmentId:string})=>
        x.assignmentId===id),inbox:received.items?.length}
    },assignmentId),{timeout:20000}).toEqual({visible:false,inbox:0})

    // Recipient must learn WHY the assignment vanished through the owner's
    // independently verified signed revocation, never a plaintext title,
    // a server-only removed flag or a resurrected invitation grant.
    await B.goto('/assignments')
    const notices=B.getByTestId('assignment-removal-notices')
    await expect(notices.getByText('Исключён владельцем'))
      .toBeVisible({timeout:25000})
    await expect(notices).toContainText(assignmentId.slice(0,8))
    await expect(notices).toContainText('Подпись владельца проверена')
    const cryptographicRemoval=await B.evaluate(async()=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      const verify=await import('/src/features/assignments/application/verify-removal-notice.ts')
      const s=await import('/src/features/identity/application/session.ts')
      const entries=await m.listAssignmentRemovalNotices()
      const entry=entries[0]!
      const original=entry.notice
      let forged=false
      try{
        await verify.verifyAssignmentRemovalNotice({
          ...original,removalSignature:original.invitationSignature,
        },s.requireSession().accountId)
        forged=true
      }catch{ /* correctly denied forged signature */ }
      return {
        total:entries.length,verified:entry.verified,forged,
        cachedInvites:(await m.listCachedAssignmentInvites()).length,
      }
    })
    expect(cryptographicRemoval).toEqual({
      total:1,verified:true,forged:false,cachedInvites:0,
    })
    // A cryptographically VERIFIED removal also atomically invalidates the
    // signed cached capture policy and encrypted assignment summary, while
    // preserving contributor photos/outbox records.
    await B.context().setOffline(true)
    const offlineRevocation=await B.evaluate(async id=>{
      const m=await import('/src/features/assignments/application/assignment-outbox.ts')
      const snapshots=await m.listCachedAssignmentSnapshots()
      const invites=await m.listCachedAssignmentInvites()
      let denied=false
      try{await m.signedCaptureBinding(id)}
      catch(e){denied=e instanceof Error&&e.message==='assignment.member_removed'}
      const db=await new Promise<IDBDatabase>((resolve,reject)=>{
        const req=indexedDB.open('pb3-assignment-operation-outbox-v1')
        req.onsuccess=()=>resolve(req.result)
        req.onerror=()=>reject(req.error)
      })
      const account=(await import('/src/features/identity/application/session.ts'))
        .requireSession().accountId
      const key=account+'/'+id
      const raw=await new Promise<{revoked:boolean;policy:boolean;privateSummary:boolean}>(
        (resolve,reject)=>{
          const tx=db.transaction(['revocations','capturePolicies','privateSummaries'],'readonly')
          const rem=tx.objectStore('revocations').get(key)
          const policy=tx.objectStore('capturePolicies').get(key)
          const summary=tx.objectStore('privateSummaries').get(key)
          tx.oncomplete=()=>resolve({
            revoked:!!rem.result,policy:!!policy.result,
            privateSummary:!!summary.result,
          })
          tx.onerror=()=>reject(tx.error)
        })
      db.close()
      let summaryWriteDenied=false
      let summaryReadDenied=false
      try{
        await m.cachePrivateAssignment(id,'stale-owner-policy',{
          version:1,title:'Stale private Fieldwork',
          instructions:'Must not survive a signed removal',
        })
      }catch(e){
        summaryWriteDenied=e instanceof Error
          &&e.message==='assignment.member_removed'
      }
      try{
        await m.readCachedPrivateAssignment(id,'stale-owner-policy')
      }catch(e){
        summaryReadDenied=e instanceof Error
          &&e.message==='assignment.member_removed'
      }
      return {snapshots:snapshots.some(x=>x.assignmentId===id),
        cachedInvites:invites.length,denied,...raw,
        summaryWriteDenied,summaryReadDenied}
    },assignmentId)
    expect(offlineRevocation).toEqual({
      snapshots:false,cachedInvites:0,denied:true,
      revoked:true,policy:false,privateSummary:false,
      summaryWriteDenied:true,summaryReadDenied:true,
    })
    // Offline reload retains the REASON this user's assignment vanished,
    // by re-verifying the saved owner's original removal signature using
    // only the fingerprint-confirmed local owner pin, without fetching media.
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Профиль / Настройки'}).click()
    await B.getByRole('navigation',{name:'Главная навигация'})
      .getByRole('link',{name:'Задания',exact:true}).click()
    const offlineHistory=B.locator('[data-testid^="assignment-offline-removal-"]')
    await expect(offlineHistory).toHaveCount(1)
    await expect(offlineHistory).toContainText('Исключён владельцем')
    await expect(offlineHistory).toContainText(
      'Подпись исключения повторно проверена по ранее подтверждённому ключу')
    await expect(B.locator('[data-testid^="assignment-card-"]')).toHaveCount(0)
    await B.context().setOffline(false)
  }finally{await ctxA.close();await ctxB.close()}
})
