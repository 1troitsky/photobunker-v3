import {expect,type Locator,type Page} from '@playwright/test'

/** Exercise the approved visible Header→sheet journey, never hidden controls. */
export async function openImportSheet(page:Page):Promise<Locator>{
  const sheet=page.getByTestId('browser-import-sheet')
  if(await page.getByTestId('browser-maintenance').isVisible())await page.getByTestId('browser-maintenance-close').click()
  if(await page.getByTestId('browser-archive-preferences').isVisible())await page.getByTestId('browser-settings-close').click()
  if(!await sheet.isVisible()){
    if(!await page.getByTestId('browser-header-upload').isVisible())await page.getByTestId('browser-header-add').click()
    await page.getByTestId('browser-header-upload').click()
  }
  await expect(sheet).toBeVisible()
  return sheet
}
export async function closeImportSheet(page:Page):Promise<void>{
  const sheet=page.getByTestId('browser-import-sheet')
  if(await sheet.isVisible()){
    const close=sheet.getByTestId('browser-import-sheet-close')
    if(await close.isVisible()){
      try{await close.click()}
      catch(error){if(await sheet.isVisible())throw error}
    }
  }
  await expect(sheet).toBeHidden()
}
export async function chooseEncryptedFile(input:Locator,files:Parameters<Locator['setInputFiles']>[0]):Promise<void>{
  const page=input.page(),sheet=await openImportSheet(page)
  await expect(input).toBeVisible();await expect(input).toBeEnabled()
  await input.setInputFiles(files)
  // Await actual durable encryption, not a timer or fabricated server ACK.
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('status').filter({
    hasText:/^(Файл зашифрован и сохранён|Файлы зашифрованы и сохранены) на устройстве\.$/,
  })).toBeVisible()
}

/** One live importer, with advanced operations in the real Browser settings. */
export function mediaImportViews(scope:Page|Locator):Locator{
  const page='page' in scope?scope.page():scope
  return page.getByTestId('media-import-https-form').or(page.getByTestId('browser-import-tools'))
}
export async function openImportPanel(page:Page):Promise<Locator>{
  await openImportSheet(page)
  return mediaImportViews(page)
}
export async function openImportTools(page:Page):Promise<Locator>{
  await closeImportSheet(page)
  await openBrowserMaintenance(page)
  const tools=page.getByTestId('browser-import-tools')
  await expect(tools).toBeVisible()
  return tools
}
export async function openBrowserMaintenance(page:Page):Promise<void>{
  if(await page.getByTestId('browser-import-sheet').isVisible())
    await closeImportSheet(page)
  const maintenance=page.getByTestId('browser-maintenance')
  if(!await maintenance.isVisible()){
    const settings=page.getByTestId('browser-archive-preferences')
    if(!await settings.isVisible()){
      if(!await page.getByTestId('browser-header-settings').isVisible())
        await page.getByTestId('browser-header-more').click()
      await page.getByTestId('browser-header-settings').click()
    }
    await expect(settings).toBeVisible()
    await page.getByTestId('browser-settings-maintenance').click()
  }
  await expect(maintenance).toBeVisible()
}
export async function sendImportedMedia(page:Page):Promise<void>{
  const tools=await openImportTools(page)
  await tools.getByRole('button',{name:'Отправить медиа',exact:true}).click()
}
export async function openMediaExchange(page:Page):Promise<Locator>{
  if(!await page.getByTestId('browser-media-share-sheet').isVisible())await openImportTools(page)
  return page.getByTestId('media-share-panel')
}
