import {expect,test} from '@playwright/test'

test('P2 Viewer: native shape stroke and fill flatten into a separate E2EE JPEG',async({page,context})=>{
  test.setTimeout(120000)
  await page.goto('/settings');await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser');await context.setOffline(true)
  const source=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240
    const ctx=canvas.getContext('2d')!;ctx.fillStyle='#fff';ctx.fillRect(0,0,320,240)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('jpeg')),'image/jpeg',.9))
    const media=await import('/src/features/media/application/media-outbox.ts')
    return {id:await media.enqueueEncryptedMedia(new File([blob],'SOURCE-SHAPE.jpg',{type:'image/jpeg'})),bytes:blob.size}
  })
  await context.setOffline(false);await page.goto('/browser/file/media/'+source.id)
  await page.getByTestId('viewer-action-edit').click();await context.setOffline(true)
  await page.locator('.native-photo-tools').getByRole('button',{name:'Рисовать',exact:true}).click()
  await page.locator('.native-draw-switch').getByRole('button',{name:'Фигуры',exact:true}).click()
  await page.getByTestId('file-viewer-shape-type-circle').click()
  const image=page.getByTestId('file-viewer-crop-preview'),area=(await image.boundingBox())!
  await page.mouse.move(area.x+50,area.y+40);await page.mouse.down();await page.mouse.move(area.x+180,area.y+160,{steps:5});await page.mouse.up()
  await expect(page.locator('.file-viewer-photo-shape-layer')).toHaveCount(1)
  await page.getByTestId('file-viewer-shape-fill').fill('#00ff00')
  await page.getByTestId('file-viewer-shape-stroke').fill('#ff0000')
  await page.getByTestId('file-viewer-shape-filled').check()
  await expect(page.getByTestId('editor-shell-save')).toBeEnabled()
  await page.getByTestId('editor-shell-save').click()
  await expect(page).toHaveURL(new RegExp('/browser/file/media/'+source.id+'$'),{timeout:30000})
  const result=await page.evaluate(async originalId=>{
    const media=await import('/src/features/media/application/media-outbox.ts')
    const rows=await media.listLocalMedia(),next=rows.find(row=>row.mediaId!==originalId)
    if(!next)throw Error('missing_derivative')
    const file=await media.readLocalMedia(next.mediaId),bitmap=await createImageBitmap(file.blob)
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height
    const ctx=canvas.getContext('2d')!;ctx.drawImage(bitmap,0,0);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
    let green=0,red=0
    for(let i=0;i<pixels.length;i+=4){if(pixels[i+1]!>pixels[i]!+60)green++;if(pixels[i]!>pixels[i+1]!+60)red++}
    bitmap.close();return {count:rows.length,size:file.blob.size,name:file.metadata.fileName,green,red,leak:JSON.stringify(next).includes('#00ff00')}
  },source.id)
  expect(result.count).toBe(2);expect(result.size).toBeGreaterThan(128)
  expect(result.name).toContain('-shape.jpg');expect(result.green).toBeGreaterThan(20);expect(result.red).toBeGreaterThan(2);expect(result.leak).toBe(false)
})
