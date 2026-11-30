// @vitest-environment jsdom
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest'
import { createApp,nextTick,type App } from 'vue'
import { activeSession,type Session } from '../features/identity/application/session'
const mock=vi.hoisted(()=>({
  load:vi.fn(),save:vi.fn(),push:vi.fn(),
  route:{query:{field:undefined as string|undefined}},
  defaults:{version:3 as const,invitations:true,deadlines:true,
    expiry:true,newFiles:true,reviews:true,backups:true,subscription:true,
    badges:true,quietEnabled:false,quietStart:1320,quietEnd:480},
}))
const defaults=mock.defaults
vi.mock('vue-router',()=>({
  useRouter:()=>({push:mock.push}),useRoute:()=>mock.route,
}))
vi.mock('../features/notifications/application/local-inbox',()=>({
  defaultNotificationPreferences:mock.defaults,
  readNotificationPreferences:mock.load,
  saveNotificationPreferences:mock.save,
}))
import NotificationSettingsView from './NotificationSettingsView.vue'
let app:App|undefined,host:HTMLElement
function session(accountId='11111111-1111-4111-8111-111111111111'):Session{
  return {accountId,deviceId:'22222222-2222-4222-8222-222222222222',
    pkg:{akek:'test-key',revision:1},online:false} as unknown as Session
}
async function settle():Promise<void>{
  for(let i=0;i<8;i++){await Promise.resolve();await nextTick()}
}
async function mount():Promise<void>{
  app=createApp(NotificationSettingsView);app.mount(host);await settle()
}
function el(id:string):HTMLInputElement{
  const item=host.querySelector<HTMLInputElement>('[data-testid="'+id+'"]')
  if(!item)throw Error('missing '+id)
  return item
}
beforeEach(()=>{
  host=document.createElement('div');document.body.appendChild(host)
  mock.load.mockReset().mockResolvedValue({...defaults})
  mock.save.mockReset().mockResolvedValue(undefined)
  mock.push.mockReset().mockResolvedValue(undefined)
  mock.route.query.field=undefined
  activeSession.value=session()
})
afterEach(()=>{
  app?.unmount();app=undefined;host.remove();activeSession.value=null
  vi.unstubAllGlobals()
})
describe('Encrypted device-local notification display settings',()=>{
  it.each([
    ['quiet','notification-setting-quiet-enabled'],
    ['invitations','notification-setting-invitations'],
    ['newFiles','notification-setting-newFiles'],
    ['reviews','notification-setting-reviews'],
    ['backups','notification-setting-backups'],
    ['subscription','notification-setting-subscription'],
    ['delivery','notification-check-delivery'],
  ])('focuses the exact searchable notification setting %s after encrypted loading',
    async(field,testId)=>{
      mock.route.query.field=field
      await mount()
      expect(document.activeElement).toBe(el(testId))
      // Deep-link navigation does not silently change encrypted device preferences.
      expect(mock.save).not.toHaveBeenCalled()
    })
  it('saves local categories, never exposes push or security opt out',async()=>{
    await mount()
    expect(el('notification-setting-push').disabled).toBe(true)
    expect(host.textContent).toContain('Всегда включены')
    expect(el('notification-settings-save').disabled).toBe(true)
    const toggle=el('notification-setting-invitations')
    toggle.checked=false
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    expect(el('notification-settings-save').disabled).toBe(false)
    el('notification-settings-save').click()
    await settle()
    expect(mock.save).toHaveBeenCalledWith({...defaults,invitations:false})
    expect(host.textContent).toContain('Сохранено в зашифрованном')
  })
  it('saves independent notification categories without disabling security events',async()=>{
    await mount()
    expect(host.textContent).toContain('События безопасности')
    for(const id of ['newFiles','reviews','backups','subscription']){
      const control=el('notification-setting-'+id)
      control.checked=false
      control.dispatchEvent(new Event('change',{bubbles:true}))
      await settle()
    }
    el('notification-settings-save').click()
    await settle()
    expect(mock.save).toHaveBeenCalledWith({
      ...defaults,newFiles:false,reviews:false,backups:false,subscription:false,
    })
    expect(host.textContent).toContain('Всегда включены')
  })
  it('persists overnight quiet hours without hiding security controls',async()=>{
    await mount()
    const toggle=el('notification-setting-quiet-enabled')
    toggle.checked=true
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    const start=el('notification-setting-quiet-start')
    start.value='23:30'
    start.dispatchEvent(new Event('change',{bubbles:true}))
    const end=el('notification-setting-quiet-end')
    end.value='07:15'
    end.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    el('notification-settings-save').click()
    await settle()
    expect(mock.save).toHaveBeenCalledWith({
      ...defaults,quietEnabled:true,quietStart:1410,quietEnd:435,
    })
    expect(host.textContent).toContain('Всегда включены')
    expect(el('notification-setting-push').disabled).toBe(true)
  })
  it('allows editing unrelated options when quiet hours are off and clock fields are equal',async()=>{
    await mount()
    const quiet=el('notification-setting-quiet-enabled')
    quiet.checked=true;quiet.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    const end=el('notification-setting-quiet-end')
    end.value='22:00';end.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    quiet.checked=false;quiet.dispatchEvent(new Event('change',{bubbles:true}))
    const expiry=el('notification-setting-expiry')
    expiry.checked=false;expiry.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    el('notification-settings-save').click();await settle()
    expect(mock.save).toHaveBeenCalledWith({
      ...defaults,quietEnabled:false,quietStart:1320,quietEnd:1320,expiry:false,
    })
    expect(host.textContent).not.toContain('Начало и окончание тихих часов не должны совпадать.')
  })
  it('checks actual device permission without requesting permission or claiming push delivery',async()=>{
    const requestPermission=vi.fn()
    vi.stubGlobal('Notification',{permission:'denied',requestPermission})
    await mount()
    const dialog=host.querySelector('dialog')!
    expect(dialog.open).toBe(false)
    dialog.showModal=vi.fn(()=>{dialog.open=true})
    const check=el('notification-check-delivery')
    check.click();await settle()
    expect(dialog.open).toBe(true)
    expect(host.querySelector('[data-testid="notification-internal-status"]')?.textContent)
      .toContain('без разрешения системы')
    expect(host.querySelector('[data-testid="notification-system-status"]')?.textContent)
      .toContain('пока')
    expect(host.querySelector('[data-testid="notification-permission-status"]')?.textContent)
      .toContain('запрещено')
    // User-facing copy is white-label; the repository's technical slug
    // must never become the displayed product name.
    expect(host.querySelector('[data-testid="notification-delivery-status"]')?.textContent)
      .not.toMatch(/PhotoBunker/i)
    expect(requestPermission).not.toHaveBeenCalled()
  })
  it('clears stale saved confirmation after changing quiet hours again',async()=>{
    await mount()
    const toggle=el('notification-setting-quiet-enabled')
    toggle.checked=true
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    el('notification-settings-save').click()
    await settle()
    expect(host.textContent).toContain('Сохранено в зашифрованном')
    toggle.checked=false
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    expect(host.textContent).not.toContain('Сохранено в зашифрованном')
    expect(el('notification-settings-save').disabled).toBe(false)
  })
  it('does not claim save on storage failure and retains a dirty draft',async()=>{
    mock.save.mockRejectedValueOnce(new Error('quota'))
    await mount()
    const toggle=el('notification-setting-expiry')
    toggle.checked=false;toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle() // Vue must update the Save button's disabled state.
    el('notification-settings-save').click()
    await settle()
    expect(host.textContent).toContain('Не удалось сохранить')
    expect(el('notification-settings-save').disabled).toBe(false)
  })
  it('keeps unsaved local switches when the same device finishes online proof',async()=>{
    await mount()
    const toggle=el('notification-setting-invitations')
    toggle.checked=false
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    activeSession.value={...session(),online:true}
    await settle()
    expect(el('notification-setting-invitations').checked).toBe(false)
    expect(el('notification-settings-save').disabled).toBe(false)
    expect(mock.load).toHaveBeenCalledTimes(1)
  })
  it('does not report a prior account save after identity changes mid-write',async()=>{
    let finish:((value:undefined)=>void)|undefined
    mock.save.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve}))
    await mount()
    const toggle=el('notification-setting-invitations')
    toggle.checked=false
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    el('notification-settings-save').click()
    await settle()
    expect(mock.save).toHaveBeenCalledOnce()
    activeSession.value=session('33333333-3333-4333-8333-333333333333')
    await settle()
    finish?.(undefined)
    await settle()
    expect(host.textContent).not.toContain('Сохранено в зашифрованном')
    expect(el('notification-setting-invitations').checked).toBe(true)
    expect(el('notification-settings-save').disabled).toBe(true)
  })
  it('old account save completion cannot release a new account in-flight save',async()=>{
    let completeOld:(()=>void)|undefined
    let completeNew:(()=>void)|undefined
    mock.save.mockImplementationOnce(()=>new Promise<void>(resolve=>{completeOld=resolve}))
      .mockImplementationOnce(()=>new Promise<void>(resolve=>{completeNew=resolve}))
    await mount()
    const oldToggle=el('notification-setting-invitations')
    oldToggle.checked=false
    oldToggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    el('notification-settings-save').click()
    await settle()
    expect(mock.save).toHaveBeenCalledTimes(1)
    // A new account must not inherit the previous pending save lock.
    activeSession.value=session('33333333-3333-4333-8333-333333333333')
    await settle()
    expect(el('notification-settings-save').disabled).toBe(true)
    const nextToggle=el('notification-setting-expiry')
    nextToggle.checked=false
    nextToggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    el('notification-settings-save').click()
    await settle()
    expect(mock.save).toHaveBeenCalledTimes(2)
    expect(el('notification-settings-save').disabled).toBe(true)
    // The old asynchronous finally must not unlock the NEW pending write.
    completeOld?.()
    await settle()
    expect(el('notification-settings-save').disabled).toBe(true)
    expect(host.textContent).not.toContain('Сохранено в зашифрованном')
    completeNew?.()
    await settle()
    expect(host.textContent).toContain('Сохранено в зашифрованном')
  })
  it('never applies encrypted preferences loaded for the previous account after switch',async()=>{
    let finish:((v:typeof defaults)=>void)|undefined
    mock.load.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    await mount()
    activeSession.value=session('33333333-3333-4333-8333-333333333333')
    finish?.({...defaults,invitations:false})
    await settle()
    expect(el('notification-setting-invitations').checked).toBe(true)
    expect(mock.save).not.toHaveBeenCalled()
  })
})
