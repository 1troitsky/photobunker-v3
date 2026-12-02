import {expect,test} from '@playwright/test'

test('P2 Viewer: native inline photo text is flattened only into a new E2EE JPEG',async({page,context})=>{
  test.setTimeout(120000)
  await page.goto('/settings');await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check();await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser');await context.setOffline(true)
  const id=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240
    const ctx=canvas.getContext('2d')!;ctx.fillStyle='#fff';ctx.fillRect(0,0,320,240)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('jpeg')),'image/jpeg',.92))
    const media=await import('/src/features/media/application/media-outbox.ts')
    return media.enqueueEncryptedMedia(new File([blob],'PRIVATE-TEXT.jpg',{type:'image/jpeg'}))
  })
  await context.setOffline(false);await page.goto('/browser/file/media/'+id);await page.getByTestId('viewer-action-edit').click()
  await context.setOffline(true);await page.locator('.native-photo-tools').getByRole('button',{name:'Текст',exact:true}).click()
  const preview=page.getByTestId('file-viewer-crop-preview');await expect(preview).toBeVisible({timeout:30000})
  await preview.click({position:{x:70,y:60}})
  await page.getByTestId('file-viewer-inline-text-input').fill('СЕКРЕТ')
  await page.getByTestId('file-viewer-inline-text-input').press('Control+Enter')
  await expect(page.locator('.file-viewer-photo-text-layer')).toContainText('СЕКРЕТ')
  await page.getByTestId('file-viewer-text-color').fill('#ff0000')
  await page.getByTestId('editor-shell-save').click()
  await expect(page).toHaveURL(new RegExp('/browser/file/media/'+id+'$'),{timeout:30000})
  const saved=await page.evaluate(async source=>{
    const media=await import('/src/features/media/application/media-outbox.ts'),rows=await media.listLocalMedia(),copy=rows.find(row=>row.mediaId!==source)
    if(!copy)throw Error('missing_copy');const file=await media.readLocalMedia(copy.mediaId),bitmap=await createImageBitmap(file.blob)
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;const ctx=canvas.getContext('2d')!;ctx.drawImage(bitmap,0,0)
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;let red=0
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]!>pixels[i+1]!+60&&pixels[i]!>pixels[i+2]!+60)red++
    bitmap.close();return {count:rows.length,name:file.metadata.fileName,red,leak:JSON.stringify(copy).includes('СЕКРЕТ')}
  },id)
  expect(saved.count).toBe(2);expect(saved.name).toContain('-text.jpg');expect(saved.red).toBeGreaterThan(10);expect(saved.leak).toBe(false)
})
