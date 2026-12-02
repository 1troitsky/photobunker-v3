import {chooseEncryptedFile} from './helpers/browser-import'
import {browserHeader} from './support/browser-ui'
import {expect,test} from '@playwright/test'

test('Browser v3: opening section and folder-first display are real and device-persistent',async({page,context})=>{
  test.setTimeout(130000)
  await page.setViewportSize({width:390,height:844})
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/browser')
  await expect(page.getByTestId('browser-tab-personal'))
    .toHaveAttribute('aria-selected','true')
  await page.getByTestId('browser-tab-active').click()
  await browserHeader(page,'folder')
  await page.getByTestId('browser-folder-name').fill('Local display layout')
  await page.getByRole('button',{name:'Создать папку',exact:true}).click()
  const parent=page.getByRole('button',{name:'Local display layout',exact:true})
  await expect(parent).toBeVisible()
  await parent.click()
  await browserHeader(page,'folder')
  await page.getByTestId('browser-folder-name').fill('Nested display layout')
  await page.getByRole('button',{name:'Создать папку',exact:true}).click()
  const folder=page.getByRole('button',{name:'Nested display layout',exact:true})
  await expect(folder).toBeVisible()

  await context.setOffline(true)
  await chooseEncryptedFile(page.getByTestId('media-import-file'),{
    name:'PRESENTATION-ONLY.wav',mimeType:'audio/wav',
    buffer:Buffer.alloc(8192,0x44),
  })
  const file=page.locator('[data-testid^="browser-row-media:"]')
  await expect(file).toHaveCount(1,{timeout:25000})
  const initialFolderBox=await folder.boundingBox(),initialFileBox=await file.boundingBox()
  expect(initialFolderBox&&initialFileBox&&initialFolderBox.y<initialFileBox.y).toBe(true)
  await browserHeader(page,'settings')
  await expect(page.getByTestId('browser-pref-open-first')).toHaveValue('personal')
  await expect(page.getByTestId('browser-pref-folders-first')).toBeChecked()
  await page.getByTestId('browser-pref-folders-first').uncheck()
  await page.getByTestId('browser-pref-open-first').selectOption('all')
  await page.getByTestId('browser-settings-close').click()

  await expect(folder).toBeVisible()
  await expect(file).toHaveCount(1)
  const changedFolderBox=await folder.boundingBox(),changedFileBox=await file.boundingBox()
  expect(changedFolderBox&&changedFileBox&&changedFileBox.y<changedFolderBox.y).toBe(true)

  // PB3 cold-offline navigation is blocked by design; a real online page
  // reload can still reopen locally encrypted rows after bootstrapping.
  await context.setOffline(false)
  await page.reload()
  await expect(page.getByTestId('browser-tab-active'))
    .toHaveAttribute('aria-selected','true')
  await parent.click()
  // Personal media includes all three supported types, not only JPEG.
  await expect(file).toHaveCount(1)
  await expect(file).toHaveAttribute('data-plain-bytes','8192')
  await expect(folder).toBeVisible()
  await browserHeader(page,'settings')
  await expect(page.getByTestId('browser-pref-open-first')).toHaveValue('all')
  await expect(page.getByTestId('browser-pref-folders-first')).not.toBeChecked()
  await page.getByTestId('browser-pref-folders-first').check()
  await page.getByTestId('browser-pref-open-first').selectOption('personal')
  await page.getByTestId('browser-settings-close').click()
  await expect(folder).toBeVisible()
  await expect(file).toHaveCount(1)
  // The device preference does not mutate encrypted folder placement or
  // original AES-GCM file bytes, even after reload and another ordering.
  const bytes=await page.evaluate(async()=>{
    const m=await import('/src/features/media/application/media-outbox.ts')
    const saved=await m.listLocalMedia()
    return saved.find(item=>item.mediaType==='audio')?.plainBytes
  })
  expect(bytes).toBe(8192)
})
