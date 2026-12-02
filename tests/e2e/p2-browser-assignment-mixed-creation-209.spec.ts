import {exchangeReady} from './support/browser-ui'
import {test,expect} from '@playwright/test'

// Real signed owner root + revision-2 policy, real database and auth.
// No test keys, screenshots or pages with recovered identity in traces.
test.use({trace:'off',screenshot:'off',video:'off'})

test('P2 #209: mixed photo/video/audio creation is durable offline, two owner signatures, two live server ACKs',async({browser})=>{
  test.setTimeout(240_000)
  const ctx=await browser.newContext()
  const page=await ctx.newPage()
  try{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/browser')
    await exchangeReady(page,20000)
    await page.goto('/assignments')
    await page.getByRole('button',{name:'Новое задание',exact:true}).click()
    await page.locator('#assignment-title').fill('P2-209 real signed mixed assignment')
    await page.locator('#assignment-instructions').fill('Encrypted instructions 209')
    await page.getByRole('tab',{name:'Файлы',exact:true}).click()
    await page.locator('#assignment-goal').fill('2')
    await page.locator('#assignment-create-video').check()
    await page.locator('#assignment-create-video-goal').fill('3')
    await page.locator('#assignment-create-audio').check()
    await page.locator('#assignment-create-audio-goal').fill('4')
    // Disconnect while already authenticated; cold-offline boot is not
    // supported and never claimed. No network-dependent create success.
    await ctx.setOffline(true)
    await page.getByTestId('assignment-editor-save').click()
    const queued=await page.evaluate(async()=>{
      const outbox=await import('/src/features/assignments/application/assignment-outbox.ts')
      const ops=await outbox.listAssignmentOperations()
      const policy=ops.find(op=>op.kind==='policy'
        &&JSON.parse(op.contract).allowedMedia?.length===3)
      if(!policy)throw Error('qa.mixed_durable_policy_missing')
      const policyBody=JSON.parse(policy.contract)
      const local=(await outbox.listLocalAssignmentDrafts())
        .find(x=>x.id===policyBody.assignmentId)
      if(!local)throw Error('qa.mixed_durable_root_missing')
      const related=ops.filter(op=>JSON.parse(op.contract).assignmentId===local.id)
      return {
        id:local.id,localState:local.state,
        types:policyBody.allowedMedia,
        videoGoal:policyBody.videoGoal,
        audioGoal:policyBody.audioGoal,
        operations:Object.fromEntries(['create','policy'].map(kind=>[kind,
          related.filter(op=>op.kind===kind).map(op=>op.state)])),
        noPrivateTitleInLocal:!JSON.stringify(local).includes('P2-209 real signed mixed assignment'),
        rootAndPolicySigned:related.filter(op=>op.kind==='create'||op.kind==='policy')
          .every(op=>typeof op.signature==='string'&&op.signature.length>0),
      }
    })
    expect(queued.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(queued.types).toEqual(['photo','video','audio'])
    expect([queued.videoGoal,queued.audioGoal]).toEqual([3,4])
    expect(queued.noPrivateTitleInLocal).toBe(true)
    expect(queued.rootAndPolicySigned).toBe(true)
    expect(queued.operations).toEqual({create:['queued'],policy:['queued']})
    expect(queued.localState).toBe('queued')
    // The UI must observe the locally committed encrypted intent even when
    // a preceding initial hydration and the create action overlap offline.
    const queuedCard=page.getByTestId('assignment-card-'+queued.id)
    await expect(queuedCard).toContainText('P2-209 real signed mixed assignment')
    await expect(queuedCard.getByText('В очереди',{exact:true})).toBeVisible()

    await ctx.setOffline(false)
    await page.evaluate(async()=>{
      const identity=await import('/src/features/identity/application/session.ts')
      await identity.reauthenticate()
      if(!identity.requireSession().online)throw Error('qa.owner_session_not_online')
    })
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await expect.poll(async()=>page.evaluate(async id=>{
      const outbox=await import('/src/features/assignments/application/assignment-outbox.ts')
      await outbox.flushAssignmentOutbox()
      const rows=await outbox.listAllServerAssignments()
      const row=rows.find(item=>item.assignmentId===id)
      if(!row)return 'root-unconfirmed'
      if(row.policyRevision!==2)return 'policy-unconfirmed'
      if((JSON.parse(row.policyAmendmentContract??'{}').version??0)<6)
        return 'policy-version-too-old'
      if(JSON.stringify(outbox.signedAllowedAssignmentMedia(row))
        !==JSON.stringify(['photo','video','audio']))return 'not-mixed'
      const goals=outbox.signedPolicyGoals(row)
      return goals.videoGoal===3&&goals.audioGoal===4?'accepted':'wrong-goals'
    },queued.id),{timeout:90_000}).toBe('accepted')

    const accepted=await page.evaluate(async id=>{
      const outbox=await import('/src/features/assignments/application/assignment-outbox.ts')
      await outbox.flushAssignmentOutbox()
      await outbox.flushAssignmentOutbox()
      const row=(await outbox.listAllServerAssignments())
        .find(x=>x.assignmentId===id)!
      const root=JSON.parse(row.policyContract)
      const revised=JSON.parse(row.policyAmendmentContract!)
      const ops=(await outbox.listAssignmentOperations()).filter(op=>
        JSON.parse(op.contract).assignmentId===id)
      const local=(await outbox.listLocalAssignmentDrafts()).find(x=>x.id===id)
      return {
        rootMedia:root.allowedMedia,
        revisedMedia:revised.allowedMedia,
        revision:row.policyRevision,
        signedRevision:revised.toPolicyRevision,
        photos:row.photoGoal,
        video:outbox.signedPolicyGoals(row).videoGoal,
        audio:outbox.signedPolicyGoals(row).audioGoal,
        policyOperations:ops.filter(x=>x.kind==='policy').map(x=>x.state),
        rootOperations:ops.filter(x=>x.kind==='create').map(x=>x.state),
        localState:local?.state,
        localPrivateNotLeaked:!JSON.stringify(local).includes('Encrypted instructions 209'),
      }
    },queued.id)
    expect(accepted).toEqual({
      rootMedia:['photo'],revisedMedia:['photo','video','audio'],
      revision:2,signedRevision:2,photos:2,video:3,audio:4,
      policyOperations:['sent'],rootOperations:['sent'],
      localState:'sent',localPrivateNotLeaked:true,
    })
    // A normal online reload must retain server-accepted v6 authority and
    // MUST NOT recreate or double-submit an already ACKed policy.
    await page.reload()
    await page.evaluate(async()=>{
      const identity=await import('/src/features/identity/application/session.ts')
      await identity.reauthenticate()
    })
    const persisted=await page.evaluate(async id=>{
      const outbox=await import('/src/features/assignments/application/assignment-outbox.ts')
      await outbox.flushAssignmentOutbox()
      const rows=await outbox.listAllServerAssignments()
      const row=rows.find(x=>x.assignmentId===id)!
      return {
        revision:row.policyRevision,
        allowed:outbox.signedAllowedAssignmentMedia(row),
        pending:(await outbox.listPendingMixedCreations())
          .some(x=>x.assignmentId===id),
        extraOps:(await outbox.listAssignmentOperations()).filter(op=>op.kind==='policy'
          &&JSON.parse(op.contract).assignmentId===id).length,
      }
    },queued.id)
    expect(persisted).toEqual({
      revision:2,allowed:['photo','video','audio'],pending:false,extraOps:1,
    })

    // Fieldwork 5.0: display verified media types and their independent
    // optional goals. Do not use local outbox content as confirmed progress.
    await page.goto('/assignments')
    const card=page.getByTestId('assignment-card-'+queued.id)
    await expect(card).toBeVisible({timeout:20000})
    await expect(card.getByTestId('assignment-media-photo')).toContainText('0 / 2')
    await expect(card.getByTestId('assignment-media-video')).toContainText('0 / 3')
    await expect(card.getByTestId('assignment-media-audio')).toContainText('0 / 4')
    await expect(card.locator('.task-dates')).toContainText('Начало')
    await expect(card.locator('.task-dates')).toContainText('Окончание')
    // The card can navigate to Camera only after a signed accepted policy.
    // Camera itself revalidates rights; this link is never a grant.
    await expect(card.getByTestId('assignment-capture-'+queued.id))
      .toHaveAttribute('href','/camera?assignmentId='+queued.id)
    await page.getByRole('button',{name:'Поиск',exact:true}).click()
    await page.locator('#task-search').fill('Encrypted instructions 209')
    await expect(card).toBeVisible()
    await page.locator('#task-search').fill('аудио')
    await expect(card).toBeVisible()
    await page.locator('#task-search').fill('')
    await page.getByTestId('assignment-header-more').click()
    await page.getByRole('button',{name:'Настройки заданий',exact:true}).click()
    await page.locator('#sort-select').selectOption('deadline')
    await expect(card).toBeVisible()
    await page.locator('#sort-select').selectOption('files')
    await expect(card).toBeVisible()
    await page.locator('#sort-select').selectOption('created')
    await page.getByRole('button',{name:'Закрыть',exact:true}).click()
    await page.getByRole('tab',{name:'Архив',exact:true}).click()
    await expect(card).toHaveCount(0)
    await page.getByRole('tab',{name:'Все',exact:true}).click()
    await expect(card).toBeVisible()

    // A tampered PUBLIC intent in IndexedDB must NEVER be automatically
    // signed into an additional, stronger owner v6 server permission.
    await page.goto('/assignments')
    await page.getByRole('button',{name:'Новое задание',exact:true}).click()
    await page.locator('#assignment-title').fill('P2-209 tamper rejection')
    await page.getByRole('tab',{name:'Файлы',exact:true}).click()
    await page.locator('#assignment-create-video').check()
    await page.locator('#assignment-create-video-goal').fill('1')
    await ctx.setOffline(true)
    await page.getByTestId('assignment-editor-save').click()
    const rejected=await page.evaluate(async()=>{
      const outbox=await import('/src/features/assignments/application/assignment-outbox.ts')
      const policy=(await outbox.listAssignmentOperations()).find(op=>{
        if(op.kind!=='policy')return false
        const body=JSON.parse(op.contract)
        return body.videoGoal===1&&body.allowedMedia?.includes('video')
      })
      if(!policy)throw Error('qa.expected_second_signed_policy')
      const assignmentId=JSON.parse(policy.contract).assignmentId as string
      // An adversary can edit durable public policy bytes, but cannot forge
      // the account signature bound to the immutable operation contract.
      await new Promise<void>((resolve,reject)=>{
        const req=indexedDB.open('pb3-assignment-operation-outbox-v1')
        req.onerror=()=>reject(req.error)
        req.onsuccess=()=>{
          const db=req.result
          const tx=db.transaction('operations','readwrite')
          const store=tx.objectStore('operations')
          const get=store.get(policy.id)
          get.onerror=()=>reject(get.error)
          get.onsuccess=()=>{
            const stored=get.result
            const contract=JSON.parse(stored.contract)
            contract.videoGoal=7
            stored.contract=JSON.stringify(contract)
            store.put(stored)
          }
          tx.oncomplete=()=>{db.close();resolve()}
          tx.onerror=()=>reject(tx.error)
          tx.onabort=()=>reject(tx.error)
        }
      })
      return {assignmentId,operationId:policy.id}
    })
    await ctx.setOffline(false)
    await page.evaluate(async()=>{
      const identity=await import('/src/features/identity/application/session.ts')
      await identity.reauthenticate()
    })
    await expect.poll(async()=>page.evaluate(async operationId=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      await a.flushAssignmentOutbox()
      return (await a.listAssignmentOperations()).find(x=>x.id===operationId)?.state??'missing'
    },rejected.operationId),{timeout:60_000}).toBe('retry')
    const denied=await page.evaluate(async id=>{
      const a=await import('/src/features/assignments/application/assignment-outbox.ts')
      const server=(await a.listAllServerAssignments()).find(x=>x.assignmentId===id)!
      const policyOps=(await a.listAssignmentOperations()).filter(op=>
        op.kind==='policy'&&JSON.parse(op.contract).assignmentId===id)
      return {
        revision:server.policyRevision,
        allowed:a.signedAllowedAssignmentMedia(server),
        goals:a.signedPolicyGoals(server),
        policyOpCount:policyOps.length,
      }
    },rejected.assignmentId)
    expect(denied).toEqual({
      revision:1,allowed:['photo'],
      goals:{photoGoal:null,videoGoal:null,audioGoal:null},policyOpCount:1,
    })
  }finally{await ctx.close()}
})
