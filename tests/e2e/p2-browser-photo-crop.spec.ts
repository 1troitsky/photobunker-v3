import {expect,test} from '@playwright/test'

test('P2 Viewer: native crop/rotate/color creates an independent encrypted Browser copy',async({page,context})=>{
  test.setTimeout(120000)
  await page.goto('/settings');await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check();await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser');await context.setOffline(true)
  const source=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=200;canvas.height=100
    const ctx=canvas.getContext('2d')!;ctx.fillStyle='#e44';ctx.fillRect(0,0,100,100);ctx.fillStyle='#25a';ctx.fillRect(100,0,100,100)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('jpeg')),'image/jpeg',.92))
    const media=await import('/src/features/media/application/media-outbox.ts')
    return {id:await media.enqueueEncryptedMedia(new File([blob],'PRIVATE-CROP.jpg',{type:'image/jpeg'})),bytes:blob.size}
  })
  await context.setOffline(false);await page.goto('/browser/file/media/'+source.id)
  await page.getByTestId('viewer-action-edit').click();await context.setOffline(true)
  await page.getByTestId('file-viewer-aspect-square').click();await page.getByTestId('file-viewer-rotate-right').click()
  await page.locator('.native-photo-tools').getByRole('button',{name:'Цвет',exact:true}).click()
  const saturation=page.getByTestId('file-viewer-photo-saturation');await saturation.focus();await saturation.press('Home')
  await page.locator('.native-photo-tools').getByRole('button',{name:'Рисовать',exact:true}).click()
  const preview=page.getByTestId('file-viewer-crop-preview');await expect(preview).toBeVisible({timeout:30000})
  await expect.poll(()=>preview.evaluate((img:HTMLImageElement)=>[img.naturalWidth,img.naturalHeight])).toEqual([100,100])
  await page.getByTestId('editor-shell-save').click()
  await expect(page).toHaveURL(new RegExp('/browser/file/media/'+source.id+'$'),{timeout:30000})
  const result=await page.evaluate(async id=>{
    const media=await import('/src/features/media/application/media-outbox.ts'),rows=await media.listLocalMedia()
    const original=rows.find(row=>row.mediaId===id),copy=rows.find(row=>row.mediaId!==id)
    if(!original||!copy)throw Error('missing_pair');const file=await media.readLocalMedia(copy.mediaId),bitmap=await createImageBitmap(file.blob)
    const size=[bitmap.width,bitmap.height];bitmap.close();return {count:rows.length,sourceBytes:original.plainBytes,state:copy.state,type:copy.mediaType,name:file.metadata.fileName,size,capture:copy.capture??null}
  },source.id)
  expect(result).toMatchObject({count:2,sourceBytes:source.bytes,state:'queued',type:'photo',size:[100,100],capture:null})
  expect(result.name).toContain('-crop-25-0-50-100-r90')
})
