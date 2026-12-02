import {test,expect} from '@playwright/test'
import {chooseEncryptedFile} from './helpers/browser-import'
import {openBrowserSettings,closeBrowserSettings} from './support/browser-ui'

test('Native Viewer uses the real Browser order, volatile thumbnails and direct protected sharing',async({page,context})=>{
  test.setTimeout(150000)
  await page.setViewportSize({width:390,height:844})
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser')
  await page.getByTestId('browser-tab-personal').click()
  const photos=await page.evaluate(()=>{
    return [1,2,3].map(n=>{
      const c=document.createElement('canvas');c.width=160;c.height=100
      const ctx=c.getContext('2d')!;ctx.fillStyle='hsl('+n*100+' 80% 45%)';ctx.fillRect(0,0,160,100)
      return c.toDataURL('image/png').split(',')[1]!
    })
  })
  for(let i=0;i<photos.length;i++)
    await chooseEncryptedFile(page.getByTestId('media-import-file'),{name:'FILM-'+i+'.png',mimeType:'image/png',buffer:Buffer.from(photos[i]!,'base64')})
  await expect.poll(()=>page.evaluate(async()=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    await m.flushMediaOutbox()
    return (await m.listLocalMedia()).filter(x=>x.state==='synced').length
  }),{timeout:30000}).toBe(3)
  const rows=page.locator('[data-testid^="browser-row-media:"]')
  await expect(rows).toHaveCount(3)
  const keys=await rows.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-testid')!.slice('browser-row-'.length)))
  await rows.first().locator('.entry-open').click()
  await page.getByRole('dialog').getByRole('link',{name:'Открыть файл',exact:true}).click()
  await expect(page.getByTestId('file-viewer-image')).toBeVisible()
  const strip=page.getByTestId('viewer-thumbnail-strip')
  await expect(strip.locator('button')).toHaveCount(3)
  await expect(strip.locator('img')).toHaveCount(3,{timeout:30000})
  expect(await strip.locator('button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-testid')!.slice('viewer-thumbnail-'.length)))).toEqual(keys)
  const oldUrl=await strip.locator('img').first().getAttribute('src')
  expect(oldUrl).toMatch(/^blob:/)
  await page.evaluate(()=>{
    const old=URL.revokeObjectURL.bind(URL),revoked:string[]=[]
    URL.revokeObjectURL=url=>{revoked.push(url);old(url)}
    ;(window as Window&{__revokedStrip?:string[]}).__revokedStrip=revoked
  })
  await strip.locator('button').nth(1).click()
  await expect(page).toHaveURL(new RegExp('/browser/file/media/'+keys[1]!.slice(6)+'$'))
  await expect(page.getByTestId('file-viewer-image')).toBeVisible()
  await expect(strip.locator('button').nth(1)).toHaveAttribute('aria-current','true')
  await expect(page.getByTestId('file-viewer-position')).toHaveText('2 из 3')
  await page.waitForFunction(url=>(window as Window&{__revokedStrip?:string[]}).__revokedStrip?.includes(url!),oldUrl)
  const share=page.getByTestId('viewer-action-share')
  await expect(share).toBeEnabled()
  await share.click()
  const sheet=page.getByTestId('viewer-share-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('media-share-panel')).toBeVisible()
  await expect(sheet.getByText('Выбран файл '+keys[1]!.slice(6,14))).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(share).toBeFocused()
  await expect(page).toHaveURL(new RegExp('/browser/file/media/'+keys[1]!.slice(6)+'$'))
  // UI disables the transfer when offline rather than exposing plaintext.
  await context.setOffline(true)
  await expect(share).toBeDisabled({timeout:20000})
  await page.goBack()
  await expect(page).toHaveURL(/\/browser$/)
  await expect(page.getByTestId('browser-tab-personal')).toHaveAttribute('aria-selected','true')
  await expect(rows).toHaveCount(3)
  // Filter and search are independent controls; closing search must not
  // reset a chosen media type. Display settings need no Apply or network.
  await page.getByTestId('browser-filter-video').click()
  await expect(rows).toHaveCount(0)
  await page.getByTestId('browser-header-search').click()
  await page.getByTestId('browser-header-search').click()
  await expect(page.getByTestId('browser-filter-video')).toHaveAttribute('aria-pressed','true')
  await page.getByTestId('browser-filter-all').click()
  await openBrowserSettings(page)
  await page.getByTestId('browser-sort').selectOption('name')
  await expect(page.getByRole('dialog',{name:'Настройки Browser'}).getByRole('button',{name:'Применить',exact:true})).toHaveCount(0)
  await closeBrowserSettings(page)
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('FILM-0.png')
  await context.setOffline(false)
  await page.reload()
  await openBrowserSettings(page)
  await expect(page.getByTestId('browser-sort')).toHaveValue('name')
  await closeBrowserSettings(page)
})
