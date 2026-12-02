<script setup lang="ts">
import {t} from '../../../ui/fieldwork/ui-language'
import {computed,nextTick,onMounted,onUnmounted,ref,watch} from 'vue'
import {effectiveAssignmentEnvelope,flushAssignmentOutbox,getServerAssignmentForEdit,readPublicPolicyDraft}
  from '../../assignments/application/assignment-outbox'
import {openOwnerAssignment} from '../../assignments/infrastructure/assignment-crypto'
import PublicCard from './PublicCard.vue'
import {contentEditState,flushContentEdits} from '../../local-storage/application/private-content-revision'
import {activeSession,reauthenticate} from '../../identity/application/session'
import {listLocalTeams} from '../../people/application/team-book'
import {readLocalProfile} from '../../profile/application/local-profile'
import {
  listPublications,preparePublication,prepareSafePublicJpeg,readPublicationLink,
  readPublicationSource,revokePublication,sendPublication,
} from '../application/public-card-publisher'
import type {PreparedSafePublicJpeg} from '../application/public-card-publisher'
import type {PublicationSource} from '../application/public-card-policy'
import type {PublicCardCoordinates,PublicCardFields} from '../application/public-card-fields'
import {formatCoordinatePair} from '../../../ui/fieldwork/format-gps'

const props=defineProps<{
  sourceKind:'photo'|'media'
  sourceId:string
  source:Blob
  sourceName:string
  sourceDescription:string
  sourceCoordinates?:PublicCardCoordinates
  sourceTags:readonly string[]
  sourceDate?:number
  requireSignedSubmission?:boolean
}>()
const emit=defineEmits<{close:[]}>()
const section=ref<'preview'|'publish'>('preview')
const dialog=ref<HTMLDialogElement|null>(null)
const opener=document.activeElement as HTMLElement|null
const publishingHeading=ref<HTMLElement|null>(null)
const confirmedLink=ref<HTMLInputElement|null>(null)
const prepared=ref<PreparedSafePublicJpeg|null>(null)
const image=ref('')
const loaded=ref(false)
const reviewed=ref(false)
const allowDownload=ref(false)
const description=ref('')
const hours=ref(1)
const publicName=ref(props.sourceName.trim().slice(0,160)||'Фотография')
const includeCoordinates=ref(false)
const includeDate=ref(false)
const includeModifiedAt=ref(false)
const includeTags=ref(false)
const includeDimensions=ref(false)
const authorTeam=ref('')
const newPublication=ref(false)
const preparing=ref(true)
const busy=ref(false)
const imageError=ref('')
const error=ref('')
const link=ref('')
let shownPublicationId:string|undefined
const notice=ref('')
const policy=ref<PublicationSource|null>(null)
const sourceAllowed=computed(()=>policy.value?.enabled===true)
const assignmentRules=computed(()=>{
  const source=policy.value
  if(!source?.assignmentId||source.ceilingEnabled||source.submittedPhoto)return undefined
  return {name:'assignment-edit',params:{assignmentId:source.assignmentId},query:{tab:'rules'}}
})
const fieldsAllowed=computed(()=>policy.value?.fields)
const checkingPublication=ref(true)
const showActiveLink=computed(()=>!!link.value&&!newPublication.value)
const publicFields=computed<PublicCardFields>(()=>{
  const point=props.sourceCoordinates
  return {
    ...(fieldsAllowed.value?.gps&&includeCoordinates.value&&point
      ?{coordinates:{latitude:point.latitude,longitude:point.longitude}}:{}),
    ...(fieldsAllowed.value?.addedAt&&includeDate.value&&props.sourceDate?{addedAt:props.sourceDate}:{}),
    ...(fieldsAllowed.value?.modifiedAt&&includeModifiedAt.value&&policy.value?.modifiedAt
      ?{modifiedAt:policy.value.modifiedAt}:{}),
    ...(fieldsAllowed.value?.tags&&includeTags.value&&props.sourceTags.length?{tags:props.sourceTags}:{}),
    ...(fieldsAllowed.value?.authorTeam&&authorTeam.value.trim()?{authorTeam:authorTeam.value.trim()}:{}),
    ...(fieldsAllowed.value?.metadata&&includeDimensions.value?{showDimensions:true as const}:{}),
  }
})
watch([publicName,description,publicFields,allowDownload,hours],()=>{reviewed.value=false},{flush:'sync'})
const allowedDescription=computed(()=>fieldsAllowed.value?.description?description.value:'')
const sourceError=ref('')
const listConfirmed=ref(false)
const hasOptionalFields=computed(()=>{
  const f=fieldsAllowed.value
  return !!f&&(f.authorTeam||f.metadata||!!(f.gps&&props.sourceCoordinates)
    ||!!(f.addedAt&&props.sourceDate)||!!(f.modifiedAt&&policy.value?.modifiedAt)
    ||(f.tags&&props.sourceTags.length>0))
})
let appliedPolicyHash:string|undefined
const canPublish=computed(()=>!checkingPublication.value&&!showActiveLink.value&&!!prepared.value
  &&loaded.value&&reviewed.value&&!busy.value&&sourceAllowed.value&&!!publicName.value.trim())
const previewCard=computed(()=>{
  const safe=prepared.value
  if(!safe||!image.value||imageError.value)return undefined
  return {
    image:image.value,
    name:publicName.value.trim()||'Фотография',
    fileId:props.sourceId,
    description:allowedDescription.value,
    fields:publicFields.value,
    width:safe.width,
    height:safe.height,
  }
})
function imageFailed():void{
  loaded.value=false
  reviewed.value=false
  imageError.value='Не удалось открыть безопасную JPEG-копию.'
}

type PublicationEntry=Awaited<ReturnType<typeof listPublications>>['entries'][number]
const rows=ref<PublicationEntry[]>([])
const states:Record<PublicationEntry['state'],string>={
  queued:'В очереди',pending:'Ожидает отправки',active:'Активна',revoked:'Отозвана',expired:'Истекла',blocked:'Закрыта правилами',
}
let active=true

async function prepareImage():Promise<void>{
  try{
    // P1 decrypted originals can have no Blob type. The safe pipeline
    // independently decodes pixels, flattens and validates its own JPEG.
    const safe=await prepareSafePublicJpeg(new Blob([props.source],{type:'image/jpeg'}))
    if(!active)return
    prepared.value=safe
    image.value=URL.createObjectURL(safe.blob)
  }catch{
    if(active)imageError.value='Не удалось подготовить безопасную JPEG-копию.'
  }finally{
    if(active)preparing.value=false
  }
}

function sourceFailure(failure:unknown):string{
  const code=failure instanceof Error?failure.message:''
  if(code==='api.http_401'||code==='identity.account_locked'||code==='identity.changed')
    return 'Для публикации требуется подтверждённая сессия. Откройте приложение снова.'
  if(code==='public_card.policy_changed')return 'Правила Public Card изменились. Повторите проверку и подтвердите поля.'
  if(code==='api.http_410')return 'Доступ к заданию или отправленному снимку закрыт.'
  if(code==='api.http_403')return 'Правила этого файла запрещают публикацию.'
  if(code==='api.http_404'||code==='public_card.assignment_or_ttl')
    return 'Этот снимок пока недоступен для публикации. Если это ваше личное фото, проверьте синхронизацию через меню файла в Browser.'
  return 'Не удалось проверить доступ к публикации. Проверьте связь и повторите.'
}

async function refresh(restoreLink=false):Promise<void>{
  try{
    const result=await listPublications(props.sourceKind,props.sourceId)
    if(!active)return
    rows.value=result.entries
    listConfirmed.value=result.confirmed
  }catch{
    if(active)listConfirmed.value=false
    return
  }
  if(!restoreLink||link.value||!listConfirmed.value)return
  const existing=rows.value.find(row=>row.state==='active')
  if(!existing)return
  try{
    const url=await readPublicationLink(existing.id)
    if(active)showLink(existing.id,url)
  }catch{
    if(active)error.value='Не удалось открыть ссылку. Проверьте её в списке публикаций.'
  }
}

async function suggestedAssignmentAuthorship(assignmentId:string):Promise<string>{
  const session=activeSession.value
  if(!session)return ''
  const profile=await readLocalProfile().catch(()=>undefined)
  if(!active||!profile)return ''
  const name=profile.cardVisibility==='everyone'
    ?profile.name||(profile.username?'@'+profile.username:''):''
  let teamName=''
  if(profile.teamsVisibility==='everyone'){
    try{
      const assignment=await getServerAssignmentForEdit(assignmentId)
      const details=await openOwnerAssignment(session.pkg,assignmentId,assignment.privateEnvelope,
        effectiveAssignmentEnvelope(assignment))
      if(details.version===3&&details.teamId){
        const team=(await listLocalTeams()).find(item=>item.teamId===details.teamId&&item.delivery==='synced')
        teamName=team?.name??''
      }
    }catch{ /* The author can still fill in an allowed value explicitly. */ }
  }
  return active?[name,teamName].filter(Boolean).join(' · ')
    .replace(/[\u0000-\u001f\u007f]+/g,' ').slice(0,120).trim():''
}

async function checkPublication():Promise<void>{
  checkingPublication.value=true
  policy.value=null
  reviewed.value=false
  sourceError.value=''
  error.value=''
  try{
    const sessionConfirmed=await reauthenticate().then(()=>true,failure=>{
      if(active)sourceError.value=sourceFailure(failure)
      return false
    })
    if(!active)return
    if(sessionConfirmed){
      await flushAssignmentOutbox()
      await flushContentEdits()
      if(props.sourceKind==='photo'&&await contentEditState('photo',props.sourceId)==='queued'){
        if(active)sourceError.value='Дождитесь синхронизации правок фотографии.'
        return
      }
    }
    await refresh(sessionConfirmed&&!newPublication.value)
    if(!active||!sessionConfirmed)return
    const source=await readPublicationSource(props.sourceKind,props.sourceId)
    if(!active)return
    if(props.requireSignedSubmission&&!source.submittedPhoto){
      sourceError.value='Сначала отправьте снимок в задание и дождитесь синхронизации.'
      return
    }
    const file=await readPublicPolicyDraft(props.sourceKind,props.sourceId)
    if(!active)return
    const assignment=source.assignmentId&&!source.submittedPhoto
      ?await readPublicPolicyDraft('assignment',source.assignmentId):null
    if(!active)return
    if(file.pending||assignment?.pending){
      sourceError.value='Дождитесь синхронизации правил Public Card.'
      return
    }
    policy.value=source
    if(source.submittedPhoto)allowDownload.value=false
    if(source.enabled&&source.assignmentId&&appliedPolicyHash!==source.hash){
      appliedPolicyHash=source.hash
      description.value=source.fields.description?props.sourceDescription.slice(0,2000):''
      includeCoordinates.value=source.fields.gps
      includeDate.value=source.fields.addedAt
      includeModifiedAt.value=source.fields.modifiedAt
      includeTags.value=source.fields.tags
      includeDimensions.value=source.fields.metadata
      if(!source.fields.authorTeam)authorTeam.value=''
      else if(!authorTeam.value)authorTeam.value=await suggestedAssignmentAuthorship(source.assignmentId)
    }
    if(!source.enabled)
      sourceError.value=!source.assignmentReady
        ?source.submittedPhoto?'Владелец задания ещё не сохранил правила Public Card.'
          :'Сохраните настройки Public Card во вкладке «Правила» задания.'
        :source.ceilingEnabled?'Просмотр Public Card выключен в настройках фотографии.'
          :'Задание запрещает Public Card.'
  }catch(failure){
    if(active)sourceError.value=sourceFailure(failure)
  }finally{
    if(active)checkingPublication.value=false
  }
}

async function showPublishing():Promise<void>{
  section.value='publish'
  await nextTick()
  publishingHeading.value?.focus({preventScroll:true})
}

function createAnotherPublication():void{
  newPublication.value=true
  reviewed.value=false
  void checkPublication()
}

function showLink(id:string,url:string):void{
  shownPublicationId=id
  link.value=url
  newPublication.value=false
}

async function publish():Promise<void>{
  const safe=prepared.value
  if(!safe||!canPublish.value||!policy.value)return
  busy.value=true
  error.value=''
  let draftId:string|undefined
  try{
    draftId=await preparePublication({
      sourceKind:props.sourceKind,sourceId:props.sourceId,prepared:safe,
      name:publicName.value.trim(),description:allowedDescription.value,fields:publicFields.value,
      expiresAt:Date.now()+hours.value*3600000,allowDownload:allowDownload.value,
      reviewedSha256:safe.sha256,reviewedPolicyHash:policy.value.hash,
    })
    if(!active)return
    const url=await sendPublication(draftId)
    if(active){
      showLink(draftId,url)
      reviewed.value=false
      notice.value='Публикация подтверждена сервером.'
    }
  }catch(failure){
    if(active)error.value=draftId
      ?'Публикация не подтверждена. Повторите отправку сохранённого черновика.'
      :sourceFailure(failure)
  }finally{
    if(active){busy.value=false;void refresh()}
  }
}

async function showExisting(id:string,retry:boolean):Promise<void>{
  if(busy.value)return
  busy.value=true
  error.value=''
  try{
    const url=retry?await sendPublication(id):await readPublicationLink(id)
    if(active)showLink(id,url)
  }catch{
    if(active){
      if(shownPublicationId===id){
        link.value=''
        shownPublicationId=undefined
      }
      error.value=retry?'Отправка не подтверждена. Черновик сохранён.'
        :'Ссылка недоступна или срок публикации истёк.'
    }
  }finally{
    if(active){busy.value=false;void refresh()}
  }
}

async function revoke(id:string):Promise<void>{
  if(busy.value)return
  busy.value=true
  error.value=''
  try{
    await revokePublication(id)
    if(active){
      if(shownPublicationId===id){
        link.value=''
        shownPublicationId=undefined
      }
      notice.value='Ссылка отозвана сервером.'
    }
  }catch{
    if(active)error.value='Отзыв не подтверждён. Повторите попытку.'
  }finally{
    if(active){busy.value=false;void refresh()}
  }
}

async function copyLink():Promise<void>{
  try{
    await navigator.clipboard.writeText(link.value)
    if(active)notice.value='Ссылка скопирована.'
  }catch{
    if(active){confirmedLink.value?.focus();confirmedLink.value?.select()}
  }
}

onMounted(()=>{
  dialog.value?.showModal()
  void prepareImage()
  void checkPublication()
})
watch(activeSession,(next,old)=>{
  if(next?.accountId!==old?.accountId||next?.deviceId!==old?.deviceId
    ||next?.pkg.akek!==old?.pkg.akek||next?.pkg.accountSpki!==old?.pkg.accountSpki){
    active=false
    emit('close')
  }
},{flush:'sync'})
onUnmounted(()=>{
  active=false
  if(image.value)URL.revokeObjectURL(image.value)
  if(opener?.isConnected)opener.focus({preventScroll:true})
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="web-layer" aria-labelledby="public-card-preview-title"
      @click.self="emit('close')" @cancel.prevent="emit('close')">
      <section class="in-app-browser" data-testid="public-card-publication">
        <div class="web-toolbar">
          <button type="button" @click="emit('close')">{{ t('Готово') }}</button>
          <strong id="public-card-preview-title">{{ t('Публичная карточка') }}</strong>
          <button type="button" :aria-label="t('Закрыть публикацию')" @click="emit('close')">✕</button>
        </div>
        <PublicCard v-if="section==='preview'" class="web-preview" embedded
          :card="previewCard" :state="preparing?'loading':imageError?'unavailable':'preview'"
          :error-text="imageError" @image-loaded="loaded=true" @image-error="imageFailed"/>
        <div v-else class="web-page">
          <div class="publication-content">
            <h2 ref="publishingHeading" tabindex="-1">{{showActiveLink?t('Публичная ссылка'):t('Публикация фотографии')}}</h2>
            <p v-if="checkingPublication" role="status">{{ t('Проверяем публикацию…') }}</p>
            <template v-else-if="showActiveLink">
              <label>{{ t('Ссылка') }}<input ref="confirmedLink" :value="link" readonly
                data-testid="public-card-published-url" @focus="($event.target as HTMLInputElement).select()"></label>
              <div class="link-actions">
                <button type="button" @click="copyLink">{{ t('Копировать ссылку') }}</button>
                <button type="button" :disabled="busy" @click="createAnotherPublication">{{ t('Создать новую ссылку') }}</button>
              </div>
            </template>
            <template v-else>
              <p v-if="sourceError" role="alert">{{ t(sourceError) }}</p>
              <div v-if="sourceError" class="link-actions">
                <RouterLink v-if="assignmentRules" :to="assignmentRules" data-testid="public-card-assignment-rules">
                  Открыть правила задания
                </RouterLink>
                <button type="button" :disabled="busy" @click="checkPublication">{{ t('Повторить проверку') }}</button>
              </div>
              <p v-if="sourceAllowed">{{ t('После публикации фотография откроется по ссылке без входа.') }}</p>
              <img v-if="image" :src="image" alt="Безопасная JPEG-копия для публикации"
                @load="loaded=true" @error="imageFailed">
              <p v-else-if="preparing" role="status">{{ t('Готовим безопасную копию…') }}</p>
              <p v-if="imageError" role="alert">{{ t(imageError) }}</p>
              <template v-if="sourceAllowed">
                <label>{{ t('Название карточки') }}<input v-model="publicName" maxlength="160" :disabled="busy"></label>
                <label v-if="fieldsAllowed?.description">{{ t('Публичное описание') }}<textarea v-model="description" maxlength="2000" :disabled="busy"/></label>
                <button v-if="fieldsAllowed?.description&&sourceDescription&&description!==sourceDescription.slice(0,2000)" type="button"
                  :disabled="busy" @click="description=sourceDescription.slice(0,2000)">{{ t('Взять описание фото') }}</button>
                <fieldset v-if="fieldsAllowed&&hasOptionalFields" class="publication-fields">
                  <legend>{{ t('Поля публичной карточки') }}</legend>
                  <label v-if="fieldsAllowed.gps&&sourceCoordinates"><input v-model="includeCoordinates" type="checkbox"
                    :disabled="busy"><span>Координаты GPS и карта
                      <small v-if="includeCoordinates">{{formatCoordinatePair(sourceCoordinates)}}</small>
                    </span></label>
                  <label v-if="fieldsAllowed.addedAt&&sourceDate"><input v-model="includeDate" type="checkbox"
                    :disabled="busy">{{ t('Дата добавления') }}</label>
                  <label v-if="fieldsAllowed.modifiedAt&&policy?.modifiedAt"><input v-model="includeModifiedAt"
                    type="checkbox" :disabled="busy">{{ t('Дата изменения') }}</label>
                  <label v-if="fieldsAllowed.tags&&sourceTags.length"><input v-model="includeTags" type="checkbox"
                    :disabled="busy"><span>Теги
                      <small v-if="includeTags">{{sourceTags.join(', ')}}</small>
                    </span></label>
                  <label v-if="fieldsAllowed.metadata"><input v-model="includeDimensions" type="checkbox"
                    :disabled="busy">{{ t('Формат и разрешение JPEG') }}</label>
                  <label v-if="fieldsAllowed.authorTeam">{{ t('Автор / команда') }}<input v-model="authorTeam" maxlength="120" :disabled="busy"></label>
                </fieldset>
                <label>{{ t('Срок ссылки') }}<select v-model.number="hours" :disabled="busy">
                  <option :value="1">{{ t('1 час') }}</option><option :value="24">{{ t('24 часа') }}</option>
                </select></label>
                <label v-if="!policy?.submittedPhoto"><input v-model="allowDownload" type="checkbox" :disabled="busy">{{ t('Разрешить скачивание безопасной копии') }}</label>
                <p>{{ t('Проверьте JPEG. Видимые лица, текст и координаты внутри изображения сохраняются в копии.') }}</p>
                <label><input v-model="reviewed" type="checkbox" :disabled="!loaded||busy"
                    data-testid="public-card-publish-review">{{ t('Я проверил(а) фото и выбранные данные и разрешаю их просмотр по ссылке') }}</label>
              </template>
            </template>
          </div>
          <div class="publication-content publication-links">
            <p v-if="busy" role="status">{{ t('Проверяем и сохраняем…') }}</p>
            <p v-if="error" role="alert">{{ t(error) }}</p>
            <p v-if="notice" role="status">{{ t(notice) }}</p>
            <ul v-if="rows.length">
              <li v-for="row in rows" :key="row.id">
                <span>{{row.id.slice(0,8)}} · {{row.state==='active'&&!listConfirmed?t('Ожидает проверки'):t(states[row.state])}}</span>
                <button v-if="row.canRetry" type="button" :disabled="busy" @click="showExisting(row.id,true)">{{ t('Повторить отправку') }}</button>
                <button v-if="row.state==='active'" type="button" :disabled="busy" @click="showExisting(row.id,false)">{{ t('Показать ссылку') }}</button>
                <button v-if="row.state==='active'||row.state==='pending'||row.state==='blocked'" type="button" :disabled="busy"
                  :data-testid="'public-card-revoke-'+row.id" @click="revoke(row.id)">{{ t('Отозвать ссылку') }}</button>
              </li>
            </ul>
          </div>
        </div>
        <div class="web-bottom">
          <button v-if="section==='publish'&&!showActiveLink" type="button" @click="section='preview'">{{ t('Предпросмотр') }}</button>
          <button v-if="section==='preview'" type="button" @click="showPublishing">{{ t('К публикации') }}</button>
          <a v-if="section==='publish'&&showActiveLink" :href="link" target="_blank" rel="noopener noreferrer"
            class="primary-action" data-testid="public-card-open-link">{{ t('Открыть публичную карточку') }}</a>
          <button v-else-if="section==='publish'" type="button" :disabled="!canPublish"
            class="primary-action" data-testid="public-card-publish" @click="publish">{{ t('Опубликовать карточку') }}</button>
        </div>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
/* In-App Browser chrome from docs/ux/browser/viewer/style.css. */
.web-layer{position:fixed;inset:auto 0 var(--keyboard-inset,0px);margin:0 auto;padding:0;border:0;width:100%;max-width:100%;height:calc(100dvh - var(--keyboard-inset,0px) - 85px);max-height:calc(100dvh - var(--keyboard-viewport-top,0px) - var(--keyboard-inset,0px));overflow:hidden;border-radius:14px 14px 0 0}
.web-layer::backdrop{background:#000b}
.in-app-browser{display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;background:#121212;color:#f3f3f3;font:13px Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.web-toolbar{height:59px;flex:0 0 59px;display:flex;align-items:center;justify-content:space-between;padding:0 13px;background:#202020;color:#f4f4f4}
.web-toolbar button{border:0;background:none;color:#eee;font-size:12px;font-weight:700}
.web-preview,.web-page{flex:1;min-height:0;min-width:0}
.web-page{overflow:hidden auto;overscroll-behavior:contain;background:#121212;color:#f3f3f3}
.web-bottom{min-height:52px;flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 15px env(safe-area-inset-bottom,0px);background:#202020;color:#aaa}
.web-bottom button{border:0;background:none;color:#eee;font-size:12px;font-weight:650;padding:10px 0}
.web-bottom .primary-action{padding:10px 12px;border-radius:6px;font-size:12px;text-decoration:none;text-align:center}
.web-bottom button:disabled{opacity:.45}
.publication-content{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:14px 16px}
.publication-content h2,.publication-content p{margin:0;line-height:1.5}
.publication-content h2{font-size:16px}
.publication-content img{max-height:35dvh;object-fit:contain;width:100%;background:#0a0c0b;border-radius:7px}
.publication-content label{display:grid;gap:6px;font-size:12px}
.publication-fields{display:grid;gap:10px;margin:0;padding:12px;border:1px solid #464646;
  border-radius:6px;min-width:0}
.publication-fields legend{font-weight:650;font-size:12px;padding:0 4px}
.publication-fields small{display:block;color:#bcbcbc;margin-top:4px;overflow-wrap:anywhere}
.publication-content input:not([type=checkbox]),.publication-content textarea,.publication-content select{width:100%;min-width:0;padding:11px;background:#2a2a2a;border:1px solid #464646;border-radius:6px;color:#f3f3f3;font:inherit;font-size:16px}
.publication-content textarea{min-height:85px;resize:vertical}
.publication-content label:has(input[type=checkbox]){display:flex;align-items:flex-start;gap:12px}
.publication-content input[type=checkbox]{width:18px;height:18px;flex:0 0 18px;accent-color:#1ed760}
.publication-content button,.link-actions a{padding:10px;border:0;border-radius:6px;background:#383838;color:#f3f3f3;font-size:13px}
.publication-content button:disabled{opacity:.45}
.web-bottom .primary-action{background:#1ed760;color:#122115;text-align:center;font-weight:750}
.publication-links:empty{display:none}
.publication-content ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.publication-content li,.link-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
@media(min-width:700px){.web-layer{max-width:520px}}
@media(prefers-reduced-motion:no-preference){.web-layer[open]{animation:preview-in .3s cubic-bezier(.2,.75,.2,1)}@keyframes preview-in{from{transform:translateY(100%)}to{transform:translateY(0)}}}
</style>
