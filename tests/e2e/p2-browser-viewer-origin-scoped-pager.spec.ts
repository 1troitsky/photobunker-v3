import {filterBrowser} from './support/browser-ui'
import {sortBrowser} from './support/browser-ui'
import {browserHeader} from './support/browser-ui'
import {chooseEncryptedFile} from './helpers/browser-import'
import {test,expect} from '@playwright/test'

test('P2 File Viewer: navigate exactly the Browser folder/filter order and return to last viewed encrypted file',async({browser})=>{
  test.setTimeout(150000)
  const context=await browser.newContext()
  const page=await context.newPage()
  try{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/browser')
    // Wait for the actual identity bootstrap proof before decrypting any
    // private metadata. Reauthentication can replace the Session object
    // while keeping the same account and key; the crypto layer correctly
    // rejects an in-flight decrypt across that identity epoch.
    await page.evaluate(async()=>{
      const session=await import('/src/features/identity/application/session.ts')
      await session.reauthenticate()
    })
    const picker=page.getByTestId('media-import-file')
    const items=[
      ['SCOPED-A.wav','audio/wav',0x51],
      ['SCOPED-B.wav','audio/wav',0x52],
      ['SCOPED-VIDEO.webm','video/webm',0x53],
      ['OUTSIDE.wav','audio/wav',0x54],
    ] as const
    for(const [index,[name,mime,fill]] of items.entries()){
      // setInputFiles can dispatch a change to a DISABLED input while the
      // previous AES-GCM import is still busy. A real user cannot. Prove
      // that the previous encrypted transaction completed before selecting.
      await chooseEncryptedFile(picker,{name,mimeType:mime,buffer:Buffer.alloc(8192,fill)})
      const expectedCount=index+1
      // The IndexedDB media outbox, not a transient DOM notification, is
      // the Local-First commit authority. Check exact file identities too.
      await expect.poll(()=>page.evaluate(async()=>{
        const m=await import('/src/features/media/application/media-outbox.ts')
        const rows=await m.listLocalMedia()
        const names=[]
        try{
          for(const row of rows){
            const metadata=await m.readLocalMediaMetadata(row.mediaId)
            names.push(metadata.fileName)
          }
        }catch(error){
          // A concurrent online proof invalidates the PREVIOUS session
          // instance mid-decrypt. It is not a corrupted E2EE payload.
          // Retry ONLY that known transient; any signature/AEAD/ACL
          // failure remains a real test error.
          if(error instanceof Error&&error.message==='identity.account_changed')
            return []
          throw error
        }
        return names.sort()
      }),{timeout:30000}).toEqual(items.slice(0,expectedCount)
        .map(([file])=>file).sort())
      await expect(page.locator('[data-testid^="browser-row-media:"]'))
        .toHaveCount(expectedCount,{timeout:30000})
    }
    const rows=await page.evaluate(async()=>{
      const module=await import('/src/features/media/application/media-outbox.ts')
      const result:{id:string;name:string}[]=[]
      for(const row of await module.listLocalMedia()){
        const meta=await module.readLocalMediaMetadata(row.mediaId)
        result.push({id:row.mediaId,name:meta.fileName})
      }
      return result
    })
    expect(rows).toHaveLength(4)
    await browserHeader(page,'folder')
    await page.getByTestId('browser-folder-name').fill('Только выбранные')
    await page.getByRole('button',{name:'Создать папку',exact:true}).click()
    await expect(page.getByRole('button',{name:'Только выбранные',exact:true}))
      .toBeVisible()
    // Folder creation returns to Browser root; personal encrypted media are
    // intentionally grouped under the Native "Мои фото" section.
    await page.getByRole('button',{name:'Мои фото',exact:true}).click()
    for(const row of rows.filter(x=>x.name!=='OUTSIDE.wav')){
      // The encrypted folder placement is intentionally behind each
      // file's approved Actions menu, not a permanently exposed select.
      const item=page.getByTestId('browser-row-media:'+row.id)
      await expect(item).toBeVisible()
      await item.getByTestId('browser-file-menu-toggle').click()
      const menu=page.getByTestId('browser-file-menu-panel')
      await expect(menu).toBeVisible()
      await menu.getByRole('button',{name:'Переместить',exact:true}).click()
      const move=page.getByRole('dialog',{name:'Переместить'})
      await move.getByLabel('Папка назначения').selectOption({label:'Только выбранные'})
      await move.getByRole('button',{name:'Переместить',exact:true}).click()
      // A successful Native move opens its destination. Return to personal
      // media before moving the next source file.
      await expect(move).toHaveCount(0)
      await page.getByTestId('browser-folder-up').click()
      await page.getByRole('button',{name:'Мои фото',exact:true}).click()
    }
    await page.getByTestId('browser-folder-up').click()
    await page.getByRole('button',{name:'Только выбранные',exact:true}).click()
    await filterBrowser(page,'audio')
    await sortBrowser(page,'expiry')
    const visibleRows=page.locator('[data-testid^="browser-row-media:"]')
    await expect(visibleRows).toHaveCount(2)
    const orderedKeys=await visibleRows.evaluateAll(nodes=>
      nodes.map(node=>node.getAttribute('data-testid')?.slice('browser-row-'.length)??''))
    expect(orderedKeys).toHaveLength(2)
    expect(orderedKeys.every(key=>key.startsWith('media:'))).toBe(true)
    const firstId=orderedKeys[0]!.slice('media:'.length)
    const secondId=orderedKeys[1]!.slice('media:'.length)
    await visibleRows.first().locator('.entry-open').click()
    await page.getByRole('dialog').getByRole('link',{name:'Открыть файл',exact:true}).click()
    await expect(page).toHaveURL(new RegExp('/browser/file/media/'+firstId+'$'))
    await expect(page.getByTestId('file-viewer-audio')).toBeVisible()
    await expect(page.getByTestId('file-viewer-position')).toHaveText('1 из 2')
    await expect(page.getByRole('button',{name:'Предыдущий файл'})).toBeDisabled()
    await expect(page.getByRole('button',{name:'Следующий файл'})).toBeEnabled()
    await page.getByRole('button',{name:'Следующий файл'}).click()
    await expect(page).toHaveURL(new RegExp('/browser/file/media/'+secondId+'$'))
    await expect(page.getByTestId('file-viewer-audio')).toBeVisible()
    await expect(page.getByTestId('file-viewer-position')).toHaveText('2 из 2')
    await expect(page.getByRole('button',{name:'Следующий файл'})).toBeDisabled()
    await expect(page.getByRole('button',{name:'Предыдущий файл'})).toBeEnabled()

    // The second file replaced the first Viewer's history entry: native
    // browser Back returns directly to the encrypted source folder.
    // Neither the excluded video nor the outside-folder audio entered pager.
    await page.goBack()
    await expect(page).toHaveURL(/\/browser$/)
    await expect(page.getByTestId('browser-folder-controls'))
      .toContainText('Только выбранные',{timeout:20000})
    await expect(page.getByTestId('browser-filter-audio'))
      .toHaveAttribute('aria-pressed','true')
    await expect(visibleRows).toHaveCount(2,{timeout:20000})
    await expect(page.locator('[data-testid="browser-row-media:'+secondId+'"]'))
      .toBeVisible()
  }finally{await context.close()}
})
