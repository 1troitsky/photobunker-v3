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
import {queueAssignmentCreation,type AllowedAssignmentMedia} from '../features/assignments/application/assignment-outbox'
import {parseRulesCsv} from '../features/assignments/domain/advanced-rules'
import AssignmentTeamPicker from '../features/assignments/ui/AssignmentTeamPicker.vue'
import {defaultAssignmentPublicPolicy} from '../features/media/application/public-card-policy'
import AssignmentPublicCardRules from '../features/assignments/ui/AssignmentPublicCardRules.vue'
import AssignmentMediaSummary from '../features/assignments/ui/AssignmentMediaSummary.vue'
const router=useRouter()
const route=useRoute()
const tabLease=dockTabMemory.lease()
const initialTeamId=typeof route.query.teamId==='string'?route.query.teamId:null
const teamId=ref(initialTeamId)
const activeTab=ref<'main'|'files'|'people'|'rules'>('main')
const publicPolicy=ref(defaultAssignmentPublicPolicy())
const title=ref(''),instructions=ref(''),photoInstructions=ref(''),goal=ref('')
const video=ref(false),audio=ref(false),videoGoal=ref(''),audioGoal=ref('')
const videoInstructions=ref(''),audioInstructions=ref('')
const busy=ref(false),error=ref(''),saved=ref(false)
const openedAt=ref(Date.now())
const hasFinish=ref(false),endsAt=ref('')
const startsAt=ref(localDatetime(openedAt.value))
const blockBefore=ref(false),blockAfter=ref(false)
const retention=reactive({filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:''})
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
  teamId.value=resume.teamId;publicPolicy.value=resume.publicPolicy;title.value=resume.title;instructions.value=resume.instructions;photoInstructions.value=resume.photoInstructions;goal.value=resume.goal;video.value=resume.video;audio.value=resume.audio;videoGoal.value=resume.videoGoal;audioGoal.value=resume.audioGoal;videoInstructions.value=resume.videoInstructions;audioInstructions.value=resume.audioInstructions;openedAt.value=resume.openedAt;hasFinish.value=resume.hasFinish;endsAt.value=resume.endsAt;startsAt.value=resume.startsAt;blockBefore.value=resume.blockBefore;blockAfter.value=resume.blockAfter;categoryRequired.value=resume.categoryRequired;categoriesEnabled.value=resume.categoriesEnabled;categories.value=resume.categories;tagsEnabled.value=resume.tagsEnabled;tags.value=resume.tags;descriptionEnabled.value=resume.descriptionEnabled;descriptionMin.value=resume.descriptionMin;gpsRequired.value=resume.gpsRequired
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
  openedAt.value=Date.now();hasFinish.value=false;endsAt.value=''
  startsAt.value=localDatetime(openedAt.value);blockBefore.value=false;blockAfter.value=false
  Object.assign(retention,{filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:''})
  categoryRequired.value=false;categoriesEnabled.value=false;categories.value=''
  tagsEnabled.value=false;tags.value='';descriptionEnabled.value=false;descriptionMin.value=10;gpsRequired.value=false
  title.value='';instructions.value='';photoInstructions.value='';goal.value=''
  video.value=false;audio.value=false;videoGoal.value='';audioGoal.value=''
  videoInstructions.value='';audioInstructions.value='';error.value='';saved.value=false
})
onBeforeRouteLeave((to,from)=>{
  if(saved.value){dockTabMemory.take(tabLease,'assignmentCreate');return true}
  if(busy.value)return false
  if(dockTabMemory.valid(tabLease)&&dockTabMemory.isSwitch(from,to)){
    dockTabMemory.save(tabLease,'assignmentCreate',snapshot());return true
  }
  dockTabMemory.take(tabLease,'assignmentCreate')
  return (!title.value&&!instructions.value&&!photoInstructions.value&&!goal.value&&!video.value&&!audio.value&&!videoInstructions.value&&!audioInstructions.value&&!hasFinish.value
  &&startsAt.value===localDatetime(openedAt.value)&&!blockBefore.value&&!retention.filesEnabled&&!retention.assignmentEnabled
  &&teamId.value===initialTeamId
  &&JSON.stringify(publicPolicy.value)===JSON.stringify(defaultAssignmentPublicPolicy())
  &&!categoryRequired.value&&!categoriesEnabled.value&&!tagsEnabled.value&&!descriptionEnabled.value&&!gpsRequired.value)
  ||window.confirm(t('Отменить несохранённое задание?'))
})
async function create():Promise<void>{
  if(busy.value)return
  error.value=''
  if(!title.value.trim()){activeTab.value='main';error.value='Введите название задания';return}
  const photoGoal=goal.value===''?null:Number(goal.value)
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
    if(descriptionEnabled.value&&(!Number.isInteger(length)||length<1||length>2000))
      throw Error('Минимальная длина описания — от 1 до 2000')
  }catch(e){
    activeTab.value='rules'
    error.value=e instanceof Error&&!e.message.startsWith('assignment.')?e.message
      :'Проверьте список категорий и тегов. Уберите дубликаты, пустые строки и слишком длинные названия.'
    return
  }
  const allowedMedia:AllowedAssignmentMedia=['photo']
  if(video.value)allowedMedia.push('video')
  if(audio.value)allowedMedia.push('audio')
  const requirements={requiredCategory:categoryRequired.value,descriptionMinLength:length,requiredGps:gpsRequired.value}
  const initialPolicy=allowedMedia.length>1||categoryRequired.value||length>0||gpsRequired.value
    ||photoAdvanced.allowedCategories.length||photoAdvanced.requiredTags.length
    ?{allowedMedia,...requirements,photoAdvanced,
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
      teamId:teamId.value??undefined,initialPublicPolicy:publicPolicy.value})
    saved.value=true
    await router.push('/assignments')
  }catch(e){error.value=e instanceof Error?e.message:'Не удалось сохранить задание. Повторите попытку.'}
  finally{busy.value=false}
}

const isCreation=true,editable=true,peopleCount=1
const videoEnabled=video,audioEnabled=audio

function resetForm():void{void router.push('/assignments')}
const submitForm=create
const editorShellOwner={}
const editorShellPath=route.path
watch([busy,activeSession],()=>{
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
<label class="rule-row"><span><strong>{{ t('Удалить также файлы задания') }}</strong><small>{{ t('При выключенном параметре файлы остаются в каталоге; личные копии других участников не затрагиваются') }}</small></span><input class="switch" type="checkbox" role="switch" name="removeFilesWithAssignment" disabled></label>
</div></div>
</section>
<section class="tab-pane" data-pane="camera" v-show="activeTab==='files'">
<div class="form-section"><h2>{{ t('Камера') }}</h2><label class="field">{{ t('Пресет камеры') }}<select name="presetId" disabled><option>{{ t('Настройки устройства') }}</option></select></label><button class="secondary wide" type="button" @click="router.push('/camera')">{{ t('Открыть настройки камеры') }}</button><p class="hint">{{ t('Пресет задаёт параметры съёмки. Разрешённые типы файлов выбираются ниже.') }}</p></div>
<div class="form-section" id="media-section"><h2>{{ t('Разрешённые типы файлов') }}</h2><p class="hint">{{ t('Включите допустимые форматы. Количество необязательно: оно влияет только на прогресс, но не ограничивает объём задания.') }}</p>
<div class="media-type" data-type="photo"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.2"/></svg></span><span><strong>{{ t('Фото') }}</strong><small>{{ t('Фотографии и изображения') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowPhoto" :aria-label="t('Разрешить фото')" checked disabled></label><div class="media-config"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно фотографий') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество фото') }}</span><input type="number" name="photoCount" id="assignment-goal" min="1" max="9999" :placeholder="t('Без цели')" v-model="goal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для фото') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="photoShots" rows="4" v-model="photoInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="photo">{{photoInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
<div class="media-type" data-type="video" :class="{off:!videoEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/></svg></span><span><strong>{{ t('Видео') }}</strong><small>{{ t('Видеозаписи объекта') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowVideo" id="assignment-create-video" :aria-label="t('Разрешить видео')" v-model="video" :disabled="!editable||busy"></label><div class="media-config" v-show="videoEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно видео') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество видео') }}</span><input type="number" name="videoCount" id="assignment-create-video-goal" min="1" max="999" :placeholder="t('Без цели')" v-model="videoGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для видео') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="videoShots" rows="3" v-model="videoInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="video">{{videoInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
<div class="media-type" data-type="audio" :class="{off:!audioEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v12M9 9l11-2"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="15" r="3"/></svg></span><span><strong>{{ t('Аудио') }}</strong><small>{{ t('Голос и звуковые записи') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowAudio" id="assignment-create-audio" :aria-label="t('Разрешить аудио')" v-model="audio" :disabled="!editable||busy"></label><div class="media-config" v-show="audioEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно аудио') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество аудио') }}</span><input type="number" name="audioCount" id="assignment-create-audio-goal" min="1" max="999" :placeholder="t('Без цели')" v-model="audioGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для аудио') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="audioShots" rows="3" v-model="audioInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="audio">{{audioInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
</div>
<AssignmentMediaSummary :photo="goal" :video="videoEnabled?videoGoal:null" :audio="audioEnabled?audioGoal:null"/>
</section>
<section class="tab-pane" data-pane="participants" v-show="activeTab==='people'"><AssignmentTeamPicker v-model="teamId" :disabled="busy||!activeSession"/><div class="form-section"><div class="section-heading"><h2>{{ t('Участники') }}</h2><small id="people-count">{{peopleCount}}</small></div><div class="people-list" id="people-list"><div class="person-row owner"><span class="person-avatar">{{ t('Вы') }}</span><span class="person-data"><strong>#{{activeSession?.accountId}}</strong><small>{{ t('Владелец') }}</small></span></div></div><p class="hint">{{ t('Сохраните задание, чтобы отправить приглашения участникам.') }}</p><button class="secondary wide" disabled>{{ t('＋ Добавить участника') }}</button><p class="hint">{{ t('Роль и доступ к материалам задаются отдельно. Предпросмотр не расширяет права участника автоматически.') }}</p></div></section>
<section class="tab-pane" data-pane="rules" v-show="activeTab==='rules'">
<p class="rules-intro">{{ t('Правила применяются к разрешённым типам файлов и участникам задания.') }}</p>
<div class="rule-group"><h2>{{ t('Нумерация и импорт') }}</h2><label class="rule-row"><span><strong>{{ t('ID задания — часть имени файла') }}</strong><small>{{ t('Например NAME0001; общая нумерация материалов') }}</small></span><input class="switch" type="checkbox" role="switch" name="useAssignmentPhotoId" disabled></label><label class="rule-row"><span><strong>{{ t('Разрешить загрузку файлов из других источников') }}</strong><small>{{ t('С устройства, из других приложений и по ссылке') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowExternalUpload" disabled></label></div>
<AssignmentPublicCardRules v-model="publicPolicy" :disabled="busy"/>
<div class="rule-group"><h2>{{ t('Категории') }}</h2><label class="rule-row"><span><strong>{{ t('Категория обязательна') }}</strong><small>{{ t('Без категории файл считается незаполненным') }}</small></span><input class="switch" type="checkbox" role="switch" name="categoryRequired" v-model="categoryRequired" :disabled="busy"></label><label class="rule-row"><span><strong>{{ t('Ограничить список категорий') }}</strong><small>{{ t('Разрешить только категории из списка') }}</small></span><input class="switch" type="checkbox" role="switch" name="particularCategory" v-model="categoriesEnabled" :disabled="busy"></label><label class="field nested" v-show="categoriesEnabled">{{ t('Разрешённые категории') }}<textarea name="categories" rows="3" :placeholder="t('По одной категории в строке')" v-model="categories" :disabled="busy"></textarea></label></div>
<div class="rule-group"><h2>{{ t('Теги') }}</h2><label class="rule-row"><span><strong>{{ t('Теги обязательны') }}</strong><small>{{ t('Фотография должна содержать каждый тег из списка') }}</small></span><input class="switch" type="checkbox" role="switch" name="tagRequired" v-model="tagsEnabled" :disabled="busy"></label><label class="field nested" v-show="tagsEnabled">{{ t('Обязательные теги') }}<textarea name="requiredTags" rows="3" :placeholder="t('По одному тегу в строке')" v-model="tags" :disabled="busy"></textarea></label></div>
<div class="rule-group"><h2>{{ t('Описание и координаты') }}</h2><label class="rule-row"><span><strong>{{ t('Описание обязательно') }}</strong><small>{{ t('Требуется при добавлении файла') }}</small></span><input class="switch" type="checkbox" role="switch" name="descriptionRequired" v-model="descriptionEnabled" :disabled="busy"></label><label class="field nested" v-show="descriptionEnabled">{{ t('Минимальная длина описания') }}<input name="minLength" type="number" min="1" max="2000" v-model="descriptionMin" :disabled="busy"></label><label class="rule-row"><span><strong>{{ t('GPS координаты обязательны') }}</strong><small>{{ t('Если доступ к GPS или политика задания это позволяет') }}</small></span><input class="switch" type="checkbox" role="switch" name="gpsRequired" v-model="gpsRequired" :disabled="busy"></label></div>
<div class="rule-group"><h2>{{ t('Редактирование и удаление') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить изменение файлов') }}</strong><small>{{ t('Для фото, видео и аудио') }}</small></span><input class="switch" type="checkbox" role="switch" name="changesAllowed" disabled></label><div v-show="false"><label class="rule-row"><span><strong>{{ t('Сохранять оригинал') }}</strong><small>{{ t('Если формат и тариф позволяют') }}</small></span><input class="switch" type="checkbox" role="switch" name="keepOriginal" disabled></label></div><label class="rule-row"><span><strong>{{ t('Разрешить удаление оригинального файла') }}</strong><small>{{ t('Не ограничивает удаление своей личной копии') }}</small></span><input class="switch" type="checkbox" role="switch" name="deletionAllowed" disabled></label></div>
<div class="rule-group"><h2>{{ t('Просмотр') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить просмотр файлов') }}</strong><small>{{ t('В рамках предоставленных прав') }}</small></span><input class="switch" type="checkbox" role="switch" name="galleryAllowed" disabled></label><div v-show="false"><label class="rule-row"><span><strong>{{ t('Только предпросмотр (80×80)') }}</strong><small>{{ t('Фото и видео — миниатюры; аудио — имя и метаданные без прослушивания') }}</small></span><input class="switch" type="checkbox" role="switch" name="thumbnailsOnly" disabled></label></div></div>
<div class="rule-group"><h2>{{ t('Передача файлов') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить делиться файлами') }}</strong><small>{{ t('В пределах разрешённых прав') }}</small></span><input class="switch" type="checkbox" role="switch" name="sharingAllowed" disabled></label><div v-show="false"><label class="rule-row"><span><strong>{{ t('Только между участниками') }}</strong><small>{{ t('Кому можно передавать материалы') }}</small></span><input class="switch" type="checkbox" role="switch" name="participantsOnly" disabled></label><label class="rule-row"><span><strong>{{ t('Только кураторы могут делиться') }}</strong><small>{{ t('Кто имеет право инициировать передачу') }}</small></span><input class="switch" type="checkbox" role="switch" name="curatorsOnly" disabled></label></div></div>
</section><p v-if="error" class="validation-error" id="form-error" role="alert">{{ t(error) }}</p>
</div></div>


</section>
</template>
<style scoped src="../ui/approved/assignment-editor.css"></style>
