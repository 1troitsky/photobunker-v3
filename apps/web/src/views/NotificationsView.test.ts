// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { activeSession, type Session } from '../features/identity/application/session'

const mocks=vi.hoisted(()=>({
  rows:[] as Array<{id:string;kind:string;targetId:string|null;
    occurredAt:number;readAt:number|null;origin:'local';version:1}>,
  sync:vi.fn(),resolve:vi.fn(),push:vi.fn(),
  local:vi.fn(),mark:vi.fn(),markAll:vi.fn(),
  preferences:vi.fn(),
}))
vi.mock('vue-router',()=>({
  onBeforeRouteLeave:vi.fn(),
  useRouter:()=>({push:mocks.push}),
  RouterLink:{template:'<a><slot /></a>'},
}))
vi.mock('../features/notifications/application/local-inbox',()=>({
  listLocalNotifications:mocks.local,
  defaultNotificationPreferences:{version:3,invitations:true,deadlines:true,expiry:true,
    newFiles:true,reviews:true,backups:true,subscription:true,badges:true,
    quietEnabled:false,quietStart:1320,quietEnd:480},
  readNotificationPreferences:mocks.preferences,
  notificationBadgeVisible:(kind:string,prefs:{badges:boolean;quietEnabled:boolean;quietStart:number;quietEnd:number},at:Date)=>{
    if(kind==='security')return true
    if(!prefs.badges)return false
    if(!prefs.quietEnabled)return true
    const minute=at.getHours()*60+at.getMinutes()
    return prefs.quietStart<prefs.quietEnd
      ?!(minute>=prefs.quietStart&&minute<prefs.quietEnd)
      :!(minute>=prefs.quietStart||minute<prefs.quietEnd)
  },
  notificationIsVisible:(kind:string,prefs:{
    invitations:boolean;deadlines:boolean;expiry:boolean;newFiles:boolean;
    reviews:boolean;backups:boolean;subscription:boolean;
  })=>kind==='security'||(kind==='team-invite'||kind==='assignment-invite'
    ?prefs.invitations:kind==='file-expiry'?prefs.expiry
      :kind==='assignment-deadline'?prefs.deadlines
      :kind==='new-file'?prefs.newFiles
      :kind==='media-review'?prefs.reviews
      :kind==='backup'?prefs.backups:prefs.subscription),
  markNotificationRead:mocks.mark,
  markAllLocalNotificationsRead:mocks.markAll,
  previewNotification:(row:{id:string;kind:string;occurredAt:number;readAt:number|null})=>({
    id:row.id,kind:row.kind,occurredAt:row.occurredAt,
    read:row.readAt!==null,title:row.kind==='team-invite'?'Приглашение в команду':'Новые материалы',
    description:'Проверить доступ.',
  }),
}))
vi.mock('../features/notifications/application/server-event-sync',()=>({
  syncServerNotifications:mocks.sync,
  resolveNotificationTarget:mocks.resolve,
}))
import NotificationsView from './NotificationsView.vue'
import { notificationShellActions } from '../features/notifications/application/notification-shell-actions'

const ID='44444444-4444-4444-8444-444444444444'
const TARGET='55555555-5555-4555-8555-555555555555'
const moment=1_780_000_000_000
let app:App|undefined
let host:HTMLElement
function identity(online:boolean):Session{
  return {accountId:'11111111-1111-4111-8111-111111111111',
    deviceId:'22222222-2222-4222-8222-222222222222',
    pkg:{akek:'test-key',accountSpki:'test-spki',revision:1},
    online} as unknown as Session
}
async function settle():Promise<void>{
  for(let n=0;n<8;n++){await Promise.resolve();await nextTick()}
}
function el(testId:string):HTMLElement{
  const node=host.querySelector<HTMLElement>('[data-testid="'+testId+'"]')
  if(!node)throw Error('missing '+testId)
  return node
}
async function mount():Promise<void>{
  app=createApp(NotificationsView)
  app.mount(host)
  await settle()
}
beforeEach(()=>{
  host=document.createElement('div')
  document.body.appendChild(host)
  mocks.rows=[{id:ID,kind:'new-file',targetId:TARGET,occurredAt:moment,
    readAt:null,origin:'local',version:1}]
  mocks.local.mockReset().mockImplementation(async()=>mocks.rows.map(x=>({...x})))
  mocks.preferences.mockReset().mockResolvedValue({version:3,invitations:true,deadlines:true,expiry:true,newFiles:true,reviews:true,backups:true,subscription:true,badges:true,quietEnabled:false,quietStart:1320,quietEnd:480})
  mocks.mark.mockReset().mockImplementation(async(id:string)=>{
    mocks.rows=mocks.rows.map(x=>x.id===id?{...x,readAt:moment+1}:x)
    return mocks.rows.find(x=>x.id===id)??null
  })
  mocks.markAll.mockReset().mockImplementation(async()=>{
    const unread=mocks.rows.filter(x=>x.readAt===null).length
    mocks.rows=mocks.rows.map(x=>({...x,readAt:moment+1}))
    return unread
  })
  mocks.sync.mockReset().mockResolvedValue({saved:0,pages:1})
  mocks.resolve.mockReset().mockResolvedValue({kind:'new-file',targetId:TARGET})
  mocks.push.mockReset().mockResolvedValue(undefined)
  activeSession.value=identity(false)
})
afterEach(()=>{
  app?.unmount();app=undefined
  host.remove()
  activeSession.value=null
})
describe('Notifications 1.5 encrypted inbox UI',()=>{
  it('keeps owner-encrypted local records readable but disables server controls after browser offline event',async()=>{
    activeSession.value=identity(true)
    mocks.sync.mockRejectedValueOnce(Error('offline sync'))
    await mount()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    const refresh=el('notifications-refresh') as HTMLButtonElement
    expect(refresh.disabled).toBe(false)
    el('notification-'+ID).querySelector<HTMLButtonElement>('button.inbox-event')!.click()
    await settle()
    expect(el('notification-open')).not.toBeNull()
    window.dispatchEvent(new Event('offline'))
    await settle()
    expect(el('notification-details').textContent).toContain('Для открытия требуется подключение')
    expect(refresh.disabled).toBe(true)
    expect(host.querySelector('[data-testid="notification-open"]')).toBeNull()
    expect(el('notification-'+ID)).not.toBeNull()
    refresh.click()
    await settle()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
  it('rejects a stale server ACL confirmation across offline → online for the same signed account',async()=>{
    activeSession.value=identity(true)
    let complete:((x:{kind:'new-file';targetId:string})=>void)|undefined
    mocks.resolve.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve}))
    await mount()
    el('notification-'+ID).querySelector<HTMLButtonElement>('button.inbox-event')!.click()
    await settle()
    el('notification-open').click()
    await settle()
    expect(mocks.resolve).toHaveBeenCalledWith(ID)
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    await settle()
    complete?.({kind:'new-file',targetId:TARGET})
    await settle()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(mocks.local).toHaveBeenCalled()
  })
  it('refreshes encrypted local state from the server on network recovery without false online proof',async()=>{
    activeSession.value=identity(true)
    await mount()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('offline'))
    await settle()
    expect(el('notification-'+ID)).not.toBeNull()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(mocks.sync).toHaveBeenCalledTimes(2)
    expect(el('notification-'+ID)).not.toBeNull()
    expect(host.querySelector('[data-testid="notifications-refresh"]')).toBeNull()
  })
  it('waits for an old failed sync before retrying the same owner after reconnect',async()=>{
    activeSession.value=identity(true)
    let rejectPrevious:((error:Error)=>void)|undefined
    mocks.sync.mockImplementationOnce(()=>new Promise<void>((_,reject)=>{rejectPrevious=reject}))
    await mount()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    await settle()
    // Do not start a competing sync in the same owner's encrypted inbox.
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    rejectPrevious?.(Error('stale sync'))
    await settle()
    expect(mocks.sync).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-testid="notifications-refresh"]')).toBeNull()
  })
  it('cleans up online/offline listeners on unmount to prevent hidden inbox network requests',async()=>{
    activeSession.value=identity(true)
    await mount()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    app?.unmount();app=undefined
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
  })

  it('places an event-kind icon and unread badge in the approved single icon surface',async()=>{
    await mount()
    const item=el('notification-'+ID)
    expect(item.querySelectorAll('.event-icon svg')).toHaveLength(1)
    expect(item.classList.contains('show-unread-dot')).toBe(true)
    item.querySelector('button')!.click()
    await settle()
    expect(el('notification-'+ID).classList.contains('show-unread-dot')).toBe(false)
  })

  it('expands as a single approved event card without repeating the summary',async()=>{
    activeSession.value=identity(true)
    await mount()
    const card=el('notification-'+ID)
    const summary=card.querySelector('.event-copy .event-body')!
    expect(summary.textContent).toBe('Проверить доступ.')
    card.querySelector<HTMLButtonElement>('button.inbox-event')!.click()
    await settle()
    const details=el('notification-details')
    expect(details.textContent).not.toContain('Проверить доступ.')
    expect(card.querySelectorAll('.event-content')).toHaveLength(1)
    expect(card.querySelectorAll('footer .return-list')).toHaveLength(1)
    expect(details.querySelectorAll('button[data-testid="notification-open"]')).toHaveLength(1)
    el('notifications-back-to-list').click()
    await settle()
    expect(host.querySelector('[data-testid="notification-details"]')).toBeNull()
    expect(el('notifications-list').querySelectorAll('article.event-card')).toHaveLength(1)
  })
  it('returns keyboard focus to the original notification summary after expanding',async()=>{
    await mount()
    const summary=el('notification-'+ID).querySelector<HTMLButtonElement>(
      '.inbox-event')!
    summary.click()
    await settle()
    el('notifications-back-to-list').click()
    await settle()
    expect(document.activeElement).toBe(summary)
    expect(el('notifications-list').querySelectorAll('article.event-card')).toHaveLength(1)
  })
  it('focuses Unread tab if marking the expanded event read removes its row',async()=>{
    await mount()
    el('notifications-unread').click()
    await settle()
    const summary=el('notification-'+ID).querySelector<HTMLButtonElement>(
      '.inbox-event')!
    summary.click()
    await settle()
    expect(el('notification-details')).not.toBeNull()
    el('notifications-back-to-list').click()
    await settle()
    expect(el('notifications-empty').textContent).toContain('Непрочитанных')
    expect(document.activeElement).toBe(el('notifications-unread'))
  })
  it('shows an explicit informational detail without offering a forged target action',async()=>{
    mocks.rows=[{...mocks.rows[0]!,kind:'security',targetId:null}]
    await mount()
    el('notification-'+ID).querySelector('button')!.click()
    await settle()
    const details=el('notification-details')
    expect(details.textContent).toContain('нет дополнительных действий')
    expect(details.textContent).not.toContain('Проверить доступ.')
    expect(details.querySelector('[data-testid="notification-open"]')).toBeNull()
  })
  it('renders cached rows offline, filters unread and persists local read before showing it read',async()=>{
    await mount()
    expect(el('notifications-list').textContent).toContain('Новые материалы')
    expect(mocks.sync).not.toHaveBeenCalled()
    el('notifications-unread').click()
    expect(el('notifications-list').textContent).toContain('Новые материалы')
    el('notification-'+ID).querySelector('button')!.click()
    await settle()
    expect(mocks.mark).toHaveBeenCalledWith(ID)
    expect(el('notifications-empty').textContent).toContain('Непрочитанных')
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(mocks.push).not.toHaveBeenCalled()
  })
  it('still renders encrypted security events when preference ciphertext is unreadable',async()=>{
    mocks.rows=[{...mocks.rows[0]!,kind:'security',targetId:null}]
    mocks.preferences.mockRejectedValueOnce(Error('notifications.encrypted_preferences_unreadable'))
    await mount()
    expect(el('notifications-list').textContent).toContain('Новые материалы')
    expect(host.textContent).toContain('Настройки отображения повреждены')
    expect(mocks.markAll).not.toHaveBeenCalled()
  })
  it('mark all passes only visible unread IDs, never hidden categories',async()=>{
    mocks.rows=[
      {...mocks.rows[0]!,id:ID},
      {...mocks.rows[0]!,id:'66666666-6666-4666-8666-666666666666',
        kind:'team-invite'},
    ]
    mocks.preferences.mockResolvedValueOnce({
      version:3,invitations:false,deadlines:true,expiry:true,newFiles:true,reviews:true,backups:true,subscription:true,badges:true,quietEnabled:false,quietStart:1320,quietEnd:480,
    })
    await mount()
    await notificationShellActions.value?.markAll()
    await settle()
    expect(mocks.markAll).toHaveBeenCalledWith(expect.any(Number),[ID])
  })
  it('marks all locally without falsely acknowledging a server read',async()=>{
    await mount()
    await notificationShellActions.value?.markAll()
    await settle()
    expect(mocks.markAll).toHaveBeenCalledOnce()
    expect(notificationShellActions.value?.canMarkAll).toBe(false)
    expect(mocks.sync).not.toHaveBeenCalled()
  })
  it('uses fresh server event ACL for file navigation and never the cached target',async()=>{
    activeSession.value=identity(true)
    await mount()
    el('notification-'+ID).querySelector('button')!.click()
    await settle()
    el('notification-open').click()
    await settle()
    expect(mocks.resolve).toHaveBeenCalledWith(ID)
    expect(mocks.push).toHaveBeenCalledWith('/browser/file/media/'+TARGET)
    expect(mocks.push).not.toHaveBeenCalledWith(expect.stringContaining('test-key'))
  })
  it('does not misreport a missing notification endpoint as a server outage',async()=>{
    activeSession.value=identity(true)
    mocks.sync.mockRejectedValueOnce(new Error('api.http_404'))
    await mount()
    expect(host.textContent).toContain('Не удалось обновить уведомления')
    expect(host.textContent).not.toContain('Сервер недоступен')
    expect(el('notifications-list').textContent).toContain('Новые материалы')
  })
  it('keeps a stale encrypted notification but never navigates after server revocation',async()=>{
    activeSession.value=identity(true)
    mocks.resolve.mockRejectedValueOnce(new Error('api.http_404'))
    await mount()
    el('notification-'+ID).querySelector('button')!.click()
    await settle()
    el('notification-open').click()
    await settle()
    expect(mocks.resolve).toHaveBeenCalledWith(ID)
    expect(mocks.push).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Доступ к событию больше не подтверждён')
    expect(host.textContent).not.toContain(TARGET)
    expect(el('notifications-list').textContent).toContain('Новые материалы')
  })
  it('prevents redirect if account changes during an in-flight target ACL check',async()=>{
    activeSession.value=identity(true)
    let done:((x:{kind:'new-file';targetId:string})=>void)|undefined
    mocks.resolve.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve}))
    await mount()
    el('notification-'+ID).querySelector('button')!.click()
    await settle()
    el('notification-open').click()
    await settle()
    activeSession.value={...identity(true),
      accountId:'33333333-3333-4333-8333-333333333333'}
    done?.({kind:'new-file',targetId:TARGET})
    await settle()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(host.textContent).not.toContain(TARGET)
  })
  it('fences the old account read finalizer while a new account has a pending read',async()=>{
    let finishOld:(()=>void)|undefined
    let finishNew:(()=>void)|undefined
    mocks.mark
      .mockImplementationOnce(()=>new Promise<void>(resolve=>{finishOld=resolve}))
      .mockImplementationOnce(()=>new Promise<void>(resolve=>{finishNew=resolve}))
    await mount()
    const summary=()=>el('notification-'+ID).querySelector('button')!
    summary().click()
    await settle()
    expect(mocks.mark).toHaveBeenCalledTimes(1)
    expect(summary().disabled).toBe(true)

    activeSession.value={...identity(false),
      accountId:'33333333-3333-4333-8333-333333333333'}
    await settle()
    expect(summary().disabled).toBe(false)
    summary().click()
    await settle()
    expect(mocks.mark).toHaveBeenCalledTimes(2)
    expect(summary().disabled).toBe(true)

    // A stale async finally must NEVER re-enable a replacement account's UI.
    finishOld?.()
    await settle()
    expect(summary().disabled).toBe(true)
    finishNew?.()
    await settle()
    expect(summary().disabled).toBe(false)
  })
  it('does not strand the read lock after a same-account session refresh',async()=>{
    let finish:(()=>void)|undefined
    mocks.mark.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve}))
    await mount()
    const summary=()=>el('notification-'+ID).querySelector('button')!
    summary().click()
    await settle()
    expect(summary().disabled).toBe(true)
    // Online/offline proof may replace the Session object without key change.
    activeSession.value={...identity(false)}
    await settle()
    expect(summary().disabled).toBe(true)
    finish?.()
    await settle()
    expect(summary().disabled).toBe(false)
  })
  it('does not lose new-account refresh while old sync is still in flight',async()=>{
    activeSession.value=identity(true)
    let finishOld:(()=>void)|undefined
    mocks.sync.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishOld=resolve}))
    await mount()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    activeSession.value={...identity(true),
      accountId:'33333333-3333-4333-8333-333333333333'}
    await settle()
    expect(mocks.sync).toHaveBeenCalledTimes(1)
    mocks.sync.mockResolvedValueOnce({saved:0,pages:1})
    finishOld?.()
    await settle()
    expect(mocks.sync).toHaveBeenCalledTimes(2)
    expect(el('notifications-list').textContent).toContain('Новые материалы')
  })
  it('filters only display categories but always shows security and retains encrypted records',async()=>{
    mocks.rows=[
      {...mocks.rows[0]!,kind:'team-invite'},
      {...mocks.rows[0]!,id:'66666666-6666-4666-8666-666666666666',
        kind:'security',targetId:null},
    ]
    mocks.preferences.mockResolvedValueOnce({
      version:3,invitations:false,deadlines:false,expiry:false,newFiles:false,reviews:false,backups:false,subscription:false,badges:false,quietEnabled:false,quietStart:1320,quietEnd:480,
    })
    await mount()
    expect(el('notifications-list').textContent).not.toContain('Приглашение в команду')
    expect(el('notifications-list').textContent).toContain('Новые материалы')
    // Even when ordinary badge dots are off, security remains conspicuous.
    expect(host.querySelectorAll('.notification-dot.isread')).toHaveLength(0)
    expect(mocks.rows).toHaveLength(2)
    expect(mocks.markAll).not.toHaveBeenCalled()
  })
  it('does not suppress the security unread indicator during quiet hours',async()=>{
    mocks.rows=[
      {...mocks.rows[0]!,kind:'security',targetId:null},
      {...mocks.rows[0]!,id:'66666666-6666-4666-8666-666666666666',
        kind:'team-invite'},
    ]
    const now=new Date(),minute=now.getHours()*60+now.getMinutes()
    mocks.preferences.mockResolvedValueOnce({
      version:3,invitations:true,deadlines:true,expiry:true,
      newFiles:true,reviews:true,backups:true,subscription:true,badges:true,quietEnabled:true,
      quietStart:(minute+1430)%1440,quietEnd:(minute+10)%1440,
    })
    await mount()
    const unread=el('notifications-list').querySelectorAll('article.is-unread')
    expect(unread).toHaveLength(2)
    expect(el('notification-'+ID).classList.contains('show-unread-dot')).toBe(true)
    expect(el('notification-66666666-6666-4666-8666-666666666666').classList.contains('show-unread-dot')).toBe(false)
  })
  it('opens a real notification display settings route',async()=>{
    await mount()
    notificationShellActions.value?.settings()
    await settle()
    expect(mocks.push).toHaveBeenCalledWith('/notifications/settings')
  })
  it('does not offer a target action for a generic expired retention notification',async()=>{
    mocks.rows=[{...mocks.rows[0]!,kind:'file-expiry',targetId:null}]
    activeSession.value=identity(true)
    await mount()
    el('notification-'+ID).querySelector('button')!.click()
    await settle()
    expect(host.querySelector('[data-testid="notification-open"]')).toBeNull()
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})
