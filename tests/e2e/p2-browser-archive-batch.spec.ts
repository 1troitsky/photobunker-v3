import {sendImportedMedia} from './helpers/browser-import'
import {mediaImportViews} from './helpers/browser-import'
import {browserControl,browserHeader} from './support/browser-ui'
import {openImportSheet,closeImportSheet} from './helpers/browser-import'
import {expect,test} from '@playwright/test'
import type {Locator} from '@playwright/test'

async function ensureFileMenu(row:Locator):Promise<void>{
  if(!await row.page().getByTestId('browser-file-menu-panel').isVisible())
    await row.getByTestId('browser-file-menu-toggle').click()
}

test('P2 Browser: owner-confirmed sequential batch archive and restore use real signed per-file ledger',async({browser})=>{
  test.setTimeout(175000)
  const context=await browser.newContext()
  const page=await context.newPage()
  try{
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
    await page.goto('/browser')
    await expect(page.getByTestId('browser-pref-unconfirmed')).toHaveCount(0)
    await openImportSheet(page)
    const picker=page.getByTestId('media-import-file')
    for(const [i,label] of ['AUDIO-A','AUDIO-B'].entries()){
      await picker.setInputFiles({
        name:'PRIVATE-BATCH-'+label+'.wav',mimeType:'audio/wav',
        buffer:Buffer.alloc(8192,0x31+i),
      })
      await expect(page.locator('[data-testid^="browser-row-media:"]'))
        .toHaveCount(i+1,{timeout:20000})
    }
    await sendImportedMedia(mediaImportViews(page).page())
    await page.evaluate(async()=>{
      const module=await import('/src/features/media/application/media-outbox.ts')
      await module.synchronizeMedia()
    })
    await expect.poll(()=>page.evaluate(async()=>{
      const module=await import('/src/features/media/application/media-outbox.ts')
      return (await module.listLocalMedia()).filter(x=>x.state==='synced').length
    }),{timeout:30000}).toBe(2)
    await closeImportSheet(page)
    await browserControl(page,'Обновить')
    const row=page.locator('[data-testid^="browser-row-media:"]')
    await expect(row).toHaveCount(2,{timeout:15000})
    await ensureFileMenu(row.first())
    await expect(page.getByTestId('browser-file-menu-panel').getByRole('button',{name:/Архивировать файл/}))
      .toBeEnabled()
    await browserHeader(page,'select')
    await page.getByTestId('browser-selection-actions').click()
    await page.getByRole('button',{name:'Выбрать всё',exact:true}).click()
    await page.getByTestId('browser-selection-actions').click()
    await expect(page.getByTestId('browser-bulk-archive')).toContainText('(2)')
    await page.getByTestId('browser-bulk-archive').click()
    await page.getByTestId('browser-archive-confirmation')
      .getByRole('button',{name:'В архив',exact:true}).click()
    await expect(page.getByTestId('browser-bulk-status'))
      .toContainText('Обработано файлов: 2.',{timeout:30000})
    await expect(row).toHaveCount(0)
    await page.getByTestId('browser-tab-archive').click()
    await expect(row).toHaveCount(2)
    await browserHeader(page,'select')
    await page.getByTestId('browser-selection-actions').click()
    await page.getByRole('button',{name:'Выбрать всё',exact:true}).click()
    await page.getByTestId('browser-selection-actions').click()
    await page.getByTestId('browser-bulk-restore').click()
    await page.getByTestId('browser-archive-confirmation')
      .getByRole('button',{name:'Восстановить',exact:true}).click()
    await expect(page.getByTestId('browser-bulk-status'))
      .toContainText('Обработано файлов: 2.',{timeout:30000})
    await expect(row).toHaveCount(0)
    await page.getByTestId('browser-tab-personal').click()
    await expect(row).toHaveCount(2)
    const restored=await page.evaluate(async()=>{
      const response=await fetch('/browser/v1/archive')
      const body=await response.json() as {
        items:Array<{kind:string;revision:number;state:string;assetId:string}>
      }
      return body.items
    })
    expect(restored).toHaveLength(2)
    expect(restored.map(x=>({state:x.state,revision:x.revision})))
      .toEqual([{state:'restored',revision:2},{state:'restored',revision:2}])
  }finally{await context.close()}
})
