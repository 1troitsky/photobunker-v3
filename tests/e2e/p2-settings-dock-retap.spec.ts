import { expect, test } from '@playwright/test'

test('UX Dock retap: Settings goes back one in-section screen and root never stacks',async({browser})=>{
  test.setTimeout(130000)
  const context=await browser.newContext()
  const page=await context.newPage()
  try {
    await page.goto('/settings')
    await page.getByRole('button',{name:'Создать ключ'}).click()
    await page.getByLabel('Я сохранил ключ восстановления').check()
    await page.getByRole('button',{name:'Завершить регистрацию'}).click()
    await expect(page.getByTestId('fieldwork-settings')).toBeVisible()

    const dock=page.getByRole('navigation',{name:'Главная навигация'})
    const settings=dock.getByRole('link',{name:'Профиль / Настройки',exact:true})
    const rootPosition=await page.evaluate(()=>window.history.state?.position)
    await settings.click()
    await expect(page).toHaveURL(/\/settings$/)
    expect(await page.evaluate(()=>window.history.state?.position)).toBe(rootPosition)

    // A child reached from Settings retaps to its actual parent.
    await page.getByTestId('settings-nav-appearance').click()
    await expect(page).toHaveURL(/\/settings\/appearance$/)
    await settings.click()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(page.getByTestId('fieldwork-settings')).toBeVisible()

    // The search-to-field journey has TWO in-section levels:
    // Appearance -> Search (preserving 'dock') -> Settings.
    await page.locator('.shell-header')
      .getByRole('button',{name:'Поиск по настройкам'}).click()
    await page.getByTestId('settings-search-input').fill('dock')
    await page.getByTestId('settings-search-result-dock').click()
    await expect(page).toHaveURL(/\/settings\/appearance\?field=dock$/)
    await settings.click()
    await expect(page).toHaveURL(/\/settings\/search\?q=dock$/)
    await expect(page.getByTestId('settings-search-input')).toHaveValue('dock')
    await settings.click()
    await expect(page).toHaveURL(/\/settings$/)

    // Repeated top-level tap does not produce a duplicate history record.
    const finalPosition=await page.evaluate(()=>window.history.state?.position)
    await settings.click()
    await settings.click()
    await expect(page).toHaveURL(/\/settings$/)
    expect(await page.evaluate(()=>window.history.state?.position))
      .toBe(finalPosition)
  } finally {await context.close()}
})

test('UX Dock retap: editor -> viewer -> browser without external history back',async({browser})=>{
  test.setTimeout(130000)
  const context=await browser.newContext()
  const page=await context.newPage()
  try {
    // A direct editor deep link with no verified previous Viewer route
    // must use replace-to-parent. No real E2EE media may be fabricated.
    const file='/browser/file/photo/00000000-0000-4000-8000-000000000001'
    await page.goto(file+'/edit')
    const dock=page.getByRole('navigation',{name:'Главная навигация'})
    const browserLink=dock.getByRole('link',{name:'Browser',exact:true})
    await expect(browserLink).toHaveAttribute('aria-current','page')
    await browserLink.click()
    await expect(page).toHaveURL(new RegExp(file+'$'))
    await browserLink.click()
    await expect(page).toHaveURL(/\/browser$/)

    // Repeated click at Browser root must not reload/fetch a new page.
    const historyPosition=await page.evaluate(()=>window.history.state?.position)
    await browserLink.click()
    await expect(page).toHaveURL(/\/browser$/)
    expect(await page.evaluate(()=>window.history.state?.position))
      .toBe(historyPosition)
  } finally {await context.close()}
})

test('Dock tabs restore independent nested routes and list controls in one unlocked session',async({page})=>{
  test.setTimeout(130000)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.getByTestId('fieldwork-settings')).toBeVisible()
  const dock=page.getByRole('navigation',{name:'Главная навигация'})
  const settings=dock.getByRole('link',{name:'Профиль / Настройки',exact:true})
  const assignments=dock.getByRole('link',{name:'Задания',exact:true})
  const browser=dock.getByRole('link',{name:'Browser',exact:true})
  await page.locator('.shell-header').getByRole('button',{name:'Поиск по настройкам'}).click()
  await page.getByTestId('settings-search-input').fill('dock')
  await page.getByTestId('settings-search-result-dock').click()
  await expect(page).toHaveURL(/\/settings\/appearance\?field=dock$/)

  await assignments.click()
  await page.getByRole('tab',{name:'Архив',exact:true}).click()
  await page.locator('.shell-header').getByRole('button',{name:'Поиск',exact:true}).click()
  await page.getByRole('searchbox',{name:'Поиск заданий'}).fill('local query')

  await browser.click()
  await page.getByTestId('browser-view-list').click()
  await page.getByTestId('browser-header-search').click()
  await page.getByTestId('browser-search').fill('local photo')

  await settings.click()
  await expect(page).toHaveURL(/\/settings\/appearance\?field=dock$/)
  // Back must remain inside Settings, even though the immediately preceding
  // browser history entry belongs to Browser.
  await settings.click()
  await expect(page).toHaveURL(/\/settings\/search\?q=dock$/)
  await expect(page.getByTestId('settings-search-input')).toHaveValue('dock')
  await assignments.click()
  await expect(page.getByRole('tab',{name:'Архив',exact:true})).toHaveAttribute('aria-selected','true')
  await expect(page.getByRole('searchbox',{name:'Поиск заданий'})).toHaveValue('local query')
  await browser.click()
  await expect(page.getByTestId('browser-view-list')).toHaveAttribute('aria-pressed','true')
  await expect(page.getByTestId('browser-search')).toHaveValue('local photo')
  await settings.click()
  await expect(page).toHaveURL(/\/settings\/search\?q=dock$/)
  await settings.click()
  await expect(page).toHaveURL(/\/settings$/)
})

test('Dock suspends unsaved Appearance and Profile drafts without saving or losing them',async({page})=>{
  test.setTimeout(130000)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.getByTestId('fieldwork-settings')).toBeVisible()
  const dock=page.getByRole('navigation',{name:'Главная навигация'})
  const settings=dock.getByRole('link',{name:'Профиль / Настройки',exact:true})
  const assignments=dock.getByRole('link',{name:'Задания',exact:true})
  await page.getByTestId('settings-nav-appearance').click()
  await page.getByTestId('appearance-theme-light').click()
  await assignments.click()
  await expect(page).toHaveURL(/\/assignments$/)
  await settings.click()
  await expect(page).toHaveURL(/\/settings\/appearance$/)
  await expect(page.getByTestId('appearance-theme-light')).toHaveAttribute('aria-pressed','true')
  // Normal in-section exit still requires the existing discard confirmation.
  page.once('dialog',dialog=>dialog.accept())
  await settings.click()
  await expect(page).toHaveURL(/\/settings$/)
  await page.getByTestId('settings-nav-appearance').click()
  await expect(page.getByTestId('appearance-theme-light')).toHaveAttribute('aria-pressed','false')
  await settings.click()
  await expect(page).toHaveURL(/\/settings$/)

  await page.getByTestId('settings-own-profile').click()
  // Existing real profile route, not a test-only component.
  await page.locator('a[href="/settings/profile/edit"]').first().click()
  await page.getByTestId('profile-name').fill('Suspended profile')
  await assignments.click()
  await expect(page).toHaveURL(/\/assignments$/)
  await settings.click()
  await expect(page).toHaveURL(/\/settings\/profile\/edit$/)
  await expect(page.getByTestId('profile-name')).toHaveValue('Suspended profile')
  await page.getByTestId('profile-save').click()
  await expect(page).toHaveURL(/\/settings\/profile$/)
})
