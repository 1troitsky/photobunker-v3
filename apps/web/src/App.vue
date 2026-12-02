<script setup lang="ts">
import {t} from './ui/fieldwork/ui-language'
import {displayedLanguage} from './ui/fieldwork/visual-preferences'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { displayedDock, dockDefinitions } from './ui/fieldwork/dock-preferences'
import type { DockDefinition } from './ui/fieldwork/dock-preferences'
import { brand } from './config/brand'
import {
  activeSession,identityBootstrapReady,identityBootstrapError,pendingPinUnlock,pinMutationPending,
} from './features/identity/application/session'
import PinShell from './features/security/ui/PinShell.vue'
import WelcomeView from './views/WelcomeView.vue'
import { readVerifiedGraceStatus } from './features/billing/application/grace-client'
import { notificationShellActions } from './features/notifications/application/notification-shell-actions'
import {contactsShellActions} from './features/people/application/contacts-shell-actions'
import PeopleIcon from './features/people/ui/PeopleIcon.vue'
import {viewerShellActions} from './features/browser/application/viewer-shell-actions'
import {browserShellActions} from './features/browser/application/browser-shell-actions'
import {cameraShellActions} from './features/media/application/camera-shell-actions'
import {cameraLocationScope,locationEnabled,startGrantedLocation,stopLocation} from './features/media/application/camera-location'
import {assignmentShellActions,assignmentEditorShellActions} from './features/assignments/application/assignment-shell-actions'
import {isDockSectionActive,resolveDockRetap} from './ui/fieldwork/dock-retap'
import {dockTabMemory} from './ui/fieldwork/dock-tab-memory'
import {sameSessionDevice} from './features/identity/application/session-device'
import {discardBrowserReturnContext} from './features/browser/application/browser-return-context'
const assignmentHelp=ref<HTMLDialogElement|null>(null)
const route = useRoute()
const router = useRouter()
const browserMenu=ref<'add'|'more'|null>(null)
const browserAddButton=ref<HTMLButtonElement|null>(null)
const browserMoreButton=ref<HTMLButtonElement|null>(null)
function closeBrowserMenu(restoreFocus=false):void{
  const opener=browserMenu.value==='add'?browserAddButton.value:browserMoreButton.value
  browserMenu.value=null
  if(restoreFocus)opener?.focus()
}
function toggleBrowserMenu(kind:'add'|'more'):void{
  browserMenu.value=browserMenu.value===kind?null:kind
}
function runBrowserAction(action:()=>void):void{
  closeBrowserMenu(true)
  action()
}
function dismissBrowserMenu(event:PointerEvent):void{
  if(browserMenu.value&&!(event.target instanceof Element&&event.target.closest('.browser-overflow,.camera-overflow,.viewer-overflow')))closeBrowserMenu()
}
watch([()=>route.fullPath,pendingPinUnlock,identityBootstrapError,identityBootstrapReady],()=>closeBrowserMenu(),{flush:'sync'})
watch(activeSession,(session,previous)=>{
  if(!sameSessionDevice(session,previous))closeBrowserMenu()
},{flush:'sync'})
onMounted(()=>document.addEventListener('pointerdown',dismissBrowserMenu,true))
onUnmounted(()=>document.removeEventListener('pointerdown',dismissBrowserMenu,true))
const nativeViewer=computed(()=>route.name==='browser-viewer'&&!!viewerShellActions.value?.photo)
const nativePhotoEditor=computed(()=>route.name==='browser-editor'&&!!viewerShellActions.value?.editor?.photoWorkspace)
const nativeMediaHeader=computed(()=>nativeViewer.value||nativePhotoEditor.value)
const nativeAssignmentEditor=computed(()=>route.path==='/assignments/new'||route.name==='assignment-edit')
const assignmentEditorActions=computed(()=>assignmentEditorShellActions.value?.path===route.path?assignmentEditorShellActions.value:null)
const nativeDetailHeader=computed(()=>nativeMediaHeader.value||nativeAssignmentEditor.value||nativeSettingsDetail.value)
const nativeAuxiliaryRoot=computed(()=>['/settings','/contacts','/notifications','/messages'].includes(route.path))
const nativeSettingsDetail=computed(()=>route.path.startsWith('/settings/')||route.path==='/notifications/settings')
const nativeRootHeader=computed(()=>route.path==='/assignments'||route.path==='/browser'||route.path==='/camera'||nativeAuxiliaryRoot.value)
const auxiliaryTitle=computed(()=>route.path==='/settings'?t('Настройки'):route.path==='/contacts'?t('Контакты'):route.path==='/notifications'?t('Уведомления'):t('Сообщения'))
function settingsParent():string{
  if(route.path==='/notifications/settings')return '/notifications'
  if(route.path==='/settings/profile/edit')return '/settings/profile'
  if(route.path==='/settings/payments/checkout')return '/settings/payments'
  return '/settings'
}
const assignmentMore=ref(false)
const assignmentMoreButton=ref<HTMLButtonElement|null>(null)
function closeAssignmentMore(restoreFocus=false):void{
  assignmentMore.value=false
  if(restoreFocus)assignmentMoreButton.value?.focus()
}
function dismissAssignmentMore(event:PointerEvent):void{
  if(assignmentMore.value&&!(event.target instanceof Element&&event.target.closest('.assignment-overflow')))closeAssignmentMore()
}
watch([()=>route.fullPath,pendingPinUnlock,identityBootstrapError,identityBootstrapReady],()=>closeAssignmentMore(),{flush:'sync'})
// Session refreshes replace the proof object even on the same unlocked device.
watch(activeSession,(session,previous)=>{
  if(!sameSessionDevice(session,previous))closeAssignmentMore()
},{flush:'sync'})
onMounted(()=>document.addEventListener('pointerdown',dismissAssignmentMore,true))
onUnmounted(()=>document.removeEventListener('pointerdown',dismissAssignmentMore,true))
// Keep navigation memory only during an unlocked authenticated device scope.
// Retain only views with explicit suspend/resume contracts. Never cache a
// generic RouterView (camera, media, identity, PIN and recovery stay ephemeral).
const retainedTabViews=['AssignmentsView','HelpView','PhotoBrowserView','ContactsTeamsView','NotificationsView','MessagesView']
const tabCacheEpoch=ref(0)
const tabMemoryAllowed=computed(()=>!!activeSession.value&&identityBootstrapReady.value
  &&!pendingPinUnlock.value&&!identityBootstrapError.value&&!route.meta.standalone&&!route.meta.publicStandalone)
watch([tabMemoryAllowed,activeSession],([allowed,session],previous)=>{
  if(!allowed||!sameSessionDevice(session,previous?.[1]??null)){
    if(previous?.[0])tabCacheEpoch.value++
    dockTabMemory.clear();discardBrowserReturnContext()
  }
  dockTabMemory.setEnabled(allowed)
  if(allowed&&(!previous?.[0]||!sameSessionDevice(session,previous[1]??null)))dockTabMemory.record({path:route.path,fullPath:route.fullPath})
},{immediate:true,flush:'sync'})
watch(()=>({path:route.path,fullPath:route.fullPath}),(to,from)=>{
  dockTabMemory.record(to,from)
},{flush:'sync'})
onUnmounted(()=>{dockTabMemory.setEnabled(false);discardBrowserReturnContext()})
const touchViewport=window.matchMedia?.('(any-pointer: coarse)')
const visualViewport=window.visualViewport
const keyboardField='textarea:not([readonly]), input:not([readonly]):is(:not([type]),[type="text"],[type="search"],[type="email"],[type="password"],[type="tel"],[type="url"],[type="number"]), [contenteditable="true"]'

let keyboardOpen=false

function updateKeyboardInset():void{
  const root=document.documentElement
  const field=document.activeElement
  // Keep the layout stable during a tap that moves focus off the field.
  // The visual viewport can stay reduced until the keyboard finishes closing.
  keyboardOpen=!!(touchViewport?.matches&&visualViewport?.scale===1
    &&root.clientHeight-visualViewport.height>80
    &&(keyboardOpen||field?.matches(keyboardField)))
  if(keyboardOpen&&visualViewport){
    const top=Math.max(0,Math.round(visualViewport.offsetTop))
    const bottom=Math.max(0,Math.round(root.clientHeight-visualViewport.height)-top)
    root.style.setProperty('--keyboard-viewport-top',top+'px')
    root.style.setProperty('--keyboard-inset',bottom+'px')
  }else{
    root.style.removeProperty('--keyboard-viewport-top')
    root.style.removeProperty('--keyboard-inset')
  }
}
function onFieldFocusChange():void{queueMicrotask(updateKeyboardInset)}

const locationVisible=ref(!document.hidden)
const locationScope=computed(()=>{
  const session=activeSession.value
  return session&&route.matched.length&&!route.meta.standalone&&identityBootstrapReady.value
    &&!pendingPinUnlock.value&&!identityBootstrapError.value
    ?cameraLocationScope(session):''
})
function updateLocationVisibility():void{locationVisible.value=!document.hidden}
function stopForegroundLocation():void{locationVisible.value=false}
watch([locationScope,locationVisible,locationEnabled],([scope,visible,enabled])=>{
  if(scope&&visible&&enabled)startGrantedLocation(scope)
  else stopLocation()
},{immediate:true,flush:'sync'})
// Session proof alone does NOT mean a browser is online. A previously
// authenticated account can remain in encrypted Local-First mode after
// Wi-Fi/airplane-mode loss without any new server acknowledgment.
const networkOnline=ref(typeof navigator!=='undefined'&&navigator.onLine)
const sessionDisplayedOnline=computed(()=>
  !!activeSession.value?.online&&networkOnline.value)
function updateNetworkOnline():void{
  networkOnline.value=typeof navigator!=='undefined'&&navigator.onLine
}
onMounted(()=>{
  window.addEventListener('online',updateNetworkOnline)
  window.addEventListener('offline',updateNetworkOnline)
  document.addEventListener('visibilitychange',updateLocationVisibility)
  window.addEventListener('pagehide',stopForegroundLocation)
  window.addEventListener('pageshow',updateLocationVisibility)
  visualViewport?.addEventListener('resize',updateKeyboardInset)
  visualViewport?.addEventListener('scroll',updateKeyboardInset)
  document.addEventListener('focusin',onFieldFocusChange)
  document.addEventListener('focusout',onFieldFocusChange)
})
onUnmounted(()=>{
  window.removeEventListener('online',updateNetworkOnline)
  window.removeEventListener('offline',updateNetworkOnline)
  document.removeEventListener('visibilitychange',updateLocationVisibility)
  window.removeEventListener('pagehide',stopForegroundLocation)
  window.removeEventListener('pageshow',updateLocationVisibility)
  visualViewport?.removeEventListener('resize',updateKeyboardInset)
  visualViewport?.removeEventListener('scroll',updateKeyboardInset)
  document.removeEventListener('focusin',onFieldFocusChange)
  document.removeEventListener('focusout',onFieldFocusChange)
  document.documentElement.style.removeProperty('--keyboard-viewport-top')
  document.documentElement.style.removeProperty('--keyboard-inset')
  stopLocation()
})
const verifiedPlanName=ref('')
const verifiedPlanDays=ref<number|null>(null)
const verifiedPlan=computed(()=>{
  const name=verifiedPlanName.value,days=verifiedPlanDays.value
  if(!name||days===null)return name
  const duration=new Intl.NumberFormat(displayedLanguage.value,{style:'unit',unit:'day',unitDisplay:'long'}).format(days)
  return `${name} (${duration})`
})
let planRequest=0
const planLabels:Readonly<Record<string,string>>={
  free:'Free',go:'Go',pro:'Pro',unlimited:'Unlimited',unlimited_plus:'Unlimited+',
}
watch(activeSession,async session=>{
  const generation=++planRequest
  verifiedPlanName.value='';verifiedPlanDays.value=null
  if(!session?.online)return
  try{
    const response=await readVerifiedGraceStatus(session)
    if(generation!==planRequest||activeSession.value!==session)return
    const name=planLabels[response.effectivePlanId]??''
    if(response.status!=='active'||!response.planEndsAt||!name){
      verifiedPlanName.value=name
      return
    }
    const days=Math.ceil((Date.parse(response.planEndsAt)-Date.parse(response.asOfAt))/86_400_000)
    verifiedPlanName.value=name;verifiedPlanDays.value=days
  }catch{ /* No stale paid rights or guessed plan displayed when unverified. */ }
},{immediate:true})
function isActive(to:string):boolean {
  return isDockSectionActive(route.path,to)
}

/**
 * Modified RouterLink clicks stay native; an inactive Dock tap resumes
 * that section's last confirmed route. Active re-taps use its own logical
 * parent, never arbitrary cross-section browser history.
 * Existing editor/assignment before-leave guards still run through router.
 */
function onDockClick(
  event:MouseEvent,to:string,navigate:(event?:MouseEvent)=>Promise<unknown>,
):void {
  if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey
    ||event.shiftKey||event.altKey){
    // On modified clicks leave the anchor to the browser, don't pop history.
    return
  }
  const action=resolveDockRetap(route.path,to,window.history.state?.back)
  if(!action){
    const destination=dockTabMemory.destination(to)
    const fallback=to==='/browser'&&route.path==='/camera'&&typeof route.query.assignmentId==='string'
      ?{path:to,query:{assignmentId:route.query.assignmentId}}:to
    const target=router.resolve(destination??fallback)
    const finish=dockTabMemory.beginSwitch(route,target)
    // Explicit Dock suspension is the only navigation allowed to retain
    // unsaved UI drafts. All ordinary links/back retain their leave guards.
    if(!destination){void navigate(event).finally(finish);return}
    event.preventDefault()
    void router.push(target.fullPath).finally(finish)
    return
  }
  event.preventDefault()
  const parent=dockTabMemory.parent({path:route.path,fullPath:route.fullPath})
  if(parent){
    if(window.history.state?.back===parent)router.back()
    else void router.replace(parent)
    return
  }
  if(action.kind==='back'){router.back();return}
  if(action.kind==='replace')void router.replace(action.path)
  // 'none' at the section root intentionally does not push a duplicate.
}
// The Dock changes only through locally validated, user-confirmed Appearance
// preferences; Notifications and encrypted local-drafts Messages are real routes.
const dock = computed(() => displayedDock.value
  .map(id => dockDefinitions[id])
  .filter((entry): entry is DockDefinition & {to:string} => entry.to !== null))
</script>

<template>
  <!-- No protected Browser/Camera/Viewer or Header can mount until the
       device has been authenticated and any saved PIN has been entered.
       Even a public route must not render stale private Shell children. -->
  <!-- The external Public Card and public install guide are entirely
       anonymous, do not import Identity keys and must never require a PIN.
       All PRIVATE routes remain sealed until trusted device admission. -->
  <RouterView v-if="route.meta?.publicStandalone===true"/>
  <WelcomeView v-else-if="!identityBootstrapReady" bootstrap-only/>
  <PinShell v-else-if="pendingPinUnlock||identityBootstrapError" :mutation-pending="pinMutationPending"/>
  <!-- Welcome remains a standalone route once PIN and local bootstrap settle. -->
  <RouterView v-else-if="route.meta?.standalone"/>
  <div v-else class="shell approved-shell">
    <header class="shell-header app-header" :class="{'native-header':nativeRootHeader||nativeDetailHeader}">
      <button v-if="nativeAssignmentEditor" type="button" class="native-brand" :aria-label="t('Назад к заданиям')" @click="router.push('/assignments')"><svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
      <RouterLink v-if="nativeRootHeader" to="/notifications" class="native-brand shell-status-link" data-testid="shell-status-link"
        :data-session-state="activeSession?(sessionDisplayedOnline?'online':'offline'):'none'"
        :aria-label="t('Открыть локальные уведомления')" :title="brand.name+' · '+(activeSession?(sessionDisplayedOnline?t('В работе'):t('Нет сети')):t('Без аккаунта'))">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 21 6v6c0 5-4.1 8.1-9 9.4C7.1 20.1 3 17 3 12V6z"/><rect x="7.5" y="8" width="9" height="7" rx="1.4"/><circle cx="12" cy="11.5" r="1.7"/></svg>
        <span class="native-status-dot status-dot" :class="{'session-online':sessionDisplayedOnline}" aria-hidden="true"></span>
      </RouterLink>
      <h1 v-if="nativeRootHeader&&!nativeAuxiliaryRoot" class="native-title">{{ route.path==='/browser'?'Browser':route.path==='/camera'?t('Камера'):t('Задания') }}</h1>
      <span v-if="nativeAuxiliaryRoot" class="native-title">{{ auxiliaryTitle }}</span>
      <button v-if="nativeSettingsDetail" type="button" class="native-brand" data-testid="settings-native-back" :aria-label="t('Назад')" @click="router.push(settingsParent())"><svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
      <button v-if="nativeMediaHeader" type="button" class="native-brand" :aria-label="t('Назад')" data-testid="native-media-back"
        @click="nativePhotoEditor?viewerShellActions?.editor?.cancel():router.push('/browser')">
        <svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <div v-if="nativeDetailHeader" class="native-media-title">
        <span v-if="nativeSettingsDetail" class="native-title">{{ t(String(route.meta.title??'Настройки')) }}</span>
        <h1 v-else class="native-title">{{ nativeAssignmentEditor?(route.path==='/assignments/new'?t('Новое задание'):t('Редактирование задания')):nativePhotoEditor?t('Редактировать фото'):'#'+String(route.params.id).slice(0,8) }}</h1>
        <RouterLink to="/notifications" class="native-media-status shell-status-link" data-testid="shell-status-link"
          :data-session-state="activeSession?(sessionDisplayedOnline?'online':'offline'):'none'" :aria-label="t('Открыть локальные уведомления')">
          <span class="status-dot" :class="{'session-online':sessionDisplayedOnline}" aria-hidden="true"></span>{{ activeSession?(sessionDisplayedOnline?t('В работе'):t('Нет сети')):t('Без аккаунта') }}
        </RouterLink>
      </div>
      <span v-if="!nativeRootHeader&&!nativeDetailHeader" class="brand-mark" aria-hidden="true">{{ brand.mark }}</span>
      <RouterLink v-if="!nativeRootHeader&&!nativeDetailHeader" to="/notifications" class="brand-copy brand-state shell-status-link"
        data-testid="shell-status-link" :data-session-state="activeSession?(sessionDisplayedOnline?'online':'offline'):'none'"
        :aria-label="t('Открыть локальные уведомления')" :title="t('Уведомления аккаунта')">
        <strong>{{ brand.name }}</strong>
        <small><span class="state-led status-dot" :class="{'session-online':sessionDisplayedOnline}"
          aria-hidden="true"></span>{{activeSession?(sessionDisplayedOnline?t('В работе'):t('Нет сети')):t('Без аккаунта')}}</small>
      </RouterLink>
      <div v-if="route.path==='/assignments'" class="shell-header-actions">
        <button type="button" :aria-label="t('Поиск')" @click="assignmentShellActions?.search()"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/></svg></button>
        <button type="button" class="native-primary" :aria-label="t('Новое задание')" @click="router.push('/assignments/new')"><svg viewBox="0 0 24 24"><path d="M12 4v16M4 12h16"/></svg></button>
        <div class="assignment-overflow" @keydown.esc.stop="closeAssignmentMore(true)">
          <button ref="assignmentMoreButton" type="button" data-testid="assignment-header-more" :aria-label="t('Дополнительные действия')" :aria-expanded="assignmentMore" aria-controls="assignment-header-menu" @click="assignmentMore=!assignmentMore">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>
          </button>
          <div v-if="assignmentMore" id="assignment-header-menu" class="native-overflow-panel" :aria-label="t('Дополнительные действия')">
            <button type="button" :aria-label="t('Настройки заданий')" @click="closeAssignmentMore(true);assignmentShellActions?.settings()">
              <svg viewBox="0 0 24 24"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></svg>
              {{ t('Настройки заданий') }}
            </button>
          </div>
        </div>
      </div>
      <div v-else-if="nativeAssignmentEditor" class="shell-header-actions" data-testid="assignment-editor-header">
        <button type="button" class="native-primary primary-save" data-testid="assignment-editor-save"
          :aria-label="route.path==='/assignments/new'?t('Создать задание'):t('Сохранить изменения')"
          :title="route.path==='/assignments/new'?t('Создать задание'):t('Сохранить изменения')"
          :disabled="!assignmentEditorActions?.canSave" :aria-busy="!!assignmentEditorActions?.busy" @click="assignmentEditorActions?.save()">
          <svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>
        </button>
        <div class="assignment-overflow" @keydown.esc.stop="closeAssignmentMore(true)">
          <button ref="assignmentMoreButton" type="button" data-testid="assignment-editor-more"
            :aria-label="t('Дополнительные действия')" :aria-expanded="assignmentMore" aria-controls="assignment-editor-menu" @click="assignmentMore=!assignmentMore">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>
          </button>
          <div v-if="assignmentMore" id="assignment-editor-menu" class="native-overflow-panel">
            <button type="button" :disabled="!assignmentEditorActions?.canSave" @click="closeAssignmentMore(true);assignmentEditorActions?.reset()">
              <svg viewBox="0 0 24 24"><path d="M4 10h10a6 6 0 0 1 6 6v3M9 5l-5 5 5 5"/></svg>{{ t('Отмена') }}
            </button>
            <button type="button" @click="closeAssignmentMore(true);assignmentHelp?.showModal()">
              <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg>{{ t('О редакторе') }}
            </button>
          </div>
        </div>
      </div>
      <div class="shell-header-actions notification-header-actions"
        v-else-if="route.path==='/notifications'" data-testid="notifications-header-actions">
        <button type="button" :aria-label="t('Прочитать все')" :title="t('Прочитать все')"
          data-testid="notifications-mark-all"
          :disabled="!notificationShellActions?.canMarkAll"
          @click="notificationShellActions?.markAll()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" aria-hidden="true"><path d="m3 12 5 5 7-8M13 16l3 3 5-7"/></svg>
        </button>
        <button type="button" :aria-label="t('Настройки уведомлений')"
          :title="t('Настройки уведомлений')"
          data-testid="notifications-settings" @click="router.push('/notifications/settings')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="3"/>
            <path d="m19.4 15 .1.1 1.3 1.3-2 3.4-1.8-.5a8 8 0 0 1-2 .9l-.5 1.8h-4l-.5-1.8a8 8 0 0 1-2-.9l-1.8.5-2-3.4 1.3-1.3a8 8 0 0 1 0-2.2L4.2 11l2-3.4 1.8.5a8 8 0 0 1 2-.9L10.5 5h4l.5 2.2a8 8 0 0 1 2 .9l1.8-.5 2 3.4-1.3 1.3a8 8 0 0 1-.1 2.2"/></svg>
        </button>
      </div>
      <div v-else-if="nativeViewer" class="shell-header-actions" data-testid="native-viewer-actions">
        <button type="button" data-testid="viewer-action-edit" :disabled="!viewerShellActions?.photo?.edit" :aria-label="t('Редактировать фото')" @click="viewerShellActions?.photo?.edit?.()"><svg viewBox="0 0 24 24"><path d="m4 16-.5 4.5L8 20l11-11-4-4L4 16zM13 7l4 4"/></svg></button>
        <button type="button" class="native-primary" data-testid="viewer-action-share" :disabled="!viewerShellActions?.share" :aria-label="t('Поделиться')" @click="viewerShellActions?.share?.()"><svg viewBox="0 0 24 24"><path d="M12 16V3m-4 4 4-4 4 4M5 11H3v10h18V11h-2"/></svg></button>
        <div class="viewer-overflow" @keydown.esc.stop="closeBrowserMenu(true)">
          <button ref="browserMoreButton" type="button" data-testid="viewer-header-more" :aria-label="t('Дополнительные действия')" :aria-expanded="browserMenu==='more'" aria-controls="viewer-more-menu" @click="toggleBrowserMenu('more')">
            <svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>
          </button>
          <div v-if="browserMenu==='more'" id="viewer-more-menu" class="native-overflow-panel">
            <button type="button" data-testid="viewer-action-publish" @click="runBrowserAction(()=>viewerShellActions?.photo?.publish())"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 5"/></svg>{{ t('Публичная карточка') }}</button>
             <button type="button" data-testid="viewer-action-info" @click="runBrowserAction(()=>viewerShellActions?.photo?.info())"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg>{{ t('Информация') }}</button>
            <button type="button" data-testid="viewer-action-edit-info" :disabled="!viewerShellActions?.photo?.editInfo" @click="runBrowserAction(()=>viewerShellActions?.photo?.editInfo?.())"><svg viewBox="0 0 24 24"><path d="M4 5h16M4 12h16M4 19h10"/></svg>{{ t('Редактирование информации') }}</button>
            <button type="button" @click="runBrowserAction(()=>viewerShellActions?.photo?.fullscreen())"><svg viewBox="0 0 24 24"><path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/></svg>{{ t('На весь экран') }}</button>
            <button type="button" :disabled="!viewerShellActions?.copyPhoto" @click="runBrowserAction(()=>viewerShellActions?.copyPhoto?.())"><svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5V3H3v13h2"/></svg>{{ t('Копировать') }}</button>
            <button type="button" @click="runBrowserAction(()=>viewerShellActions?.download())"><svg viewBox="0 0 24 24"><path d="M12 3v13m-5-5 5 5 5-5M4 18v3h16v-3"/></svg>{{ t('Скачать') }}</button>
          </div>
        </div>
      </div>
      <div v-else-if="nativePhotoEditor" class="shell-header-actions" data-testid="native-editor-actions">
        <button type="button" data-testid="file-viewer-photo-undo" :disabled="!viewerShellActions?.editor?.canUndo" :aria-label="t('Отменить действие')" @click="viewerShellActions?.editor?.undo()"><svg viewBox="0 0 24 24"><path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3"/></svg></button>
        <button type="button" data-testid="file-viewer-photo-redo" :disabled="!viewerShellActions?.editor?.canRedo" :aria-label="t('Вперёд')" @click="viewerShellActions?.editor?.redo()"><svg viewBox="0 0 24 24"><path d="m15 5 5 5-5 5m5-5H10a6 6 0 0 0-6 6v3"/></svg></button>
        <button type="button" class="native-primary" data-testid="editor-shell-save" :disabled="!viewerShellActions?.editor?.canSave" :aria-label="t('Сохранить копию')" @click="viewerShellActions?.editor?.save()"><svg viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg></button>
      </div>
      <div class="shell-header-actions viewer-header-actions"
        v-else-if="route.name==='browser-viewer'" data-testid="viewer-shell-actions"
        :aria-label="t('Действия с файлом')">
        <button type="button" data-testid="viewer-action-share" :aria-label="t('Поделиться')"
          :disabled="!viewerShellActions?.share" @click="viewerShellActions?.share?.()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" aria-hidden="true">
            <path d="M12 16V3m-4 4 4-4 4 4M5 11H3v10h18V11h-2"/>
          </svg>
        </button>
        <button type="button" :disabled="!viewerShellActions?.copyPhoto" :aria-label="t('Копировать')"
          @click="viewerShellActions?.copyPhoto?.()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" aria-hidden="true">
            <rect x="8" y="8" width="12" height="12" rx="2"/>
            <path d="M16 5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h1"/>
          </svg>
        </button>
        <button type="button" :aria-label="t('Скачать')"
          :disabled="!viewerShellActions"
          :title="t('Скачать исходный расшифрованный файл после подтверждения')"
          @click="viewerShellActions?.download()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" aria-hidden="true">
            <path d="M12 3v13m-5-5 5 5 5-5M4 18v3h16v-3"/>
          </svg>
        </button>
        <button type="button" disabled :aria-label="t('Удалить')"
          :title="t('Удаление требует принятой серверной политики архива, TTL и прав')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" aria-hidden="true">
            <path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>
          </svg>
        </button>
      </div>
      <div class="shell-header-actions editor-header-actions"
        v-else-if="route.name==='browser-editor'" data-testid="editor-shell-actions"
        :aria-label="t('Редактор файла')">
        <button type="button" class="editor-shell-cancel" data-testid="editor-shell-cancel"
          @click="viewerShellActions?.editor?.cancel()">{{ t('Отмена') }}</button>
        <button class="editor-shell-save" type="button"
          data-testid="editor-shell-save"
          :disabled="!viewerShellActions?.editor?.canSave"
          @click="viewerShellActions?.editor?.save()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 3h13l3 3v15H3V3zM7 3v7h10V3M7 21v-8h10v8"/></svg>
          {{ t('Сохранить') }}
        </button>
      </div>
      <div class="shell-header-actions camera-header-actions"
        v-else-if="route.path==='/camera'" data-testid="camera-shell-actions"
        :aria-label="t('Действия камеры')">
        <button type="button" data-testid="camera-header-flip"
          :aria-label="t('Перевернуть камеру')" :title="t('Переключить переднюю и заднюю камеры')"
          :disabled="!cameraShellActions?.canFlip"
          @click="cameraShellActions?.flip()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/></svg>
        </button>
        <button type="button" data-testid="camera-header-torch"
          :aria-label="t('Фонарик')" :title="t('Фонарик (если поддерживается камерой)')"
          :aria-pressed="!!cameraShellActions?.torchOn"
          :disabled="!cameraShellActions?.canTorch"
          @click="cameraShellActions?.toggleTorch()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 13h7l-1 9 10-12h-7z"/></svg>
        </button>
        <div class="camera-overflow" @keydown.esc.stop="closeBrowserMenu(true)">
          <button ref="browserMoreButton" type="button" data-testid="camera-header-more"
            :aria-label="t('Дополнительные действия')" :aria-expanded="browserMenu==='more'"
            aria-controls="camera-more-menu" :disabled="!cameraShellActions" @click="toggleBrowserMenu('more')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>
          </button>
          <div v-if="browserMenu==='more'" id="camera-more-menu" class="native-overflow-panel">
            <button type="button" data-testid="camera-header-settings" :disabled="!cameraShellActions?.canConfigure" @click="runBrowserAction(()=>cameraShellActions?.openSettings())">
              <svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/></svg>{{ t('Настройки камеры') }}
            </button>
            <button type="button" data-testid="camera-header-grid" :disabled="!cameraShellActions?.canConfigure" :aria-pressed="!!cameraShellActions?.gridVisible" @click="runBrowserAction(()=>cameraShellActions?.toggleGrid())">
              <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/></svg>{{ t('Сетка кадрирования 3х3') }}
            </button>
            <button type="button" data-testid="camera-header-gps" :disabled="!cameraShellActions?.canConfigure" @click="runBrowserAction(()=>cameraShellActions?.openLocation())">
              <svg viewBox="0 0 24 24"><path d="M12 22S5 14 5 9a7 7 0 0 1 14 0c0 5-7 13-7 13z"/><circle cx="12" cy="9" r="2.5"/></svg>{{ t('Геолокация') }}
            </button>
            <button type="button" data-testid="camera-header-blind"
          :aria-label="t('Слепой режим')" :title="t('Скрыть предпросмотр')"
          :aria-pressed="!!cameraShellActions?.blind"
          :disabled="!cameraShellActions?.canBlind"
          @click="runBrowserAction(()=>cameraShellActions?.toggleBlind())">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18M10.6 10.7a2 2 0 0 0 2.7 2.7"></path><path d="M7.3 5.4A11.9 11.9 0 0 1 12 4.4c4.5 0 8 3 10 7.6a16.8 16.8 0 0 1-3 4.3M16.5 18a12 12 0 0 1-4.5 1.6C7.5 19.6 4 16.6 2 12a15.9 15.9 0 0 1 3-4.2"></path></svg>
          {{ t('Слепой режим') }}
          </button>
          </div>
        </div>
      </div>
      <div class="shell-header-actions browser-header-actions"
        v-else-if="route.path==='/browser'" data-testid="browser-shell-actions"
        :aria-label="t('Действия с каталогом')">
        <button type="button" data-testid="browser-header-search"
          :aria-label="t('Поиск')" :title="t('Поиск')"
          :disabled="!activeSession||!browserShellActions"
          @click="closeBrowserMenu();browserShellActions?.focusSearch()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/></svg>
        </button>
        <div class="browser-overflow" @keydown.esc.stop="closeBrowserMenu(true)">
          <button ref="browserAddButton" type="button" class="native-primary" data-testid="browser-header-add"
            :aria-label="t('Добавить')" :aria-expanded="browserMenu==='add'"
            aria-controls="browser-add-menu" :disabled="!browserShellActions?.canCreateFolder&&!browserShellActions?.canUpload"
            @click="toggleBrowserMenu('add')">
            <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>
          </button>
          <div v-if="browserMenu==='add'" id="browser-add-menu" class="native-overflow-panel">
            <button type="button" data-testid="browser-header-folder"
          :aria-label="t('Новая папка')" :title="t('Новая папка')"
          :disabled="!browserShellActions?.canCreateFolder"
          @click="runBrowserAction(()=>browserShellActions?.createFolder())">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>
          {{ t('Новая папка') }}
          </button>
            <button type="button" data-testid="browser-header-upload"
          :aria-label="t('Загрузить файлы')" :title="t('Загрузить файлы')"
          :disabled="!browserShellActions?.canUpload"
          @click="runBrowserAction(()=>browserShellActions?.openUpload())">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4"/></svg>
          {{ t('Загрузить файлы') }}
          </button>
          </div>
        </div>
        <div class="browser-overflow" @keydown.esc.stop="closeBrowserMenu(true)">
          <button ref="browserMoreButton" type="button" data-testid="browser-header-more"
            :aria-label="t('Дополнительные действия')" :aria-expanded="browserMenu==='more'"
            aria-controls="browser-more-menu" :disabled="!browserShellActions" @click="toggleBrowserMenu('more')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>
          </button>
          <div v-if="browserMenu==='more'" id="browser-more-menu" class="native-overflow-panel">
            <button type="button" data-testid="browser-header-select"
          :aria-label="browserShellActions?.selecting?t('Отменить выбор'):t('Выбрать')"
          :title="browserShellActions?.selecting?t('Отменить выбор'):t('Выбрать элементы')"
          :aria-pressed="!!browserShellActions?.selecting"
          :disabled="!browserShellActions?.canSelect"
          @click="runBrowserAction(()=>browserShellActions?.toggleSelection())">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/>
            <path d="m8 12 3 3 5-6"/></svg>
          {{ browserShellActions?.selecting?t('Отменить выбор'):t('Выбрать') }}
          </button>
            <button type="button" data-testid="browser-header-settings"
          :aria-label="t('Настройки Browser')" :title="t('Настройки Browser')"
          :disabled="!activeSession||!browserShellActions"
          @click="runBrowserAction(()=>browserShellActions?.openSettings())">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></svg>
          {{ t('Настройки Browser') }}
          </button>
          </div>
        </div>
      </div>
      <div class="shell-header-actions settings-header-actions" v-else-if="route.path.startsWith('/settings')"
        data-testid="settings-shell-header-actions">
        <RouterLink v-if="verifiedPlan" to="/settings/payments" class="shell-plan-pill"
          data-testid="verified-plan-link" :title="t('Тариф:')+' '+verifiedPlan">
          {{ t('Тариф:') }} {{verifiedPlan}}
        </RouterLink>
        <button type="button" :aria-label="t('Поиск по настройкам')" :title="t('Поиск по настройкам')"
          :aria-expanded="route.path==='/settings/search'"
          @click="router.push(route.path==='/settings/search'?'/settings':'/settings/search')">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.8" cy="10.8" r="7.2"/><path d="m16 16 5 5"/>
          </svg>
        </button>
      </div>
      <div class="shell-header-actions" v-else-if="route.path==='/contacts'"
        data-testid="contacts-shell-actions">
        <button type="button" data-testid="contacts-blacklist-toggle"
          aria-label="Blacklist" :title="t('Локально заблокированные контакты — не отзыв серверных прав')"
          :disabled="!activeSession||!contactsShellActions"
          :aria-pressed="contactsShellActions?.open?'true':'false'"
          aria-controls="contacts-local-blacklist"
          @click="contactsShellActions?.toggle()">
          <PeopleIcon name="ban"/>
        </button>
      </div>
    </header>

    <div v-if="route.path==='/camera'" id="camera-mode-slot"></div>
    <div v-if="route.path==='/settings/search'" id="settings-search-slot"></div>
    <dialog v-if="route.path.startsWith('/assignments/')" ref="assignmentHelp" class="assignment-help"
      aria-labelledby="assignment-help-title" @click.self="assignmentHelp?.close()">
      <form method="dialog">
        <div class="dialog-heading">
          <strong id="assignment-help-title">{{ t('Редактор задания') }}</strong>
          <button type="submit" :aria-label="t('Закрыть')">✕</button>
        </div>
        <div class="dialog-content">
          <div class="dialog-note">{{ t('Настройте сроки, разрешённые типы файлов, участников и правила.') }}</div>
          <button type="submit" class="submit">{{ t('Готово') }}</button>
        </div>
      </form>
    </dialog>
    <main class="shell-main" :class="{
      'shell-main-viewer':route.name==='browser-viewer'||route.name==='browser-editor',
      'shell-main-camera':route.path==='/camera',
    }"
      :id="route.path==='/browser'?'browser-content':'main'">
      <RouterView v-slot="{Component,route:viewRoute}">
        <KeepAlive :key="tabCacheEpoch" :include="tabMemoryAllowed?retainedTabViews:[]" :max="6">
          <component v-if="viewRoute.path!=='/camera'" :is="Component" :key="viewRoute.path" />
        </KeepAlive>
        <!-- CaptureView owns the media permission request and stream across
             renewed session proofs. It tears them down on a device change. -->
        <component v-if="viewRoute.path==='/camera'" :is="Component" :key="viewRoute.path" />
      </RouterView>
    </main>

    <nav v-if="!nativePhotoEditor" class="shell-dock app-dock" :aria-label="t('Главная навигация')"
      :style="{gridTemplateColumns:'repeat('+dock.length+',minmax(0,1fr))'}">
      <RouterLink v-for="item in dock" :key="item.to"
        :to="item.to==='/browser'&&route.path==='/camera'&&typeof route.query.assignmentId==='string'
          ?{path:item.to,query:{assignmentId:route.query.assignmentId}}:item.to"
        custom v-slot="{ href, navigate }">
        <a :href="href" :class="{ active: isActive(item.to) }"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          :aria-label="item.to==='/settings'?t('Профиль / Настройки'):t(item.name)"
          @click="onDockClick($event,item.to,navigate)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <template v-if="item.icon === 'tasks'"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 9h8M8 14h8"/></template>
          <template v-else-if="item.icon === 'folder'"><path d="M3 7V5a2 2 0 0 1 2-2h5l3 3h8v13H3z"/></template>
          <template v-else-if="item.icon === 'camera'"><path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="14" r="4"/></template>
          <template v-else-if="item.icon === 'users'"><circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M17 6a3 3 0 0 1 0 6m1 5a5 5 0 0 1 3 4"/></template>
          <template v-else-if="item.icon === 'bell'"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></template>
          <template v-else-if="item.icon === 'message'"><path d="M4 5h16v12H9l-5 4zM8 10h8M8 13h5"/></template>
          <template v-else><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></template>
        </svg>
        <small>{{ t(item.name) }}</small>
        </a>
      </RouterLink>
    </nav>
  </div>
</template>

<style scoped src="./ui/fieldwork/shell.css"></style>

<style scoped>
/* Assignment Editor 2.2 bottom sheet, using the native modal for focus and Escape. */
.assignment-help{inset:auto 0 0;width:100%;max-width:none;max-height:86dvh;margin:0 auto;
  overflow-y:auto;padding:18px 17px calc(24px + env(safe-area-inset-bottom,0px));
  background:var(--ui-control);color:var(--ui-text);border:0;border-radius:30px 30px 0 0}
.assignment-help::backdrop{background:#000b}
.assignment-help .dialog-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:15px}
.assignment-help .dialog-heading strong{font-size:22px}
.assignment-help .dialog-heading button{min-height:44px;min-width:44px;padding:6px;border:0;background:transparent;color:var(--ui-text)}
.assignment-help .dialog-content{display:grid;gap:9px}
.assignment-help .dialog-note{padding:15px;border-radius:17px;background:var(--ui-raised);color:var(--ui-text);line-height:1.5;font-size:17px}
.assignment-help .submit{min-height:50px;padding:12px;border:0;border-radius:25px;background:var(--ui-accent-fill);color:var(--ui-accent-on);text-align:center;font-size:17px;font-weight:650}
@media(min-width:700px){.assignment-help{max-width:480px}}
.pin-bootstrap{min-height:100dvh;display:grid;place-items:center;
  background:#121212;color:#aeb7af;font-size:14px;font-weight:650}
</style>
