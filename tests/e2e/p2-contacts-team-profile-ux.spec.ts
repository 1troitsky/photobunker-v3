import {test,expect} from '@playwright/test'

test('Contacts & Teams 1.1: real encrypted team opens its own card without assuming server rights',async({page})=>{
  test.setTimeout(120000)
  await page.setViewportSize({width:390,height:844})
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
  await page.goto('/contacts')
  await page.getByRole('tab',{name:/^Команды \(/}).click()
  await page.getByRole('button',{name:'Создать команду'}).click()
  await page.getByTestId('team-name').fill('PRIVATE TEAM UX')
  await page.getByLabel('Описание').first().fill('Only encrypted members')
  await page.getByTestId('team-create-submit').click()
  // Successful creation opens the durable team's profile directly. This
  // avoids a stale intermediate list round-trip and mirrors the native UX.
  const profile=page.getByTestId('team-profile')
  await expect(profile.getByTestId('team-profile-name')).toHaveText('PRIVATE TEAM UX')
  await expect(profile.getByTestId('team-profile-description')).toHaveText('Only encrypted members')
  await expect(profile.getByTestId('team-profile-members')).toContainText('1 участников')
  const delivery=profile.getByTestId('team-profile-delivery')
  // Management UI appears only after a verifiable remote ACK, not because
  // the card exists or the local owner name was decrypted.
  if(await delivery.count()===0){
    const settings=page.getByTestId('team-profile-settings')
    await expect(settings).toHaveAttribute('aria-label','Настройки команды')
    await settings.click()
    await expect(page.getByRole('dialog',{name:'Настройки команды'})).toBeVisible()
    await page.getByRole('dialog',{name:'Настройки команды'})
      .getByRole('button',{name:'Закрыть'}).click()
    await expect(profile.getByTestId('team-membership-panel')).toBeVisible()
  }else{
    await expect(delivery).toContainText(/ожидает отправки|Конфликт/)
    await expect(page.getByTestId('team-profile-settings')).toBeDisabled()
  }
  await page.getByTestId('team-profile-back').click()
  await expect(profile).toHaveCount(0)
  await expect(page.getByTestId(/^team-row-/)).toBeVisible()
})
