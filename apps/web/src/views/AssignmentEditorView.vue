<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import {assignmentEditorShellActions,clearAssignmentEditorShellActions} from '../features/assignments/application/assignment-shell-actions'
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import {dockTabMemory,dockScrollTop,restoreDockScroll} from '../ui/fieldwork/dock-tab-memory'
import type {AssignmentEditDraft} from '../ui/fieldwork/dock-tab-memory'
import { onBeforeRouteLeave, useRoute,useRouter } from 'vue-router'
import { activeSession, reauthenticate } from '../features/identity/application/session'
import {sameSessionDevice} from '../features/identity/application/session-device'
import {
  flushAssignmentOutbox, listAssignmentOperations,assignmentOperationStatusVersion,
  getCachedAssignmentForEdit, getServerAssignmentForEdit,ownerPhotoReplacementAvailable,ownerRetentionDeletionAvailable,
  queueAssignmentInvitation, queueAssignmentMemberRemoval, changeAssignmentMemberRole, reinviteAssignmentMember, queueAssignmentPolicyChange,
  queueAssignmentPrivateTextChange,effectiveAssignmentEnvelope,
  queueAssignmentScheduleChange,signedAssignmentSchedule,
  queueAssignmentRetentionChange,signedAssignmentRetention,
  verifySignedAssignmentPolicy,listAssignmentParticipants,readPublicPolicyDraft,queuePublicPolicy,
} from '../features/assignments/application/assignment-outbox'
import type { AssignmentListing,AssignmentParticipant,AssignmentRole } from '../features/assignments/application/assignment-outbox'
import { scheduleDraftFromListing,buildEditorSchedule } from '../features/assignments/application/schedule-editor'
import type { ScheduleEditorDraft } from '../features/assignments/application/schedule-editor'
import {retentionDraftFromListing,buildEditorRetention} from '../features/assignments/application/retention-editor'
import type {RetentionDraft} from '../features/assignments/application/retention-editor'
import { blankEditorDraft,buildEditorPolicy,editorDraftFromListing } from '../features/assignments/application/assignment-editor-model'
import type { EditorDraft } from '../features/assignments/application/assignment-editor-model'
import { openOwnerAssignment, upgradePrivateAssignment } from '../features/assignments/infrastructure/assignment-crypto'
import type { PrivateAssignment, PrivateAssignmentV2, PrivateAssignmentV3, PrivateAssignmentV4 } from '../features/assignments/infrastructure/assignment-crypto'
import { confirmPeer, inspectPeer } from '../features/sharing/key-directory'
import { listConfirmedContacts } from '../features/people/application/contact-book'
import type { ConfirmedContact } from '../features/people/application/contact-book'
import {excludeLocallyBlockedContacts,listLocallyBlockedPeers} from '../features/people/application/contact-blocklist'
import {listOwnerTeamRoster} from '../features/people/application/team-invitations'
import AssignmentCameraPresetPicker from '../features/assignments/ui/AssignmentCameraPresetPicker.vue'
import type {AssignmentCameraPreset} from '../features/assignments/domain/assignment-camera-preset'
import AssignmentTeamPicker from '../features/assignments/ui/AssignmentTeamPicker.vue'
import AssignmentMediaSummary from '../features/assignments/ui/AssignmentMediaSummary.vue'
import {defaultAssignmentPublicPolicy,ZERO_POLICY_HASH} from '../features/media/application/public-card-policy'
import type {PublicPolicyDraft} from '../features/media/application/public-card-policy'
import AssignmentPublicCardRules from '../features/assignments/ui/AssignmentPublicCardRules.vue'
import {
  loadAssignmentPreviewCeiling,queueAssignmentPreviewCeiling,
  flushAssignmentPreviewCeilings,assignmentPreviewCeilingState,
} from '../features/assignments/application/assignment-preview-ceiling'
import type {CeilingDraftState} from '../features/assignments/application/assignment-preview-ceiling'
import {
  emptyPreviewFields,PREVIEW_FIELD_KEYS,
} from '../features/media/application/media-file-preview-policy'
import type {PreviewFields,PreviewField} from '../features/media/application/media-file-preview-policy'

type Tab='main'|'files'|'people'|'rules'
const tabs:ReadonlyArray<{id:Tab;label:string}>=[
  {id:'main',label:'Основное'},
  {id:'files',label:'Файлы'},
  {id:'people',label:'Участники'},
  {id:'rules',label:'Правила'},
]
const router=useRouter()
const route=useRoute()
async function openCameraSettings():Promise<void>{
  const target=router.resolve({path:'/camera',query:{settings:'1'}})
  const end=dockTabMemory.beginSwitch(route,target)
  try{await router.push(target.fullPath)}finally{end()}
}
const assignmentId=computed(()=>String(route.params.assignmentId??''))
const tabLease=dockTabMemory.lease()
const suspended=dockTabMemory.take(tabLease,'assignmentEdit')
let suspendedEdit=suspended&&suspended.route===route.fullPath&&suspended.assignmentId===assignmentId.value?suspended:undefined
const restoringDraft=ref(!!suspendedEdit)
function requestedTab():Tab{return route.query.tab==='rules'?'rules':'main'}
const activeTab=ref<Tab>(suspendedEdit?'main':requestedTab())
const draft=reactive<EditorDraft>(blankEditorDraft())
const replacementAvailable=ref(false),retentionDeletionAvailable=ref(false)
watch(activeSession,async(session,_,cleanup)=>{
  let canceled=false;cleanup(()=>{canceled=true})
  replacementAvailable.value=false;retentionDeletionAvailable.value=false
  if(!session?.online)return
  try{const [value,deletion]=await Promise.all([ownerPhotoReplacementAvailable(),ownerRetentionDeletionAvailable()]);if(!canceled){replacementAvailable.value=value;retentionDeletionAvailable.value=deletion}}catch{/* disabled until checked */}
},{immediate:true})
watch([()=>draft.allowEdit,()=>draft.photo],([allowed,photo])=>{if(!allowed||!photo)draft.replaceOriginal=false})
const scheduleDraft=reactive<ScheduleEditorDraft>({
  startsAt:'',endsAt:'',blockBeforeStart:true,blockAfterEnd:false,
})
const retentionDraft=reactive<RetentionDraft>({
  filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:'',deleteOriginals:false,
})
const publicPolicy=ref(defaultAssignmentPublicPolicy())
const previewBaseline=ref('')
const previewRevision=ref(0)
const previewHash=ref(ZERO_POLICY_HASH)
const previewPending=ref(false)
const previewLoading=ref(false)
const previewError=ref('')
const previewNotice=ref('')
const ceilingFields=ref<PreviewFields>(emptyPreviewFields())
const ceilingBaseline=ref('')
const ceilingRevision=ref(0)
const ceilingState=ref<CeilingDraftState>('none')
const ceilingLoading=ref(false)
const ceilingError=ref('')
const ceilingNotice=ref('')
const ceilingFieldLabels:Record<PreviewField,string>={
  description:'Описание',capturedAt:'Дата съёмки',
  updatedAt:'Дата изменения',tags:'Теги',
  authorTeam:'Автор / команда',gps:'GPS',
  metadata:'Технические метаданные',
}
const listing=ref<AssignmentListing|null>(null)
const title=ref('')
const instructions=ref('')
const photoInstructions=ref('')
const videoInstructions=ref('')
const audioInstructions=ref('')
const teamId=ref<string|null>(null)
const teamInEnvelope=ref(false)
const presetInEnvelope=ref(false)
const cameraPreset=ref<AssignmentCameraPreset|null>(null)
const loadState=ref<'loading'|'offline'|'fresh'|'missing'>('loading')
const busy=ref(false)
const pending=ref(false)
const pendingSaveIds=ref<string[]>([])
const partialSave=ref(false)
let syncing=false
let refreshAfterSave=false
const error=ref('')
const notice=ref('')
const baseline=ref('')
const baselineRevision=ref<number|null>(null)
const baselinePrivateRevision=ref<number|null>(null)
const baselineText=ref('')
const baselineSchedule=ref('')
const baselineScheduleRevision=ref<number|null>(null)
const baselineRetention=ref('')
const baselineRetentionRevision=ref<number|null>(null)
const participants=ref<AssignmentParticipant[]>([])
const rosterStatus=ref<'idle'|'loading'|'ready'|'offline'|'error'>('idle')
const rosterError=ref('')
const confirmedContacts=ref<ConfirmedContact[]>([])
const contactsLoading=ref(false)
const contactsError=ref('')
const peerId=ref(''),inviteRole=ref<'contributor'|'viewer'|'curator'>('contributor')
const peerFingerprint=ref('')
const peerConfirmed=ref(false)
const peerAgreed=ref(false)
let run=0
function privateForm():PrivateAssignmentV2|PrivateAssignmentV3|PrivateAssignmentV4{
  const data={
    title:title.value.trim(),instructions:instructions.value,
    photoInstructions:photoInstructions.value,videoInstructions:videoInstructions.value,
    audioInstructions:audioInstructions.value,
  }
  if(cameraPreset.value||presetInEnvelope.value)
    return {version:4,...data,teamId:teamId.value,cameraPreset:cameraPreset.value?{...cameraPreset.value}:null}
  return teamId.value||teamInEnvelope.value
    ?{version:3,...data,teamId:teamId.value}
    :{version:2,...data}
}
function applyPrivate(value:PrivateAssignment):void{
  const next=upgradePrivateAssignment(value)
  title.value=next.title;instructions.value=next.instructions
  photoInstructions.value=next.photoInstructions
  videoInstructions.value=next.videoInstructions
  audioInstructions.value=next.audioInstructions
  teamInEnvelope.value=next.version===3||next.version===4
  teamId.value=next.version===3||next.version===4?next.teamId:null
  presetInEnvelope.value=next.version===4
  cameraPreset.value=next.version===4?next.cameraPreset:null
  baselineText.value=JSON.stringify(privateForm())
}
function clearPrivate():void{
  title.value='';instructions.value='';photoInstructions.value=''
  videoInstructions.value='';audioInstructions.value=''
  teamInEnvelope.value=false
  teamId.value=null
  presetInEnvelope.value=false;cameraPreset.value=null
}
const dirtyPreview=computed(()=>!!previewBaseline.value
  &&JSON.stringify(publicPolicy.value)!==previewBaseline.value)
const dirtyCeiling=computed(()=>!!ceilingBaseline.value
  &&JSON.stringify(ceilingFields.value)!==ceilingBaseline.value)
const previewEditable=computed(()=>editable.value&&!!previewBaseline.value
  &&!previewLoading.value&&!previewPending.value)
const dirtyPolicy=computed(()=>!!baseline.value&&(JSON.stringify(draft)!==baseline.value
  ||categoriesEnabled.value!==!!draft.photoCategories.trim()
  ||tagsEnabled.value!==!!draft.photoTags.trim()))
const dirtyText=computed(()=>!!baselineText.value&&JSON.stringify(privateForm())!==baselineText.value)
const dirtySchedule=computed(()=>!!baselineSchedule.value
  &&(JSON.stringify(scheduleDraft)!==baselineSchedule.value
    ||hasFinish.value!==!!scheduleDraft.endsAt))
const dirtyRetention=computed(()=>!!baselineRetention.value
  &&JSON.stringify(retentionDraft)!==baselineRetention.value)
const dirty=computed(()=>dirtyPolicy.value||dirtyText.value
  ||dirtySchedule.value||dirtyRetention.value)
const owner=computed(()=>!!activeSession.value&&listing.value?.ownerAccountId===activeSession.value.accountId)
const editable=computed(()=>owner.value&&listing.value?.state==='active'
  &&!pending.value&&!busy.value&&!restoringDraft.value)
const editorStatus=computed(()=>{
  if(restoringDraft.value)return 'Проверяем актуальность сохранённого черновика…'
  if(!listing.value){
    return loadState.value==='loading'?'Загружаем сохранённое задание…'
      :'Задание недоступно. Проверьте аккаунт и обновите.'
  }
  if(listing.value.state==='finished')return 'Задание завершено. Чтобы изменить его, сначала возобновите его в списке заданий.'
  if(pending.value)return 'Изменения ожидают подтверждения сервера.'
  return ''
})
function sameIdentity(a:typeof activeSession.value,b:typeof activeSession.value):boolean{
  return sameSessionDevice(a,b)
}
function fail(e:unknown):string{return e instanceof Error?e.message:'assignment.editor_error'}
function resetPreview():void{
  publicPolicy.value=defaultAssignmentPublicPolicy()
  previewBaseline.value=''
  previewRevision.value=0
  previewHash.value=ZERO_POLICY_HASH
  previewPending.value=false
  previewError.value='';previewNotice.value=''
}
function resetCeiling():void{
  ceilingFields.value=emptyPreviewFields()
  ceilingBaseline.value=''
  ceilingRevision.value=0
  ceilingState.value='none'
  ceilingError.value='';ceilingNotice.value=''
}
async function loadPreview():Promise<void>{
  const item=listing.value,session=activeSession.value
  if(!item||!session||item.ownerAccountId!==session.accountId
    ||previewLoading.value||dirtyPreview.value)return
  previewLoading.value=true
  previewError.value=''
  try{
    const next=await readPublicPolicyDraft('assignment',item.assignmentId)
    if(!sameIdentity(activeSession.value,session)||listing.value?.assignmentId!==item.assignmentId)return
    publicPolicy.value=next.contract
      ?{enabled:next.contract.enabled,fields:{...next.contract.fields}}:defaultAssignmentPublicPolicy()
    previewBaseline.value=JSON.stringify(publicPolicy.value)
    previewRevision.value=next.contract?.revision??0
    previewHash.value=next.hash
    previewPending.value=next.pending
  }catch(e){
    if(sameIdentity(activeSession.value,session))
      previewError.value='Не удалось загрузить правила Public Card.'
  }finally{previewLoading.value=false}
}
async function savePreview():Promise<void>{
  const item=listing.value,session=activeSession.value
  if(!item||!session||!previewEditable.value)return
  previewLoading.value=true
  previewError.value='';previewNotice.value=''
  try{
    const id=await queuePublicPolicy('assignment',item.assignmentId,publicPolicy.value,
      previewRevision.value,previewHash.value)
    await flushAssignmentOutbox()
    if(!sameIdentity(activeSession.value,session)||listing.value?.assignmentId!==item.assignmentId)return
    const result=(await listAssignmentOperations()).find(op=>op.id===id)
    if(result?.state==='conflict'){
      previewError.value='Правила изменились или недоступны. Обновите задание перед сохранением.'
      return
    }
    previewBaseline.value=JSON.stringify(publicPolicy.value)
    previewPending.value=result?.state!=='sent'
    previewNotice.value=previewPending.value?'Правила ожидают синхронизации.':'Правила Public Card сохранены.'
  }catch{if(sameIdentity(activeSession.value,session))
    previewError.value='Не удалось сохранить правила Public Card.'}
  finally{previewLoading.value=false}
  await loadPreview()
}
async function loadCeiling():Promise<void>{
  const item=listing.value,session=activeSession.value
  if(!item||!session||item.ownerAccountId!==session.accountId
    ||ceilingLoading.value||dirtyCeiling.value)return
  ceilingLoading.value=true
  ceilingError.value=''
  try{
    if(session.online&&navigator.onLine)await flushAssignmentPreviewCeilings()
    const next=await loadAssignmentPreviewCeiling(item)
    if(!sameIdentity(activeSession.value,session)
      ||listing.value?.assignmentId!==item.assignmentId)return
    ceilingFields.value=next.contract
      ?{...next.contract.fields}:emptyPreviewFields()
    ceilingBaseline.value=JSON.stringify(ceilingFields.value)
    ceilingRevision.value=next.contract?.toRevision??0
    ceilingState.value=next.state
  }catch(e){
    if(sameIdentity(activeSession.value,session))ceilingError.value=fail(e)
  }finally{ceilingLoading.value=false}
}
async function saveCeiling():Promise<void>{
  const item=listing.value,session=activeSession.value
  if(!item||!session||ceilingLoading.value||!editable.value
    ||ceilingState.value==='queued'||ceilingState.value==='retry'
    ||ceilingState.value==='conflict')return
  ceilingLoading.value=true;ceilingError.value='';ceilingNotice.value=''
  try{
    const revision=await queueAssignmentPreviewCeiling(item,ceilingFields.value)
    await flushAssignmentPreviewCeilings()
    if(!sameIdentity(activeSession.value,session)
      ||listing.value?.assignmentId!==item.assignmentId)return
    ceilingRevision.value=revision
    ceilingState.value=await assignmentPreviewCeilingState(item.assignmentId)
    ceilingBaseline.value=JSON.stringify(ceilingFields.value)
    ceilingNotice.value=ceilingState.value==='sent'
      ?'Подписанный черновик потолка задания сохранён. Публичный доступ выключен.'
      :'Подписанный черновик ожидает синхронизации. Публичный доступ выключен.'
  }catch(e){if(sameIdentity(activeSession.value,session))ceilingError.value=fail(e)}
  finally{ceilingLoading.value=false}
}
function updateCeilingField(field:PreviewField,event:Event):void{
  ceilingFields.value={
    ...ceilingFields.value,[field]:(event.target as HTMLInputElement).checked,
  }
}
function apply(row:AssignmentListing):void{
  const values=editorDraftFromListing(row)
  Object.assign(draft,values)
  categoriesEnabled.value=!!values.photoCategories
  tagsEnabled.value=!!values.photoTags
  descriptionEnabled.value=values.photoDescriptionMin>0
  baseline.value=JSON.stringify(values)
  baselineRevision.value=row.policyRevision
  listing.value=row
}
function applySchedule(row:AssignmentListing):void{
  const form=scheduleDraftFromListing(row)
  Object.assign(scheduleDraft,form)
  hasFinish.value=!!form.endsAt
  baselineSchedule.value=JSON.stringify(form)
  baselineScheduleRevision.value=row.scheduleRevision??1
}
function applyRetention(row:AssignmentListing):void{
  const values=retentionDraftFromListing(row)
  Object.assign(retentionDraft,values)
  baselineRetention.value=JSON.stringify(retentionDraft)
  baselineRetentionRevision.value=row.retentionRevision??1
}
async function fromRow(row:AssignmentListing,session:NonNullable<typeof activeSession.value>,
  generation:number,cachedOnly=false):Promise<void>{
  await verifySignedAssignmentPolicy(row,cachedOnly)
  if(!sameIdentity(activeSession.value,session)||run!==generation)return
  if(row.ownerAccountId!==session.accountId)throw Error('assignment.owner_required')
  const decrypted=await openOwnerAssignment(session.pkg,row.assignmentId,
    row.privateEnvelope,effectiveAssignmentEnvelope(row))
  if(!sameIdentity(activeSession.value,session)||run!==generation)return
  const operations=await listAssignmentOperations()
  if(!sameIdentity(activeSession.value,session)||run!==generation)return
  if(!cachedOnly&&pendingSaveIds.value.length){
    const saved=pendingSaveIds.value.map(id=>operations.find(op=>op.id===id))
    if(saved.every(op=>op?.state==='sent')){
      pendingSaveIds.value=[]
      if(partialSave.value){
        notice.value='Часть независимых изменений принята, остальные требуют сверки.'
        partialSave.value=false
      }else{
        baseline.value='';baselineText.value='';baselineSchedule.value='';baselineRetention.value=''
        notice.value='Изменение подписано и принято сервером.'
      }
    }else if(saved.some(op=>op?.state==='conflict')){
      pendingSaveIds.value=[];partialSave.value=false
      notice.value='Сервер отклонил часть правок. Перечитайте задание перед повторным сохранением.'
    }
  }
  pending.value=operations.some(op=>{
    if(!['policy','private','schedule','retention'].includes(op.kind)
      ||!['queued','retry'].includes(op.state))return false
    try{return (JSON.parse(op.contract) as {assignmentId?:string}).assignmentId===row.assignmentId}
    catch{return false}
  })
  if(dirty.value&&(baselineRevision.value!==row.policyRevision
    ||baselinePrivateRevision.value!==(row.privateRevision??1)
    ||baselineScheduleRevision.value!==(row.scheduleRevision??1)
    ||baselineRetentionRevision.value!==(row.retentionRevision??1))){
    notice.value='Подписанная версия изменилась. Отмените локальные правки и обновите перед сохранением.'
    return
  }
  if(!dirtyPolicy.value)apply(row)
  if(!dirtySchedule.value)applySchedule(row)
  if(!dirtyRetention.value)applyRetention(row)
  if(!dirtyText.value){
    applyPrivate(decrypted)
    baselinePrivateRevision.value=row.privateRevision??1
  }
}
async function refreshConfirmedContacts(
  id=assignmentId.value,session=activeSession.value,generation=run,
):Promise<void>{
  confirmedContacts.value=[]
  contactsError.value=''
  if(!session||!owner.value)return
  contactsLoading.value=true
  try{
    // The local list is account-encrypted and every entry is checked against
    // its independently pinned peer. It is display-only, never an ACL source.
    const [rows,blocked]=await Promise.all([listConfirmedContacts(),listLocallyBlockedPeers()])
    if(!sameIdentity(session,activeSession.value)||generation!==run
      ||assignmentId.value!==id)return
    confirmedContacts.value=excludeLocallyBlockedContacts(rows,blocked)
  }catch(e){
    if(sameIdentity(session,activeSession.value)&&generation===run)
      contactsError.value=fail(e)
  }finally{
    if(sameIdentity(session,activeSession.value)&&generation===run)
      contactsLoading.value=false
  }
}
async function refreshRoster(
  id=assignmentId.value,session=activeSession.value,generation=run,
):Promise<void>{
  participants.value=[]
  rosterError.value=''
  if(!session||!session.online||!navigator.onLine){
    rosterStatus.value='offline'
    return
  }
  rosterStatus.value='loading'
  try{
    const fresh=await listAssignmentParticipants(id)
    if(!sameIdentity(session,activeSession.value)||generation!==run
      ||assignmentId.value!==id)return
    participants.value=fresh;rosterStatus.value='ready'
  }catch(e){
    if(!sameIdentity(session,activeSession.value)||generation!==run)return
    rosterStatus.value='error';rosterError.value=fail(e)
  }
}
function captureDraft():AssignmentEditDraft{
  return {route:route.fullPath,assignmentId:assignmentId.value,tab:activeTab.value,
    policy:{...draft},schedule:{...scheduleDraft},retention:{...retentionDraft},
    privateForm:{...privateForm(),title:title.value},publicPolicy:{...publicPolicy.value,fields:{...publicPolicy.value.fields}},
    policyRevision:baselineRevision.value,privateRevision:baselinePrivateRevision.value,
    scheduleRevision:baselineScheduleRevision.value,retentionRevision:baselineRetentionRevision.value,
    previewBaseline:previewBaseline.value,previewRevision:previewRevision.value,previewHash:previewHash.value,
    hasFinish:hasFinish.value,categoriesEnabled:categoriesEnabled.value,tagsEnabled:tagsEnabled.value,descriptionEnabled:descriptionEnabled.value,
    scrollTop:dockScrollTop()}
}
async function restoreDraft(generation:number,session:typeof activeSession.value):Promise<void>{
  const state=suspendedEdit
  if(!state)return
  const current=()=>run===generation&&sameIdentity(session,activeSession.value)&&dockTabMemory.valid(tabLease)&&route.fullPath===state.route
  if(!current())return
  if(state.previewBaseline)await loadPreview()
  if(!current())return
  suspendedEdit=undefined;restoringDraft.value=false
  const matches=owner.value&&listing.value?.state==='active'&&!pending.value
    &&baselineRevision.value===state.policyRevision&&baselinePrivateRevision.value===state.privateRevision
    &&baselineScheduleRevision.value===state.scheduleRevision&&baselineRetentionRevision.value===state.retentionRevision
    &&(!state.previewBaseline||(!previewPending.value&&previewBaseline.value===state.previewBaseline
      &&previewRevision.value===state.previewRevision&&previewHash.value===state.previewHash))
  if(!matches){
    notice.value='Версия задания или правила доступа изменились. Несохранённый черновик не применён.'
    activeTab.value=requestedTab()
    return
  }
  Object.assign(draft,state.policy);Object.assign(scheduleDraft,state.schedule);Object.assign(retentionDraft,state.retention)
  // applyPrivate establishes a baseline, so restore raw fields without changing
  // the verified baseline used by the existing signed revision guards.
  title.value=state.privateForm.title;instructions.value=state.privateForm.instructions
  photoInstructions.value=state.privateForm.photoInstructions;videoInstructions.value=state.privateForm.videoInstructions
  audioInstructions.value=state.privateForm.audioInstructions
  teamInEnvelope.value=state.privateForm.version===3||state.privateForm.version===4;teamId.value=state.privateForm.version===3||state.privateForm.version===4?state.privateForm.teamId:null
  presetInEnvelope.value=state.privateForm.version===4;cameraPreset.value=state.privateForm.version===4?state.privateForm.cameraPreset:null
  hasFinish.value=state.hasFinish;categoriesEnabled.value=state.categoriesEnabled;tagsEnabled.value=state.tagsEnabled;descriptionEnabled.value=state.descriptionEnabled
  if(state.previewBaseline)publicPolicy.value=state.publicPolicy
  activeTab.value=state.tab
  await nextTick()
  if(current())restoreDockScroll(state.scrollTop)
}
async function refresh():Promise<void>{
  const generation=++run
  const session=activeSession.value
  participants.value=[];rosterStatus.value='idle';rosterError.value=''
  confirmedContacts.value=[];contactsError.value='';contactsLoading.value=false
  error.value=''
  if(!session){listing.value=null;loadState.value='missing';return}
  const id=assignmentId.value
  const cached=await getCachedAssignmentForEdit(id).catch(()=>undefined)
  if(!sameIdentity(session,activeSession.value)||run!==generation)return
  if(cached){
    loadState.value='offline'
    try{await fromRow(cached,session,generation,true)}
    catch(e){error.value=fail(e)}
  }
  if(!session.online||!navigator.onLine){
    // Restored warm-offline accounts cannot authenticate live roster states.
    rosterStatus.value='offline'
    if(cached&&activeTab.value==='rules'){
      void loadPreview();void loadCeiling()
    }
    if(!cached)loadState.value='missing'
    await restoreDraft(generation,session)
    return
  }
  try{
    const latest=await getServerAssignmentForEdit(id)
    if(!sameIdentity(session,activeSession.value)||run!==generation)return
    await fromRow(latest,session,generation)
    if(run===generation){
      loadState.value='fresh'
      await restoreDraft(generation,session)
      if(run!==generation)return
      if(activeTab.value==='rules'){
        void loadPreview();void loadCeiling()
      }
      if(activeTab.value==='people'){
        void refreshRoster(id,session,generation)
        void refreshConfirmedContacts(id,session,generation)
      }
    }
  }catch(e){
    if(run===generation&&sameIdentity(session,activeSession.value)){
      if(fail(e)==='api.http_404'||fail(e)==='api.http_403'){
        listing.value=null
        clearPrivate()
      }
      if(!listing.value)loadState.value='missing'
      error.value=fail(e)
      // Keep the pending snapshot in this active editor for a retry when
      // the server is temporarily unavailable; do not apply unverified edits.
      if(suspendedEdit&&(fail(e)==='api.http_404'||fail(e)==='api.http_403')){
        suspendedEdit=undefined;restoringDraft.value=false
      }
    }
  }
}
async function undo():Promise<void>{
  const row=listing.value,session=activeSession.value
  if(!row||!session)return
  try{
    const data=await openOwnerAssignment(session.pkg,row.assignmentId,
      row.privateEnvelope,effectiveAssignmentEnvelope(row))
    if(!sameIdentity(session,activeSession.value))throw Error('identity.changed')
    apply(row)
    applySchedule(row)
    applyRetention(row)
    applyPrivate(data)
    if(previewBaseline.value)publicPolicy.value=JSON.parse(previewBaseline.value) as PublicPolicyDraft
    baselinePrivateRevision.value=row.privateRevision??1
    error.value='';notice.value=''
  }catch(e){error.value=fail(e)}
}
async function save():Promise<void>{
  if(!editable.value||!dirty.value||!listing.value)return
  const session=activeSession.value
  if(!session)return
  busy.value=true;error.value='';notice.value='';partialSave.value=false
  try{
    if(hasFinish.value&&!scheduleDraft.endsAt)throw Error('Укажите дату окончания')
    if(categoriesEnabled.value&&!draft.photoCategories.trim())throw Error('Укажите разрешённые категории')
    if(tagsEnabled.value&&!draft.photoTags.trim())throw Error('Укажите обязательные теги')
    if(descriptionEnabled.value&&(!Number.isInteger(draft.photoDescriptionMin)
      ||draft.photoDescriptionMin<1||draft.photoDescriptionMin>4000))
      throw Error('Проверьте минимальную длину описания')
    // Online freshness: prevent a stale editor from silently overwriting
    // a newer, independently owner-signed policy revision.
    if(activeSession.value?.online&&navigator.onLine){
      const fresh=await getServerAssignmentForEdit(assignmentId.value)
      if(fresh.policyRevision!==baselineRevision.value
        ||(fresh.privateRevision??1)!==baselinePrivateRevision.value
        ||(fresh.scheduleRevision??1)!==baselineScheduleRevision.value
        ||(fresh.retentionRevision??1)!==baselineRetentionRevision.value)
        throw Error('assignment.editor_revision_changed')
    }else if(listing.value.policyRevision!==baselineRevision.value
      ||(listing.value.privateRevision??1)!==baselinePrivateRevision.value
      ||(listing.value.scheduleRevision??1)!==baselineScheduleRevision.value
      ||(listing.value.retentionRevision??1)!==baselineRetentionRevision.value)
      throw Error('assignment.editor_revision_changed')
    if(!sameIdentity(session,activeSession.value))throw Error('identity.changed')
    const oldPolicy=editorDraftFromListing(listing.value)
    const policy=dirtyPolicy.value?buildEditorPolicy(draft,oldPolicy):null
    if(policy?.replaceOriginal&&!oldPolicy.replaceOriginal&&activeSession.value?.online&&navigator.onLine
      &&!replacementAvailable.value)throw Error('assignment.replacement_disabled')
    const text=dirtyText.value?privateForm():null
    // Validate all changed representations before persisting signed operations.
    const previousSchedule=signedAssignmentSchedule(listing.value)
    const schedule=dirtySchedule.value
      ?buildEditorSchedule(scheduleDraft,previousSchedule)
      :null
    const previousRetention=signedAssignmentRetention(listing.value)
    const retention=dirtyRetention.value
      ?buildEditorRetention(retentionDraft,previousRetention,
        (schedule??previousSchedule).endsAt)
      :null
    if(retention?.deleteOriginals&&(!previousRetention.deleteOriginals||retention.assignmentAccessUntil!==previousRetention.assignmentAccessUntil)){
      if(!retentionDeletionAvailable.value)throw Error('assignment.retention_deletion_disabled')
      if(!window.confirm(t('После указанного срока собственные файлы без зависимостей будут необратимо удалены. Продолжить?')))return
    }
    const effectiveRetention=retention??previousRetention
    const desiredEnd=(schedule??previousSchedule).endsAt
    if(desiredEnd!==null
      &&[effectiveRetention.filesAccessUntil,
        effectiveRetention.assignmentAccessUntil].some(d=>d!==null&&d<desiredEnd))
      throw Error('assignment.retention_before_schedule_end')
    // The two independent contracts are not atomic. Select the only safe
    // order if an old deadline would invalidate the new schedule. If the
    // combined change requires an unavailable atomic swap, fail closed.
    const retentionFirst=!!schedule&&!!retention
      &&[previousRetention.filesAccessUntil,
        previousRetention.assignmentAccessUntil].some(d=>
          d!==null&&schedule.endsAt!==null&&d<schedule.endsAt)
    if(retentionFirst&&previousSchedule.endsAt!==null
      &&[retention!.filesAccessUntil,retention!.assignmentAccessUntil]
        .some(d=>d!==null&&d<previousSchedule.endsAt!))
      throw Error('assignment.schedule_retention_change_needs_two_steps')
    if(text&&(!text.title||text.title.length>120||text.instructions.length>4000
      ||[text.photoInstructions,text.videoInstructions,text.audioInstructions]
        .some(v=>v.length>2000)))
      throw Error('assignment.invalid_text')
    const ids:string[]=[]
    try{
      if(policy)ids.push(await queueAssignmentPolicyChange(assignmentId.value,policy))
      if(text)ids.push(await queueAssignmentPrivateTextChange(assignmentId.value,text))
      if(retentionFirst&&retention)
        ids.push(await queueAssignmentRetentionChange(assignmentId.value,retention))
      if(schedule)ids.push(await queueAssignmentScheduleChange(assignmentId.value,schedule))
      if(!retentionFirst&&retention)
        ids.push(await queueAssignmentRetentionChange(assignmentId.value,retention))
    }catch(e){
      // Partial dual-event signing never becomes an invisible failure.
      if(ids.length){pendingSaveIds.value=ids;pending.value=true;partialSave.value=true}
      throw e
    }
    pendingSaveIds.value=ids
    pending.value=ids.length>0
    notice.value='Подписанное изменение сохранено локально в зашифрованной очереди.'
    if(activeSession.value?.online&&navigator.onLine){
      await flushAssignmentOutbox()
      if(!sameIdentity(session,activeSession.value))throw Error('identity.changed')
      const ops=await listAssignmentOperations()
      const results=ids.map(id=>ops.find(x=>x.id===id))
      const rejected=results.filter(op=>op?.state==='conflict')
      if(rejected.length){
        // A terminal 403/409/410/422 is NOT an upload in progress. Keep
        // local user edits for explicit reconciliation; never fake success.
        pending.value=false
        pendingSaveIds.value=[]
        error.value='Сервер отклонил подписанное изменение: '
          +rejected.map(op=>op?.lastError??'assignment.conflict').join(', ')
          +'. Обновите подписанную версию и проверьте изменения.'
        notice.value=results.some(op=>op?.state==='sent')
          ?'Часть независимых изменений принята, остальные требуют сверки.'
          :'Ни одно отклонённое изменение не принято сервером.'
      }else if(results.every(op=>op?.state==='sent')){
        notice.value='Изменение подписано и принято сервером.'
        pending.value=false
        pendingSaveIds.value=[]
        baseline.value='';baselineText.value='';baselineSchedule.value=''
        baselineRetention.value=''
        await refresh()
      }else{
        notice.value='Подписанное изменение ожидает подтверждения сервера.'
      }
    }
  }catch(e){error.value=fail(e)}
  finally{busy.value=false}
}
function peerReset():void{peerFingerprint.value='';peerConfirmed.value=false;peerAgreed.value=false}
async function selectConfirmedContact(id:string):Promise<void>{
  if(!owner.value||busy.value)return
  const contact=confirmedContacts.value.find(x=>x.peerAccountId===id)
  if(!contact)throw Error('contacts.not_found')
  // Selecting a local address-book row NEVER sends an invitation. Always
  // re-run the signed-directory/pin check in the existing invitation flow.
  peerId.value=id
  peerReset()
  const session=activeSession.value,generation=run
  await peerInspect()
  if(!sameIdentity(session,activeSession.value)||generation!==run
    ||peerId.value!==id)return
  if(peerFingerprint.value&&peerFingerprint.value!==contact.safetyFingerprint){
    peerReset()
    error.value='contacts.trusted_key_changed'
    return
  }
  if(peerConfirmed.value)
    notice.value='Контакт выбран, ключ подтверждён. Приглашение ещё не отправлено.'
}
async function peerInspect():Promise<void>{
  if(!owner.value)return
  busy.value=true;error.value='';notice.value=''
  const session=activeSession.value,generation=run
  try{
    const id=peerId.value.trim().toLowerCase()
    if(id===session?.accountId)throw Error('assignment.cannot_invite_self')
    const {directory,confirmed}=await inspectPeer(id)
    if(!sameIdentity(session,activeSession.value)||generation!==run
      ||peerId.value.trim().toLowerCase()!==id)return
    peerId.value=id
    peerFingerprint.value=directory.safetyFingerprint
    peerConfirmed.value=confirmed
    peerAgreed.value=false
  }catch(e){peerReset();error.value=fail(e)}
  finally{busy.value=false}
}
async function peerApprove():Promise<void>{
  if(!peerFingerprint.value||!peerAgreed.value)return
  busy.value=true;error.value=''
  try{
    await confirmPeer(peerId.value,peerFingerprint.value)
    peerConfirmed.value=true
    notice.value='Отпечаток независимо подтверждён на этом устройстве.'
  }catch(e){error.value=fail(e)}
  finally{busy.value=false}
}
async function invite():Promise<void>{
  if(!owner.value||!peerConfirmed.value||!listing.value)return
  busy.value=true;error.value=''
  try{
    const id=await queueAssignmentInvitation(assignmentId.value,peerId.value,inviteRole.value)
    notice.value='Подписанное приглашение в очереди: '+id.slice(0,8)
    if(activeSession.value?.online&&navigator.onLine){
      await flushAssignmentOutbox()
      void refreshRoster()
    }
    peerReset()
  }catch(e){error.value=fail(e)}
  finally{busy.value=false}
}
async function removeMember(person:AssignmentParticipant):Promise<void>{
  if(!owner.value||busy.value||rosterStatus.value!=='ready'
    ||!['pending','accepted'].includes(person.state))return
  // Revocation immediately stops assignment grants; it does NOT delete the
  // contributor's personal files. Re-invitation requires a future protocol.
  if(!window.confirm(t('Исключить участника из задания? Доступ по разрешениям задания будет закрыт. Для возвращения потребуется новое приглашение.')))return
  busy.value=true;error.value='';notice.value=''
  const session=activeSession.value,generation=run
  try{
    const operationId=await queueAssignmentMemberRemoval(
      assignmentId.value,person)
    let accepted=false
    if(session?.online&&navigator.onLine){
      await flushAssignmentOutbox()
      const ops=await listAssignmentOperations()
      accepted=ops.some(op=>op.kind==='remove-member'&&op.state==='sent'
        &&(JSON.parse(op.contract) as {operationId?:string}).operationId===operationId)
    }
    if(!sameIdentity(session,activeSession.value)||generation!==run)return
    if(accepted){
      await refreshRoster()
      notice.value='Исключение подписано и принято сервером. Права задания отозваны.'
    }else{
      notice.value='Исключение подписано и сохранено в очереди. Пока сервер его не примет, права не изменятся.'
    }
  }catch(e){error.value=fail(e)}
  finally{busy.value=false}
}
function keyTab(e:KeyboardEvent):void{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return
  e.preventDefault()
  const index=tabs.findIndex(t=>t.id===activeTab.value)
  const next=e.key==='Home'?0:e.key==='End'?tabs.length-1
    :(index+(e.key==='ArrowRight'?1:tabs.length-1))%tabs.length
  activeTab.value=tabs[next]!.id
  const buttons=document.querySelectorAll<HTMLButtonElement>('.fieldwork-editor-tabs [role="tab"]')
  buttons[next]?.focus()
}
onBeforeRouteLeave((to,from)=>{
  if(busy.value||previewLoading.value&&dirtyPreview.value
    ||ceilingLoading.value&&dirtyCeiling.value)return false
  if(dockTabMemory.valid(tabLease)&&dockTabMemory.isSwitch(from,to)){
    if(dirtyCeiling.value)return false
    if(suspendedEdit)dockTabMemory.save(tabLease,'assignmentEdit',suspendedEdit)
    else if(listing.value&&!pending.value)dockTabMemory.save(tabLease,'assignmentEdit',captureDraft())
    return true
  }
  dockTabMemory.take(tabLease,'assignmentEdit')
  if(suspendedEdit)return window.confirm(t('Отменить несохранённые изменения задания?'))
  if((dirty.value||dirtyPreview.value||dirtyCeiling.value)&&!pending.value)
    return window.confirm(t('Отменить несохранённые изменения задания?'))
})
watch(activeSession,(next,previous)=>{
  if(!sameIdentity(next,previous)){
    ++run
    suspendedEdit=undefined;restoringDraft.value=false
    listing.value=null;clearPrivate()
    pending.value=false;pendingSaveIds.value=[];partialSave.value=false;refreshAfterSave=false
    baseline.value='';baselineRevision.value=null
    baselineText.value='';baselinePrivateRevision.value=null
  baselineSchedule.value='';baselineScheduleRevision.value=null
  baselineRetention.value='';baselineRetentionRevision.value=null
    Object.assign(draft,blankEditorDraft())
    Object.assign(scheduleDraft,{
      startsAt:'',endsAt:'',blockBeforeStart:true,blockAfterEnd:false,
    })
    Object.assign(retentionDraft,{
      filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:'',deleteOriginals:false,
    })
    peerReset()
    resetPreview()
    resetCeiling()
    confirmedContacts.value=[];contactsError.value=''
    loadState.value='loading'
    void refresh()
  }else if(next?.online&&!previous?.online){
    // Session proof may complete AFTER editor's first offline render.
    // A same-identity offline→online transition must refresh live roster.
    // Never discard local edits merely because network auth recovered.
    if(busy.value)refreshAfterSave=true
    else void syncEditor()
  }
})
watch(assignmentId,()=>{
  suspendedEdit=undefined;restoringDraft.value=false
  clearPrivate();listing.value=null
  pending.value=false;pendingSaveIds.value=[];partialSave.value=false;refreshAfterSave=false
  baseline.value='';baselineRevision.value=null
  baselineText.value='';baselinePrivateRevision.value=null
  baselineSchedule.value='';baselineScheduleRevision.value=null
  baselineRetention.value='';baselineRetentionRevision.value=null
  Object.assign(draft,blankEditorDraft())
  Object.assign(scheduleDraft,{
    startsAt:'',endsAt:'',blockBeforeStart:true,blockAfterEnd:false,
  })
  Object.assign(retentionDraft,{
    filesEnabled:false,filesDate:'',assignmentEnabled:false,assignmentDate:'',deleteOriginals:false,
  })
  peerReset()
  resetPreview()
  resetCeiling()
  confirmedContacts.value=[];contactsError.value=''
  activeTab.value=requestedTab();loadState.value='loading'
  void refresh()
})
async function syncEditor():Promise<void>{
  if(busy.value||syncing)return
  const session=activeSession.value,id=assignmentId.value
  if(!session)return
  syncing=true;refreshAfterSave=false
  try{
    // An offline reload can leave a valid local identity without an online session proof.
    if(!navigator.onLine)return
    if(!session.online)await reauthenticate()
    if(!sameIdentity(session,activeSession.value)||assignmentId.value!==id)return
    await flushAssignmentOutbox()
    if(sameIdentity(session,activeSession.value)&&assignmentId.value===id)await refresh()
  }catch(e){if(sameIdentity(session,activeSession.value)&&assignmentId.value===id)error.value=fail(e)}
  finally{syncing=false}
}
const retryPendingOnReconnect=()=>{
  if(!navigator.onLine||document.visibilityState==='hidden')return
  if(pending.value)void syncEditor()
  if(previewPending.value)void flushAssignmentOutbox().then(loadPreview).catch(e=>{previewError.value=fail(e)})
  if(ceilingState.value==='queued'||ceilingState.value==='retry')
    void flushAssignmentPreviewCeilings().then(loadCeiling)
      .catch(e=>{ceilingError.value=fail(e)})
}
onMounted(()=>{
  window.addEventListener('online',retryPendingOnReconnect)
  document.addEventListener('visibilitychange',retryPendingOnReconnect)
  void refresh()
})
watch(activeTab,(next)=>{
  if(next==='people'&&owner.value){
    void refreshRoster()
    void refreshConfirmedContacts()
  }
  if(next==='rules'&&owner.value){
    if(!previewBaseline.value)void loadPreview()
    if(!ceilingBaseline.value)void loadCeiling()
  }
})
watch(()=>scheduleDraft.endsAt,(value)=>{
  if(!value)scheduleDraft.blockAfterEnd=false
})
onUnmounted(()=>{
  ++run;suspendedEdit=undefined;restoringDraft.value=false;clearPrivate();confirmedContacts.value=[]
  baseline.value='';baselineText.value=''
  baselineSchedule.value='';baselineRetention.value=''
  resetPreview()
  resetCeiling()
  window.removeEventListener('online',retryPendingOnReconnect)
  document.removeEventListener('visibilitychange',retryPendingOnReconnect)
})

const memberSheet=ref<AssignmentParticipant|null>(null),ownerSheet=ref(false)
const replacementRole=ref<AssignmentRole>('contributor')
const mayReinvite=computed(()=>!!memberSheet.value&&memberSheet.value.state==='removed'&&!memberSheet.value.reinvited&&!participants.value.some(p=>p.recipientAccountId===memberSheet.value?.recipientAccountId&&p.state!=='removed'))
async function reinviteMember():Promise<void>{
  const person=memberSheet.value,session=activeSession.value,generation=run
  if(!person||!mayReinvite.value||!session?.online||!owner.value||busy.value||rosterStatus.value!=='ready')return
  if(!window.confirm(t('Отправить новое приглашение? Старые разрешения на файлы задания не восстановятся.')))return
  busy.value=true;error.value=''
  try{await reinviteAssignmentMember(assignmentId.value,person,replacementRole.value);if(!sameIdentity(session,activeSession.value)||generation!==run)return
    await refreshRoster();memberSheet.value=null;notice.value=t('Новое приглашение отправлено. Ожидается согласие участника.')
  }catch(e){if(sameIdentity(session,activeSession.value)&&generation===run)error.value=fail(e)}
  finally{if(sameIdentity(session,activeSession.value)&&generation===run)busy.value=false}
}
watch(memberSheet,person=>{if(person)replacementRole.value=person.role})
async function updateMemberRole():Promise<void>{
  const person=memberSheet.value,role=replacementRole.value,session=activeSession.value,generation=run
  if(!person||!owner.value||!session?.online||busy.value||rosterStatus.value!=='ready'||person.role===role)return
  if(!window.confirm(t('Сменить роль? Участнику потребуется повторно принять приглашение. Ранее выданные владельцем разрешения на файлы будут закрыты.')))return
  busy.value=true;error.value='';notice.value=''
  try{
    await changeAssignmentMemberRole(assignmentId.value,person,role)
    if(!sameIdentity(session,activeSession.value)||generation!==run)return
    await refreshRoster();memberSheet.value=null
    notice.value=t('Новая роль подписана. Ожидается согласие участника.')
  }catch(e){if(sameIdentity(session,activeSession.value)&&generation===run)error.value=fail(e)}
  finally{if(sameIdentity(session,activeSession.value)&&generation===run)busy.value=false}
}
const inviteSheet=ref(false)
const teamContributors=ref<string[]>([])
const contactSearch=ref('')
const uninvitedContacts=computed(()=>confirmedContacts.value.filter(contact=>
  !participants.value.some(person=>person.recipientAccountId===contact.peerAccountId)
  &&[contact.alias,contact.peerAccountId].some(value=>
    (value??'').toLocaleLowerCase().includes(contactSearch.value.trim().replace(/^[@#]/,'').toLocaleLowerCase()))))
const teamContacts=computed(()=>uninvitedContacts.value.filter(contact=>teamContributors.value.includes(contact.peerAccountId)))
const otherContacts=computed(()=>uninvitedContacts.value.filter(contact=>!teamContributors.value.includes(contact.peerAccountId)))
watch([inviteSheet,teamId],async ([open,id],_,onCleanup)=>{
  teamContributors.value=[]
  contactSearch.value=''
  const session=activeSession.value
  if(!open||!id||!session?.online||!navigator.onLine)return
  let current=true
  onCleanup(()=>{current=false})
  try{
    const roster=await listOwnerTeamRoster(id)
    if(current&&sameIdentity(session,activeSession.value))
      teamContributors.value=roster.filter(member=>member.state==='accepted'&&member.role==='contributor')
        .map(member=>member.recipientAccountId)
  }catch{
    // The verified contact picker still works if the team roster is unavailable.
  }
})
const photoEnabled=computed(()=>draft.photo),videoEnabled=computed(()=>draft.video),audioEnabled=computed(()=>draft.audio)
const peopleCount=computed(()=>participants.value.filter(p=>p.state!=='removed').length+1)
const hasFinish=ref(false),categoriesEnabled=ref(false),tagsEnabled=ref(false),descriptionEnabled=ref(false)
const filesEnabled=computed(()=>retentionDraft.filesEnabled),assignmentEnabled=computed(()=>retentionDraft.assignmentEnabled)
const finishLabel=computed(()=>{
  const date=scheduleDraft.endsAt||[
    retentionDraft.filesEnabled?retentionDraft.filesDate:'',
    retentionDraft.assignmentEnabled?retentionDraft.assignmentDate:'',
  ].filter(Boolean).sort()[0]
  return date?t('Завершение: ')+new Date(date).toLocaleString(displayedLanguage.value):t('Без срока окончания')
})
watch(hasFinish,v=>{
  if(!v){scheduleDraft.endsAt='';scheduleDraft.blockAfterEnd=false}
})
watch(categoriesEnabled,v=>{if(!v)draft.photoCategories=''})
watch(tagsEnabled,v=>{if(!v)draft.photoTags=''})
watch(descriptionEnabled,v=>{
  if(!v)draft.photoDescriptionMin=0
  else if(draft.photoDescriptionMin===0)draft.photoDescriptionMin=10
})
const resetForm=undo
const submitting=ref(false)
async function submitForm():Promise<void>{
  if(submitting.value||!editable.value)return
  submitting.value=true
  error.value=''
  try{
    if(dirty.value)await save()
    if(!error.value&&!pending.value&&dirtyPreview.value)await savePreview()
  }finally{submitting.value=false}
}
// A proof may finish while Save is busy; that transition cannot be lost.
// Reconcile only pending work, never refresh over an unrelated dirty draft.
watch([busy,submitting,pending,()=>activeSession.value?.online,assignmentOperationStatusVersion],()=>{
  if(!busy.value&&!submitting.value&&!syncing&&activeSession.value?.online&&navigator.onLine
    &&(pending.value||refreshAfterSave))void syncEditor()
})
const editorShellOwner={}
watch([()=>route.path,busy,activeSession,editable,submitting,previewLoading,dirty],()=>{
  if(route.name!=='assignment-edit'){clearAssignmentEditorShellActions(editorShellOwner);return}
  assignmentEditorShellActions.value={
    owner:editorShellOwner,path:route.path,busy:busy.value,
    // Public Card hydration is independent of core assignment changes.
    // Do not toggle the header button off during a real core save click.
    canSave:editable.value&&!submitting.value&&(!previewLoading.value||dirty.value),
    save:()=>{void submitForm()},reset:()=>{void resetForm()},
  }
},{immediate:true})
onUnmounted(()=>clearAssignmentEditorShellActions(editorShellOwner))


</script>
<template>
<section class="approved-assignment-editor app" data-testid="fieldwork-assignment-editor">
<div class="app-main" id="editor-content"><div class="content-inner">
<div v-if="busy||dirty||dirtyPreview||dirtyCeiling" class="editor-heading native-draft-state"><span id="draft-state">{{busy?t('Сохранение…'):t('Есть изменения')}}</span></div>
<div v-if="editorStatus" class="form-section" role="status">
  <p>{{ t(editorStatus) }}</p>
  <button v-if="restoringDraft||pending||(!listing&&loadState!=='loading')" type="button" class="secondary" @click="syncEditor">{{ t('Обновить задание') }}</button>
</div>
<template v-if="listing">
<nav class="editor-tabs fieldwork-editor-tabs" @keydown="keyTab" role="tablist" :aria-label="t('Разделы задания')"><button type="button" role="tab" :class="{selected:activeTab==='main'}" :aria-selected="activeTab==='main'" @click="activeTab='main'">{{ t('Основное') }}</button><button type="button" role="tab" :class="{selected:activeTab==='files'}" :aria-selected="activeTab==='files'" @click="activeTab='files'">{{ t('Файлы') }}</button><button type="button" role="tab" :class="{selected:activeTab==='people'}" :aria-selected="activeTab==='people'" @click="activeTab='people'">{{ t('Участники') }}</button><button type="button" role="tab" :class="{selected:activeTab==='rules'}" :aria-selected="activeTab==='rules'" @click="activeTab='rules'">{{ t('Правила') }}</button></nav>
<section class="tab-pane" data-pane="basics" v-show="activeTab==='main'">
<div class="form-section"><h2>{{ t('Общие данные') }}</h2>
<label class="field">{{ t('Название задания') }}<input name="name" maxlength="80" required v-model="title" :disabled="!editable||busy"></label>
<label class="field">{{ t('Описание и инструкции') }}<textarea name="instructions" maxlength="4000" rows="4" v-model="instructions" :disabled="!editable||busy"></textarea></label>
</div>
<div class="form-section"><h2>{{ t('Период выполнения') }}</h2>
<label class="field">{{ t('Дата начала') }}<input name="startsAt" type="datetime-local" required v-model="scheduleDraft.startsAt" :disabled="!editable||busy"><small class="hint">{{ t('Не раньше текущего времени') }}</small></label>
<label class="rule-row"><span><strong>{{ t('Запретить добавление файлов до начала') }}</strong><small>{{ t('Съёмка и импорт начнутся только с даты начала') }}</small></span><input class="switch" type="checkbox" role="switch" name="blockBefore" v-model="scheduleDraft.blockBeforeStart" :disabled="!editable||busy"></label>
<label class="rule-row"><span><strong>{{ t('Установить дату окончания') }}</strong><small>{{ t('Без срока окончания по умолчанию') }}</small></span><input class="switch" type="checkbox" role="switch" name="hasFinish" v-model="hasFinish" :disabled="!editable||busy"></label>
<div class="nested-block" v-show="hasFinish">
<label class="field">{{ t('Дата окончания') }}<input type="datetime-local" name="finishesAt" v-model="scheduleDraft.endsAt" :disabled="!editable||busy"><small class="hint">{{ t('Не раньше завтрашнего дня и позже даты начала') }}</small></label>
<label class="rule-row"><span><strong>{{ t('Запретить добавление файлов после окончания') }}</strong><small>{{ t('Относится и к съёмке, и к загрузке') }}</small></span><input class="switch" type="checkbox" role="switch" name="blockAfter" v-model="scheduleDraft.blockAfterEnd" :disabled="!editable||busy"></label>
</div></div>
<div class="form-section"><h2>{{ t('Автоматическое прекращение доступа') }}</h2><p class="effective-finish" id="effective-finish" aria-live="polite">{{finishLabel}}</p>
<label class="rule-row"><span><strong>{{ t('Закрыть доступ к файлам задания') }}</strong><small>{{ t('Задаёт срок доступа через задание. Оригиналы хранятся согласно тарифу.') }}</small></span><input class="switch" type="checkbox" role="switch" name="autoFiles" v-model="retentionDraft.filesEnabled" :disabled="!editable||busy"></label>
<div class="nested-block" v-show="filesEnabled"><label class="field">{{ t('Доступ к файлам до') }}<input type="datetime-local" name="removeFilesAt" v-model="retentionDraft.filesDate" :disabled="!editable||busy"><small class="hint">{{ t('Если окончание не задано, эта дата учитывается при расчёте срока завершения.') }}</small></label></div>
<label class="rule-row"><span><strong>{{ t('Закрыть доступ к заданию') }}</strong><small>{{ t('По умолчанию — никогда') }}</small></span><input class="switch" type="checkbox" role="switch" name="autoAssignment" v-model="retentionDraft.assignmentEnabled" :disabled="!editable||busy"></label>
<div class="nested-block" v-show="assignmentEnabled"><label class="field">{{ t('Доступ к заданию до') }}<input type="datetime-local" name="removeAssignmentAt" v-model="retentionDraft.assignmentDate" :disabled="!editable||busy"><small class="hint">{{ t('Если окончание не задано, эта дата учитывается при расчёте срока завершения.') }}</small></label>
<label class="rule-row"><span><strong>{{t('Удалить собственные файлы после окончания доступа к заданию')}}</strong><small>{{t('Только собственные файлы P2 без других зависимостей. Файлы участников и защищённые оригиналы сохраняются.')}}</small></span><input class="switch" type="checkbox" role="switch" name="removeFiles" v-model="retentionDraft.deleteOriginals" :disabled="busy||(!retentionDraft.assignmentEnabled&&!retentionDraft.deleteOriginals)||(!retentionDeletionAvailable&&!retentionDraft.deleteOriginals)||!editable"></label><p v-if="!retentionDeletionAvailable" class="hint">{{t('Автоматическое удаление отключено на сервере.')}}</p><p class="hint">{{ t('Окончание доступа не удаляет личные оригиналы участников.') }}</p>
</div></div>
</section>
<section class="tab-pane" data-pane="camera" v-show="activeTab==='files'">
<div class="form-section"><h2>{{ t('Камера') }}</h2><AssignmentCameraPresetPicker v-model="cameraPreset" :disabled="!editable||busy"/><button class="secondary wide" type="button" @click="openCameraSettings">{{ t('Открыть настройки камеры') }}</button></div>
<div class="form-section" id="media-section"><h2>{{ t('Разрешённые типы файлов') }}</h2><p class="hint">{{ t('Включите допустимые форматы. Количество необязательно: оно влияет только на прогресс, но не ограничивает объём задания.') }}</p>
<div class="media-type" data-type="photo" :class="{off:!photoEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.2"/></svg></span><span><strong>{{ t('Фото') }}</strong><small>{{ t('Фотографии и изображения') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowPhoto" :aria-label="t('Фото')" v-model="draft.photo" :disabled="!editable||busy"></label><div class="media-config" v-show="photoEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно фотографий') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество фото') }}</span><input type="number" name="photoCount" min="1" max="9999" :placeholder="t('Без цели')" v-model="draft.photoGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для фото') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="photoShots" data-testid="editor-photo-instructions" rows="4" v-model="photoInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="photo">{{photoInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
<div class="media-type" data-type="video" :class="{off:!videoEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/></svg></span><span><strong>{{ t('Видео') }}</strong><small>{{ t('Видеозаписи объекта') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowVideo" :aria-label="t('Разрешить видео')" v-model="draft.video" :disabled="!editable||busy"></label><div class="media-config" v-show="videoEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно видео') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество видео') }}</span><input type="number" name="videoCount" min="1" max="999" :placeholder="t('Без цели')" v-model="draft.videoGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для видео') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="videoShots" rows="3" v-model="videoInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="video">{{videoInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
<div class="media-type" data-type="audio" :class="{off:!audioEnabled}"><label class="rule-row"><span class="type-heading"><span class="type-icon"><svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v12M9 9l11-2"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="15" r="3"/></svg></span><span><strong>{{ t('Аудио') }}</strong><small>{{ t('Голос и звуковые записи') }}</small></span></span><input class="switch media-enable" type="checkbox" name="allowAudio" :aria-label="t('Разрешить аудио')" v-model="draft.audio" :disabled="!editable||busy"></label><div class="media-config" v-show="audioEnabled"><div class="target-line"><div><strong style="font-size:12px">{{ t('Нужно аудио') }}</strong><p class="hint">{{ t('Только для прогресса') }}</p></div><label class="field"><span class="visually-hidden" style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">{{ t('Количество аудио') }}</span><input type="number" name="audioCount" min="1" max="999" :placeholder="t('Без цели')" v-model="draft.audioGoal" :disabled="!editable||busy"></label></div><label class="field">{{ t('Инструкции для аудио') }} <span class="optional">{{ t('(необязательно)') }}</span><textarea name="audioShots" rows="3" v-model="audioInstructions" :disabled="!editable||busy"></textarea></label><p class="hint" data-shots="audio">{{audioInstructions.trim()?t('Инструкции указаны'):t('Без дополнительных инструкций')}}</p></div></div>
</div>
<AssignmentMediaSummary :photo="photoEnabled?draft.photoGoal:null" :video="videoEnabled?draft.videoGoal:null" :audio="audioEnabled?draft.audioGoal:null"/>
</section>
<section class="tab-pane" data-pane="participants" v-show="activeTab==='people'"><AssignmentTeamPicker v-model="teamId" :disabled="!editable"/><div class="form-section"><div class="section-heading"><h2>{{ t('Участники') }}</h2><small id="people-count">{{peopleCount}}</small></div><div class="people-list" id="people-list"><div class="person-row owner"><span class="person-avatar">{{ t('Вы') }}</span><span class="person-data"><strong>#{{activeSession?.accountId}}</strong><small>{{ t('Владелец') }}</small></span><button type="button" @click="ownerSheet=true" :aria-label="t('Действия владельца')">•••</button></div><div class="person-row" v-for="person in participants" :key="person.inviteId" :data-testid="person.state==='removed'?'editor-removed-'+person.inviteId:'editor-participant-'+person.recipientAccountId"><span class="person-avatar">#</span><span class="person-data"><strong>#{{person.recipientAccountId}}</strong><small>{{person.state==='accepted'?(person.role==='curator'?t('Куратор'):person.role==='viewer'?t('Наблюдатель'):t('Исполнитель')):person.state==='removed'?t('Исключён'):t('Приглашён')}}</small></span><button type="button" :disabled="busy" @click="memberSheet=person">•••</button></div></div><button class="secondary wide" @click="inviteRole='contributor';inviteSheet=true" :disabled="!editable">{{ t('＋ Добавить участника') }}</button><p class="hint">{{ t('Роль и доступ к материалам задаются отдельно. Предпросмотр не расширяет права участника автоматически.') }}</p></div></section>
<section class="tab-pane" data-pane="rules" v-show="activeTab==='rules'">
<p class="rules-intro">{{ t('Правила применяются к разрешённым типам файлов и участникам задания.') }}</p>
<AssignmentPublicCardRules v-model="publicPolicy" :disabled="!previewEditable">
  <p v-if="previewError" class="validation-error" role="alert">{{previewError}}</p>
  <p v-if="previewNotice" role="status">{{previewNotice}}</p>
</AssignmentPublicCardRules>
<section class="rule-group" data-testid="assignment-preview-ceiling">
  <h2>{{t('Public Card · потолок видимости задания')}}</h2>
  <p class="hint">{{t('Отдельный подписанный предел будущей карточки. Он не выдаёт публичный доступ и не превращает обязательный GPS съёмки в разрешение показывать координаты.')}}</p>
  <p class="hint">{{t('Ревизия')}} {{ceilingRevision}} · {{ceilingState}} · {{t('только приватный черновик')}}</p>
  <fieldset :disabled="!editable||ceilingLoading||ceilingState==='queued'
      ||ceilingState==='retry'||ceilingState==='conflict'">
    <legend>{{t('Максимально допустимые поля')}}</legend>
    <label v-for="field in PREVIEW_FIELD_KEYS" :key="field" class="rule-row">
      <span><strong>{{t(ceilingFieldLabels[field])}}</strong></span>
      <input class="switch" type="checkbox" role="switch"
        :checked="ceilingFields[field]"
        :data-testid="'assignment-preview-field-'+field"
        @change="updateCeilingField(field,$event)">
    </label>
  </fieldset>
  <div class="action-row">
    <button type="button" :disabled="ceilingLoading"
      data-testid="assignment-preview-refresh" @click="loadCeiling">{{t('Обновить черновик')}}</button>
    <button type="button" :disabled="!editable||ceilingLoading||!ceilingBaseline
        ||!dirtyCeiling||ceilingState==='queued'||ceilingState==='retry'
        ||ceilingState==='conflict'" data-testid="assignment-preview-save"
      @click="saveCeiling">{{t('Сохранить подписанный потолок')}}</button>
  </div>
  <p v-if="ceilingNotice" role="status">{{t(ceilingNotice)}}</p>
  <p v-if="ceilingError" role="alert" class="validation-error">{{t(ceilingError)}}</p>
</section>
<div class="rule-group"><h2>{{ t('Нумерация') }}</h2><label class="rule-row"><span><strong>{{ t('AssignmentID как часть имени файла') }}</strong><small>{{ t('Единый порядковый номер после принятия файла сервером. Исходное имя сохраняется зашифрованным.') }}</small></span><input class="switch" type="checkbox" role="switch" name="numberFiles" v-model="draft.numberFiles" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Импорт') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить загрузку файлов из других источников') }}</strong><small>{{ t('При запрете принимаются только материалы с подписанной привязкой съёмки к заданию.') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowExternalUpload" v-model="draft.allowImport" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Категории') }}</h2><label class="rule-row"><span><strong>{{ t('Категория обязательна') }}</strong><small>{{ t('Без категории файл считается незаполненным') }}</small></span><input class="switch" type="checkbox" role="switch" name="categoryRequired" v-model="draft.photoRequiredCategory" :disabled="!editable||busy"></label><label class="rule-row"><span><strong>{{ t('Ограничить список категорий') }}</strong><small>{{ t('Разрешить только категории из списка') }}</small></span><input class="switch" type="checkbox" role="switch" name="particularCategory" v-model="categoriesEnabled" :disabled="!editable||busy"></label><label class="field nested" v-show="categoriesEnabled">{{ t('Разрешённые категории') }}<textarea name="categories" rows="3" :placeholder="t('По одной категории в строке')" v-model="draft.photoCategories" :disabled="!editable||busy"></textarea></label></div>
<div class="rule-group"><h2>{{ t('Теги') }}</h2><label class="rule-row"><span><strong>{{ t('Теги обязательны') }}</strong><small>{{ t('Фотография должна содержать каждый тег из списка') }}</small></span><input class="switch" type="checkbox" role="switch" name="tagRequired" v-model="tagsEnabled" :disabled="!editable||busy"></label><label class="field nested" v-show="tagsEnabled">{{ t('Обязательные теги') }}<textarea name="requiredTags" rows="3" :placeholder="t('По одному тегу в строке')" v-model="draft.photoTags" :disabled="!editable||busy"></textarea></label></div>
<div class="rule-group"><h2>{{ t('Описание и координаты') }}</h2><label class="rule-row"><span><strong>{{ t('Описание обязательно') }}</strong><small>{{ t('Требуется при добавлении файла') }}</small></span><input class="switch" type="checkbox" role="switch" name="descriptionRequired" v-model="descriptionEnabled" :disabled="!editable||busy"></label><label class="field nested" v-show="descriptionEnabled">{{ t('Минимальная длина описания') }}<input name="minLength" type="number" min="1" max="4000" v-model="draft.photoDescriptionMin" :disabled="!editable||busy"></label><label class="rule-row"><span><strong>{{ t('GPS координаты обязательны') }}</strong><small>{{ t('Если доступ к GPS или политика задания это позволяет') }}</small></span><input class="switch" type="checkbox" role="switch" name="gpsRequired" v-model="draft.photoGps" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Передача файлов') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить передачу файлов') }}</strong><small>{{ t('Запрет новых разрешений на передачу файлов задания. Отправка отчётов владельцу и ранее выданные разрешения не отменяются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowShare" v-model="draft.allowShare" :disabled="!editable||busy"></label></div>
<div class="rule-group"><h2>{{ t('Просмотр файлов участниками') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить просмотр файлов') }}</strong><small>{{ t('Доступ участников к переданным файлам владельца. Приём отчётов и собственные файлы не ограничиваются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="viewAllowed" :checked="draft.viewMode!=='none'" :disabled="!editable||busy" @change="draft.viewMode=($event.target as HTMLInputElement).checked?'full':'none'"></label><label v-if="draft.viewMode!=='none'" class="rule-row"><span><strong>{{ t('Только предпросмотр (80×80)') }}</strong><small>{{ t('Фото — миниатюра, видео — один кадр, аудио — значок типа файла без звука. Оригиналы не передаются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="thumbnailsOnly" :checked="draft.viewMode==='preview'" :disabled="!editable||busy" @change="draft.viewMode=($event.target as HTMLInputElement).checked?'preview':'full'"></label><p class="hint">{{ t('Изменения действуют на серверный доступ после подтверждения. Уже полученные копии и независимые личные разрешения не отзываются.') }}</p></div>
<div class="rule-group"><h2>{{ t('Редактирование файлов') }}</h2><label class="rule-row"><span><strong>{{ t('Разрешить редактирование файлов задания') }}</strong><small>{{ t('Запрет блокирует изменения метаданных и создание новых версий в задании.') }}</small></span><input class="switch" type="checkbox" role="switch" name="allowEdit" v-model="draft.allowEdit" :disabled="!editable||busy"></label><label class="rule-row"><span><strong>{{ t('Удалять оригинал после редактирования фото владельца') }}</strong><small>{{ t('Только после подтверждения новой зашифрованной версии. Номер и прогресс сохраняются. Файлы участников не удаляются.') }}</small></span><input class="switch" type="checkbox" role="switch" name="replaceOriginal" v-model="draft.replaceOriginal" :disabled="!editable||busy||!draft.allowEdit||!draft.photo||(!replacementAvailable&&!draft.replaceOriginal)"></label><p v-if="!replacementAvailable" class="hint">{{ t('Замена оригиналов недоступна: серверная очистка не подтверждена.') }}</p><p v-else-if="!draft.replaceOriginal" class="hint">{{ t('Оригинал сохраняется до истечения срока хранения. Личные копии вне задания не изменяются.') }}</p></div>
<div class="rule-group" data-testid="assignment-policy-limitations">
  <h2>{{ t('Доступ к файлам') }}</h2>
  <p class="hint">{{ t('Владелец выбирает доступ участников к оригиналам и предпросмотрам в правилах задания.') }}</p>
</div>
</section>
</template>
<p v-if="error" class="validation-error" id="form-error" role="alert">{{ t(error) }}</p><p v-if="notice" role="status">{{ t(notice) }}</p>
</div></div>

<div v-if="inviteSheet" class="dialog-overlay" @click.self="inviteSheet=false"><section class="dialog-sheet" role="dialog" aria-modal="true" :aria-label="t('Добавить участника')"><div class="dialog-heading"><strong>{{ t('Добавить участника') }}</strong><button type="button" @click="inviteSheet=false">✕</button></div><div class="dialog-content"><label class="field">{{ t('Роль') }}<select v-model="inviteRole" data-testid="assignment-invite-role"><option value="contributor">{{ t('Исполнитель') }}</option><option value="viewer">{{ t('Наблюдатель') }}</option><option value="curator">{{ t('Куратор') }}</option></select></label><p v-if="inviteRole==='curator'" class="hint">{{t('Проверка явно переданных файлов. Съёмка, изменение задания и публикация запрещены.')}}</p><p v-if="inviteRole==='viewer'" class="hint">{{t('Только просмотр явно переданных файлов. Съёмка и отправка отчётов запрещены.')}}</p><label class="field">{{ t('Поиск по контактам') }}<input v-model="contactSearch" type="search"></label>
<div class="search-results" v-for="group in [{title:'Участники команды',rows:teamContacts},{title:'Контакты',rows:otherContacts}]" :key="group.title">
  <template v-if="group.rows.length">
    <strong>{{group.title}}</strong>
    <button v-for="person in group.rows" :key="person.peerAccountId" type="button" class="person-choice" :aria-pressed="peerId===person.peerAccountId" @click="selectConfirmedContact(person.peerAccountId)">
      <span class="person-avatar" aria-hidden="true">{{(person.alias||'#').charAt(0)}}</span>
      <span class="person-data"><strong>{{person.alias||'#'+person.peerAccountId}}</strong><small v-if="person.alias">#{{person.peerAccountId}}</small></span>
    </button>
  </template>
</div><label>{{ t('ID аккаунта') }}<input id="editor-recipient-id" v-model="peerId" @input="peerReset"></label><button type="button" :disabled="busy" @click="peerInspect">{{ t('Проверить ключ исполнителя') }}</button><template v-if="peerFingerprint"><code>{{peerFingerprint}}</code><label v-if="!peerConfirmed"><input type="checkbox" v-model="peerAgreed"> {{ t('Я независимо сверил отпечаток') }}</label><button v-if="!peerConfirmed" type="button" :disabled="!peerAgreed||busy" @click="peerApprove">{{ t('Подтвердить ключ') }}</button><button v-else type="button" :disabled="busy" @click="invite">{{ t('Отправить подписанное приглашение') }}</button></template><p v-if="error" role="alert">{{ t(error) }}</p></div></section></div><div v-if="memberSheet||ownerSheet" class="dialog-overlay" @click.self="memberSheet=null;ownerSheet=false"><section class="dialog-sheet" role="dialog" aria-modal="true" :aria-label="t('Участник задания')"><div class="dialog-heading"><strong>{{ t('Участник задания') }}</strong><button type="button" @click="memberSheet=null;ownerSheet=false">✕</button></div><div class="dialog-content"><div class="person-row"><span class="person-avatar">#</span><span class="person-data"><strong>#{{memberSheet?.recipientAccountId||activeSession?.accountId}}</strong></span></div><label>{{ t('Роль') }}<select v-if="ownerSheet" disabled><option>{{t('Владелец')}}</option></select><select v-else v-model="replacementRole" data-testid="assignment-member-role" :disabled="busy||!activeSession?.online||(memberSheet?.state==='removed'&&!mayReinvite)"><option value="contributor">{{t('Исполнитель')}}</option><option value="viewer">{{t('Наблюдатель')}}</option><option value="curator">{{t('Куратор')}}</option></select></label><button v-if="memberSheet&&memberSheet.role!==replacementRole&&memberSheet.state!=='removed'" type="button" :disabled="busy||!activeSession?.online" data-testid="assignment-member-role-save" @click="updateMemberRole">{{t('Сменить роль')}}</button><p v-if="error" role="alert">{{t(error)}}</p><p>{{ t('Доступ к файлам выдаётся отдельно.') }}</p><button v-if="mayReinvite" type="button" :disabled="busy||!activeSession?.online" data-testid="assignment-member-reinvite" @click="reinviteMember">{{t('Пригласить повторно')}}</button><button v-if="memberSheet&&memberSheet.state!=='removed'" type="button" class="danger" :disabled="busy" @click="removeMember(memberSheet);memberSheet=null">{{ t('Исключить участника') }}</button></div></section></div>
</section>
</template>
<style scoped src="../ui/approved/assignment-editor.css"></style>
