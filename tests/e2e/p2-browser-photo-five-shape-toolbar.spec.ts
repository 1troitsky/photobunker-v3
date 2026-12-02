import {expect,test} from '@playwright/test'

test('P2 V-50: five native shape tools stay on one mobile row and flatten into encrypted JPEG',async({page,context})=>{
  test.setTimeout(120000);await page.setViewportSize({width:390,height:844})
  await page.goto('/settings');await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check();await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser');await context.setOffline(true)
  const id=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240;const ctx=canvas.getContext('2d')!;ctx.fillStyle='#fff';ctx.fillRect(0,0,320,240)
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('jpeg')),'image/jpeg',.9))
    const media=await import('/src/features/media/application/media-outbox.ts');return media.enqueueEncryptedMedia(new File([blob],'FIVE-SHAPES.jpg',{type:'image/jpeg'}))
  })
  await context.setOffline(false);await page.goto('/browser/file/media/'+id);await page.getByTestId('viewer-action-edit').click();await context.setOffline(true)
  await page.locator('.native-photo-tools').getByRole('button',{name:'Рисовать',exact:true}).click()
  await page.locator('.native-draw-switch').getByRole('button',{name:'Фигуры',exact:true}).click()
  const kinds=['arrow','circle','square','triangle','star'] as const,boxes=[]
  for(const kind of kinds){const button=page.getByTestId('file-viewer-shape-type-'+kind);await expect(button).toBeVisible();boxes.push((await button.boundingBox())!);await button.click();await expect(button).toHaveAttribute('aria-pressed','true')}
  const top=boxes[0]!.y;for(const box of boxes)expect(Math.abs(box.y-top)).toBeLessThan(2)
  await page.getByTestId('file-viewer-shape-type-circle').click()
  const image=page.getByTestId('file-viewer-crop-preview'),area=(await image.boundingBox())!
  await page.mouse.move(area.x+40,area.y+40);await page.mouse.down();await page.mouse.move(area.x+150,area.y+150,{steps:5});await page.mouse.up()
  await expect(page.locator('.file-viewer-photo-shape-layer')).toHaveCount(1)
  await page.getByTestId('file-viewer-shape-fill').fill('#00ff00');await page.getByTestId('file-viewer-shape-stroke').fill('#ff0000');await page.getByTestId('file-viewer-shape-filled').check()
  await page.getByTestId('editor-shell-save').click();await expect(page).toHaveURL(new RegExp('/browser/file/media/'+id+'$'),{timeout:30000})
  const saved=await page.evaluate(async source=>{const media=await import('/src/features/media/application/media-outbox.ts'),rows=await media.listLocalMedia(),copy=rows.find(row=>row.mediaId!==source);if(!copy)throw Error('missing');const file=await media.readLocalMedia(copy.mediaId);return {count:rows.length,name:file.metadata.fileName,size:file.blob.size,leak:JSON.stringify(copy).includes('#00ff00')}},id)
  expect(saved.count).toBe(2);expect(saved.name).toContain('-shape.jpg');expect(saved.size).toBeGreaterThan(128);expect(saved.leak).toBe(false)
})
