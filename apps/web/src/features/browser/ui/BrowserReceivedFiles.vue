<script setup lang="ts">
import {computed,nextTick,onMounted,onBeforeUnmount,ref,watch} from 'vue'
import {activeSession} from '../../identity/application/session'
import {sameSessionDevice} from '../../identity/application/session-device'
import {jsonApi} from '../../identity/infrastructure/api'
import {inspectPeer,confirmPeer} from '../../sharing/key-directory'
import {listReceivedMediaGrantPage,readReceivedMediaGrant,canReviewAssignmentGrant,submitAssignmentMediaReview,readOwnMediaReview,type MediaReviewDecision,type ReceivedMediaGrant} from '../../media/application/media-grants'
import {listReceivedPhotoGrantPage,readReceivedPhoto,readReceivedPhotoMetadata,type RecipientPhoto} from '../../sharing/grant-flow'
import {appendReceivedPage,validMediaGrant,validPhotoGrant,receivedKey,filterReceivedFiles,type ReceivedFile} from '../application/received-files'
import type {CatalogFilter,CatalogView} from '../application/catalog'
import {t} from '../../../ui/fieldwork/ui-language'
import {displayedLanguage} from '../../../ui/fieldwork/visual-preferences'
const props=defineProps<{assignmentId:string|null;filter:CatalogFilter;query:string;view:CatalogView}>()
const photos=ref<RecipientPhoto[]>([]),media=ref<ReceivedMediaGrant[]>([])
const photoCursor=ref<string|null>(null),mediaCursor=ref<string|null>(null)
const busy=ref(false),error=ref(''),now=ref(Date.now())
const rows=computed<ReceivedFile[]>(()=>[
  ...photos.value.map(grant=>({protocol:'photo' as const,grant,type:'photo' as const,id:grant.photoId})),
  ...media.value.map(grant=>({protocol:'media' as const,grant,type:grant.mediaType,id:grant.mediaId})),
])
const visible=computed(()=>filterReceivedFiles(rows.value,props.assignmentId,props.filter,props.query,now.value))
const more=computed(()=>photoCursor.value!==null||mediaCursor.value!==null)
const selected=ref<ReceivedFile|null>(null),dialog=ref<HTMLDialogElement|null>(null)
const url=ref(''),name=ref(''),description=ref(''),reading=ref(false),readError=ref('')
const fingerprint=ref(''),agreed=ref(false)
const reviewAllowed=ref(false),reviewBusy=ref(false),reviewError=ref(''),reviewDecision=ref<MediaReviewDecision|null>(null)
let epoch=0,readEpoch=0,disposed=false,opener:HTMLElement|null=null
function live(session:typeof activeSession.value,token:number):boolean{
  return !disposed&&token===epoch&&sameSessionDevice(session,activeSession.value)&&!!activeSession.value?.online&&navigator.onLine
}
function clearPlaintext():void{
  if(url.value){
    dialog.value?.querySelectorAll('video,audio').forEach(node=>(node as HTMLMediaElement).pause())
    URL.revokeObjectURL(url.value)
  }
  url.value='';name.value='';description.value='';reviewAllowed.value=false;reviewBusy.value=false;reviewError.value='';reviewDecision.value=null
}
function close(restore=true):void{
  ++readEpoch;clearPlaintext()
  const previous=opener
  selected.value=null;reading.value=false;readError.value='';fingerprint.value='';agreed.value=false;opener=null
  if(dialog.value?.open)dialog.value.close()
  if(restore&&previous)void nextTick(()=>previous.isConnected&&previous.focus())
}
async function load(reset=true):Promise<void>{
  if(busy.value&&!reset)return
  const session=activeSession.value,token=++epoch
  if(reset){photos.value=[];media.value=[];photoCursor.value=null;mediaCursor.value=null}
  error.value='';now.value=Date.now()
  if(!session?.online||!navigator.onLine){busy.value=false;return}
  busy.value=true
  try{
    // Independent bounded cursors; never interpret absence as a revocation
    // of another feed. Each opened grant is rechecked at its own endpoint.
    const loadPhoto=async()=>{
      if(!reset&&!photoCursor.value)return
      const after=photoCursor.value
      const page=await listReceivedPhotoGrantPage(after??undefined)
      if(!live(session,token))return
      const next=appendReceivedPage(photos.value,page,after,validPhotoGrant)
      photos.value=next.items;photoCursor.value=next.nextCursor
    }
    const loadMedia=async()=>{
      if(!reset&&!mediaCursor.value)return
      const after=mediaCursor.value
      const page=await listReceivedMediaGrantPage(after??undefined)
      if(!live(session,token))return
      const next=appendReceivedPage(media.value,page,after,validMediaGrant)
      media.value=next.items;mediaCursor.value=next.nextCursor
    }
    const results=await Promise.allSettled([loadPhoto(),loadMedia()])
    if(live(session,token)&&results.some(x=>x.status==='rejected'))error.value='browser.received_unavailable'
  }finally{if(token===epoch)busy.value=false}
}
function readingCurrent(row:ReceivedFile,session:typeof activeSession.value,token:number):boolean{
  return !disposed&&token===readEpoch&&selected.value!==null
    &&receivedKey(selected.value)===receivedKey(row)&&sameSessionDevice(session,activeSession.value)
    &&!!activeSession.value?.online&&navigator.onLine&&row.grant.expiresAt>Date.now()
}
async function read(row:ReceivedFile,confirm=false):Promise<void>{
  const session=activeSession.value,token=++readEpoch
  if(!session?.online||!navigator.onLine||row.grant.expiresAt<=Date.now())return
  reading.value=true;readError.value='';clearPlaintext()
  try{
    if(confirm){
      if(!agreed.value||!fingerprint.value)throw Error('share.peer_not_confirmed')
      await confirmPeer(row.grant.ownerAccountId,fingerprint.value)
    }
    const peer=await inspectPeer(row.grant.ownerAccountId)
    if(!readingCurrent(row,session,token))return
    if(!peer.confirmed){
      fingerprint.value=peer.directory.safetyFingerprint;agreed.value=false;return
    }
    fingerprint.value=''
    let blob:Blob,fileName:string,desc:string
    if(row.protocol==='photo'){
      const meta=await readReceivedPhotoMetadata(row.grant.grantId,row.grant)
      if(!readingCurrent(row,session,token))return
      blob=await readReceivedPhoto(row.grant.grantId,row.grant)
      fileName=row.id.slice(0,8)+'.jpg';desc=meta.description??''
    }else{
      const result=await readReceivedMediaGrant(row.grant.grantId,row.grant)
      blob=result.blob;fileName=result.metadata.fileName;desc=result.metadata.description??''
    }
    if(!readingCurrent(row,session,token))return
    name.value=fileName;description.value=desc;url.value=URL.createObjectURL(blob)
    if(row.protocol==='media'&&row.grant.assignmentId){
      try{
        const allowed=await canReviewAssignmentGrant(row.grant)
        const decision=allowed?await readOwnMediaReview(row.grant):null
        if(readingCurrent(row,session,token)){reviewAllowed.value=allowed;reviewDecision.value=decision}
      }catch{/* no authenticated review authority */}
    }
  }catch(e){if(readingCurrent(row,session,token))readError.value=e instanceof Error?e.message:'browser.received_unavailable'}
  finally{if(token===readEpoch)reading.value=false}
}
async function open(row:ReceivedFile,event:MouseEvent):Promise<void>{
  if(!activeSession.value?.online||!navigator.onLine)return
  close(false);opener=event.currentTarget as HTMLElement;selected.value=row
  await nextTick()
  if(dialog.value&&!dialog.value.open)dialog.value.showModal()
  await read(row)
}
async function decide(decision:MediaReviewDecision):Promise<void>{
  const row=selected.value,session=activeSession.value,token=readEpoch
  if(!row||row.protocol!=='media'||!reviewAllowed.value||reviewBusy.value||reviewDecision.value||!url.value)return
  if(!window.confirm(t('Подписать окончательное решение по этому переданному файлу?')))return
  reviewBusy.value=true;reviewError.value=''
  try{const result=await submitAssignmentMediaReview(row.grant,decision)
    if(readingCurrent(row,session,token))reviewDecision.value=result
  }catch(e){if(readingCurrent(row,session,token))reviewError.value=e instanceof Error?e.message:'assignment.invalid_review'}
  finally{if(readingCurrent(row,session,token))reviewBusy.value=false}
}
const previewOnly=computed(()=>selected.value?.protocol==='media'&&selected.value.grant.scope==='preview_read')
async function recheck():Promise<void>{
  now.value=Date.now()
  const row=selected.value,session=activeSession.value,token=readEpoch
  if(!row||!url.value)return
  if(!readingCurrent(row,session,token)){close();return}
  try{
    const path=row.protocol==='photo'?'/shares/v1/grants/':'/media-shares/v1/grants/'
    const detail=await jsonApi<{grantId:string;ownerAccountId:string;expiresAt:number}>(path+row.grant.grantId)
    if(!readingCurrent(row,session,token))return
    if(detail.grantId!==row.grant.grantId||detail.ownerAccountId!==row.grant.ownerAccountId||detail.expiresAt!==row.grant.expiresAt)
      throw Error('browser.received_unavailable')
  }catch{if(readingCurrent(row,session,token)){close();void load()}}
}
let timer:ReturnType<typeof setInterval>|null=null
function connectivity():void{close(false);void load()}
function visibility():void{if(document.hidden)close(false);else void load()}
watch(activeSession,(next,old)=>{
  if(next===old)return
  close(false);void load()
})
watch([()=>props.assignmentId,()=>props.filter,()=>props.query],()=>{close(false)})
onMounted(()=>{
  void load()
  window.addEventListener('online',connectivity);window.addEventListener('offline',connectivity)
  document.addEventListener('visibilitychange',visibility)
  let tick=0
  timer=setInterval(()=>{
    if(document.hidden)return
    void recheck()
    // Refresh the first page when a grant arrives or is revoked while the
    // user remains in Browser. Keep manually expanded lists until explicit refresh.
    if(++tick%3===0&&!selected.value&&!busy.value&&photos.value.length<=50&&media.value.length<=50)void load()
  },5000)
})
onBeforeUnmount(()=>{
  disposed=true;++epoch;close(false)
  if(timer!==null)clearInterval(timer)
  window.removeEventListener('online',connectivity);window.removeEventListener('offline',connectivity)
  document.removeEventListener('visibilitychange',visibility)
})
const kind=(row:ReceivedFile)=>t(row.type==='photo'?'Фото':row.type==='video'?'Видео':'Аудио')
const label=(row:ReceivedFile)=>row.protocol==='media'&&row.grant.scope==='preview_read'?t('Только превью 80×80'):kind(row)
</script>
<template>
  <section v-if="visible.length||more||error||selected" class="received-catalog" data-testid="browser-received-files">
    <header><h2>{{ t('Полученные файлы') }} · {{visible.length}}</h2><button type="button" :disabled="busy" :aria-label="t('Обновить полученные файлы')" @click="load()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v6h-6M4 17v-6h6M6 7a8 8 0 0 1 14 6M18 17a8 8 0 0 1-14-6"/></svg></button></header>
    <div :class="['received-rows',view]">
      <button v-for="row in visible" :key="receivedKey(row)" type="button"
        class="received-row" :data-testid="'browser-received-'+row.grant.grantId" @click="open(row,$event)">
        <span class="received-glyph"><svg viewBox="0 0 24 24" aria-hidden="true"><use :href="'#browser-glyph-'+row.type"/></svg></span>
        <span><strong>{{label(row)}} · #{{row.id.slice(0,8)}}</strong><small>{{ t('От:') }} {{row.grant.ownerAccountId.slice(0,8)}} · {{new Date(row.grant.expiresAt).toLocaleDateString(displayedLanguage)}}</small></span>
      </button>
    </div>
    <p v-if="error" role="alert">{{t(error)}}</p>
    <button v-if="more" type="button" :disabled="busy" @click="load(false)">{{t('Загрузить ещё полученные файлы')}}</button>
    <dialog v-if="selected" ref="dialog" class="received-dialog" :aria-label="t('Полученный файл')" data-testid="browser-received-viewer" @cancel.prevent="close()" @click.self="close()">
      <header><strong>{{name||label(selected)}}</strong><button type="button" :aria-label="t('Закрыть')" @click="close()">✕</button></header>
      <p v-if="reading" role="status">{{t('Открываем защищённый файл…')}}</p>
      <p v-if="readError" role="alert">{{t(readError)}}</p>
      <template v-if="fingerprint&&!reading">
        <p>{{ t('Сверьте отпечаток отправителя через независимый канал.') }}</p>
        <code>{{fingerprint}}</code>
        <label><input v-model="agreed" type="checkbox"> {{t('Я независимо сверил отпечаток')}}</label>
        <button type="button" :disabled="!agreed" @click="read(selected,true)">{{t('Подтвердить ключ')}}</button>
      </template>
      <template v-if="url">
        <p v-if="previewOnly">{{t('Только превью 80×80. Оригинал не передан.')}}</p>
        <img v-if="selected.type==='photo'" :class="{tiny:previewOnly}" :src="url" :alt="name" data-testid="received-image">
        <video v-else-if="selected.type==='video'" :src="url" controls playsinline preload="metadata" data-testid="received-video"/>
        <audio v-else :src="url" controls preload="metadata" data-testid="received-audio"/>
        <p v-if="description">{{description}}</p>
        <section v-if="reviewAllowed" class="review-actions" data-testid="assignment-curator-review">
          <strong>{{t('Решение куратора')}}</strong>
          <p v-if="reviewDecision" role="status">{{t(reviewDecision==='approved'?'Принято куратором':'На доработку')}}</p>
          <template v-else>
            <button type="button" :disabled="reviewBusy" @click="decide('approved')">{{t('Принять материал')}}</button>
            <button type="button" :disabled="reviewBusy" @click="decide('changes_requested')">{{t('На доработку')}}</button>
          </template>
          <p v-if="reviewError" role="alert">{{t(reviewError)}}</p>
        </section>
        <small v-else>{{ t('Полученный файл доступен только для просмотра в этом интерфейсе.') }}</small>
      </template>
    </dialog>
  </section>
</template>
<style scoped>
.received-catalog{margin:12px 0;color:var(--ui-text)}
.received-catalog>header,.received-dialog>header{display:flex;align-items:center;justify-content:space-between;gap:12px}
.received-catalog h2{font-size:17px;margin:0}
.received-catalog button,.received-dialog button{border:0;background:var(--ui-control);color:var(--ui-text);border-radius:12px;min-height:44px;padding:8px 12px}
.received-catalog>header button,.received-dialog>header button{width:44px;border-radius:50%;flex:none}
.received-catalog>header svg,.received-glyph svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.7}
.received-rows{display:grid;gap:4px}
.received-rows.grid{grid-template-columns:repeat(auto-fit,minmax(132px,1fr))}
.received-catalog .received-row{display:flex;gap:12px;align-items:center;text-align:left;padding:9px 0;background:transparent;border-radius:0;border-bottom:1px solid var(--ui-border);min-width:0}
.received-row>span:last-child{min-width:0;display:grid;gap:4px;overflow-wrap:anywhere}
.received-row strong{font-size:16px;font-weight:650}
.received-row small{font-size:13px;color:var(--ui-muted)}
.received-glyph{display:grid;place-items:center;background:var(--ui-control);width:48px;height:48px;border-radius:12px;flex:none}
.received-rows.grid .received-row{flex-direction:column;align-items:flex-start;padding:12px}
.received-dialog{position:fixed;inset:auto 0 0;margin:0 auto;width:min(100%,560px);max-height:85dvh;max-width:100%;padding:18px 16px calc(20px + env(safe-area-inset-bottom,0px));background:var(--ui-bg);color:var(--ui-text);border:0;border-radius:24px 24px 0 0;overflow:auto}
.review-actions{display:grid;gap:8px;margin:12px 0}
.received-dialog::backdrop{background:#0009}
.received-dialog img,.received-dialog video{display:block;max-width:100%;max-height:60dvh;margin:12px auto;object-fit:contain}
.received-dialog img.tiny{width:80px;height:80px;image-rendering:auto}
.received-dialog audio{width:100%}
.received-dialog code{display:block;overflow-wrap:anywhere}
.received-dialog label{display:block;margin:12px 0}
.received-dialog>header strong{font-size:20px;overflow-wrap:anywhere}
</style>
