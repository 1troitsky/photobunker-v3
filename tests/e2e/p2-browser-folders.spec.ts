import {browserHeader} from './support/browser-ui'
import {chooseEncryptedFile} from './helpers/browser-import'
import {test,expect} from '@playwright/test'

test('P2 Browser: encrypted device-local nested folders survive reload and never move media ciphertext',async({browser})=>{
  test.setTimeout(120000)
  const context=await browser.newContext(),page=await context.newPage()
  try{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/browser');await context.setOffline(true)
    await chooseEncryptedFile(page.getByTestId('media-import-file'),{
      name:'PRIVATE-LOCAL-FOLDER-TEST.webm',mimeType:'video/webm',buffer:Buffer.alloc(8192,0x45),
    })
    const item=page.locator('[data-testid^="browser-row-media:"]')
    await expect(item).toHaveCount(1,{timeout:30000})
    const id=(await item.getAttribute('data-testid'))!.split(':')[1]!
    await browserHeader(page,'folder')
    await page.getByTestId('browser-folder-name').fill('Съёмки')
    await page.getByRole('button',{name:'Создать папку',exact:true}).click()
    await expect(page.getByRole('button',{name:'Съёмки',exact:true})).toBeVisible()
    await page.evaluate(async mediaId=>{
      const folders=await import('/src/features/browser/application/folder-workspace.ts')
      const workspace=await folders.loadFolderWorkspace()
      const folder=Object.values(workspace.folders).find(row=>row.name==='Съёмки')
      if(!folder)throw Error('missing_folder')
      await folders.changeFolderWorkspace({kind:'move-file',key:'media:'+mediaId,folderId:folder.id})
    },id)
    await context.setOffline(false);await page.reload();await context.setOffline(true)
    await page.getByTestId('browser-tab-active').click()
    await page.getByRole('button',{name:'Съёмки',exact:true}).click()
    await expect(item).toHaveCount(1)
    await page.evaluate(async()=>{
      const folders=await import('/src/features/browser/application/folder-workspace.ts')
      const workspace=await folders.loadFolderWorkspace()
      const parent=Object.values(workspace.folders).find(row=>row.name==='Съёмки')
      if(!parent)throw Error('missing_parent_folder')
      await folders.changeFolderWorkspace({kind:'add',id:crypto.randomUUID(),name:'День 1',parentId:parent.id,at:Date.now()})
    })
    await page.evaluate(async mediaId=>{
      const folders=await import('/src/features/browser/application/folder-workspace.ts')
      const workspace=await folders.loadFolderWorkspace()
      const folder=Object.values(workspace.folders).find(row=>row.name==='День 1')
      if(!folder)throw Error('missing_nested_folder')
      await folders.changeFolderWorkspace({kind:'move-file',key:'media:'+mediaId,folderId:folder.id})
    },id)
    const before=await page.evaluate(async mediaId=>{
      const media=await import('/src/features/media/application/media-outbox.ts')
      const folders=await import('/src/features/browser/application/folder-workspace.ts')
      const file=await media.readLocalMedia(mediaId),workspace=await folders.loadFolderWorkspace()
      return {length:file.blob.size,name:file.metadata.fileName,
        names:Object.values(workspace.folders).map(row=>row.name).sort(),
        placed:!!workspace.placements['media:'+mediaId]}
    },id)
    expect(before).toEqual({length:8192,name:'PRIVATE-LOCAL-FOLDER-TEST.webm',names:['День 1','Съёмки'],placed:true})
    const sealed=await page.evaluate(()=>new Promise<string>((resolve,reject)=>{
      const request=indexedDB.open('pb3-browser-device-folders-v1')
      request.onerror=()=>reject(request.error);request.onsuccess=()=>{
        const db=request.result,get=db.transaction('rows','readonly').objectStore('rows').getAll()
        get.onsuccess=()=>{db.close();resolve(JSON.stringify(get.result))};get.onerror=()=>{db.close();reject(get.error)}
      }
    }))
    expect(sealed).not.toContain('Съёмки');expect(sealed).not.toContain('День 1');expect(sealed).not.toContain(id)
    await context.setOffline(false);await page.reload();await context.setOffline(true)
    await expect.poll(()=>page.evaluate(async mediaId=>{
      const folders=await import('/src/features/browser/application/folder-workspace.ts')
      const workspace=await folders.loadFolderWorkspace()
      return Object.keys(workspace.folders).length+Number(!!workspace.placements['media:'+mediaId])
    },id)).toBe(3)
  }finally{await context.close()}
})

test('P2 Browser: corrupt encrypted folder snapshot fails closed without overwriting ciphertext',async({browser})=>{
  const context=await browser.newContext(),page=await context.newPage()
  try{
    await page.goto('/settings');await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/browser')
    await expect(page.getByTestId('browser-header-add')).toBeEnabled()
    await browserHeader(page,'folder')
    await page.getByTestId('browser-folder-name').fill('SECRET-LOCAL-FOLDER')
    await page.getByRole('button',{name:'Создать папку',exact:true}).click()
    await expect(page.getByRole('button',{name:'SECRET-LOCAL-FOLDER',exact:true})).toBeVisible()
    const corrupted=await page.evaluate(()=>new Promise<string>((resolve,reject)=>{
      const request=indexedDB.open('pb3-browser-device-folders-v1');request.onerror=()=>reject(request.error)
      request.onsuccess=()=>{const db=request.result;let modified='';const tx=db.transaction('rows','readwrite')
        tx.oncomplete=()=>{db.close();resolve(modified)};tx.onerror=()=>{db.close();reject(tx.error)}
        const get=tx.objectStore('rows').getAll();get.onsuccess=()=>{const row=get.result[0];modified=(row.ciphertext[0]==='A'?'B':'A')+row.ciphertext.slice(1);tx.objectStore('rows').put({...row,ciphertext:modified})}}
    }))
    await page.reload();await expect(page.getByText(/Не удалось расшифровать локальные папки/)).toBeVisible()
    await expect(page.getByTestId('browser-header-add')).toBeDisabled()
    const after=await page.evaluate(()=>new Promise<string>((resolve,reject)=>{
      const request=indexedDB.open('pb3-browser-device-folders-v1');request.onerror=()=>reject(request.error)
      request.onsuccess=()=>{const db=request.result,get=db.transaction('rows','readonly').objectStore('rows').getAll();get.onsuccess=()=>{db.close();resolve(get.result[0]?.ciphertext??'')};get.onerror=()=>{db.close();reject(get.error)}}
    }))
    expect(after).toBe(corrupted)
  }finally{await context.close()}
})
