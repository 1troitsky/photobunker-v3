<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import {assignmentEditorShellActions,clearAssignmentEditorShellActions} from '../features/assignments/application/assignment-shell-actions'
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import {computed,nextTick,onUnmounted,reactive,ref,watch} from 'vue'
import {dockTabMemory,dockScrollTop,restoreDockScroll} from '../ui/fieldwork/dock-tab-memory'
import type {AssignmentCreateDraft} from '../ui/fieldwork/dock-tab-memory'
import {useRoute,useRouter,onBeforeRouteLeave} from 'vue-router'
import {activeSession} from '../features/identity/application/session'
import {buildEditorSchedule,localDatetime} from '../features/assignments/application/schedule-editor'
import {buildEditorRetention} from '../features/assignments/application/retention-editor'
import {queueAssignmentCreation,ownerPhotoReplacementAvailable,ownerRetentionDeletionAvailable,type AllowedAssignmentMedia} from '../features/assignments/application/assignment-outbox'
import type {AssignmentViewMode} from '../features/assignments/domain/assignment-file-access'
import {parseRulesCsv} from '../features/assignments/domain/advanced-rules'
import AssignmentTeamPicker from '../features/assignments/ui/AssignmentTeamPicker.vue'
import AssignmentCameraPresetPicker from '../features/assignments/ui/AssignmentCameraPresetPicker.vue'
import type {AssignmentCameraPreset} from '../features/assignments/domain/assignment-camera-preset'
import {defaultAssignmentPublicPolicy} from '../features/media/application/public-card-policy'
import AssignmentPublicCardRules from '../features/assignments/ui/AssignmentPublicCardRules.vue'
import AssignmentMediaSummary from '../features/assignments/ui/AssignmentMediaSummary.vue'
const router=useRouter()
const route=useRoute()
async function openCameraSettings():Promise<void>{
  const target=router.resolve({path:'/camera',query:{settings:'1'}})
  const end=dockTabMemory.beginSwitch(route,target)
  try{await router.push(target.fullPath)}finally{end()}
}
const tabLease=dockTabMemory.lease()
const initialTeamId=typeof route.query.teamId==='string'?route.query.teamId:null
const teamId=ref(initialTeamId)
const activeTab=ref<'main'|'files'|'people'|'rules'>('main')
const publicPolicy=ref(defaultAssignmentPublicPolicy())
const cameraPreset=ref<AssignmentCameraPreset|null>(null)
const allowImport=ref(true),numberFiles=ref(true),allowEdit=ref(true),replaceOriginal=ref(false)
const viewMode=ref<AssignmentViewMode>('full'),allowShare=ref(true)
const replacementAvailable=ref(false),retentionDeletionAvailable=ref(false)
watch(activeSession,async(session,_,cleanup)=>{
  let canceled=false;cleanup(()=>{canceled=true})
  replacementAvailable.value=false;retentionDeletionAvailable.value=false
  if(!session?.online)return
  try{const [value,deletion]=await Promise.all([ownerPhotoReplacementAvailable(),ownerRetentionDeletionAvailable()]);if(!canceled){replacementAvailable.value=value;retentionDeletionAvailable.value=deletion}}catch{/* disabled until checked */}
},{immediate:true})
const title=ref(''),instructions=ref(''),photoInstructions=ref(''),goal=ref('')
const photo=ref(true),video=ref(false),audio=ref(false),videoGoal=ref(''),audioGoal=ref('')
const videoInstructions=ref(''),audioInstructions=ref('')
const busy=ref(false),error=ref(''),saved=ref(false)
const openedAt=ref(Date.now())
const hasFinish=ref(false),endsAt=ref('')
const startsAt=ref(localDatetime(openedAt.value))
const blockBefore=ref(false),blockAfter=ref(false)
const retention=reactive({filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:'',deleteOriginals:false})
const categoryRequired=ref(false),categoriesEnabled=ref(false),categories=ref('')
const tagsEnabled=ref(false),tags=ref('')
const descriptionEnabled=ref(false),descriptionMin=ref(10),gpsRequired=ref(false)
function snapshot():AssignmentCreateDraft{
  return {route:route.fullPath,tab:activeTab.value,teamId:teamId.value,
    publicPolicy:{...publicPolicy.value,fields:{...publicPolicy.value.fields}},
    title:title.value,
    instructions:instructions.value,
    photoInstructions:photoInstructions.value,
    goal:goal.value,
    cameraPreset:cameraPreset.value?{...cameraPreset.value}:null,
    allowImport:allowImport.value,numberFiles:numberFiles.value,allowEdit:allowEdit.value,replaceOriginal:replaceOriginal.value,viewMode:viewMode.value,allowShare:allowShare.value,
    photo:photo.value,
    video:video.value,
    audio:audio.value,
    videoGoal:videoGoal.value,
    audioGoal:audioGoal.value,
    videoInstructions:videoInstructions.value,
    audioInstructions:audioInstructions.value,
    openedAt:openedAt.value,
    hasFinish:hasFinish.value,
    endsAt:endsAt.value,
    startsAt:startsAt.value,
    blockBefore:blockBefore.value,
    blockAfter:blockAfter.value,
    categoryRequired:categoryRequired.value,
    categoriesEnabled:categoriesEnabled.value,
    categories:categories.value,
    tagsEnabled:tagsEnabled.value,
    tags:tags.value,
    descriptionEnabled:descriptionEnabled.value,
    descriptionMin:descriptionMin.value,
    gpsRequired:gpsRequired.value,retention:{...retention},scrollTop:dockScrollTop()}
}
const suspended=dockTabMemory.take(tabLease,'assignmentCreate')
const resume=suspended?.route===route.fullPath?suspended:undefined
if(resume){
  teamId.value=resume.teamId;publicPolicy.value=resume.publicPolicy;title.value=resume.title;instructions.value=resume.instructions;photoInstructions.value=resume.photoInstructions;goal.value=resume.goal;cameraPreset.value=resume.cameraPreset??null;photo.value=resume.photo??true;video.value=resume.video;audio.value=resume.audio;videoGoal.value=resume.videoGoal;audioGoal.value=resume.audioGoal;videoInstructions.value=resume.videoInstructions;audioInstructions.value=resume.audioInstructions;openedAt.value=resume.openedAt;hasFinish.value=resume.hasFinish;endsAt.value=resume.endsAt;startsAt.value=resume.startsAt;blockBefore.value=resume.blockBefore;blockAfter.value=resume.blockAfter;categoryRequired.value=resume.categoryRequired;categoriesEnabled.value=resume.categoriesEnabled;categories.value=resume.categories;tagsEnabled.value=resume.tagsEnabled;tags.value=resume.tags;descriptionEnabled.value=resume.descriptionEnabled;descriptionMin.value=resume.descriptionMin;gpsRequired.value=resume.gpsRequired
  allowImport.value=resume.allowImport??true;numberFiles.value=resume.numberFiles??true;allowEdit.value=resume.allowEdit??true;replaceOriginal.value=resume.replaceOriginal??false;viewMode.value=resume.viewMode??'full';allowShare.value=resume.allowShare??true
  activeTab.value=resume.tab;Object.assign(retention,resume.retention)
  void nextTick(()=>{if(dockTabMemory.valid(tabLease)&&route.fullPath===resume.route)restoreDockScroll(resume.scrollTop)})
}
const effectiveFinish=computed(()=>hasFinish.value&&endsAt.value?endsAt.value:[
  retention.filesEnabled?retention.filesDate:'',
  retention.assignmentEnabled?retention.assignmentDate:'',
].filter(Boolean).sort()[0])
const finishLabel=computed(()=>effectiveFinish.value
  ? new Date(effectiveFinish.value).toLocaleString(displayedLanguage.value)
  : t('Без срока окончания'))
watch(()=>activeSession.value?.accountId,()=>{
  teamId.value=initialTeamId
  publicPolicy.value=defaultAssignmentPublicPolicy()
  cameraPreset.value=null;allowImport.value=true;numberFiles.value=true;allowEdit.value=true;replaceOriginal.value=false;viewMode.value='full';allowShare.value=true
  openedAt.value=Date.now();hasFinish.value=false;endsAt.value=''
  startsAt.value=localDatetime(openedAt.value);blockBefore.value=false;blockAfter.value=false
  Object.assign(retention,{filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:'',deleteOriginals:false})
  categoryRequired.value=false;categoriesEnabled.value=false;categories.value=''
  tagsEnabled.value=false;tags.value='';descriptionEnabled.value=false;descriptionMin.value=10;gpsRequired.value=false
  title.value='';instructions.value='';photoInstructions.value='';goal.value=''
  photo.value=true;video.value=false;audio.value=false;videoGoal.value='';audioGoal.value=''
  videoInstructions.value='';audioInstructions.value='';error.value='';saved.value=false
})
onBeforeRouteLeave((to,from)=>{
  if(saved.value){dockTabMemory.take(tabLease,'assignmentCreate');return true}
  if(busy.value)return false
  if(dockTabMemory.valid(tabLease)&&dockTabMemory.isSwitch(from,to)){
    dockTabMemory.save(tabLease,'assignmentCreate',snapshot());return true
  }
  dockTabMemory.take(tabLease,'assignmentCreate')
  return (!title.value&&!instructions.value&&!photoInstructions.value&&!goal.value&&!cameraPreset.value&&allowImport.value&&numberFiles.value&&allowEdit.value&&!replaceOriginal.value&&viewMode.value==='full'&&allowShare.value&&photo.value&&!video.value&&!audio.value&&!videoInstructions.value&&!audioInstructions.value&&!hasFinish.value
  &&startsAt.value===localDatetime(openedAt.value)&&!blockBefore.value&&!retention.filesEnabled&&!retention.assignmentEnabled
  &&teamId.value===initialTeamId
  &&JSON.stringify(publicPolicy.value)===JSON.stringify(defaultAssignmentPublicPolicy())
  &&!categoryRequired.value&&!categoriesEnabled.value&&!tagsEnabled.value&&!descriptionEnabled.value&&!gpsRequired.value)
  ||window.confirm(t('Отменить несохранённое задание?'))
})
async function create():Promise<void>{
  if(busy.value||!activeSession.value)return
  error.value=''
  if(!title.value.trim()){activeTab.value='main';error.value='Введите название задания';return}
  if(!photo.value&&!video.value&&!audio.value){activeTab.value='files';error.value='assignment.invalid_allowed_media';return}
  const photoGoal=!photo.value||goal.value===''?null:Number(goal.value)
  if(photoGoal!==null&&(!Number.isInteger(photoGoal)||photoGoal<1||photoGoal>9999)){
    activeTab.value='files';error.value='Цель для фото — от 1 до 9999';return
  }
  for(const [enabled,value] of [[video.value,videoGoal.value],[audio.value,audioGoal.value]] as const){
    if(enabled&&value!==''&&(!Number.isInteger(Number(value))||Number(value)<1||Number(value)>999)){
      activeTab.value='files';error.value='Цель для видео и аудио — от 1 до 999';return
    }
  }
  const finish=hasFinish.value ? Date.parse(endsAt.value) : null
  const tomorrow=new Date()
  tomorrow.setHours(0,0,0,0)
  tomorrow.setDate(tomorrow.getDate()+1)
  if(finish!==null&&(!Number.isFinite(finish)||finish<tomorrow.getTime())){
    activeTab.value='main';error.value='Дата окончания должна быть не раньше завтра';return
  }
  const now=Date.now()
  let initialSchedule:ReturnType<typeof buildEditorSchedule>
  let initialRetention:ReturnType<typeof buildEditorRetention>
  try{
    const start=startsAt.value===localDatetime(openedAt.value)?localDatetime(now):startsAt.value
    if(start<localDatetime(now))throw Error('Дата начала не может быть раньше текущего времени')
    initialSchedule=buildEditorSchedule({
      startsAt:start,endsAt:hasFinish.value?endsAt.value:'',
      blockBeforeStart:blockBefore.value,blockAfterEnd:hasFinish.value&&blockAfter.value,
    },{startsAt:now,endsAt:null,blockBeforeStart:false,blockAfterEnd:false})
    initialRetention=buildEditorRetention(retention,{
      filesAccessUntil:null,assignmentAccessUntil:null,deleteOriginals:false,
    },initialSchedule.endsAt,now)
    if(initialRetention.deleteOriginals){
      if(!retentionDeletionAvailable.value)throw Error('assignment.retention_deletion_disabled')
      if(!window.confirm(t('После указанного срока собственные файлы без зависимостей будут необратимо удалены. Продолжить?')))return
    }
    if([initialRetention.filesAccessUntil,initialRetention.assignmentAccessUntil]
      .some(date=>date!==null&&date<=initialSchedule.startsAt))
      throw Error('Срок доступа должен быть позже даты начала')
  }catch(e){
    activeTab.value='main'
    error.value=e instanceof Error&& !e.message.startsWith('assignment.')?e.message
      :'Проверьте даты. Окончание должно быть позже начала, а сроки доступа — не раньше окончания.'
    return
  }
  let photoAdvanced
  const length=descriptionEnabled.value?Number(descriptionMin.value):0
  try{
    photoAdvanced={
      allowedCategories:categoriesEnabled.value?parseRulesCsv(categories.value.replace(/\r?\n/g,','),16,64):[],
      requiredTags:tagsEnabled.value?parseRulesCsv(tags.value.replace(/\r?\n/g,','),12,48):[],
    }
    if(categoriesEnabled.value&&!photoAdvanced.allowedCategories.length)throw Error('Укажите разрешённые категории')
    if(tagsEnabled.value&&!photoAdvanced.requiredTags.length)throw Error('Укажите обязательные теги')
    if(descriptionEnabled.value&&(!Number.isInteger(length)||length<1||length>4000))
      throw Error('Минимальная длина описания — от 1 до 4000')
  }catch(e){
    activeTab.value='rules'
    error.value=e instanceof Error&&!e.message.startsWith('assignment.')?e.message
      :'Проверьте список категорий и тегов. Уберите дубликаты, пустые строки и слишком длинные названия.'
    return
  }
  const allowedMedia:AllowedAssignmentMedia=photo.value?['photo']:[]
  if(video.value)allowedMedia.push('video')
  if(audio.value)allowedMedia.push('audio')
  const requirements={requiredCategory:categoryRequired.value,descriptionMinLength:length,requiredGps:gpsRequired.value}
  const replacement=photo.value&&allowEdit.value&&replaceOriginal.value
  if(replacement&&activeSession.value?.online&&navigator.onLine&&!replacementAvailable.value){
    activeTab.value='rules';error.value='assignment.replacement_disabled';return
  }
  const initialPolicy=!allowShare.value||viewMode.value!=='full'||replacement||!allowEdit.value||numberFiles.value||!allowImport.value||!photo.value||allowedMedia.length>1||categoryRequired.value||length>0||gpsRequired.value
    ||photoAdvanced.allowedCategories.length||photoAdvanced.requiredTags.length
    ?{allowedMedia,allowImport:allowImport.value,numberFiles:numberFiles.value,allowEdit:allowEdit.value,replaceOriginal:replacement,viewMode:viewMode.value,allowShare:allowShare.value,...(photo.value?requirements:{requiredCategory:false,descriptionMinLength:0,requiredGps:false}),
      photoAdvanced:photo.value?photoAdvanced:{allowedCategories:[],requiredTags:[]},
      ...(video.value?{videoRequirements:requirements,videoAdvanced:photoAdvanced}:{}),
      ...(audio.value?{audioRequirements:requirements,audioAdvanced:photoAdvanced}:{}),
      videoGoal:video.value&&videoGoal.value!==''?Number(videoGoal.value):null,
      audioGoal:audio.value&&audioGoal.value!==''?Number(audioGoal.value):null}
    :undefined
  busy.value=true
  try{
    await queueAssignmentCreation({title:title.value,instructions:instructions.value,
      photoInstructions:photoInstructions.value,videoInstructions:videoInstructions.value,
      audioInstructions:audioInstructions.value,photoGoal,initialSchedule,initialRetention,initialPolicy,
      teamId:teamId.value??undefined,cameraPreset:cameraPreset.value,initialPublicPolicy:publicPolicy.value})
    saved.value=true
    await router.push('/assignments')
  }catch(e){error.value=e instanceof Error?e.message:'Не удалось сохранить задание. Повторите попытку.'}
  finally{busy.value=false}
}

const editable=computed(()=>!!activeSession.value),peopleCount=1
const photoEnabled=photo,videoEnabled=video,audioEnabled=audio

function resetForm():void{void router.push('/assignments')}
watch(hasFinish,value=>{if(!value){endsAt.value='';blockAfter.value=false}})
watch([allowEdit,photo],([edit,enabled])=>{if(!edit||!enabled)replaceOriginal.value=false})
const submitForm=create
const editorShellOwner={}
const editorShellPath=route.path
watch([()=>route.path,busy,activeSession],()=>{
  if(route.path!==editorShellPath){clearAssignmentEditorShellActions(editorShellOwner);return}
  assignmentEditorShellActions.value={
    owner:editorShellOwner,path:editorShellPath,busy:busy.value,
    canSave:!busy.value&&!!activeSession.value,
    save:()=>{void submitForm()},reset:()=>{void resetForm()},
  }
},{immediate:true})
onUnmounted(()=>clearAssignmentEditorShellActions(editorShellOwner))


</script>
<template>
<section class="approved-assignment-editor app" data-testid="assignment-create">
<div class="app-main" id="editor-content"><div class="content-inner">
<div class="editor-heading native-draft-state"><span id="draft-state">{{busy?t('Сохранение…'):t('Черновик')}}</span></div>
<nav class="editor-tabs" role="tablist" :aria-label="t('Разделы задания')"><button type="button" role="tab" :class="{selected:activeTab==='main'}" :aria-selected="activeTab==='main'" @click="activeTab='main'">{{ t('Основное') }}</button><button type="button" role="tab" :class="{selected:activeTab==='files'}" :aria-selected="activeTab==='files'" @click="activeTab='files'">{{ t('Файлы') }}</button><button type="button" role="tab" :class="{selected:activeTab==='people'}" :aria-selected="activeTab==='people'" @click="activeTab='people'">{{ t('Участники') }}</button><button type="button" role="tab" :class="{selected:activeTab==='rules'}" :aria-selected="activeTab==='rules'" @click="activeTab='rules'">{{ t('Правила') }}</button></nav>
<section class="tab-pane" data-pane="basics" v-show="activeTab==='main'">
<div class="form-section"><h2>{{ t('Общие данные') }}</h2>
<label class="field">{{ t('Название задания') }}<input name="name" id="assignment-title" maxlength="80" required v-model="title" :disabled="!editable||busy"></label>
<label class="field">{{ t('Описание и инструкции') }}<textarea name="instructions" id="assignment-instructions" maxlength="4000" rows="4" v-model="instructions" :disabled="!editable||busy"></textarea></label>
</div>
<div class="form-section"><h2>{{ t('Период выполнения') }}</h2>
<label class="field">{{ t('Дата начала') }}<input name="startsAt" type="datetime-local" v-model="startsAt" :disabled="busy"><small class="hint">{{ t('По умолчанию — при сохранении') }}</small></label>
<label class="rule-row"><span><strong>{{ t('Запретить добавление файлов до начала') }}</strong><small>{{ t('Съёмка и импорт начнутся только с даты начала') }}</small></span><input class="switch" type="checkbox" role="switch" name="blockBefore" v-model="blockBefore" :disabled="busy"></label>
<label class="rule-row"><span><strong>{{ t('Установить дату окончания') }}</strong><small>{{ t('Без срока окончания по умолчанию') }}</small></span><input class="switch" type="checkbox" role="switch" name="hasFinish" v-model="hasFinish" :disabled="busy"></label>
<div class="nested-block" v-show="hasFinish">
<label class="field">{{ t('Дата окончания') }}<input type="datetime-local" name="finishesAt" v-model="endsAt" :disabled="busy"><small class="hint">{{ t('Не раньше завтрашнего дня и позже даты начала') }}</small></label>
<label class="rule-row"><span><strong>{{ t('Запретить добавление файлов после окончания') }}</strong><small>{{ t('Относится и к съёмке, и к загрузке') }}</small></span><input class="switch" type="checkbox" role="switch" name="blockAfter" v-model="blockAfter" :disabled="busy"></label>
</div></div>
<div class="form-section"><h2>{{ t('Автоматическое прекращение доступа') }}</h2><p class="effective-finish" id="effective-finish" aria-live="polite">{{finishLabel}}</p>
<label class="rule-row"><span><strong>{{ t('Закрыть доступ к файлам задания') }}</strong><small>{{ t('Задаёт срок доступа через задание. Оригиналы хранятся согласно тарифу.') }}</small></span><input class="switch" type="checkbox" role="switch" name="autoFiles" v-model="retention.filesEnabled" :disabled="busy"></label>
<div class="nested-block" v-show="retention.filesEnabled"><label class="field">{{ t('Доступ к файлам до') }}<input type="datetime-local" name="removeFilesAt" v-model="retention.filesDate" :disabled="busy"><small class="hint">{{ t('Если окончание не задано, эта дата учитывается при расчёте срока завершения.') }}</small></label></div>
<label class="rule-row"><span><strong>{{ t('Закрыть доступ к заданию') }}</strong><small>{{ t('По умолчанию — никогда') }}</small></span><input class="switch" type="checkbox" role="switch" name="autoAssignment" v-model="retention.assignmentEnabled" :disabled="busy"></label>
<div class="nested-block" v-show="retention.assignmentEnabled"><label class="field">{{ t('Доступ к заданию до') }}<input type="datetime-local" name="removeAssignmentAt" v-model="retention.assignmentDate" :disabled="busy"><small class="hint">{{ t('Если окончание не задано, эта дата учитывается при расчёте срока завершения.') }}</small></label>
<label class="rule-row"><span><strong>{{t('Удалить собственные файлы после окончания доступа к заданию')}}</strong><small>{{t('Только собственные файлы P2 без других зависимостей. Файлы участников и защищённые оригиналы сохраняются.')}}</small></span><input class="switch" type="checkbox" role="switch" name="removeFiles" v-model="retention.deleteOriginals" :disabled="busy||(!retention.assignmentEnabled&&!retention.deleteOriginals)||(!retentionDeletionAvailable&&!retention.deleteOriginals)"></label><p v-if="!retentionDeletionAvailable" class="hint">{{t('Автоматическое удаление отключено на сервере.')}}</p><p class="hint">{{ t('Окончание доступа не удаляет личные оригиналы участников.') }}</p>
</div></div>
</section>
<section class="tab-pane" data-pane="camera" v-show="activeTab==='files'">
<div class="form-section"><h2>{{ t('Камера') }}</h2><AssignmentCameraPresetPicker v-model="cameraPreset" :disabled="!editable||busy"/><button class="secondary wide" type="button" @click="openCameraSettings">{{ t('Открыть настройки камеры') }}</button></div>
<div class="form-section" id="media-section"><h2>{{ t('Разрешённые типы файлов') }}</h2><p class="hint">{{ t('Включите допустимые форматы. Количество необязательно: оно влияет только на прогресс, но не ограничивает объём задания.') }}</p>
<div class="media-type" data-type="photo" :class="{off:!photoEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.2"/></svg></span><span><strong>{{ t('Фото') }}</strong><small>{{ t('Фотографии и изображения') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowPhoto" :aria-label="t('Фото')" v-model="photo" :disabled="!editable||busy"></label><div class="media-config" v-show="photoEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно фотографий') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество фото') }}</span><input type="number" name="photoCount" id="assignment-goal" min="1" max="9999" :placeholder="t('Без цели')" v-model="goal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для фото') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="photoShots" rows="4" v-model="photoInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="photo">{{photoInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
<div class="media-type" data-type="video" :class="{off:!videoEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/></svg></span><span><strong>{{ t('Видео') }}</strong><small>{{ t('Видеозаписи объекта') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowVideo" id="assignment-create-video" :aria-label="t('Разрешить видео')" v-model="video" :disabled="!editable||busy"></label><div class="media-config" v-show="videoEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно видео') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество видео') }}</span><input type="number" name="videoCount" id="assignment-create-video-goal" min="1" max="999" :placeholder="t('Без цели')" v-model="videoGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для видео') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="videoShots" rows="3" v-model="videoInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="video">{{videoInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
<div class="media-type" data-type="audio" :class="{off:!audioEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v12M9 9l11-2"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="15" r="3"/></svg></span><span><strong>{{ t('Аудио') }}</strong><small>{{ t('Голос и звуковые записи') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowAudio" id="assignment-create-audio" :aria-label="t('Разрешить аудио')" v-model="audio" :disabled="!editable||busy"></label><div class="media-config" v-show="audioEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно аудио') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество аудио') }}</span><input type="number" name="audioCount" id="assignment-create-audio-goal" min="1" max="999" :placeholder="t('Без цели')" v-model="audioGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для аудио') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="audioShots" rows="3" v-model="audioInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="audio">{{audioInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
</div>
<AssignmentMediaSummary :photo="photoEnabled?goal:null" :video="videoEnabled?videoGoal:null" :audio="audioEnabled?audioGoal:null"/>
</section>
<section class="tab-pane" data-pane="participants" v-show="activeTab==='people'"><AssignmentTeamPicker v-model="teamId" :disabled="busy||!activeSession"/><div class="form-section"><div class="section-heading"><h2>{{ t('Участники') }}</h2><small id="people-count">{{peopleCount}}</small></div><div class="people-list" id="people-list"><div class="person-row owner"><span class="person-avatar">{{ t('Вы') }}</span><span class="person-data"><strong>#{{activeSession?.accountId}}</strong><small>{{ t('Владелец') }}</small></span></div></div><p class="hint">{{ t('Сохраните задание, чтобы отправить приглашения участникам.') }}</p><p class="hint">{{ t('Роль и доступ к материалам задаются отдельно. Предпросмотр не расширяет права участника автоматически.') }}</p></div></section>
<section class="tab-pane" data-pane="rules" v-show="activeTab==='rules'">
<p class="rules-intro">{{ t('Правила применяются к разрешённым типам файлов и участникам задания.') }}</p>
<AssignmentPublicCardRules v-model="publicPolicy" :disabled="busy"/>
<div class="rule-group"><h2>{{ t('Нумерация') }}</h2><label class="rule-row"><span><strong>{{ t('AssignmentID как часть имени файла') }}</strong><small>{{ t('Единый порядковый номер после принятия файла сервером. Исходное имя сохраняется зашифрованным.') }}</small></span><input class="switch" type="checkbox" role="switch" name="numberFiles" v-model="numberFiles" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Импорт') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить загрузку файлов из других источников') }}</strong><small>{{ t('При запрете принимаются только материалы с подписанной привязкой съёмки к заданию.') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowExternalUpload" v-model="allowImport" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Категории') }}</h2><label class="rule-row"><span><strong>{{ t('Категория обязательна') }}</strong><small>{{ t('Без категории файл считается незаполненным') }}</small></span><input class="switch" type="checkbox" role="switch" name="categoryRequired" v-model="categoryRequired" :disabled="busy"></label><label class="rule-row"><span><strong>{{ t('Ограничить список категорий') }}</strong><small>{{ t('Разрешить только категории из списка') }}</small></span><input class="switch" type="checkbox" role="switch" name="particularCategory" v-model="categoriesEnabled" :disabled="busy"></label><label class="field nested" v-show="categoriesEnabled">{{ t('Разрешённые категории') }}<textarea name="categories" rows="3" :placeholder="t('По одной категории в строке')" v-model="categories" :disabled="busy"></textarea></label></div>
<div class="rule-group"><h2>{{ t('Теги') }}</h2><label class="rule-row"><span><strong>{{ t('Теги обязательны') }}</strong><small>{{ t('Фотография должна содержать каждый тег из списка') }}</small></span><input class="switch" type="checkbox" role="switch" name="tagRequired" v-model="tagsEnabled" :disabled="busy"></label><label class="field nested" v-show="tagsEnabled">{{ t('Обязательные теги') }}<textarea name="requiredTags" rows="3" :placeholder="t('По одному тегу в строке')" v-model="tags" :disabled="busy"></textarea></label></div>
<div class="rule-group"><h2>{{ t('Описание и координаты') }}</h2><label class="rule-row"><span><strong>{{ t('Описание обязательно') }}</strong><small>{{ t('Требуется при добавлении файла') }}</small></span><input class="switch" type="checkbox" role="switch" name="descriptionRequired" v-model="descriptionEnabled" :disabled="busy"></label><label class="field nested" v-show="descriptionEnabled">{{ t('Минимальная длина описания') }}<input name="minLength" type="number" min="1" max="4000" v-model="descriptionMin" :disabled="busy"></label><label class="rule-row"><span><strong>{{ t('GPS координаты обязательны') }}</strong><small>{{ t('Если доступ к GPS или политика задания это позволяет') }}</small></span><input class="switch" type="checkbox" role="switch" name="gpsRequired" v-model="gpsRequired" :disabled="busy"></label></div>
<div class="rule-group"><h2>{{ t('Передача файлов') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить передачу файлов') }}</strong><small>{{ t('Запрет новых разрешений на передачу файлов задания. Отправка отчётов владельцу и ранее выданные разрешения не отменяются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowShare" v-model="allowShare" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Просмотр файлов участниками') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить просмотр файлов') }}</strong><small>{{ t('Доступ участников к переданным файлам владельца. Приём отчётов и собственные файлы не ограничиваются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="viewAllowed" :checked="viewMode!=='none'" :disabled="!editable||busy" @change="viewMode=($event.target as HTMLInputElement).checked?'full':'none'"></label><label v-if="viewMode!=='none'" class="rule-row"><span><strong>{{ t('Только предпросмотр (80×80)') }}</strong><small>{{ t('Фото — миниатюра, видео — один кадр, аудио — значок типа файла без звука. Оригиналы не передаются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="thumbnailsOnly" :checked="viewMode==='preview'" :disabled="!editable||busy" @change="viewMode=($event.target as HTMLInputElement).checked?'preview':'full'"></label><p class="hint">{{ t('Изменения действуют на серверный доступ после подтверждения. Уже полученные копии и независимые личные разрешения не отзываются.') }}</p></div>
<div class="rule-group"><h2>{{ t('Редактирование файлов') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить редактирование файлов задания') }}</strong><small>{{ t('Запрет блокирует изменения метаданных и создание новых версий в задании.') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowEdit" v-model="allowEdit" :disabled="!editable||busy"></label><label class="rule-row"><span><strong>{{ t('Удалять оригинал после редактирования фото владельца') }}</strong><small>{{ t('Только после подтверждения новой зашифрованной версии. Номер и прогресс сохраняются. Файлы участников не удаляются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="replaceOriginal" v-model="replaceOriginal" :disabled="!editable||busy||!allowEdit||!photo||(!replacementAvailable&&!replaceOriginal)"></label><p v-if="!replacementAvailable" class="hint">{{ t('Замена оригиналов недоступна: серверная очистка не подтверждена.') }}</p><p v-else-if="!replaceOriginal" class="hint">{{ t('Оригинал сохраняется до истечения срока хранения. Личные копии вне задания не изменяются.') }}</p></div>
<div class="rule-group" data-testid="assignment-policy-limitations">
  <h2>{{ t('Доступ к файлам') }}</h2>
  <p class="hint">{{ t('Просмотр регулируется подписанной политикой задания. Дополнительные правила передачи и роли кураторов пока не поддерживаются.') }}</p>
</div>
</section><p v-if="error" class="validation-error" id="form-error" role="alert">{{ t(error) }}</p>
</div></div>


</section>
</template>
<style scoped src="../ui/approved/assignment-editor.css"></style>
