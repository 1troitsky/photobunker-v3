<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import {computed, nextTick, onMounted, onActivated, onDeactivated, onBeforeUnmount, ref, watch} from 'vue'
import {onBeforeRouteLeave,useRoute,useRouter} from 'vue-router'
import {dockTabMemory,dockScrollTop,beginDockScrollRestore} from '../ui/fieldwork/dock-tab-memory'
import {activeSession} from '../features/identity/application/session'
import {
  listConfirmedContacts,
} from '../features/people/application/contact-book'
import type {ConfirmedContact} from '../features/people/application/contact-book'
import {
  listLocallyBlockedPeers,excludeLocallyBlockedContacts,
} from '../features/people/application/contact-blocklist'
import {
  getMessageDraft,listMessageDrafts,saveMessageDraft,
  MAX_MESSAGE_DRAFT_LENGTH,
} from '../features/messages/application/message-drafts'
import type {MessageDraft} from '../features/messages/application/message-drafts'

type Filter='all'|'unread'|'teams'
defineOptions({name:'MessagesView'})
const route=useRoute()
const router=useRouter()
const lease=dockTabMemory.lease()
const tabActive=ref(true)
const isActive=()=>tabActive.value&&route.path==='/messages'
let savedControls:{route:string;filter:Filter;searchOpen:boolean;search:string;pickerOpen:boolean;scrollTop:number}|null=null
let scrollRestore:ReturnType<typeof beginDockScrollRestore>|undefined
const peerPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
function requestedPeer():string|null{
  const raw=route.query.peer
  return typeof raw==='string'&&peerPattern.test(raw)?raw:null
}
const filter=ref<Filter>('all')
const searchOpen=ref(false)
const search=ref('')
const pickerOpen=ref(false)
const contacts=ref<ConfirmedContact[]>([])
const drafts=ref<MessageDraft[]>([])
const loading=ref(false)
const error=ref('')
const status=ref('')
const threadOpen=ref(false)
const selected=ref<ConfirmedContact|null>(null)
const editor=ref('')
const editorRef=ref<HTMLTextAreaElement|null>(null)
const threadRef=ref<HTMLElement|null>(null)
const pickerRef=ref<HTMLElement|null>(null)
const draftSaving=ref(false)
const closing=ref(false)
let run=0
let saveTimer:ReturnType<typeof setTimeout>|null=null
let lastDurableBody=''
let inFlightSaves=0
let queuedSave:{peer:ConfirmedContact;body:string;owner:string;token:number;allowInactive:boolean}|null=null
let inputSaveLoop:Promise<void>|null=null
let returnFocus:HTMLElement|null=null
let modalBackground:HTMLElement|null=null
let previousBackgroundInert=false
let removeNavigationGuard:(()=>void)|undefined

// Messages 1.1 is a fullscreen modal, not merely an overlaid panel.
// While it is open, the shared Shell (including its header and Dock) must
// not be keyboard- or screen-reader-accessible. Restore its ORIGINAL inert
// state after close/unmount; do not reset another owner's lock.
function setModalBackground(open:boolean):void{
  if(open){
    if(modalBackground)return
    const shell=document.querySelector<HTMLElement>('.shell')
    if(!shell)return
    modalBackground=shell
    previousBackgroundInert=shell.hasAttribute('inert')
    shell.setAttribute('inert','')
  }else if(modalBackground){
    if(!previousBackgroundInert)modalBackground.removeAttribute('inert')
    modalBackground=null
  }
}

function identity():string{
  const s=activeSession.value
  return s?[
    s.accountId,s.deviceId,s.pkg.akek,s.pkg.accountSpki,s.pkg.revision,
  ].join('|'):''
}
function matches(owner:string,token:number):boolean{
  return isActive()&&owned(owner,token)
}
function owned(owner:string,token:number):boolean{
  return owner===identity()&&run===token
}
const draftRows=computed(()=>{
  const query=search.value.trim().toLocaleLowerCase()
  if(filter.value!=='all')return []
  return drafts.value.flatMap(d=>{
    const c=contacts.value.find(x=>x.peerAccountId===d.peerAccountId
      &&x.safetyFingerprint===d.peerFingerprint)
    if(!c)return []
    const title=c.alias||c.peerAccountId
    if(query&&!title.toLocaleLowerCase().includes(query)
      &&!d.body.toLocaleLowerCase().includes(query))return []
    return [{draft:d,contact:c,title}]
  })
})
const contactPickerRows=computed(()=>{
  const query=search.value.trim().toLocaleLowerCase()
  return contacts.value.filter(x=>!query
    ||x.alias.toLocaleLowerCase().includes(query)
    ||x.peerAccountId.includes(query))
})
function message(errorValue:unknown):string{
  return errorValue instanceof Error?errorValue.message:'messages.unavailable'
}
async function reload():Promise<void>{
  if(!isActive())return
  const owner=identity(),token=++run
  drafts.value=[];contacts.value=[];error.value=''
  if(!owner){loading.value=false;return}
  loading.value=true
  try{
    // A corrupt/missing decryption of the encrypted local blacklist fails
    // CLOSED. Do not display drafts or auto-open blocked contacts.
    const [peers,localDrafts,blocked]=await Promise.all([
      listConfirmedContacts(),listMessageDrafts(),listLocallyBlockedPeers(),
    ])
    if(!matches(owner,token))return
    const allowed=excludeLocallyBlockedContacts(peers,blocked)
    contacts.value=allowed
    drafts.value=localDrafts
    if(selected.value&&!allowed.some(x=>
      x.peerAccountId===selected.value?.peerAccountId
      &&x.safetyFingerprint===selected.value?.safetyFingerprint))
      dismissWithoutSave()
    const wanted=requestedPeer()
    if(wanted&&!threadOpen.value){
      const peer=allowed.find(x=>x.peerAccountId===wanted)
      if(peer)void open(peer)
      else error.value='Контакт недоступен или не подтверждён.'
    }
  }catch(e){if(matches(owner,token))error.value=message(e)}
  finally{if(matches(owner,token))loading.value=false}
}
async function open(contact:ConfirmedContact):Promise<void>{
  if(!isActive()||!activeSession.value||threadOpen.value)return
  const owner=identity(),token=run
  error.value='';status.value=''
  returnFocus=document.activeElement instanceof HTMLElement
    ?document.activeElement:null
  try{
    // Recheck before decrypting an existing draft: a stale picker/deep link
    // must not bypass the local encrypted blocked-contact list.
    const blocked=await listLocallyBlockedPeers()
    if(!matches(owner,token))return
    if(blocked.some(x=>x.peerAccountId===contact.peerAccountId))
      throw Error('messages.peer_blocked_locally')
    const body=await getMessageDraft(contact)
    if(!matches(owner,token))return
    lastDurableBody=body
    selected.value=contact;editor.value=body
    pickerOpen.value=false;threadOpen.value=true
    await nextTick()
    if(matches(owner,token))editorRef.value?.focus()
  }catch(e){if(matches(owner,token))error.value=message(e)}
}
function rememberInput():void{
  error.value=''
  status.value=''
  if(saveTimer!==null)clearTimeout(saveTimer)
  const peer=selected.value,owner=identity(),token=run
  if(!peer||!owner)return
  queueInputSave(peer,editor.value,owner,token,false)
}
function queueInputSave(
  peer:ConfirmedContact,body:string,owner:string,token:number,allowInactive:boolean,
):Promise<void>{
  queuedSave={peer,body,owner,token,allowInactive}
  if(!inputSaveLoop)inputSaveLoop=(async()=>{
    while(queuedSave){
      const job=queuedSave
      queuedSave=null
      await persist(job.peer,job.body,job.owner,job.token,job.allowInactive)
    }
  })().finally(()=>{inputSaveLoop=null})
  return inputSaveLoop
}
async function persist(
  peer:ConfirmedContact,body:string,owner:string,token:number,
  allowInactive=false,
):Promise<boolean>{
  const valid=()=>allowInactive?owned(owner,token):matches(owner,token)
  if(!valid())return false
  inFlightSaves++
  draftSaving.value=true
  try{
    await saveMessageDraft(peer,body)
    if(!valid()||editor.value!==body)return false
    lastDurableBody=body
    if(!body.trim()){
      drafts.value=drafts.value.filter(x=>x.peerAccountId!==peer.peerAccountId)
    }else{
      drafts.value=[
        {version:1,peerAccountId:peer.peerAccountId,
          peerFingerprint:peer.safetyFingerprint,body,updatedAt:Date.now()},
        ...drafts.value.filter(x=>x.peerAccountId!==peer.peerAccountId),
      ]
    }
    status.value='Черновик зашифрован на этом устройстве'
    error.value=''
    return true
  }catch(e){
    if(valid()){
      // A failed local encrypted write is NOT a saved draft. Keep the editor
      // mounted and plaintext available ONLY inside the active session.
      error.value='Не удалось сохранить зашифрованный черновик. Текст остался в редакторе — повторите попытку.'
    }
    return false
  }
  finally{
    if(valid()){
      inFlightSaves=Math.max(0,inFlightSaves-1)
      draftSaving.value=inFlightSaves>0
    }
  }
}
async function close():Promise<void>{
  if(!threadOpen.value||closing.value)return
  closing.value=true
  if(saveTimer!==null){clearTimeout(saveTimer);saveTimer=null}
  const owner=identity(),token=run,peer=selected.value
  try{
    const saved=peer ? await persist(peer,editor.value,owner,token) : false
    if(!matches(owner,token))return
    if(!saved){
      // No silent data loss on IndexedDB quota, revoked contact or an edit
      // made while the previous save was in flight.
      await nextTick()
      editorRef.value?.focus()
      return
    }
    threadOpen.value=false
    selected.value=null;editor.value=''
    await nextTick()
    // Picker rows leave the tree when a draft is opened. Restore focus to
    // the original control if it survives, otherwise use the draft row or
    // New Message action (not the document body or a hidden Dock element).
    const fallback=document.querySelector<HTMLElement>(
      '[data-testid="messages-draft-'+peer?.peerAccountId+'"]',
    )??document.querySelector<HTMLElement>('[data-testid="messages-compose"]')
    if(returnFocus&&document.contains(returnFocus))returnFocus.focus()
    else fallback?.focus()
    returnFocus=null
  }finally{
    if(matches(owner,token))closing.value=false
  }
}
function dismissWithoutSave():void{
  if(saveTimer!==null){clearTimeout(saveTimer);saveTimer=null}
  threadOpen.value=false
  selected.value=null;editor.value=''
  pickerOpen.value=false;returnFocus=null
  status.value='';draftSaving.value=false;closing.value=false
  lastDurableBody=''
  inFlightSaves=0
}
function warnBeforeHardExit(event:BeforeUnloadEvent):void{
  // Native reload/tab-close cannot await IndexedDB encryption. Let the
  // browser offer its own confirmation only while an ACTIVE draft can be
  // lost, not after successful commits or with no open conversation.
  if(!threadOpen.value||(
    editor.value===lastDurableBody
    &&saveTimer===null
    &&inFlightSaves===0
  ))return
  event.preventDefault()
  event.returnValue=''
}
function keyboard(event:KeyboardEvent):void{
  if(!threadOpen.value)return
  if(event.key==='Escape'){
    event.preventDefault()
    void close()
  }
  if(event.key!=='Tab')return
  const dialog=threadRef.value
  if(!dialog)return
  const items=Array.from(dialog.querySelectorAll<HTMLElement>(
    'button:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
  )).filter(x=>x.getClientRects().length>0)
  if(items.length===0)return
  const first=items[0]!,last=items[items.length-1]!
  if(event.shiftKey&&(document.activeElement===first
    ||!dialog.contains(document.activeElement))){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&(document.activeElement===last
    ||!dialog.contains(document.activeElement))){
    event.preventDefault();first.focus()
  }
}
function newConversation():void{
  if(!activeSession.value)return
  pickerOpen.value=!pickerOpen.value
  if(pickerOpen.value){
    filter.value='all';searchOpen.value=true
    void nextTick(()=>pickerRef.value?.focus())
  }
}
// A Dock/router navigation must not unmount an unsaved local-only draft.
// Wait for the encrypted IndexedDB write; cancel navigation if it fails or
// if newer editor content supersedes the in-flight write. Browser hard
// reload/OS process kill cannot be protected by a Vue Router guard.
onBeforeRouteLeave(async(to,from)=>{
  if(threadOpen.value){
    if(saveTimer!==null){clearTimeout(saveTimer);saveTimer=null}
    const owner=identity(),token=run,peer=selected.value
    const body=editor.value
    if(!peer)return false
    await queueInputSave(peer,body,owner,token,true)
    if(lastDurableBody!==body)return false
    dismissWithoutSave()
  }
  if(dockTabMemory.valid(lease)&&dockTabMemory.isSwitch(from,to))
    savedControls={route:from.fullPath,filter:filter.value,searchOpen:searchOpen.value,search:search.value,pickerOpen:pickerOpen.value,scrollTop:dockScrollTop()}
  else savedControls=null
  return true
})
watch(threadOpen,open=>setModalBackground(open&&isActive()),{flush:'post'})
watch(()=>route.query.peer,()=>{
  if(!isActive()||threadOpen.value)return
  const peer=requestedPeer()
  if(!peer)return
  const confirmed=contacts.value.find(c=>c.peerAccountId===peer)
  if(confirmed)void open(confirmed)
})
watch(activeSession,(_current,old)=>{
  if(!isActive())return
  const prev=old?[
    old.accountId,old.deviceId,old.pkg.akek,old.pkg.accountSpki,old.pkg.revision,
  ].join('|'):''
  if(identity()!==prev){
    ++run
    dismissWithoutSave()
    void reload()
  }
})
function resumeMessages():void{
  tabActive.value=true
  const state=dockTabMemory.valid(lease)&&savedControls?.route===route.fullPath?savedControls:null
  savedControls=null
  if(state){filter.value=state.filter;searchOpen.value=state.searchOpen;search.value=state.search;pickerOpen.value=state.pickerOpen}
  const owner=identity()
  if(state)scrollRestore=beginDockScrollRestore(state.scrollTop,()=>isActive()&&dockTabMemory.valid(lease)&&identity()===owner&&route.fullPath===state.route)
  const loaded=reload(),token=run
  void loaded.then(async()=>{await nextTick();if(matches(owner,token))scrollRestore?.finish()})
  window.addEventListener('keydown',keyboard)
  window.addEventListener('beforeunload',warnBeforeHardExit)
}
function suspendMessages():void{
  if(!tabActive.value)return
  tabActive.value=false;scrollRestore?.cancel();scrollRestore=undefined
  // An unmounted component never retains decrypted text. The most recent
  // input is committed without network; key/account mismatch fails closed.
  if(saveTimer!==null&&selected.value){
    clearTimeout(saveTimer)
    void saveMessageDraft(selected.value,editor.value).catch(()=>{})
  }
  ++run;queuedSave=null;dismissWithoutSave();contacts.value=[];drafts.value=[]
  filter.value='all';searchOpen.value=false;search.value='';loading.value=false;error.value=''
  if(!dockTabMemory.valid(lease))savedControls=null
  setModalBackground(false)
  window.removeEventListener('keydown',keyboard)
  window.removeEventListener('beforeunload',warnBeforeHardExit)
}
onMounted(()=>{
  removeNavigationGuard=router.beforeEach(async(to,from)=>{
    if(from.path!=='/messages'||to.path==='/messages'||!threadOpen.value)return true
    if(saveTimer!==null){clearTimeout(saveTimer);saveTimer=null}
    const owner=identity(),token=run,peer=selected.value
    const body=editor.value
    if(!peer)return false
    await queueInputSave(peer,body,owner,token,true)
    if(lastDurableBody!==body)return false
    dismissWithoutSave()
    return true
  })
  resumeMessages()
})
onActivated(()=>{if(!tabActive.value)resumeMessages()})
onDeactivated(suspendMessages)
onBeforeUnmount(()=>{
  removeNavigationGuard?.();removeNavigationGuard=undefined
  suspendMessages()
})
</script>

<template>
  <section class="messages-page" data-testid="messages-page">
    <div class="messages-heading">
      <div class="messages-title">
        <h1>{{ t('Сообщения') }}</h1>
        <span class="messages-local-tag">{{ t('Локальные черновики') }}</span>
      </div>
      <div class="messages-tools">
        <button type="button" :aria-label="t('Поиск')" :title="t('Поиск')"
          @click="searchOpen=!searchOpen;pickerOpen=false">{{ t('Поиск') }}</button>
        <button type="button" :aria-label="t('Новое сообщение')"
          data-testid="messages-compose"
          :disabled="!activeSession" @click="newConversation">{{ t('Написать') }}</button>
      </div>
    </div>
    <nav class="messages-tabs" :aria-label="t('Фильтр диалогов')">
      <button v-for="item in (['all','unread','teams'] as const)" :key="item"
        type="button" :class="{selected:filter===item}"
        :aria-pressed="filter===item" @click="filter=item;pickerOpen=false">
        {{ item==='all'?t('Все'):item==='unread'?t('Непрочитанные'):t('Команды') }}
      </button>
    </nav>
    <label v-if="searchOpen" class="messages-search">
      <span class="messages-sr-only">{{ t('Поиск диалога или контакта') }}</span>
      <input v-model="search" type="search" autocomplete="off"
        :placeholder="t('Контакт или черновик')" data-testid="messages-search">
    </label>
    <p class="messages-notice" role="status">
      Matrix пока не подключён. Здесь сохраняются только зашифрованные черновики.
      Отправка сообщений и статусы доставки недоступны.
    </p>
    <p v-if="error" class="messages-error" role="alert">{{ t(error) }}</p>
    <p v-else-if="loading" class="messages-muted" role="status">{{ t('Чтение защищённых данных…') }}</p>
    <p v-if="!activeSession" class="messages-empty">
      Для доступа к личным черновикам откройте аккаунт в настройках.
    </p>

    <div v-else-if="pickerOpen" class="messages-picker"
      ref="pickerRef" tabindex="-1" data-testid="messages-contact-picker">
      <div class="messages-section-title">
        <strong>{{ t('Выберите подтверждённый контакт') }}</strong>
        <button type="button" :aria-label="t('Закрыть выбор')"
          @click="pickerOpen=false">{{ t('Закрыть') }}</button>
      </div>
      <p v-if="contactPickerRows.length===0" class="messages-empty">
        Подтверждённых контактов нет. Сначала добавьте контакт
        в разделе «Контакты и Команды».
      </p>
      <button v-for="c in contactPickerRows" :key="c.peerAccountId"
        type="button" class="messages-row"
        :data-testid="'messages-picker-'+c.peerAccountId" @click="open(c)">
        <span class="messages-avatar" aria-hidden="true">{{ (c.alias||c.peerAccountId).slice(0,1).toUpperCase() }}</span>
        <span class="messages-row-text">
          <strong>{{ c.alias||c.peerAccountId }}</strong>
          <small>{{ t('Подтверждённый локальный контакт') }}</small>
        </span>
      </button>
    </div>
    <div v-else class="messages-list" data-testid="messages-draft-list">
      <button v-for="row in draftRows" :key="row.contact.peerAccountId"
        type="button" class="messages-row"
        :data-testid="'messages-draft-'+row.contact.peerAccountId"
        @click="open(row.contact)">
        <span class="messages-avatar" aria-hidden="true">{{ row.title.slice(0,1).toUpperCase() }}</span>
        <span class="messages-row-text">
          <strong>{{ row.title }}</strong>
          <small class="messages-preview">{{ t('Черновик:') }} {{ row.draft.body }}</small>
        </span>
        <span class="messages-draft-marker">{{ t('Черновик') }}</span>
      </button>
      <p v-if="draftRows.length===0" class="messages-empty">
        {{ filter==='unread'?t('Непрочитанные появятся после подключения Matrix.')
          :filter==='teams'?t('Командные комнаты появятся после подключения Matrix.')
          :t('Пока нет диалогов. Создайте черновик для подтверждённого контакта.') }}
      </p>
    </div>

    <Teleport v-if="tabActive" to="body">
      <Transition name="messages-overlay">
        <section v-if="threadOpen&&selected" ref="threadRef"
          class="messages-thread" role="dialog" aria-modal="true"
          :aria-label="t('Переписка с ')+(selected.alias||selected.peerAccountId)"
          data-testid="messages-thread">
          <header class="messages-thread-top">
            <button type="button" :aria-label="t('Назад к сообщениям')"
              data-testid="messages-close" :disabled="closing" @click="close">←</button>
            <div class="messages-thread-identity">
              <strong>{{ selected.alias||selected.peerAccountId }}</strong>
              <small>{{ t('Матрица шифрования ещё не подключена') }}</small>
            </div>
            <button type="button" disabled :aria-label="t('Действия переписки')"
              :title="t('Доступно после подтверждённого E2EE-сеанса')">⋯</button>
          </header>
          <div class="messages-thread-content" data-testid="messages-thread-body">
            <div class="messages-thread-placeholder">
              <strong>{{ t('Безопасная переписка') }}</strong>
              <p>История Matrix появится после защищённой привязки устройства
                и проверки ключей собеседника.</p>
              <p>Ваш текст ниже сохраняется только как зашифрованный локальный черновик.
                Он не отправляется собеседнику.</p>
            </div>
          </div>
          <div class="messages-composer">
            <label class="messages-sr-only" for="messages-input">{{ t('Черновик сообщения') }}</label>
            <div class="messages-compose-line">
              <button type="button" disabled :aria-label="t('Добавить вложение')"
                :title="t('Будет доступно после Matrix E2EE')">+</button>
              <textarea id="messages-input" ref="editorRef" v-model="editor"
                rows="2" :maxlength="MAX_MESSAGE_DRAFT_LENGTH"
                :placeholder="t('Зашифрованный черновик…')"
                autocomplete="off" autocorrect="off" spellcheck="false"
                data-testid="messages-editor" @input="rememberInput"
                @blur="rememberInput"/>
              <button type="button" disabled :aria-label="t('Отправить сообщение')"
                :title="t('Matrix E2EE ещё не подключён')">{{ t('Отправить') }}</button>
            </div>
            <small>{{ draftSaving?t('Сохранение…'):t('Текст хранится только на этом устройстве') }}</small>
            <p v-if="error" role="alert" class="messages-error">{{ t(error) }}</p>
            <p v-if="status" role="status" class="messages-saved">{{ t(status) }}</p>
          </div>
        </section>
      </Transition>
    </Teleport>
  </section>
</template>
