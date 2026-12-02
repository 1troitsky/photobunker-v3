<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {icons} from '../ui/approved/notifications-icons'
import {brand} from '../config/brand'
import { activeSession } from '../features/identity/application/session'
import {
  defaultNotificationPreferences, readNotificationPreferences,
  saveNotificationPreferences, type NotificationPreferences,
} from '../features/notifications/application/local-inbox'

const router=useRouter()
const route=useRoute()
const root=ref<HTMLElement|null>(null)
const notificationFieldIds:Readonly<Record<string,string>>={
  invitations:'notification-setting-invitations',
  deadlines:'notification-setting-deadlines',
  expiry:'notification-setting-expiry',
  newFiles:'notification-setting-newFiles',
  reviews:'notification-setting-reviews',
  backups:'notification-setting-backups',
  subscription:'notification-setting-subscription',
  badges:'notification-setting-badges',
  quiet:'notification-setting-quiet-enabled',
  delivery:'notification-check-delivery',
}
async function focusRequestedNotificationField():Promise<void>{
  if(loading.value||!activeSession.value)return
  const field=route.query.field
  if(typeof field!=='string')return
  const testId=notificationFieldIds[field]
  if(!testId)return
  await nextTick()
  const target=root.value?.querySelector<HTMLElement>(
    '[data-testid="'+testId+'"]')
  if(!target)return
  // The shared Shell owns scrolling; never create a second scrolling viewport.
  target.scrollIntoView?.({block:'center'})
  target.focus({preventScroll:true})
}
const draft=ref<NotificationPreferences>({...defaultNotificationPreferences})
const saved=ref<NotificationPreferences>({...defaultNotificationPreferences})
const loading=ref(true)
const saving=ref(false)
const error=ref('')
const status=ref('')
type DeliveryCheck=Readonly<{internal:string;system:string;permission:string}>
const deliveryCheck=ref<DeliveryCheck|null>(null)
const deliveryDialog=ref<HTMLDialogElement|null>(null)
const dirty=computed(()=>JSON.stringify(draft.value)!==JSON.stringify(saved.value))
let version=0
const choices=[
  {id:'invitations' as const,title:'Приглашения',hint:'Задания и команды'},
  {id:'deadlines' as const,title:'Сроки заданий',hint:'Напоминания о завершении'},
  {id:'newFiles' as const,title:'Новые файлы',hint:'Новые материалы в доступных заданиях'},
  {id:'reviews' as const,title:'Проверка материалов',hint:'Материалы, ожидающие проверки'},
  {id:'expiry' as const,title:'Удаление файлов',hint:'Срок хранения и очистка'},
  {id:'backups' as const,title:'Резервные копии',hint:'Состояние резервного копирования'},
  {id:'subscription' as const,title:'Подписка',hint:'Изменения подписки'},
  {id:'badges' as const,title:'Индикаторы',hint:'Показывать отметки непрочитанных'},
]
/**
 * An explicit, read-only availability check. It never requests permission,
 * subscribes for Web Push, registers a Service Worker, or claims delivery.
 */
function checkDelivery():void{
  if(!activeSession.value)return
  let permission='Системные уведомления недоступны в этом браузере.'
  try{
    if(typeof Notification!=='undefined'){
      permission=Notification.permission==='granted'
        ?'Разрешение устройства предоставлено.'
        :Notification.permission==='denied'
          ?'Разрешение устройства запрещено. Его можно изменить в настройках браузера.'
          :'Разрешение устройства ещё не предоставлено.'
    }
  }catch{
    permission='Не удалось определить разрешение устройства.'
  }
  const supported=typeof window!=='undefined'&&window.isSecureContext===true
    &&typeof navigator!=='undefined'&&'serviceWorker' in navigator
    &&typeof PushManager!=='undefined'
  deliveryCheck.value={
    internal:'Внутренние уведомления доступны в зашифрованном списке без разрешения системы.',
    system:supported
      ?'Браузер поддерживает системные уведомления, но доставка в приложении пока не подключена.'
      :'Системная доставка пока недоступна в этом браузере.',
    permission,
  }
}
function openDeliveryCheck():void{
  if(!activeSession.value)return
  checkDelivery()
  deliveryDialog.value?.showModal()
}
function closeDeliveryCheck():void{
  if(deliveryDialog.value?.open)deliveryDialog.value.close()
}
function owner():string{
  const s=activeSession.value
  return s?[s.accountId,s.deviceId,s.pkg.akek,s.pkg.revision].join('|'):''
}
async function initialize():Promise<void>{
  const token=++version,scope=owner()
  closeDeliveryCheck()
  error.value='';status.value='';deliveryCheck.value=null;loading.value=true
  // An old account's pending write must not keep the next account's form
  // locked. The old write's finally is fenced by its captured token.
  saving.value=false
  draft.value={...defaultNotificationPreferences}
  saved.value={...defaultNotificationPreferences}
  if(!scope){loading.value=false;return}
  try{
    const value=await readNotificationPreferences()
    if(version===token&&owner()===scope){
      saved.value=value
      draft.value={...value}
    }
  }catch{
    if(version===token&&owner()===scope)
      error.value='Не удалось прочитать зашифрованные настройки уведомлений.'
  }finally{if(version===token)loading.value=false}
}
type CategoryFlag='invitations'|'deadlines'|'expiry'|'newFiles'|'reviews'|'backups'|'subscription'|'badges'|'quietEnabled'
function update(key:CategoryFlag,value:boolean):void{
  draft.value={...draft.value,[key]:value}
  error.value='';status.value=''
}
function clockValue(minute:number):string{
  return String(Math.floor(minute/60)).padStart(2,'0')+':'+
    String(minute%60).padStart(2,'0')
}
function changeQuietClock(key:'quietStart'|'quietEnd',value:string):void{
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value))return
  const [hour,minute]=value.split(':').map(Number)
  draft.value={...draft.value,[key]:hour!*60+minute!}
  error.value='';status.value=''
}
async function save():Promise<void>{
  if(saving.value||loading.value||!dirty.value)return
  if(draft.value.quietEnabled&&draft.value.quietStart===draft.value.quietEnd){
    error.value='Начало и окончание тихих часов не должны совпадать.'
    return
  }
  const token=version,scope=owner(),next={...draft.value}
  if(!scope)return
  saving.value=true;error.value=''
  try{
    await saveNotificationPreferences(next)
    if(version===token&&owner()===scope){
      saved.value=next
      status.value='Сохранено в зашифрованном хранилище этого устройства.'
    }
  }catch{
    if(version===token&&owner()===scope)
      error.value='Не удалось сохранить настройки. Изменения не применены.'
  }finally{
    if(version===token&&owner()===scope)saving.value=false
  }
}
function cancel():void{
  draft.value={...saved.value}
  void router.push('/notifications')
}
// Revalidate on identity/key change, but keep unsaved changes when the
// same device simply finishes an online proof or loses connectivity.
watch(owner,()=>{void initialize()})
watch([()=>route.query.field,loading],()=>{void focusRequestedNotificationField()})
onMounted(()=>{void initialize();checkDelivery()})
</script>

<template>
<section ref="root" class="approved-notifications app" data-testid="notification-settings-page"><main class="app-main"><div class="content"><div class="page-wrap"><div class="section-heading"><button class="back-link" type="button" :aria-label="t('Назад')" @click="router.push('/notifications')"><svg viewBox="0 0 24 24" v-html="icons.back"></svg></button><div><h1>{{ t('Настройки уведомлений') }}</h1><p>{{ t('Доставка, категории событий и конфиденциальность') }}</p></div></div><div v-if="!activeSession" class="inbox-empty">{{ t('Войдите в аккаунт, чтобы изменить настройки.') }}</div><div v-else class="settings-stack">
<section class="group block-wide" id="setting-field-systemPush" tabindex="-1"><h2>{{ t('Доставка уведомлений') }}</h2><div class="panel panel-pad"><div class="notification-check"><div class="notification-check-row"><span>{{ t('В приложении') }}</span><strong>{{ t('Доступны') }}</strong></div><div class="notification-check-row"><span>{{ t('Системные push') }}</span><strong>{{ t('Не подключены') }}</strong></div><div class="notification-check-row"><span>{{ t('Разрешение устройства') }}</span><strong>{{deliveryCheck?.permission?t(deliveryCheck.permission):t('Не проверено')}}</strong></div></div><p>{{ t('Внутренние уведомления работают без системного разрешения.') }}</p><div class="actions-inline"><button class="plain-action" type="button" data-testid="notification-check-delivery" @click="openDeliveryCheck">{{ t('Подробности проверки') }}</button></div></div></section>
<section v-for="group in [{name:'Задания и команды',ids:['invitations','deadlines']},{name:'Файлы и материалы',ids:['newFiles','reviews','expiry']},{name:'Аккаунт и безопасность',ids:['backups','subscription']}]" :key="group.name" class="group"><h2>{{ t(group.name) }}</h2><div class="panel"><div v-for="choice in choices.filter(c=>group.ids.some(id=>id===c.id))" :key="choice.id" class="notify-row" :id="'setting-field-'+choice.id" tabindex="-1"><span class="notify-icon"><svg viewBox="0 0 24 24" aria-hidden="true" v-html="icons[group.name==='Задания и команды'?'users':group.name==='Файлы и материалы'?'file':'shield']"></svg></span><div class="notify-copy"><div class="notify-title">{{ t(choice.title) }}</div><div class="notify-subtitle">{{ t(choice.hint) }}</div></div><label class="switch" :aria-label="choice.title"><input type="checkbox" :checked="draft[choice.id]" :data-testid="'notification-setting-'+choice.id" :disabled="saving||loading" @change="update(choice.id,($event.target as HTMLInputElement).checked)"><span class="track"></span></label></div>
  <div v-if="group.name==='Аккаунт и безопасность'" class="notify-row">
    <span class="notify-icon"><svg viewBox="0 0 24 24" aria-hidden="true" v-html="icons.shield"></svg></span>
    <div class="notify-copy"><div class="notify-title">{{ t('События безопасности') }}</div><div class="notify-subtitle">{{ t('Новое устройство или изменение прав доступа') }}</div></div>
    <small>{{ t('Всегда включены') }}</small>
  </div>
</div></section>
<section class="group"><h2>{{ t('Значок приложения') }}</h2><div class="panel"><div class="notify-row"><span class="notify-icon"><svg viewBox="0 0 24 24" v-html="icons.bell"></svg></span><div class="notify-copy"><div class="notify-title">{{ t('Счётчик новых событий') }}</div><div class="notify-subtitle">{{ t('Внутри приложения') }}</div></div><label class="switch" :aria-label="t('Счётчик новых событий')"><input type="checkbox" :checked="draft.badges" :disabled="saving" data-testid="notification-setting-badges" @change="update('badges',($event.target as HTMLInputElement).checked)"><span class="track"></span></label></div></div><p class="explanation">{{ t('Системный значок зависит от возможностей устройства.') }}</p></section>
<section class="group"><h2>{{ t('Тихие часы') }}</h2><div class="panel"><div class="notify-row"><span class="notify-icon"><svg viewBox="0 0 24 24" v-html="icons.moon"></svg></span><div class="notify-copy"><div class="notify-title">{{ t('Не показывать обычные индикаторы') }}</div><div class="notify-subtitle">{{ t('Уведомления остаются в приложении') }}</div></div><label class="switch" :aria-label="t('Тихие часы')"><input type="checkbox" :checked="draft.quietEnabled" :disabled="saving" data-testid="notification-setting-quiet-enabled" @change="update('quietEnabled',($event.target as HTMLInputElement).checked)"><span class="track"></span></label></div><div class="time-grid" :class="{disabled:!draft.quietEnabled}"><label>{{ t('С') }} <input type="time" data-testid="notification-setting-quiet-start" :value="clockValue(draft.quietStart)" :disabled="saving||!draft.quietEnabled" @change="changeQuietClock('quietStart',($event.target as HTMLInputElement).value)"></label><label>{{ t('До') }} <input type="time" data-testid="notification-setting-quiet-end" :value="clockValue(draft.quietEnd)" :disabled="saving||!draft.quietEnabled" @change="changeQuietClock('quietEnd',($event.target as HTMLInputElement).value)"></label></div></div><p class="explanation">{{ t('Важные события остаются в приложении.') }}</p></section>
<section class="group block-wide"><h2>{{ t('Конфиденциальность') }}</h2><div class="policy"><svg viewBox="0 0 24 24" v-html="icons.lock"></svg><div><strong>{{ t('Безопасные тексты системных уведомлений') }}</strong><p>{{ t('Фото, координаты, имена заданий и ключи не передаются в системные уведомления') }} {{brand.name}}.</p></div></div><p class="explanation">{{ t('Системные push пока недоступны.') }}</p><input type="checkbox" disabled hidden data-testid="notification-setting-push"></section>
</div><p v-if="status" role="status">{{ t(status) }}</p><p v-if="error" role="alert">{{ t(error) }}</p></div></div></main><div class="appearance-actions-fixed"><div class="appearance-actions-inner"><button class="action-button" type="button" @click="cancel">{{ t('Отмена') }}</button><button class="action-button save" type="button" :disabled="saving||loading||!dirty" data-testid="notification-settings-save" @click="save">{{ t('Сохранить') }}</button></div></div>
<dialog ref="deliveryDialog" class="notification-delivery-dialog" aria-labelledby="notification-delivery-title"
  @click.self="closeDeliveryCheck">
  <section class="sheet">
    <div class="sheet-head">
      <strong id="notification-delivery-title">{{ t('Поддержка на этом устройстве') }}</strong>
      <button type="button" :aria-label="t('Закрыть')" autofocus @click="closeDeliveryCheck">✕</button>
    </div>
    <div v-if="deliveryCheck" class="sheet-text" data-testid="notification-delivery-status">
      <p data-testid="notification-internal-status">{{ t(deliveryCheck.internal) }}</p>
      <p data-testid="notification-system-status">{{ t(deliveryCheck.system) }}</p>
      <p data-testid="notification-permission-status">{{ t(deliveryCheck.permission) }}</p>
    </div>
  </section>
</dialog>
</section>
</template>
<style scoped src="../ui/approved/notifications.css"></style>
<style scoped>
.notification-delivery-dialog {
  inset: auto 0 0;
  width: 100%;
  max-width: min(100%, 540px);
  max-height: 73dvh;
  margin: 0 auto;
  padding: 0;
  border:0;
  border-radius: 12px 12px 0 0;
  background:transparent;
  color:inherit;
}
.notification-delivery-dialog::backdrop { background:#000b; }
.notification-delivery-dialog .sheet { max-height: 73dvh; }

.approved-notifications .section-heading h1{font-size:24px}
.approved-notifications .section-heading p,.approved-notifications .group p,.approved-notifications .notification-check-row{font-size:15px;color:var(--ui-muted)}
.approved-notifications .group h2{font-size:20px;color:var(--ui-text)}
.approved-notifications .panel{background:transparent;border-radius:0;border-bottom:1px solid var(--ui-border)}
.approved-notifications .plain-action{min-height:48px;font-size:16px;border-radius:24px}
.approved-notifications .back-link{width:44px;height:44px}
.notification-delivery-dialog{border-radius:30px 30px 0 0}
</style>
