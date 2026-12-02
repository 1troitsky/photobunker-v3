<script setup lang="ts">
import {displayedLanguage} from '../../../ui/fieldwork/visual-preferences'
import {t} from '../../../ui/fieldwork/ui-language'
import { formatGPS } from '../../../ui/fieldwork/format-gps'
import { computed,nextTick,onMounted,onUnmounted,ref,watch } from 'vue'
import { activeSession } from '../../identity/application/session'
import {sameSessionDevice} from '../../identity/application/session-device'
import MediaSharePanel from './MediaSharePanel.vue'
import MediaVersionPanel from './MediaVersionPanel.vue'
import {
  enqueueEncryptedMedia,listLocalMedia,listCloudMedia,
  readLocalMedia,readCloudMedia,synchronizeMedia,
  attachMediaOutboxLifecycle,
} from '../application/media-outbox'
import type {
  CloudMedia,StoredMedia,
} from '../application/media-outbox'
import { MAX_MEDIA_BYTES,type MediaMetadata,type MediaPrivateFields } from '../domain/media-crypto'
import type { GPSFix } from '../../photo-sync/domain/capture-metadata'
import { parseRulesCsv } from '../../assignments/domain/advanced-rules'
import {enqueueOwnerAssignmentImport,requireOwnerImportPolicy} from '../../assignments/application/owner-import'
import { enqueueEncryptedImportBatch } from '../application/encrypted-import-batch'
import { downloadHttpsMedia,MAX_HTTPS_IMPORT_BYTES }
  from '../application/https-link-import'
import { appendAuthenticatedCatalogPage }
  from '../../browser/application/authenticated-catalog-page'
type DestinationFolder={id:string;label:string}
const props=withDefaults(defineProps<{
  destinationFolders?:DestinationFolder[];defaultFolderId?:string|null;rootLabel?:string;open?:boolean
  shareEmbedded?:boolean;assignmentId?:string;assignmentName?:string
}>(),{destinationFolders:()=>[],defaultFolderId:null,rootLabel:'Все (корень)',open:true,shareEmbedded:true})
const emit=defineEmits<{
  (event:'catalog-change'):void
  (event:'media-imported',data:{mediaIds:string[];folderId:string|null;complete:boolean;assignmentId?:string}):void
}>()
const targetFolder=ref(props.defaultFolderId??'')
const local=ref<StoredMedia[]>([])
const cloud=ref<CloudMedia[]>([])
const cursor=ref<string|null>(null)
const selectedUrl=ref('')
const metadata=ref<MediaMetadata|null>(null)
const busy=ref(false)
const remoteLink=ref('')
const linkInput=ref<HTMLInputElement|null>(null)
const remoteBusy=ref(false)
// Do not suspend the parent while a selected file is being encrypted or an
// explicit import is in flight. The durable outbox remains authoritative.
defineExpose({hasPendingOperation:()=>busy.value||remoteBusy.value})
const remoteStage=ref<'idle'|'downloading'|'encrypting'>('idle')
const visibleImportError=computed(()=>{
  if(error.value==='media.link_invalid_https_url')return 'Укажите прямую HTTPS-ссылку на файл.'
  if(error.value==='media.link_cancelled')return 'Загрузка отменена.'
  return error.value.startsWith('media.link_')
    ?'Не удалось загрузить файл. Проверьте ссылку и доступ к ней.':error.value
})
const deviceLimitMiB=MAX_MEDIA_BYTES/(1024*1024)
const linkLimitMiB=MAX_HTTPS_IMPORT_BYTES/(1024*1024)
const remoteDownloaded=ref(0)
let remoteAbort:AbortController|null=null
const pagingBusy=ref(false)
let catalogEpoch=0
const privateCategory=ref('')
const privateDescription=ref('')
const privateTags=ref('')
const privateGps=ref<GPSFix|null>(null)
const gpsError=ref('')
const gpsLoading=ref(false)
let gpsRequest=0
async function obtainImportGps():Promise<void>{
  const session=activeSession.value
  if(!session||!navigator.geolocation){gpsError.value='media.gps_unavailable';return}
  const request=++gpsRequest
  gpsLoading.value=true;gpsError.value=''
  try{
    const position=await new Promise<GeolocationPosition>((resolve,reject)=>{
      navigator.geolocation.getCurrentPosition(resolve,reject,{
        enableHighAccuracy:true,maximumAge:0,timeout:12000,
      })
    })
    if(request!==gpsRequest||activeSession.value!==session)return
    privateGps.value={
      latitude:position.coords.latitude,longitude:position.coords.longitude,
      accuracyMeters:position.coords.accuracy,recordedAt:Math.round(position.timestamp),
    }
  }catch(e){if(request===gpsRequest)gpsError.value=e instanceof Error?e.message:'media.gps_unavailable'}
  finally{if(request===gpsRequest)gpsLoading.value=false}
}
const notice=ref('')
const error=ref('')
const dragging=ref(false)
watch(()=>props.open,open=>{
  if(open){
    targetFolder.value=props.defaultFolderId??''
    if(!busy.value&&!remoteBusy.value){notice.value='';error.value=''}
  }else{
    dragging.value=false
    cancelHttpsImport()
    remoteLink.value=''
  }
})
// Catalog refreshes must never clear an unrelated user-action rejection.
const catalogError=ref('')
let detach:()=>void=()=>{}
function clearPreview():void{
  if(selectedUrl.value)URL.revokeObjectURL(selectedUrl.value)
  selectedUrl.value='';metadata.value=null
}
function explanation(e:unknown):string{
  return e instanceof Error?e.message:'media.unavailable'
}
async function refresh():Promise<void>{
  const token=++catalogEpoch
  const session=activeSession.value
  pagingBusy.value=false
  if(!session){local.value=[];cloud.value=[];cursor.value=null;catalogError.value='';return}
  try{
    const own=await listLocalMedia()
    if(activeSession.value!==session||token!==catalogEpoch)return
    local.value=own
    if(session.online&&(typeof navigator==='undefined'||navigator.onLine!==false)){
      try{
        const response=await listCloudMedia()
        if(activeSession.value!==session||token!==catalogEpoch)return
        const checked=appendAuthenticatedCatalogPage(
          [],response,null,(item:CloudMedia)=>item.mediaId)
        cloud.value=checked.items;cursor.value=checked.nextCursor
        catalogError.value=''
      }catch(e){
        // Never replace earlier trusted entries/cursor with a failed or
        // malformed server page, even when the account stays unchanged.
        if(activeSession.value===session&&token===catalogEpoch)
          catalogError.value=explanation(e)
      }
    }else{cloud.value=[];cursor.value=null}
  }catch(e){
    if(activeSession.value===session&&token===catalogEpoch)
      catalogError.value=explanation(e)
  }
}
async function importFiles(
  files:readonly File[],destinationOverride?:string|null,
):Promise<boolean>{
  if(files.length===0||busy.value)return false
  const identity=activeSession.value
  const assignmentId=props.assignmentId
  const folderId=assignmentId?null:destinationOverride===undefined
    ?targetFolder.value||null:destinationOverride
  const stillCurrent=()=>sameSessionDevice(identity,activeSession.value)&&props.assignmentId===assignmentId
  const assertCurrent=()=>{if(!stillCurrent())throw Error('identity.changed')}
  busy.value=true;notice.value='';error.value=''
  try{
    if(assignmentId)await requireOwnerImportPolicy(assignmentId)
    assertCurrent()
    if(folderId&&!props.destinationFolders.some(item=>item.id===folderId))
      throw Error('browser.folder_missing')
    // One snapshot for the entire selection: typed private values, GPS and
    // destination cannot drift between independently encrypted files.
    const metadata:MediaPrivateFields={
      category:privateCategory.value,description:privateDescription.value,
      gps:privateGps.value,tags:parseRulesCsv(privateTags.value,12,48),
    }
    let firstFailure=''
    const output=await enqueueEncryptedImportBatch(files,async file=>{
      try{return assignmentId?await enqueueOwnerAssignmentImport(assignmentId,file,metadata,assertCurrent)
        :await enqueueEncryptedMedia(file,undefined,metadata,assertCurrent)}
      catch(e){if(!firstFailure)firstFailure=explanation(e);throw e}
    },stillCurrent)
    if(!stillCurrent())return false
    // The per-file AES-GCM operation is durable already. A failed folder
    // placement must not roll back/delete successful encrypted originals.
    if(output.mediaIds.length){
      emit('media-imported',{mediaIds:output.mediaIds,folderId,complete:output.failed===0,...(assignmentId?{assignmentId}:{})})
      // Durable AES-GCM outbox is already committed. Never block a second
      // selection on a secondary, potentially offline catalog refresh.
      void refresh()
    }
    const saved=output.mediaIds.length
    notice.value=saved===1&&files.length===1&&output.failed===0
      ?'Файл зашифрован и сохранён на устройстве. Синхронизация будет подтверждена отдельно.'
      :'Зашифровано на устройстве '+saved+' из '+files.length
        +' файлов. Отправка в облако подтверждается отдельно.'
    if(output.failed)
      error.value='Не удалось импортировать '+output.failed
        +' файлов. Уже зашифрованные оригиналы и очередь сохранены.'
        +(firstFailure?' '+t(firstFailure):'')
    return saved>0
  }catch(e){
    if(sameSessionDevice(identity,activeSession.value))error.value=explanation(e)
    return false
  }finally{busy.value=false}
}
/** A remote URL never enters the durable media operation, metadata or S3.
 * Explicit user action only; the remote host may still observe user's IP.
 */
async function importHttpsLink():Promise<void>{
  const identity=activeSession.value
  if(!identity?.online||typeof navigator!=='undefined'&&navigator.onLine===false
    ||remoteBusy.value||busy.value)return
  const abort=new AbortController()
  const link=remoteLink.value.trim(),folderId=targetFolder.value||null,assignmentId=props.assignmentId
  remoteAbort=abort;remoteBusy.value=true;remoteStage.value='downloading'
  remoteDownloaded.value=0;notice.value='';error.value=''
  try{
    if(assignmentId)await requireOwnerImportPolicy(assignmentId)
    const file=await downloadHttpsMedia(
      link,abort.signal,
      ()=>identity===activeSession.value&&!abort.signal.aborted&&props.assignmentId===assignmentId,
      state=>{if(remoteAbort===abort)remoteDownloaded.value=state.downloadedBytes},
    )
    if(identity!==activeSession.value||abort.signal.aborted||props.assignmentId!==assignmentId)return
    remoteStage.value='encrypting'
    // Folder and private metadata always go through the same existing
    // AES-GCM, signed outbox and virtual-folder pipeline as device imports.
    const saved=await importFiles([file],folderId)
    if(saved&&identity===activeSession.value&&!abort.signal.aborted)
      remoteLink.value=''
  }catch(e){
    if(identity===activeSession.value&&props.open)
      error.value=e instanceof Error?e.message:'media.link_unavailable'
  }finally{
    if(remoteAbort===abort){
      remoteAbort=null;remoteBusy.value=false;remoteStage.value='idle'
      if(props.open&&!abort.signal.aborted&&error.value.startsWith('media.link_'))
        void nextTick(()=>linkInput.value?.focus())
    }
  }
}
function cancelHttpsImport():void{
  if(remoteStage.value==='downloading')remoteAbort?.abort()
}
async function chooseFile(event:Event):Promise<void>{
  const element=event.target as HTMLInputElement
  const files=Array.from(element.files??[])
  element.value=''
  await importFiles(files)
}
function dropFiles(event:DragEvent):void{
  dragging.value=false
  if(busy.value||remoteBusy.value)return
  void importFiles(Array.from(event.dataTransfer?.files??[]))
}
function leaveDropzone(event:DragEvent):void{
  if(!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node|null))
    dragging.value=false
}
async function sync():Promise<void>{
  if(busy.value)return
  busy.value=true;error.value='';notice.value=''
  try{
    await synchronizeMedia()
    await refresh()
    notice.value='Очередь проверена. Только статус «synced» подтверждён сервером.'
    emit('catalog-change')
  }catch(e){error.value=explanation(e)}
  finally{busy.value=false}
}
function previewReceived(blob:Blob,privateMetadata:MediaMetadata):void{
  clearPreview()
  selectedUrl.value=URL.createObjectURL(blob)
  metadata.value=privateMetadata
}
async function preview(id:string,source:'local'|'cloud'):Promise<void>{
  error.value='';busy.value=true
  try{
    const session=activeSession.value
    const result=source==='local'
      ?await readLocalMedia(id):await readCloudMedia(id)
    if(activeSession.value!==session)return
    clearPreview()
    selectedUrl.value=URL.createObjectURL(result.blob)
    metadata.value=result.metadata
  }catch(e){error.value=explanation(e)}
  finally{busy.value=false}
}
async function more():Promise<void>{
  const after=cursor.value,session=activeSession.value
  if(!after||!session?.online||busy.value||pagingBusy.value)return
  const token=++catalogEpoch
  pagingBusy.value=true
  catalogError.value=''
  try{
    const response=await listCloudMedia(after)
    if(activeSession.value!==session||token!==catalogEpoch)return
    // Validate against the same cursor captured BEFORE the request.
    // A network response from a superseded refresh cannot append files.
    const checked=appendAuthenticatedCatalogPage(
      cloud.value,response,after,(item:CloudMedia)=>item.mediaId)
    cloud.value=checked.items;cursor.value=checked.nextCursor
  }catch(e){
    if(activeSession.value===session&&token===catalogEpoch)
      catalogError.value=explanation(e)
  }finally{
    if(token===catalogEpoch)pagingBusy.value=false
  }
}
watch(activeSession,(next,previous)=>{
  remoteAbort?.abort()
  ++catalogEpoch
  pagingBusy.value=false
  // Changing connectivity or refreshing auth replaces the Session object.
  // Never erase a user's typed private import metadata on the SAME device:
  // this form is Local-First and may be completed fully offline.
  const switched=next?.accountId!==previous?.accountId
    ||next?.deviceId!==previous?.deviceId
  if(switched){
    remoteLink.value='';remoteDownloaded.value=0
    error.value='';catalogError.value=''
    targetFolder.value=props.defaultFolderId??''
    gpsRequest++;gpsLoading.value=false
    privateGps.value=null;gpsError.value=''
    privateCategory.value='';privateDescription.value='';privateTags.value=''
    clearPreview()
    local.value=[];cloud.value=[];cursor.value=null
  }
  void refresh()
})
onMounted(()=>{detach=attachMediaOutboxLifecycle();void refresh()})
onUnmounted(()=>{
  remoteAbort?.abort();remoteLink.value=''
  ++catalogEpoch;detach();clearPreview()
})
</script>

<template>
  <form class="dialog-content" data-testid="media-import-https-form" novalidate @submit.prevent="importHttpsLink">
    <p v-if="props.assignmentId" data-testid="assignment-import-destination">{{ t('Задание') }}: {{props.assignmentName||props.assignmentId}}</p>
    <label v-else class="upload-destination">{{ t('Папка назначения') }}
      <select id="media-import-destination" v-model="targetFolder" data-testid="media-import-destination"
        :aria-label="t('Выбрать папку для загрузки')" :disabled="busy||remoteBusy">
        <option value="">{{props.rootLabel}}</option>
        <option v-for="folder in props.destinationFolders" :key="folder.id" :value="folder.id">{{folder.label}}</option>
      </select>
    </label>
    <label class="upload-dropzone" :class="{dragging}" data-testid="media-import-dropzone"
      @dragover.prevent="dragging=!busy&&!remoteBusy" @dragleave="leaveDropzone" @drop.prevent="dropFiles">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4"/></svg>
      <strong>{{ t('Выбрать файлы с устройства') }}</strong><small>{{ t('Фото, видео, аудио · можно перетащить сюда') }}</small>
      <input data-testid="media-import-file" type="file" multiple
        accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,audio/mp4,audio/mpeg,audio/webm,audio/wav,audio/x-wav,audio/aac,audio/ogg"
        :disabled="busy||remoteBusy" @change="chooseFile">
    </label>
    <div class="upload-divider">{{ t('или') }}</div>
    <label class="url-row">{{ t('Загрузить по ссылке') }}
      <input id="media-import-https-url" ref="linkInput" v-model="remoteLink" data-testid="media-import-https-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" maxlength="4096" placeholder="https://example.com/file.mp4" :disabled="busy||remoteBusy">
    </label>
    <button class="primary-action" type="submit" data-testid="media-import-https-submit"
      :disabled="busy||remoteBusy||!activeSession?.online">{{ t('Загрузить по ссылке') }}</button>
    <p class="upload-feedback" :class="{error}" :role="error?'alert':'status'" aria-live="polite"
      :data-error-code="error||undefined" :data-testid="remoteBusy?'media-import-https-progress':undefined">
      <template v-if="error">{{ t(visibleImportError) }}</template>
      <template v-else-if="remoteStage==='downloading'">{{remoteDownloaded?t('Получено ')+Math.round(remoteDownloaded/1024)+t(' КиБ'):t('Загрузка…')}}</template>
      <template v-else-if="remoteStage==='encrypting'">{{ t('Скачано. Шифрование на устройстве…') }}</template>
      <template v-else>{{ t(notice) }}</template>
    </p>
    <button v-if="remoteStage==='downloading'" type="button" data-testid="media-import-https-cancel"
      @click="cancelHttpsImport">{{ t('Отменить скачивание') }}</button>
    <div class="upload-note">
      <span>{{ t('Могут потребоваться проверки прав, лимитов, шифрования и безопасной серверной загрузки.') }}</span>
      <span>{{ t('На вашем устройстве лимит') }} {{deviceLimitMiB}} {{ t('МиБ на файл. По ссылке —') }} {{linkLimitMiB}} {{ t('МиБ.') }}</span>
    </div>
    <Teleport defer to="#browser-import-settings" :disabled="!!props.assignmentId">
    <div class="foundation-card">
      <h3>{{ t('Приватные метаданные импорта') }}</h3>
      <label for="media-import-category">{{ t('Категория') }}</label>
      <input id="media-import-category" v-model="privateCategory" maxlength="64" autocomplete="off">
      <label for="media-import-description">{{ t('Описание') }}</label>
      <textarea id="media-import-description" v-model="privateDescription" maxlength="4000" rows="3"/>
      <label for="media-import-tags">{{ t('Приватные теги (через запятую)') }}</label>
      <input id="media-import-tags" v-model="privateTags" maxlength="600" autocomplete="off">
      <div class="action-row">
        <button type="button" :disabled="gpsLoading||busy" @click="obtainImportGps">{{ t('Получить текущий GPS') }}</button>
        <button v-if="privateGps" type="button" @click="privateGps=null">{{ t('Очистить GPS') }}</button>
      </div>
      <p v-if="privateGps" class="muted">{{ t('GPS текущего устройства, не подтверждение места создания импортируемого файла.') }}</p>
      <p v-if="gpsError" role="alert" class="error-text">{{ t(gpsError) }}</p>
      <p class="muted">{{ t('Значения шифруются вместе с файлом. После импорта нельзя выдать ключ заданию, если его свежие подписанные требования к метаданным не выполнены.') }}</p>
    </div>
    </Teleport>
    <Teleport defer to="#browser-import-settings">
      <section class="media-import-tools" data-testid="browser-import-tools">
        <p v-if="catalogError" role="alert" class="error-text">{{ t(catalogError) }}</p>
<div class="action-row"><button type="button" :disabled="busy||remoteBusy" @click="sync">{{ t('Отправить медиа') }}</button><button type="button" :disabled="busy||remoteBusy" @click="refresh">{{ t('Обновить') }}</button></div>    <h3>{{ t('Зашифровано на этом устройстве') }}</h3>
    <p v-if="!local.length" class="muted">{{ t('Нет импортированных файлов.') }}</p>
    <div v-for="row in local" :key="row.key" class="photo-row">
      <div>
        <strong>{{ row.mediaType }} · {{ row.mediaId.slice(0,8) }}</strong>
        <small>{{ row.state }} · {{ row.plainBytes.toLocaleString(displayedLanguage) }} {{ t('байт') }}</small>
        <small v-if="row.lastError" class="muted">{{ row.lastError }}</small>
      </div>
      <button type="button" :disabled="busy" @click="preview(row.mediaId,'local')">{{ t('Открыть') }}</button>
    </div>
    <h3>{{ t('Подтверждено в облаке') }}</h3>
    <p v-if="!activeSession?.online" class="muted">{{ t('Текущие облачные файлы без подтверждённой сессии неизвестны.') }}</p>
    <p v-else-if="!cloud.length" class="muted">{{ t('Нет подтверждённых файлов.') }}</p>
    <div v-for="row in cloud" :key="row.mediaId" class="photo-row">
      <div>
        <strong>{{ row.mediaType }} · {{ row.mediaId.slice(0,8) }}</strong>
        <small>{{ row.plainBytes.toLocaleString(displayedLanguage) }} {{ t('байт') }} · {{ t('до') }} {{ new Date(row.expiresAt).toLocaleDateString(displayedLanguage) }}</small>
      </div>
      <button type="button" :disabled="busy" @click="preview(row.mediaId,'cloud')">{{ t('Проверить из облака') }}</button>
    </div>
    <button v-if="cursor" type="button" :disabled="busy||pagingBusy"
      data-testid="media-import-more" @click="more">{{ t('Ещё файлы') }}</button>
    <MediaSharePanel v-if="props.shareEmbedded"
      :local-media="local" @open-media="previewReceived"/>
    <MediaVersionPanel :local-media="local"/>
    <div v-if="selectedUrl&&metadata" class="foundation-card" data-testid="media-decrypted-preview">
      <h3>{{ t('Расшифровано локально:') }} {{ metadata.fileName }}</h3>
      <img v-if="metadata.mime.startsWith('image/')" :src="selectedUrl" alt="Личный файл" class="decrypted-preview">
      <video v-else-if="metadata.mime.startsWith('video/')" :src="selectedUrl" controls playsinline preload="metadata" class="decrypted-preview"/>
      <audio v-else-if="metadata.mime.startsWith('audio/')" :src="selectedUrl" controls preload="metadata"/>
      <p v-if="metadata.category" class="muted">{{ t('Категория:') }} {{ metadata.category }}</p>
      <p v-if="metadata.description" class="muted">{{ t('Описание:') }} {{ metadata.description }}</p>
      <p v-if="metadata.tags?.length" class="muted">{{ t('Теги:') }} {{ metadata.tags.join(', ') }}</p>
      <p v-if="metadata.gps" class="muted">GPS: {{ formatGPS(metadata.gps) }}</p>
      <p class="muted">{{ t('Имя, формат и приватные поля расшифрованы из AES-GCM метаданных, не из серверного каталога.') }}</p>
      <button type="button" @click="clearPreview">{{ t('Закрыть') }}</button>
    </div>

      </section>
    </Teleport>
  </form>
</template>

<style scoped src="../../../ui/approved/browser.css"></style>
