<script setup lang="ts">
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import {t} from '../ui/fieldwork/ui-language'
import { computed, nextTick, onMounted, onActivated, onDeactivated, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave,useRouter } from 'vue-router'
import {dockTabMemory,dockScrollTop,beginDockScrollRestore} from '../ui/fieldwork/dock-tab-memory'
import {icons} from '../ui/approved/notifications-icons'
import { notificationShellActions, clearNotificationShellActions } from '../features/notifications/application/notification-shell-actions'
import { activeSession } from '../features/identity/application/session'
import {
  listLocalNotifications, markNotificationRead, markAllLocalNotificationsRead,
  previewNotification, type LocalNotification,
  readNotificationPreferences, notificationIsVisible, notificationBadgeVisible,
  defaultNotificationPreferences, type NotificationPreferences,
} from '../features/notifications/application/local-inbox'
import {
  syncServerNotifications, resolveNotificationTarget,
} from '../features/notifications/application/server-event-sync'

defineOptions({name:'NotificationsView'})
const router=useRouter()
const tabActive=ref(true)
let activationEpoch=0
const tabMemoryLease=dockTabMemory.lease()
const headerOwner={}
function openNotificationSettings():void{void router.push('/notifications/settings')}
const tab=ref<'all'|'unread'>('all')
const rows=ref<LocalNotification[]>([])
const expanded=ref<string|null>(null)
const loading=ref(false)
const syncing=ref(false)
const busy=ref(false)
// A read/ACL operation belongs to one identity and one UI generation.
// On account switch, release the old lock; stale promises cannot unlock
// a new account's pending operation.
let busyOwner=''
let busyGeneration=0
function fenceBusy(owner:string):void{
  if(busyOwner===owner)return
  busyOwner=owner
  busyGeneration++
  busy.value=false
}
function beginBusy(owner:string):number{
  busyOwner=owner
  busy.value=true
  return ++busyGeneration
}
function finishBusy(owner:string,generation:number):void{
  if(busyGeneration===generation&&busyOwner===owner&&scope()===owner)
    busy.value=false
}
const error=ref('')
const preferences=ref<NotificationPreferences>({...defaultNotificationPreferences})
const clock=ref(new Date())
let clockTimer:ReturnType<typeof setInterval>|null=null
function tickClock():void{clock.value=new Date()}
let run=0

function scope():string{
  const s=activeSession.value
  return s?[s.accountId,s.deviceId,s.pkg.akek,
    s.pkg.accountSpki,s.pkg.revision].join('|'):''
}
function current(owner:string,token:number):boolean{
  return tabActive.value&&run===token&&scope()===owner
}
const shown=computed(()=>rows.value.filter(row=>notificationIsVisible(row.kind,preferences.value)))
// Expanded events stay visible even after the local read acknowledgment. On
// Unread tab, opening an item must not make its own content disappear.
const visible=computed(()=>expanded.value
  ?shown.value.filter(row=>row.id===expanded.value)
  :shown.value.filter(row=>tab.value==='all'||row.readAt===null))
watch(tab,()=>{expanded.value=null})
const unread=computed(()=>shown.value.filter(row=>row.readAt===null).length)
// The signed identity proof can remain online=true after a real browser
// network disconnect. Only attempt server calls when BOTH conditions hold.
const browserOnline=ref(typeof navigator==='undefined'||navigator.onLine!==false)
let connectivityGeneration=0
const canSync=computed(()=>activeSession.value?.online===true&&browserOnline.value)
function time(ms:number):string{
  return new Intl.DateTimeFormat(displayedLanguage.value,{
    day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',
  }).format(ms)
}
async function readLocal(token:number,owner:string):Promise<void>{
  const items=await listLocalNotifications()
  if(current(owner,token))rows.value=items
}
async function reload():Promise<void>{
  if(!tabActive.value)return
  const owner=scope(),token=++run
  fenceBusy(owner)
  rows.value=[];expanded.value=null;error.value=''
  preferences.value={...defaultNotificationPreferences}
  if(!owner)return
  loading.value=true
  // Display preferences are NOT an authorization boundary. Corrupted
  // preferences must not conceal independently decrypted security notices.
  try{
    const items=await listLocalNotifications()
    if(current(owner,token))rows.value=items
  }catch{
    if(current(owner,token))
      error.value='Не удалось открыть зашифрованные уведомления.'
  }
  if(current(owner,token)){
    try{
      const settings=await readNotificationPreferences()
      if(current(owner,token))preferences.value=settings
    }catch{
      if(current(owner,token)){
        preferences.value={...defaultNotificationPreferences}
        error.value='Настройки отображения повреждены. Показаны все сохранённые уведомления.'
      }
    }
  }
  if(current(owner,token))loading.value=false
  if(!current(owner,token)||!canSync.value)return
  if(typeof navigator!=='undefined'&&!navigator.onLine)return
  await refresh(token,owner)
}
let refreshTask:Promise<void>|null=null
let refreshOwner:string|null=null
let refreshToken=-1
async function refresh(token=run,owner=scope()):Promise<void>{
  if(!owner||!canSync.value||!current(owner,token))return
  if(refreshTask){
    // A previous account's in-flight request must not suppress the first
    // refresh of the replacement account. Wait, then re-check identity.
    // A new online epoch or proof generation MUST retry once the earlier
    // network request has settled, even if the owner account is unchanged.
    if(refreshOwner===owner&&refreshToken===token)return refreshTask
    await refreshTask
    if(!current(owner,token)||!canSync.value)return
  }
  syncing.value=true
  refreshOwner=owner
  refreshToken=token
  const task=(async()=>{
    try{
      await syncServerNotifications()
      if(current(owner,token)&&canSync.value)await readLocal(token,owner)
    }catch{
      // Old encrypted offline records remain visible; a transport error is
      // not evidence that anything was marked read or lost.
      if(current(owner,token)&&canSync.value)
        error.value='Не удалось обновить уведомления. Показаны сохранённые уведомления.'
    }finally{if(current(owner,token))syncing.value=false}
  })()
  refreshTask=task
  try{await task}
  finally{
    if(refreshTask===task){refreshTask=null;refreshOwner=null}
  }
}
async function expand(row:LocalNotification):Promise<void>{
  if(busy.value)return
  const owner=scope(),token=run
  if(!owner)return
  expanded.value=expanded.value===row.id?null:row.id
  if(expanded.value!==row.id||row.readAt!==null)return
  const generation=beginBusy(owner)
  try{
    await markNotificationRead(row.id)
    if(current(owner,token))await readLocal(token,owner)
  }catch{if(current(owner,token))error.value='Не удалось сохранить отметку о прочтении.'}
  finally{finishBusy(owner,generation)}
}
async function returnToList():Promise<void>{
  const opened=expanded.value,owner=scope(),token=run
  expanded.value=null
  await nextTick()
  if(!opened||!current(owner,token))return
  // The approved expanded card is replaced by the full list. Restore
  // keyboard focus to the same event, or to the Unread tab if opening
  // marked the event read and removed it from that filtered list.
  const list=document.querySelector<HTMLElement>('[data-testid="notifications-list"]')
  const item=Array.from(list?.querySelectorAll<HTMLElement>('article')??[])
    .find(row=>row.getAttribute('data-testid')==='notification-'+opened)
  const summary=item?.querySelector<HTMLButtonElement>('.inbox-event')
  const fallback=document.querySelector<HTMLButtonElement>('[data-testid="notifications-unread"]')
  ;(summary??fallback)?.focus({preventScroll:true})
}
async function markAll():Promise<void>{
  if(busy.value||unread.value===0)return
  const owner=scope(),token=run
  const generation=beginBusy(owner)
  try{
    const ids=shown.value.filter(row=>row.readAt===null).map(row=>row.id)
    await markAllLocalNotificationsRead(Date.now(),ids)
    if(current(owner,token))await readLocal(token,owner)
  }catch{if(current(owner,token))error.value='Не удалось сохранить отметки о прочтении.'}
  finally{finishBusy(owner,generation)}
}
async function openTarget(row:LocalNotification):Promise<void>{
  // The encrypted local target is intentionally NOT used for navigation.
  // Validate the event on the server at click time; read authorization is
  // checked once more by the actual destination.
  if(busy.value||!canSync.value)return
  const owner=scope(),token=run
  // Offline→online cycles invalidate an ACL response started BEFORE loss
  // of connectivity; a cached local row never becomes a new access grant.
  const connectivityAtStart=connectivityGeneration
  const generation=beginBusy(owner)
  error.value=''
  try{
    const target=await resolveNotificationTarget(row.id)
    if(!current(owner,token)||!canSync.value
      ||connectivityGeneration!==connectivityAtStart)return
    if(target.kind==='new-file'){
      await router.push('/browser/file/media/'+target.targetId)
    }else if(target.kind==='assignment-invite'){
      await router.push('/assignments')
    }else if(target.kind==='team-invite'){
      await router.push('/contacts')
    }
  }catch{
    if(current(owner,token))
      error.value='Доступ к событию больше не подтверждён. Проверьте приглашение или файл.'
  }finally{finishBusy(owner,generation)}
}
function hasTargetAction(row:LocalNotification):boolean{
  return row.targetId!==null&&
    ['new-file','assignment-invite','team-invite'].includes(row.kind)
}
// Header never operates on a stale notification view after it is unmounted.
watch([tabActive,unread,busy],()=>{
  if(!tabActive.value){clearNotificationShellActions(headerOwner);return}
  notificationShellActions.value={
    owner:headerOwner,canMarkAll:unread.value>0&&!busy.value,
    markAll,settings:openNotificationSettings,
  }
},{immediate:true})
function wake():void{tickClock();void reload()}
function browserOffline():void{
  browserOnline.value=false
  ++connectivityGeneration
}
function browserOnlineAgain():void{
  browserOnline.value=typeof navigator==='undefined'||navigator.onLine!==false
  ++connectivityGeneration
  if(browserOnline.value)wake()
}
watch(activeSession,()=>{if(tabActive.value)void reload()})
let notificationsTabMounted=false
let tabScrollRestore:ReturnType<typeof beginDockScrollRestore>|undefined
onBeforeRouteLeave(()=>{
  dockTabMemory.save(tabMemoryLease,'notifications',{tab:tab.value,expanded:expanded.value,scrollTop:dockScrollTop()})
})
function resumeNotifications():void{
  tabActive.value=true
  notificationsTabMounted=true
  const epoch=activationEpoch
  browserOnline.value=typeof navigator==='undefined'||navigator.onLine!==false
  ++connectivityGeneration;tickClock()
  const saved=dockTabMemory.read(tabMemoryLease,'notifications'),owner=scope()
  if(saved)tab.value=saved.tab
  if(saved)tabScrollRestore=beginDockScrollRestore(saved.scrollTop,()=>notificationsTabMounted&&dockTabMemory.valid(tabMemoryLease)&&scope()===owner)
  void reload().then(async()=>{
    if(!saved||epoch!==activationEpoch||!dockTabMemory.valid(tabMemoryLease)||!notificationsTabMounted||scope()!==owner)return
    if(saved.expanded&&shown.value.some(row=>row.id===saved.expanded))expanded.value=saved.expanded
    await nextTick()
    if(epoch===activationEpoch&&dockTabMemory.valid(tabMemoryLease)&&notificationsTabMounted&&scope()===owner)tabScrollRestore?.finish()
  })
  window.addEventListener('offline',browserOffline)
  window.addEventListener('online',browserOnlineAgain)
  window.addEventListener('focus',tickClock)
  clockTimer=setInterval(tickClock,60_000)
}
function suspendNotifications():void{
  if(!tabActive.value)return
  tabActive.value=false;activationEpoch++;connectivityGeneration++
  notificationsTabMounted=false;tabScrollRestore?.cancel();tabScrollRestore=undefined
  clearNotificationShellActions(headerOwner)
  ++run;rows.value=[];expanded.value=null
  preferences.value={...defaultNotificationPreferences};error.value='';loading.value=false;syncing.value=false
  // An old sync may finish its existing encrypted durable write, but may
  // not publish rows or a navigation target to the inactive component.
  busyOwner='';busyGeneration++;busy.value=false
  window.removeEventListener('offline',browserOffline)
  window.removeEventListener('online',browserOnlineAgain)
  window.removeEventListener('focus',tickClock)
  if(clockTimer!==null){clearInterval(clockTimer);clockTimer=null}
}
onMounted(resumeNotifications)
onActivated(()=>{if(!tabActive.value)resumeNotifications()})
onDeactivated(suspendNotifications)
onBeforeUnmount(suspendNotifications)
</script>

<template>
<section class="approved-notifications content" data-testid="notifications-page"><div class="page-wrap inbox-page"><div class="inbox-top"><h1 class="inbox-heading">{{ t('Уведомления') }}</h1><div class="inbox-tabs" role="tablist" :aria-label="t('Фильтр уведомлений')"><button type="button" role="tab" :aria-selected="tab==='all'" data-testid="notifications-all" @click="tab='all'">{{ t('Все') }}</button><button type="button" role="tab" :aria-selected="tab==='unread'" data-testid="notifications-unread" @click="tab='unread'">{{ t('Непрочитанные') }}</button></div></div><p v-if="activeSession&&!browserOnline" class="explanation" role="status">{{ t('Локальный режим. Показаны сохранённые зашифрованные уведомления.') }}</p><div class="inbox-body"><div class="inbox-list" data-testid="notifications-list">
<div v-if="!activeSession" class="inbox-empty" data-testid="notifications-signed-out">{{ t('Для уведомлений нужен анонимный аккаунт.') }} <RouterLink to="/welcome">{{ t('Войти') }}</RouterLink></div>
<article v-for="row in visible" :key="row.id" class="event-card"
  :class="{'is-unread':row.readAt===null,'is-expanded':expanded===row.id,
    'show-unread-dot':row.readAt===null&&notificationBadgeVisible(row.kind,preferences,clock)}"
  :data-testid="'notification-'+row.id">
<button class="inbox-event" :class="{'is-unread':row.readAt===null,'is-expanded':expanded===row.id}" type="button" :aria-expanded="expanded===row.id" :aria-label="t(previewNotification(row).title)" :disabled="busy" @click="expand(row)"><span class="event-icon"><svg viewBox="0 0 24 24" aria-hidden="true" v-html="icons[row.kind==='team-invite'||row.kind==='assignment-invite'?'users':row.kind==='new-file'?'file':row.kind==='backup'?'database':row.kind==='security'?'shield':'clock']"></svg></span><span class="event-copy"><span class="event-title">{{ t(previewNotification(row).title) }}</span><span class="event-body">{{ t(previewNotification(row).description) }}</span><span class="event-meta">{{time(row.occurredAt)}}</span></span><span class="event-go"><svg viewBox="0 0 24 24" aria-hidden="true" v-html="icons.chevron"></svg></span></button>
<template v-if="expanded===row.id">
  <section class="event-content" :aria-label="t('Подробности: ')+t(previewNotification(row).title)" data-testid="notification-details">
    <div v-if="canSync&&hasTargetAction(row)" class="object-actions">
      <button type="button" class="object-action primary" :disabled="busy" data-testid="notification-open" @click="openTarget(row)">{{ t('Проверить и открыть') }}</button>
    </div>
    <p v-else-if="hasTargetAction(row)" class="explanation">{{ t('Для открытия требуется подключение и проверка доступа.') }}</p>
    <p v-else class="explanation">{{ t('У этого уведомления нет дополнительных действий.') }}</p>
  </section>
  <footer class="event-footer">
    <button class="return-list" type="button" data-testid="notifications-back-to-list" @click="returnToList">
      <svg viewBox="0 0 24 24" aria-hidden="true" v-html="icons.back"></svg> {{ t('К списку уведомлений') }}
    </button>
  </footer>
</template>
</article><div v-if="activeSession&&!loading&&!visible.length" class="inbox-empty" data-testid="notifications-empty">{{tab==='unread'?t('Непрочитанных уведомлений нет.'):t('Уведомлений пока нет.')}}</div>
</div></div><p v-if="error" class="explanation" role="alert">{{ t(error) }}</p><button v-if="error" type="button" class="plain-action" data-testid="notifications-refresh" :disabled="!canSync||syncing||loading" @click="refresh()">{{ t('Повторить') }}</button></div></section>
</template>
<style scoped src="../ui/approved/notifications.css"></style>
