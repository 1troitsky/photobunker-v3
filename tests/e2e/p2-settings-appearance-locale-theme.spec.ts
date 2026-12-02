import {test,expect} from '@playwright/test'

test.use({locale:'en-US',colorScheme:'light'})

test('English first-run, system theme, all accent colors, and explicit language persistence',async({page})=>{
  await page.goto('/settings/appearance')
  const root=page.locator('html')
  await expect(root).toHaveAttribute('lang','en')
  await expect(root).toHaveAttribute('data-ui-scheme','light')
  await expect(page.getByRole('heading',{name:'Appearance',exact:true})).toBeVisible()
  await expect(page.getByTestId('appearance-language-auto')).toHaveAttribute('aria-pressed','true')
  await expect(page.getByTestId('appearance-theme-system')).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('.shell-main')).toHaveCSS('background-color','rgb(245, 245, 245)')
  await page.emulateMedia({colorScheme:'dark'})
  await expect(root).toHaveAttribute('data-ui-scheme','dark')
  await expect(page.locator('.shell-main')).toHaveCSS('background-color','rgb(18, 18, 18)')
  await page.getByTestId('appearance-theme-light').click()
  await expect(root).toHaveAttribute('data-ui-scheme','light')
  const save=page.locator('.appearance-actions button.save')
  for(const [accent,color] of [['gray','rgb(162, 171, 163)'],['amber','rgb(231, 187, 101)'],['coral','rgb(239, 147, 129)'],['green','rgb(30, 215, 96)']] as const){
    await page.getByTestId('appearance-accent-'+accent).click()
    await expect(root).toHaveAttribute('data-ui-accent',accent)
    await expect(save).toHaveCSS('background-color',color)
  }
  await page.getByTestId('appearance-accent-coral').click()
  await page.getByTestId('appearance-language-ru').click()
  await expect(root).toHaveAttribute('lang','ru')
  await expect(page.getByRole('heading',{name:'Оформление',exact:true})).toBeVisible()
  await save.click()
  await page.reload()
  await expect(root).toHaveAttribute('lang','ru')
  await expect(root).toHaveAttribute('data-ui-scheme','light')
  await expect(root).toHaveAttribute('data-ui-accent','coral')
  await expect(save).toHaveCSS('background-color','rgb(239, 147, 129)')
  await page.getByTestId('appearance-language-auto').click()
  await expect(root).toHaveAttribute('lang','en')
  await expect(page.getByRole('heading',{name:'Appearance',exact:true})).toBeVisible()
  await save.click()
  await page.reload()
  await expect(root).toHaveAttribute('lang','en')
})


test('Settings search renders English labels and finds exact translated controls',async({page})=>{
  await page.goto('/settings/search')
  const search=page.getByTestId('settings-search-input')
  await expect(search).toBeVisible()
  await expect(page.getByTestId('settings-search-count')).toHaveText('All settings sections')
  await search.fill('secure clearing')
  const cache=page.getByTestId('settings-search-result-storage-cache')
  await expect(cache).toContainText('Encrypted cache')
  await expect(cache).toHaveAttribute('href','/settings/storage?field=cache')
  await expect(page.getByTestId('settings-search-count')).toHaveText('Results: 1')
  await search.fill('нижняя панель')
  await expect(page.getByTestId('settings-search-result-dock')).toContainText('Navigation bar (Dock)')
})


test('English assignment creation uses localized labels, validation and navigation',async({page})=>{
  await page.goto('/settings')
  await page.getByRole('button',{name:'Create key',exact:true}).click()
  await page.getByLabel('I saved the recovery key').check()
  await page.getByRole('button',{name:'Finish registration'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.getByRole('navigation',{name:'Main navigation'}).locator('a[href="/assignments"]').click()
  await expect(page.getByRole('heading',{name:'Assignments',exact:true})).toBeVisible()
  await expect(page.getByRole('tab',{name:'Active',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'New assignment',exact:true}).click()
  const form=page.getByTestId('assignment-create')
  await expect(page.getByRole('heading',{name:'New assignment',exact:true})).toBeVisible()
  const more=page.getByTestId('assignment-editor-more')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded','true')
  await page.keyboard.press('Escape')
  await expect(more).toHaveAttribute('aria-expanded','false')
  await expect(page.getByTestId('assignment-editor-save')).toBeEnabled()
  await expect(form.locator('#effective-finish')).toHaveText('No end date')
  await page.getByTestId('assignment-editor-save').click()
  await expect(form.getByRole('alert')).toContainText('Enter an assignment name')
  await form.getByLabel('Assignment name').fill('Русское название пользователя')
  await form.getByRole('tab',{name:'Files',exact:true}).click()
  await expect(form.getByRole('heading',{name:'Allowed file types'})).toBeVisible()
  await form.getByRole('tab',{name:'General',exact:true}).click()
  await expect(form.getByLabel('Assignment name')).toHaveValue('Русское название пользователя')
})


test('English camera settings and Browser import keep user folder names unchanged',async({page})=>{
  await page.goto('/settings')
  await page.getByRole('button',{name:'Create key',exact:true}).click()
  await page.getByLabel('I saved the recovery key').check()
  await page.getByRole('button',{name:'Finish registration'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  const dock=page.getByRole('navigation',{name:'Main navigation'})
  await dock.locator('a[href="/camera"]').click()
  const cameraMore=page.getByTestId('camera-header-more')
  await cameraMore.click()
  const grid=page.getByTestId('camera-header-grid')
  const previousGrid=await grid.getAttribute('aria-pressed')
  await grid.click()
  await expect(cameraMore).toHaveAttribute('aria-expanded','false')
  await cameraMore.click()
  await expect(grid).toHaveAttribute('aria-pressed',previousGrid==='true'?'false':'true')
  await page.getByTestId('camera-header-settings').click()
  const settings=page.getByTestId('camera-settings-panel')
  await expect(settings).toBeVisible()
  await expect(settings.getByText('Camera presets',{exact:true})).toBeVisible()
  await expect(settings.getByTestId('camera-photo-quality')).toBeVisible()
  await expect(settings.locator('label[for="camera-photo-quality"]')).toContainText('Photo quality')
  await expect(settings.getByTestId('camera-photo-quality').locator('option[value="high"]')).toHaveText('High')
  await settings.getByRole('button',{name:'Close settings',exact:true}).click()
  await dock.locator('a[href="/browser"]').click()
  await expect(page.getByTestId('browser-tab-personal')).toHaveText('My photos')
  await expect(page.getByTestId('browser-header-add')).toBeEnabled()
  await page.getByTestId('browser-header-add').click()
  await page.getByTestId('browser-header-folder').click()
  await page.getByTestId('browser-folder-name').fill('Русская папка')
  await page.getByRole('button',{name:'Create folder',exact:true}).click()
  await expect(page.getByRole('button',{name:'Русская папка',exact:true})).toBeVisible()
  await page.getByTestId('browser-header-add').click()
  await page.getByTestId('browser-header-upload').click()
  const upload=page.getByTestId('browser-import-sheet')
  await expect(upload.getByText('Choose files from device',{exact:true})).toBeVisible()
  await expect(upload.getByRole('button',{name:'Import from link',exact:true})).toBeVisible()
})


test('Anonymous public card failure is localized without exposing a file',async({page})=>{
  await page.goto('/p/nonexistent-localization-test')
  await expect(page.getByRole('heading',{name:'Access closed',exact:true})).toBeVisible()
  await expect(page.getByText('This file is unavailable via the public link.',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Download file',exact:true})).toBeDisabled()
})


test('English contacts and notification settings retain real controls and honest delivery status',async({page})=>{
  await page.goto('/settings')
  await page.getByRole('button',{name:'Create key',exact:true}).click()
  await page.getByLabel('I saved the recovery key').check()
  await page.getByRole('button',{name:'Finish registration'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/contacts')
  await expect(page.getByRole('tablist',{name:'Contacts and teams'})).toBeVisible()
  await page.goto('/notifications/settings')
  const settings=page.getByTestId('notification-settings-page')
  await expect(settings.getByRole('heading',{name:'Notification settings',exact:true})).toBeVisible()
  await expect(settings.getByText('System push is not available yet.',{exact:true})).toBeVisible()
  await expect(settings.getByTestId('notification-setting-quiet-enabled')).toBeVisible()
  await page.goto('/messages')
  await expect(page.getByTestId('messages-compose')).toHaveAttribute('aria-label','New message')
})


test('Native assignments header opens real settings through overflow',async({page})=>{
  await page.goto('/settings')
  await page.getByRole('button',{name:'Create key',exact:true}).click()
  await page.getByLabel('I saved the recovery key').check()
  await page.getByRole('button',{name:'Finish registration'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/assignments')
  const more=page.getByTestId('assignment-header-more')
  await expect(more).toHaveAttribute('aria-expanded','false')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded','true')
  await page.getByRole('button',{name:'Assignment settings',exact:true}).click()
  await expect(page.getByRole('dialog',{name:'Assignment settings'})).toBeVisible()
  await page.getByRole('dialog',{name:'Assignment settings'}).getByRole('button',{name:'Close',exact:true}).click()
  await expect(more).toHaveAttribute('aria-expanded','false')
})


test('Native shared header and dock fit narrow and desktop settings layouts',async({page})=>{
  await page.goto('/settings/appearance')
  const header=page.locator('.shell-header.native-header')
  const dock=page.locator('.shell-dock')
  await expect(header).toBeVisible()
  await expect(dock).toBeVisible()
  for(const width of [320,390,430,1024]){
    await page.setViewportSize({width,height:844})
    await expect.poll(()=>page.evaluate(()=>{
      const header=document.querySelector<HTMLElement>('.shell-header.native-header')!
      const dock=document.querySelector<HTMLElement>('.shell-dock')!
      const main=document.querySelector<HTMLElement>('.shell-main')!
      const rect=(e:Element)=>e.getBoundingClientRect()
      const inside=(e:Element)=>rect(e).left>=-1&&rect(e).right<=innerWidth+1
      const buttons=[...header.querySelectorAll('.shell-header-actions button')]
      return inside(header)&&inside(dock)&&buttons.every(inside)
        &&buttons.length<=3&&rect(main).bottom<=rect(dock).top+1
        &&rect(dock).width<=551
    })).toBe(true)
  }
  await page.setViewportSize({width:390,height:844})
  await page.getByTestId('settings-native-back').click()
  await expect(page).toHaveURL(/\/settings$/)
})


test('Native settings detail routes use semantic theme text in light and dark',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  const routes=[
    ['/settings/profile','profile-page','.settings-content'],
    ['/settings/profile/edit','profile-edit','.settings-content'],
    ['/settings/security','security-privacy-page','.security-page'],
    ['/settings/payments','payments-page','.billing-page'],
    ['/settings/storage','data-storage-page','.storage-view'],
    ['/settings/help','help-shell-page','.help-center'],
  ] as const
  for(const [path,id,selector] of routes){
    await page.goto(path)
    await expect(page.getByTestId(id)).toBeVisible()
    const surface=page.locator(selector)
    await expect(surface).toBeVisible()
    for(const [scheme,ink] of [['light','rgb(32, 32, 32)'],['dark','rgb(243, 243, 243)']] as const){
      await page.emulateMedia({colorScheme:scheme})
      await expect(page.locator('html')).toHaveAttribute('data-ui-scheme',scheme)
      await expect(surface).toHaveCSS('color',ink)
    }
  }
})
