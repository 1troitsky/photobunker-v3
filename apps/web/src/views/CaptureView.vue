<script setup lang="ts">
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import {t} from '../ui/fieldwork/ui-language'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave,useRoute,useRouter } from 'vue-router'
import {dockTabMemory} from '../ui/fieldwork/dock-tab-memory'
import {cameraShellActions,clearCameraShellActions}
  from '../features/media/application/camera-shell-actions'
import { GPS_CAPTURE_MAX_AGE_MS, cameraLocationScope, latestLocation, locationEnabled, locationConsentIsCurrent, locationRevision, locationState, requestLocation, setLocationEnabled }
  from '../features/media/application/camera-location'
import { formatCoordinatePair, formatGPS } from '../ui/fieldwork/format-gps'
import {
  changeCameraPreset,defaultCameraPresetCatalog,loadCameraPresetCatalog,
} from '../features/media/application/camera-presets'
import type {
  CameraPhotoAspect,CameraPhotoQuality,CameraVideoQuality,CameraPresetSettings,
} from '../features/media/application/camera-presets'
import {cameraPhotoFormat} from '../features/media/domain/camera-photo-format'
import { activeSession, type Session } from '../features/identity/application/session'
import { captureEncrypted } from '../features/photo-sync/application/p1-photo'
import { enqueueEncryptedMedia } from '../features/media/application/media-outbox'
import {
  appendEncryptedRecordingSegment,createEncryptedRecordingDraft,
  deleteEncryptedRecordingDraft,interruptEncryptedRecordingDraft,
  listEncryptedRecordingDrafts,purgeExpiredEncryptedRecordingDrafts,
  readEncryptedRecordingForPrivateReview,recoverAbandonedEncryptedRecordingDraft,
  readCompletedEncryptedRecording,sealEncryptedRecordingDraft,
} from '../features/media/application/recording-encrypted-journal'
import type { MediaCaptureIntent } from '../features/media/application/media-outbox'
import {acquireCameraWriterLease,type CameraWriterLease} from '../features/media/application/recording-writer-lease'
import { MAX_MEDIA_BYTES } from '../features/media/domain/media-crypto'
import {assertRecordingDuration, signedRecordingBudget} from '../features/media/domain/recording-limits'
import {AUDIO_TARGET_BITRATES, DEFAULT_AUDIO_TARGET_BITRATE, recordingOptions} from '../features/media/domain/recording-options'
import type {AudioTargetBitrate} from '../features/media/domain/recording-options'
import { normalizeGPS, type GPSFix } from '../features/photo-sync/domain/capture-metadata'
import { parseRulesCsv } from '../features/assignments/domain/advanced-rules'
import {
  listAllServerAssignments, listVerifiedCapturePolicies, signedCaptureBinding,
  assertNoVerifiedAssignmentRemoval,
  signedMediaCaptureIntent,signedAllowedAssignmentMedia,
  signedPolicyRequirements,signedMediaRequirements,signedAdvancedRequirements,
  readCachedPrivateAssignment,assignmentPrivateCacheScope,verifySignedAssignmentPolicy,effectiveAssignmentEnvelope,
} from '../features/assignments/application/assignment-outbox'
import type { AssignmentListing } from '../features/assignments/application/assignment-outbox'
import { openOwnerAssignment } from '../features/assignments/infrastructure/assignment-crypto'
import type { PrivateAssignment } from '../features/assignments/infrastructure/assignment-crypto'

const route=useRoute()
const router=useRouter()
const video=ref<HTMLVideoElement|null>(null)
const cameraModeTarget=shallowRef<HTMLElement|null>(null)
const cameraHeaderOwner={}
const blindMode=ref(false)
const cameraSheet=ref<'assignment'|'settings'|null>(null)
let cameraSheetTrigger:HTMLElement|null=null
const cameraFacing=ref<'environment'|'user'>('environment')
const torchOn=ref(false)
const desiredTorch=ref(false)
const torchBusy=ref(false)
// Expose only true hardware zoom, never a CSS-only simulated crop.
const cameraZoomRange=ref<{min:number;max:number;step:number}|null>(null)
const cameraZoom=ref(1)
const desiredPhotoZoom=ref(1)
const cameraZoomBusy=ref(false)
const permissionBusy=ref(false)
const devicePermissionStatus=ref('')
const gridVisible=ref(false)
const gpsStatusVisible=ref(true)
const desiredGpsTracking=ref(false)
const photoAspect=ref<CameraPhotoAspect>('4:3')
const photoQuality=ref<CameraPhotoQuality>('high')
const videoQuality=ref<CameraVideoQuality>('720p')
const videoAudioEnabled=ref(true)
function cameraDurationLabel(seconds:number):string{
  if(displayedLanguage.value==='en')return seconds<60?seconds+' sec':seconds%60===0?seconds/60+' min':Math.floor(seconds/60)+' min '+seconds%60+' sec'
  return seconds<60?seconds+' сек':seconds%60===0?seconds/60+' мин':Math.floor(seconds/60)+' мин '+seconds%60+' сек'
}
const videoMaxSeconds=ref(300)
const audioMaxSeconds=ref(3000)
const cameraPresetCatalog=ref(defaultCameraPresetCatalog())
const selectedPresetId=ref('default')
const presetName=ref('По умолчанию')
const presetBusy=ref(false)
const presetNotice=ref('')
let presetLoadGeneration=0
const policies=ref<AssignmentListing[]>([])
const selectedAssignment=ref('')
function rememberCaptureAssignment():void{
  const query={...route.query}
  if(selectedAssignment.value)query.assignmentId=selectedAssignment.value
  else delete query.assignmentId
  void router.replace({path:route.path,query})
}
// Volatile display only; decrypt from account-scoped, signed-revision-bound AEAD cache.
const assignmentPrivate=ref<PrivateAssignment|null>(null)
const assignmentPrivateScope=ref('')
const privateInstructionState=ref<'none'|'loading'|'ready'|'unavailable'>('none')
/**
 * Bind volatile plaintext to the account, selected assignment and EXACT
 * already verified signed private revision. A Vue selection change must not
 * show another assignment's text even for one render before its watcher runs.
 */
const visiblePrivateInstructions=computed(()=>{
  const session=activeSession.value
  const row=policies.value.find(p=>p.assignmentId===selectedAssignment.value)
  if(!session||!row||!assignmentPrivate.value)return null
  const expected=session.accountId+'|'+row.assignmentId+'|'+assignmentPrivateCacheScope(row)
  return assignmentPrivateScope.value===expected?assignmentPrivate.value:null
})
let instructionGeneration=0
const tabMemoryLease=dockTabMemory.lease()
const savedCameraTab=dockTabMemory.read(tabMemoryLease,'camera')
const captureMode=ref<'photo'|'video'|'audio'>(savedCameraTab&&savedCameraTab.route===route.fullPath?savedCameraTab.mode:'photo')
// Explicit migration path; legacy P1 photo remains the default until P2
// camera/photo cross-account release is accepted by the product owner.
const photoStorage=ref<'p1'|'p2'>('p1')
// Device encoder target: the browser may choose a different effective bitrate.
const audioTargetBitrate=ref<AudioTargetBitrate>(DEFAULT_AUDIO_TARGET_BITRATE)
const activeAssignmentPreset=computed(()=>visiblePrivateInstructions.value?.version===4?visiblePrivateInstructions.value.cameraPreset:null)
const effectiveVideoAudio=computed(()=>videoAudioEnabled.value&&(activeAssignmentPreset.value?.videoAudioEnabled??true))
const effectiveVideoQuality=computed(()=>activeAssignmentPreset.value?.videoQuality??videoQuality.value)
const effectiveVideoMax=computed(()=>Math.min(videoMaxSeconds.value,activeAssignmentPreset.value?.videoMaxSeconds??Infinity))
const effectiveAudioMax=computed(()=>Math.min(audioMaxSeconds.value,activeAssignmentPreset.value?.audioMaxSeconds??Infinity))
const effectiveAudioBitrate=computed(()=>activeAssignmentPreset.value?.audioTargetBitrate??audioTargetBitrate.value)
// A late IndexedDB read must NOT overwrite a user-touched setting (especially
// the P2 E2EE destination) or a newer on-device preset write.
let presetUiEpoch=0
let applyingCameraPreset=false
watch([
  photoAspect,photoQuality,photoStorage,videoQuality,videoAudioEnabled,
  videoMaxSeconds,audioMaxSeconds,audioTargetBitrate,gridVisible,
  gpsStatusVisible,desiredGpsTracking,desiredPhotoZoom,desiredTorch,
  selectedPresetId,presetName,
],()=>{if(!applyingCameraPreset)presetUiEpoch++},{flush:'sync'})
function cameraSettingsSnapshot():CameraPresetSettings {
  return {
    photoAspect:photoAspect.value,photoQuality:photoQuality.value,
    photoStorage:photoStorage.value,videoQuality:videoQuality.value,
    videoAudioEnabled:videoAudioEnabled.value,
    videoMaxSeconds:videoMaxSeconds.value,audioMaxSeconds:audioMaxSeconds.value,
    audioTargetBitrate:audioTargetBitrate.value,
    gridVisible:gridVisible.value,gpsStatusVisible:gpsStatusVisible.value,
    photoZoom:desiredPhotoZoom.value,torchEnabled:desiredTorch.value,
    gpsTrackingEnabled:desiredGpsTracking.value,
  }
}
function applyCameraPreset(settings:CameraPresetSettings):void {
  applyingCameraPreset=true
  try{
    photoAspect.value=settings.photoAspect
    photoQuality.value=settings.photoQuality
    photoStorage.value=settings.photoStorage
    videoQuality.value=settings.videoQuality
    videoAudioEnabled.value=settings.videoAudioEnabled
    videoMaxSeconds.value=settings.videoMaxSeconds
    audioMaxSeconds.value=settings.audioMaxSeconds
    audioTargetBitrate.value=settings.audioTargetBitrate
    gridVisible.value=settings.gridVisible
    gpsStatusVisible.value=settings.gpsStatusVisible
    desiredPhotoZoom.value=settings.photoZoom
    desiredTorch.value=settings.torchEnabled
    // A saved preference is NOT a geolocation grant: only an explicit user
    // click may start the GPS watcher or show a checked real tracking state.
    desiredGpsTracking.value=settings.gpsTrackingEnabled
  }finally{applyingCameraPreset=false}
}
async function reloadCameraPresets():Promise<void>{
  const session=activeSession.value,generation=++presetLoadGeneration
  // A cryptographic identity switch retires the old pending mutation UI.
  presetBusy.value=false
  const defaults=defaultCameraPresetCatalog()
  cameraPresetCatalog.value=defaults
  selectedPresetId.value=defaults.selectedId
  presetName.value=defaults.presets[0]!.name
  presetNotice.value=''
  applyCameraPreset(defaults.presets[0]!.settings)
  const beforeRead=presetUiEpoch
  if(!session)return
  try{
    const found=await loadCameraPresetCatalog()
    if(!sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value))
      ||generation!==presetLoadGeneration)return
    cameraPresetCatalog.value=found
    // User input during an IndexedDB read owns the current visible values.
    // Keep loaded encrypted presets available without overwriting those edits.
    if(presetUiEpoch!==beforeRead)return
    applyingCameraPreset=true
    try{
      selectedPresetId.value=found.selectedId
      const chosen=found.presets.find(p=>p.id===found.selectedId)!
      presetName.value=chosen.name
      applyCameraPreset(chosen.settings)
      void applyCameraHardwarePreferences()
    }finally{applyingCameraPreset=false}
  }catch(e){
    if(sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value))
      &&generation===presetLoadGeneration)
      presetNotice.value='Не удалось прочитать зашифрованные пресеты: '
        +(e instanceof Error?e.message:'camera.preset_unavailable')
  }
}
async function pickCameraPreset():Promise<void>{
  if(!activeSession.value||recording.value||busy.value||presetBusy.value)return
  const session=activeSession.value,id=selectedPresetId.value
  const chosen=cameraPresetCatalog.value.presets.find(p=>p.id===id)
  const generation=++presetLoadGeneration // Retire stale A→B→A actions.
  if(!chosen)return
  presetBusy.value=true;presetNotice.value=''
  try{
    const next=await changeCameraPreset({kind:'select',id})
    if(generation!==presetLoadGeneration
      ||!sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value)))return
    cameraPresetCatalog.value=next
    presetName.value=chosen.name
    applyCameraPreset(chosen.settings)
    void applyCameraHardwarePreferences()
    presetNotice.value=chosen.settings.gpsTrackingEnabled
      ?'Пресет выбран. Для GPS подтвердите разрешение кнопкой «Определить координаты».'
      :'Пресет выбран. Параметры камеры применены при поддержке устройства.'
  }catch(e){
    if(generation===presetLoadGeneration
      &&sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value))){
      selectedPresetId.value=cameraPresetCatalog.value.selectedId
      presetNotice.value=e instanceof Error?e.message:'camera.preset_unavailable'
    }
  }finally{
    if(generation===presetLoadGeneration
      &&sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value)))
      presetBusy.value=false
  }
}
async function writeCameraPreset(kind:'add'|'save'):Promise<void>{
  if(!activeSession.value||recording.value||busy.value||presetBusy.value)return
  const session=activeSession.value
  let name=presetName.value.trim()
  const selected=cameraPresetCatalog.value.presets.find(preset=>preset.id===selectedPresetId.value)
  const generatedName=kind==='add'&&(!name||name===selected?.name)
  if(generatedName){
    let number=cameraPresetCatalog.value.presets.length+1
    name='Новый пресет '+number
    while(cameraPresetCatalog.value.presets.some(preset=>preset.name===name))
      name='Новый пресет '+ ++number
  }
  const settings=cameraSettingsSnapshot(),id=selectedPresetId.value
  const generation=++presetLoadGeneration // Retire stale A→B→A actions.
  presetBusy.value=true;presetNotice.value=''
  try{
    const next=await changeCameraPreset(kind==='add'
      ?{kind:'add',name,settings}:{kind:'save',id,name,settings})
    if(generation!==presetLoadGeneration
      ||!sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value)))return
    cameraPresetCatalog.value=next
    selectedPresetId.value=next.selectedId
    presetName.value=next.presets.find(p=>p.id===next.selectedId)!.name
    presetNotice.value='Пресет зашифрован и сохранён на этом устройстве.'
    if(generatedName&&cameraSheet.value==='settings')void nextTick(()=>{
      const field=document.querySelector<HTMLInputElement>('#camera-preset-name')
      field?.focus()
      field?.select()
    })
  }catch(e){
    if(generation===presetLoadGeneration
      &&sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value)))
      presetNotice.value=e instanceof Error?e.message:'camera.preset_unavailable'
  }finally{
    if(generation===presetLoadGeneration
      &&sameIdentity(cameraIdentity(session),cameraIdentity(activeSession.value)))
      presetBusy.value=false
  }
}
// Identity-bound preset reload is registered after cameraIdentity helpers.
const currentMediaInstruction=computed(()=>{
  const value=visiblePrivateInstructions.value
  if(!canCaptureType.value||!value||value.version===1)return ''
  return captureMode.value==='photo'?value.photoInstructions
    :captureMode.value==='video'?value.videoInstructions:value.audioInstructions
})
async function readCaptureAssignmentDetails(row:AssignmentListing,session:Session):Promise<PrivateAssignment|null>{
  await verifySignedAssignmentPolicy(row,true)
  const data=await readCachedPrivateAssignment(row.assignmentId,assignmentPrivateCacheScope(row))
  if(data||row.ownerAccountId!==session.accountId)return data
  const details=await openOwnerAssignment(session.pkg,row.assignmentId,row.privateEnvelope,effectiveAssignmentEnvelope(row))
  await assertNoVerifiedAssignmentRemoval(row.assignmentId)
  return details
}

const assignmentTitles=shallowRef<Record<string,string>>({})
watch([cameraSheet,policies,activeSession],([sheet,rows,session],_,onCleanup)=>{
  assignmentTitles.value={}
  if(sheet!=='assignment'||!session)return
  let cancelled=false
  onCleanup(()=>{cancelled=true})
  for(const row of rows){
    void readCaptureAssignmentDetails(row,session).then(details=>{
      if(details&&!cancelled&&activeSession.value===session)
        assignmentTitles.value={...assignmentTitles.value,[row.assignmentId]:details.title}
    }).catch(()=>{})
  }
},{flush:'sync'})

async function loadPrivateInstructions():Promise<void>{
  const version=++instructionGeneration
  if(!visiblePrivateInstructions.value){assignmentPrivate.value=null;assignmentPrivateScope.value=''}
  const id=selectedAssignment.value
  const row=policies.value.find(p=>p.assignmentId===id)
  if(!id||!row){privateInstructionState.value='none';return}
  const session=activeSession.value
  const identity=cameraIdentity(session)
  // Private instructions belong to the identity/assignment/revision, not
  // the camera track generation. Mode changes and Stop release hardware
  // without invalidating an otherwise current in-flight cache decrypt.
  const current=()=>!disposed
    &&sameIdentity(identity,cameraIdentity(activeSession.value))
    &&version===instructionGeneration&&selectedAssignment.value===id
  privateInstructionState.value='loading'
  try{
    const scope=assignmentPrivateCacheScope(row)
    const data=session?await readCaptureAssignmentDetails(row,session):null
    if(!current())return
    assignmentPrivate.value=data
    assignmentPrivateScope.value=data
      ?activeSession.value!.accountId+'|'+id+'|'+scope
      :''
    privateInstructionState.value=data?'ready':'unavailable'
  }catch{
    if(current()){
      assignmentPrivate.value=null
      assignmentPrivateScope.value=''
      privateInstructionState.value='unavailable'
    }
  }
}
type LocalRecordingDraft=Awaited<ReturnType<typeof listEncryptedRecordingDrafts>>[number]
const localDrafts=ref<LocalRecordingDraft[]>([])
const privateReviewUrl=ref<string|null>(null)
const privateReviewKind=ref<'audio'|'video'|null>(null)
const privateReviewId=ref<string|null>(null)
const localDraftError=ref('')
let privateReviewEpoch=0
function closePrivateRecordingReview():void {
  privateReviewEpoch++
  const url=privateReviewUrl.value
  privateReviewUrl.value=null
  privateReviewKind.value=null
  privateReviewId.value=null
  if(url)URL.revokeObjectURL(url)
}
async function refreshLocalRecordingDrafts(pruneExpired=false):Promise<void>{
  const identity=cameraIdentity(activeSession.value)
  if(!identity){localDrafts.value=[];return}
  try{
    if(pruneExpired){
      // Bounded, local-only GC per activation: at most 100 expired drafts.
      // Each batch rechecks the active account/key and never touches MediaFile.
      for(let batch=0;batch<4;batch++){
        const purged=await purgeExpiredEncryptedRecordingDrafts(25)
        if(purged<25)break
      }
    }
    const found=await listEncryptedRecordingDrafts()
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value))){
      // Active drafts may belong to an open recorder in another tab. Never
      // expose an in-progress plaintext preview or provide a destructive UI.
      localDrafts.value=found.filter(r=>r.state==='interrupted'||r.state==='complete'
        ||(r.state==='writing'&&r.recoveryAvailable))
      localDraftError.value=''
    }
  }catch{
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value))){
      localDrafts.value=[]
      localDraftError.value='camera.recording_draft_unavailable'
    }
  }
}
async function reviewPrivateRecordingDraft(id:string):Promise<void>{
  if(recording.value||busy.value||!localDrafts.value.some(
    row=>row.recordingId===id&&row.state!=='writing'))return
  closePrivateRecordingReview()
  const reviewEpoch=privateReviewEpoch
  const identity=cameraIdentity(activeSession.value)
  localDraftError.value=''
  try{
    const blob=await readEncryptedRecordingForPrivateReview(id)
    if(disposed||reviewEpoch!==privateReviewEpoch
      ||!sameIdentity(identity,cameraIdentity(activeSession.value)))return
    const entry=localDrafts.value.find(row=>row.recordingId===id)
    if(!entry||entry.state==='writing')return
    const url=URL.createObjectURL(blob)
    if(disposed||reviewEpoch!==privateReviewEpoch
      ||!sameIdentity(identity,cameraIdentity(activeSession.value))){
      URL.revokeObjectURL(url)
      return
    }
    privateReviewKind.value=entry.kind
    privateReviewUrl.value=url
    privateReviewId.value=id
  }catch{
    if(!disposed&&reviewEpoch===privateReviewEpoch
      &&sameIdentity(identity,cameraIdentity(activeSession.value)))
      localDraftError.value='camera.recording_review_unavailable'
  }
}
async function checkAbandonedPrivateRecordingDraft(id:string):Promise<void>{
  if(recording.value||busy.value||!localDrafts.value.some(
    row=>row.recordingId===id&&row.state==='writing'&&row.recoveryAvailable))return
  const identity=cameraIdentity(activeSession.value)
  localDraftError.value=''
  try{
    await recoverAbandonedEncryptedRecordingDraft(id)
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value)))
      await refreshLocalRecordingDrafts()
  }catch(e){
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value)))
      localDraftError.value=e instanceof Error?e.message:'camera.recording_recovery_unavailable'
  }
}
async function removePrivateRecordingDraft(id:string):Promise<void>{
  if(recording.value||busy.value||!localDrafts.value.some(
    row=>row.recordingId===id&&row.state!=='writing'))return
  if(!window.confirm(t('Удалить зашифрованные фрагменты этой записи с устройства?')))return
  const identity=cameraIdentity(activeSession.value)
  if(privateReviewId.value===id)closePrivateRecordingReview()
  try{
    await deleteEncryptedRecordingDraft(id)
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value)))
      await refreshLocalRecordingDrafts()
  }catch{
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value)))
      localDraftError.value='camera.recording_delete_failed'
  }
}
const recording=ref(false)
const recordingMaxSeconds=computed(()=>captureMode.value==='photo'?0
  :captureMode.value==='video'?effectiveVideoMax.value:effectiveAudioMax.value)
const recorder=shallowRef<MediaRecorder|null>(null)
const recordingStartedAt=ref<number|null>(null)
const recordingClock=ref(Date.now())
let recordingClockTimer:ReturnType<typeof setInterval>|null=null
const recordingElapsed=computed(()=>recording.value&&recordingStartedAt.value!==null
  ?Math.max(0,Math.floor((recordingClock.value-recordingStartedAt.value)/1000)):0)
const recordingTime=computed(()=>`${String(Math.floor(recordingElapsed.value/60)).padStart(2,'0')}:${String(recordingElapsed.value%60).padStart(2,'0')}`)
watch(recording,nowRecording=>{
  if(recordingClockTimer!==null){clearInterval(recordingClockTimer);recordingClockTimer=null}
  if(nowRecording){
    recordingClock.value=Date.now()
    recordingClockTimer=setInterval(()=>{recordingClock.value=Date.now()},1000)
  }
})
let recordingTimer:ReturnType<typeof setTimeout>|null=null
// Keep only bounded, queued native chunks in RAM. All durable draft parts
// are AEAD ciphertext before IndexedDB writes; never persist raw MediaRecorder blobs.
const MAX_PENDING_CLEAR_BYTES=16*1024*1024
let recordedSize=0
type RecordingTicket={
  saveOnStop:boolean;startedMono:number;stoppedMono:number|null
  finishedAt:number|null;draftId:string;writeTail:Promise<void>
  nextIndex:number;pendingBytes:number;writeError:Error|null
  writerLease:CameraWriterLease|null
}
let activeRecording:RecordingTicket|null=null
let releaseRecordingTrackListeners:(()=>void)|null=null
function detachRecordingTrackListeners():void {
  releaseRecordingTrackListeners?.()
  releaseRecordingTrackListeners=null
}
const availableCaptureModes=computed(()=>{
  if(!selectedAssignment.value)return ['photo','video','audio'] as const
  const policy=policies.value.find(p=>p.assignmentId===selectedAssignment.value)
  return policy?signedAllowedAssignmentMedia(policy):[]
})
const canCaptureType=computed(()=>{
  const required=route.query.assignmentId
  if(typeof required==='string'&&required
    &&selectedAssignment.value!==required)return false
  if(!selectedAssignment.value)return true
  return availableCaptureModes.value.includes(captureMode.value)
})
const requiredFields=computed(()=>{
  const policy=policies.value.find(p=>p.assignmentId===selectedAssignment.value)
  return policy?(captureMode.value==='photo'
    ?signedPolicyRequirements(policy)
    :signedMediaRequirements(policy,captureMode.value)):null
})
const requiredAdvanced=computed(()=>{
  const policy=policies.value.find(p=>p.assignmentId===selectedAssignment.value)
  return policy?signedAdvancedRequirements(policy,captureMode.value):null
})
// Volatile capture form. These values never enter IndexedDB in plaintext.
const category=ref('')
const customCategory=ref(false)
const description=ref('')
const privateTags=ref('')
const gps=computed(()=>locationState.value==='ready'?latestLocation.value??null:null)
const gpsLoading=computed(()=>locationState.value==='pending')
const gpsTracking=locationEnabled
const gpsError=computed(()=>locationState.value==='denied'||locationState.value==='unavailable')
const gpsErrorText=computed(()=>locationState.value==='denied'
  ?'Доступ к геолокации отключён.'
  :'Устройство пока не определило местоположение. Поиск продолжается.')
let captureContextGeneration=0
let gpsAttempt=0
const policyNotice=ref('')
const policyLoading=ref(false)
let refreshAgain=false
async function refreshPolicies():Promise<void> {
  if(disposed)return
  const session=activeSession.value
  if(!session){policies.value=[];selectedAssignment.value='';return}
  if(policyLoading.value){refreshAgain=true;return}
  const identity=cameraIdentity(session),generation=cameraGeneration
  policyLoading.value=true
  policyNotice.value=''
  try{
    if(session.online && navigator.onLine){
      try{await listAllServerAssignments()}
      catch{if(ownsCamera(identity,generation))policyNotice.value='Не удалось обновить задания.'}
    }
    const found=await listVerifiedCapturePolicies()
    if(!ownsCamera(identity,generation))return
    policies.value=found
    const requested=route.query.assignmentId
    const preferred=typeof requested==='string'?requested:selectedAssignment.value
    selectedAssignment.value=found.some(x=>x.assignmentId===preferred)?preferred:''
    if(typeof requested==='string'&&requested&&!selectedAssignment.value)
      policyNotice.value='Задание сейчас недоступно для съёмки.'
    void loadPrivateInstructions()
  }catch(e){
    if(ownsCamera(identity,generation))policyNotice.value='Не удалось загрузить задания.'
  }finally{
    policyLoading.value=false
    if(refreshAgain){refreshAgain=false;if(!disposed)void refreshPolicies()}
  }
}

const stream=ref<MediaStream|null>(null)
let releaseCaptureTrackListeners:()=>void=()=>{}
const torchSupported=computed(()=>{
  if(captureMode.value==='audio'||!stream.value)return false
  const track=stream.value.getVideoTracks?.()[0]
  if(!track||track.readyState!=='live'||!track.getCapabilities)return false
  try{
    return (track.getCapabilities() as MediaTrackCapabilities & {torch?:boolean}).torch===true
  }catch{return false}
})
const busy=ref(false)
// Keyed flash animation matches the approved viewfinder without any
// plaintext screenshot, gallery write or timer that can outlive the camera.
const photoFlashRevision=ref(0)
const message=ref('')
const error=ref('')
const starting=ref(false)
const captureInProgress=computed(()=>busy.value||recording.value)
const captureControlsBusy=computed(()=>captureInProgress.value||starting.value)
const shutterDisabled=computed(()=>busy.value||starting.value||(!recording.value
  &&(!stream.value||cameraZoomBusy.value||torchBusy.value||!canCaptureType.value)))
const previewMirrored=computed(()=>stream.value?.getVideoTracks?.()[0]?.getSettings?.().facingMode==='user')
watch(message,(text,_previous,onCleanup)=>{
  if(!text)return
  const timeout=setTimeout(()=>{message.value=''},3300)
  onCleanup(()=>clearTimeout(timeout))
})
let disposed=false
let cameraWanted=true
let cameraGeneration=0

// Session.online and JS object identity are not camera ownership. Snapshot all
// account/device/key material so genuine changes cancel even an A -> B -> A
// transition; never serialize or persist this in-memory comparison.
function cameraIdentity(session:Session|null) {
  if(!session)return null
  return [session.accountId,session.deviceId,session.device.accountId,
    session.device.deviceId,session.device.deviceSpki,session.device.deviceKey,
    session.device.encryptionKey,session.pkg.v,session.pkg.accountId,
    session.pkg.accountSpki,session.pkg.accountPkcs8,session.pkg.akek,
    session.pkg.signingKeyId,session.pkg.wrappingKeyId,session.pkg.revision] as const
}
type CameraIdentity=ReturnType<typeof cameraIdentity>
function sameIdentity(a:CameraIdentity,b:CameraIdentity):boolean {
  return a!==null && b!==null && a.length===b.length && a.every((value,index)=>value===b[index])
}
// An online/offline hydration of the SAME cryptographic device must never
// overwrite a user's already edited media destination or in-flight presets.
let observedPresetIdentity:CameraIdentity=null
watch(activeSession,session=>{
  const identity=cameraIdentity(session)
  if(sameIdentity(observedPresetIdentity,identity)
    ||observedPresetIdentity===null&&identity===null)return
  observedPresetIdentity=identity
  void reloadCameraPresets()
},{immediate:true})
let observedIdentity=cameraIdentity(activeSession.value)
let streamIdentity:CameraIdentity=null
function ownsCamera(identity:CameraIdentity,generation:number):boolean {
  return !disposed && cameraGeneration===generation
    &&sameIdentity(identity,cameraIdentity(activeSession.value))
}
function discardRecording():void {
  detachRecordingTrackListeners()
  const ticket=activeRecording
  const old=recorder.value
  recorder.value=null
  activeRecording=null
  recording.value=false
  recordingStartedAt.value=null
  recordedSize=0
  // Cancellation/revocation can never become an authorized signed MediaFile.
  // Only already encrypted, successfully written parts remain as interrupted
  // private scratch for later EXPLICIT salvage policy, not automatic playback.
  if(ticket)void ticket.writeTail.then(async()=>{
    try{await interruptEncryptedRecordingDraft(ticket.draftId)}catch{
      // Lost identity/key/expiry must fail closed. Scratch is not published.
    }
    void refreshLocalRecordingDrafts()
    ticket.writerLease?.release()
  }).catch(()=>ticket.writerLease?.release())
  if(recordingTimer!==null){clearTimeout(recordingTimer);recordingTimer=null}
  if(old&&old.state!=='inactive'){
    old.ondataavailable=null
    old.onstop=null
    old.stop()
  }
}

function stopTracks(opened:MediaStream):void {
  for(const track of opened.getTracks())if(track.readyState!=='ended')track.stop()
}
function releaseStream():void {
  // A stream ended by the OS is not an intentional user Stop. Retire its
  // listeners before stopping any remaining tracks or clearing the preview.
  releaseCaptureTrackListeners()
  releaseCaptureTrackListeners=()=>{}
  torchOn.value=false
  torchBusy.value=false
  cameraZoomRange.value=null
  cameraZoom.value=1
  cameraZoomBusy.value=false
  discardRecording()
  if(stream.value)stopTracks(stream.value)
  stream.value=null;streamIdentity=null
  if(video.value)video.value.srcObject=null
}

function flipCamera():void {
  if(!activeSession.value||captureMode.value==='audio'||recording.value
    ||busy.value||starting.value)return
  cameraFacing.value=cameraFacing.value==='environment'?'user':'environment'
  closeCamera()
  cameraWanted=true
  void nextTick().then(startCamera)
}
/** Only available on live tracks that report a genuine zoom capability. */
function refreshHardwareZoom(track:MediaStreamTrack|undefined):void{
  cameraZoomRange.value=null
  cameraZoom.value=1
  if(!track||track.readyState!=='live'||!track.getCapabilities)return
  try{
    const caps=track.getCapabilities() as MediaTrackCapabilities & {
      zoom?:{min:number;max:number;step?:number}
    }
    const zoom=caps.zoom
    if(!zoom||!Number.isFinite(zoom.min)||!Number.isFinite(zoom.max)
      ||zoom.min<=0||zoom.max<=zoom.min||zoom.max>200)return
    // Approved Camera 1.2 exposes 1×–3×, but never fabricates a sensor
    // control outside what the live native hardware itself reports.
    const min=Math.max(1,zoom.min),max=Math.min(3,zoom.max)
    if(max<=min)return
    const step=typeof zoom.step==='number'&&Number.isFinite(zoom.step)
      &&zoom.step>0&&zoom.step<=max-min?zoom.step:0.1
    const actual=(track.getSettings?.() as MediaTrackSettings & {zoom?:number}|undefined)?.zoom
    cameraZoomRange.value={min,max,step}
    cameraZoom.value=typeof actual==='number'&&Number.isFinite(actual)
      ?Math.max(min,Math.min(max,actual)):min
  }catch{cameraZoomRange.value=null}
}
/**
 * Camera 1.2 stores hardware preferences in device-key-encrypted presets.
 * Only a live native track can confirm zoom/torch. Never fake capability,
 * turn on GPS, or retry a rejected camera permission through this path.
 */
async function applyCameraHardwarePreferences():Promise<void>{
  const identity=streamIdentity,generation=cameraGeneration
  const track=stream.value?.getVideoTracks?.()[0]
  if(!track||track.readyState!=='live'||!ownsCamera(identity,generation)
    ||recording.value||busy.value)return
  const ownsTrack=()=>ownsCamera(identity,generation)
    &&stream.value?.getVideoTracks?.()[0]===track&&track.readyState==='live'
  const range=cameraZoomRange.value
  if(captureMode.value==='photo'&&range&&!cameraZoomBusy.value){
    const target=Math.max(range.min,Math.min(range.max,desiredPhotoZoom.value))
    if(Math.abs(target-cameraZoom.value)>=0.00001){
      cameraZoomBusy.value=true
      try{
        await track.applyConstraints({advanced:[{zoom:target}]} as unknown as MediaTrackConstraints)
        if(ownsTrack())cameraZoom.value=target
      }catch{
        if(ownsTrack())error.value='Не удалось применить масштаб из пресета.'
      }finally{if(ownsTrack())cameraZoomBusy.value=false}
    }
  }
  if(!ownsTrack()||torchBusy.value||!torchSupported.value
    ||torchOn.value===desiredTorch.value)return
  torchBusy.value=true
  try{
    await track.applyConstraints({
      advanced:[{torch:desiredTorch.value}],
    } as unknown as MediaTrackConstraints)
    if(ownsTrack())torchOn.value=desiredTorch.value
  }catch{
    if(ownsTrack())error.value='Фонарик из пресета недоступен на этой камере.'
  }finally{if(ownsTrack())torchBusy.value=false}
}
async function setCameraZoom(event:Event):Promise<void>{
  const control=event.target
  const range=cameraZoomRange.value
  if(!(control instanceof HTMLInputElement)||!range||cameraZoomBusy.value
    ||captureMode.value!=='photo'||recording.value||busy.value||starting.value)return
  const desired=Number(control.value)
  const track=stream.value?.getVideoTracks?.()[0]
  const identity=streamIdentity,generation=cameraGeneration
  if(!Number.isFinite(desired)||desired<range.min||desired>range.max
    ||!track||track.readyState!=='live'||!ownsCamera(identity,generation))return
  if(Math.abs(desired-cameraZoom.value)<0.00001)return
  cameraZoomBusy.value=true
  try{
    await track.applyConstraints({advanced:[{zoom:desired}]} as unknown as MediaTrackConstraints)
    if(ownsCamera(identity,generation)&&track===stream.value?.getVideoTracks?.()[0]){
      cameraZoom.value=desired
      desiredPhotoZoom.value=Math.min(3,Math.max(1,desired))
    }
  }catch{
    if(ownsCamera(identity,generation)&&track===stream.value?.getVideoTracks?.()[0]){
      control.value=String(cameraZoom.value)
      error.value='Не удалось применить масштаб камеры.'
    }
  }finally{
    if(ownsCamera(identity,generation)&&track===stream.value?.getVideoTracks?.()[0])
      cameraZoomBusy.value=false
  }
}
/** Light is a real track capability, not a simulated UI toggle. */
async function toggleTorch():Promise<void>{
  if(!activeSession.value||!torchSupported.value||torchBusy.value
    ||recording.value||busy.value||starting.value)return
  const session=cameraIdentity(activeSession.value),generation=cameraGeneration
  const track=stream.value?.getVideoTracks?.()[0]
  if(!track||track.readyState!=='live')return
  const next=!torchOn.value
  torchBusy.value=true
  try{
    await track.applyConstraints({
      advanced:[{torch:next}],
    } as unknown as MediaTrackConstraints)
    if(ownsCamera(session,generation)&&stream.value?.getVideoTracks?.()[0]===track){
      torchOn.value=next
      desiredTorch.value=next
    }
  }catch{
    if(ownsCamera(session,generation)&&stream.value?.getVideoTracks?.()[0]===track){
      // A failed attempt to turn the torch OFF must not claim that it is off.
      error.value='Фонарик недоступен на этой камере.'
    }
  }finally{
    if(ownsCamera(session,generation)&&stream.value?.getVideoTracks?.()[0]===track)
      torchBusy.value=false
  }
}
async function setTorchFromSettings(event:Event):Promise<void>{
  const input=event.target
  if(!(input instanceof HTMLInputElement))return
  await toggleTorch()
  // Native checkbox clicks toggle before the hardware operation resolves.
  // Restore actual last-confirmed state on rejection or camera replacement.
  if(input.isConnected)input.checked=torchOn.value
}
function toggleBlindMode():void{
  if(!activeSession.value)return
  if(!blindMode.value){cameraSheet.value=null;cameraSheetTrigger=null}
  blindMode.value=!blindMode.value
}
function onBlindKeydown(event:KeyboardEvent):void{
  if(!blindMode.value)return
  if(!event.repeat&&!shutterDisabled.value&&['AudioVolumeUp','AudioVolumeDown','VolumeUp','VolumeDown']
    .some(key=>key===event.key||key===event.code)){
    event.preventDefault()
    useShutter()
    return
  }
  if(event.key!=='Tab')return
  trapCameraFocus(event)
}
function trapCameraFocus(event:KeyboardEvent):void{
  const root=event.currentTarget as HTMLElement
  const enabled=[...root.querySelectorAll<HTMLElement>(
    'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary',
  )].filter(control=>control.getClientRects().length>0)
  if(!enabled.length)return
  const first=enabled[0]!,last=enabled[enabled.length-1]!
  if(event.shiftKey&&document.activeElement===first){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&document.activeElement===last){
    event.preventDefault();first.focus()
  }
}
watch([cameraSheet,blindMode],([sheet,blind],_previous,onCleanup)=>{
  if(!sheet&&!blind)return
  function closeOnEscape(event:KeyboardEvent):void{
    if(event.key!=='Escape')return
    event.preventDefault()
    if(blindMode.value)toggleBlindMode()
    else closeCameraSheet()
  }
  document.addEventListener('keydown',closeOnEscape)
  onCleanup(()=>document.removeEventListener('keydown',closeOnEscape))
})
watch(blindMode,async shown=>{
  await nextTick()
  if(disposed||blindMode.value!==shown)return
  if(shown){
    const shutter=document.querySelector<HTMLButtonElement>('[data-testid="camera-blind-shutter"]')
    ;(shutter?.disabled
      ?document.querySelector<HTMLButtonElement>('.blind-back')
      :shutter)?.focus()
  }else{
    document.querySelector<HTMLButtonElement>('[data-testid="camera-header-more"]')
      ?.focus()
  }
})
function cameraAssignmentBlockReason(forCapture=true):string|null{
  if(!selectedAssignment.value)return null
  if(!canCaptureType.value)return 'Задание недоступно в этом режиме съёмки'
  const fields=requiredFields.value,advanced=requiredAdvanced.value
  if(fields?.requiredCategory&&!category.value.trim())
    return 'Категория обязательна по правилам задания'
  if(advanced?.allowedCategories.length
    &&!advanced.allowedCategories.includes(category.value))
    return 'Выберите категорию из списка задания'
  if(description.value.trim().length<(fields?.descriptionMinLength??0))
    return 'Заполните описание по правилам задания'
  if(forCapture&&fields?.requiredGps&&!gps.value)
    return 'GPS обязателен по правилам задания'
  let tags:string[]
  try{tags=parseRulesCsv(privateTags.value,12,48)}
  catch{return 'Проверьте теги по правилам задания'}
  if(advanced?.requiredTags.some(tag=>!tags.includes(tag)))
    return 'Добавьте обязательные теги по правилам задания'
  return null
}
const cameraAssignmentIssue=computed(()=>cameraAssignmentBlockReason(false))
function openCameraSheet(which:'assignment'|'settings',focusGps=false):void{
  // Match the approved Fieldwork camera: no editing capture/policy metadata
  // while the native recorder owns the stream or a photo is being sealed.
  if(!activeSession.value||captureInProgress.value||blindMode.value)return
  if(starting.value&&which!=='settings')return
  cameraSheetTrigger=document.activeElement instanceof HTMLElement?document.activeElement:null
  cameraSheet.value=which
  void nextTick().then(()=>{
    if(cameraSheet.value!==which)return
    const sheet=document.querySelector<HTMLElement>('[data-testid="camera-'+which+'-panel"]')
    const gpsButton=focusGps?sheet?.querySelector<HTMLButtonElement>('[data-testid="camera-gps-locate"]:not(:disabled)'):null
    if(gpsButton){
      gpsButton.scrollIntoView?.({block:'nearest',behavior:'smooth'})
      gpsButton.focus({preventScroll:true})
    }else sheet?.querySelector<HTMLButtonElement>('.camera-sheet-close')?.focus({preventScroll:true})
  })
}
function closeCameraSheet():void{
  const last=cameraSheet.value
  const trigger=cameraSheetTrigger
  cameraSheet.value=null
  cameraSheetTrigger=null
  if(last)void nextTick().then(()=>{
    if(trigger?.isConnected&&trigger!==document.body)trigger.focus()
    else document.querySelector<HTMLButtonElement>('[data-testid="camera-open-'+last+'"]')?.focus()
  })
}
function finishCameraAssignment():void{
  if(!cameraAssignmentIssue.value)closeCameraSheet()
}
function useShutter():void{
  if(shutterDisabled.value)return
  if(captureMode.value==='photo')void capture()
  else if(recording.value)endRecording()
  else void beginRecording()
}
watch([activeSession,captureMode,stream,recording,busy,starting,torchOn,torchBusy,blindMode,gridVisible],
  ()=>{
    cameraShellActions.value={
      owner:cameraHeaderOwner,
      canFlip:!!activeSession.value&&captureMode.value!=='audio'
        &&!recording.value&&!busy.value&&!starting.value,
      canTorch:!!activeSession.value&&torchSupported.value&&!torchBusy.value
        &&!recording.value&&!busy.value&&!starting.value,
      torchOn:torchOn.value,blind:blindMode.value,
      canBlind:!!activeSession.value,
      canConfigure:!!activeSession.value&&!captureControlsBusy.value&&!blindMode.value,
      gridVisible:gridVisible.value,
      openSettings:()=>openCameraSheet('settings'),
      openLocation:()=>openCameraSheet('settings',true),
      toggleGrid:()=>{if(!captureControlsBusy.value&&!blindMode.value)gridVisible.value=!gridVisible.value},
      flip:flipCamera,toggleTorch:()=>{void toggleTorch()},
      toggleBlind:toggleBlindMode,
    }
  },{immediate:true})

/**
 * Explicit browser permission preflight only. The temporary stream is
 * always released; permission success is not proof of future capture
 * rights, sustained hardware access, or persistent OS authorization.
 */
async function requestDevicePermission(which:'camera'|'microphone'):Promise<void>{
  const session=activeSession.value
  if(!session||recording.value||busy.value||starting.value||permissionBusy.value)return
  const identity=cameraIdentity(session)
  if(!navigator.mediaDevices?.getUserMedia){
    devicePermissionStatus.value='Браузер не предоставляет доступ к оборудованию.'
    return
  }
  // A permission grant from another mode may not start a new capture stream.
  const permissionMode=captureMode.value
  permissionBusy.value=true;devicePermissionStatus.value=''
  let temp:MediaStream|null=null,granted=false
  try{
    temp=await navigator.mediaDevices.getUserMedia(which==='camera'
      ?{audio:false,video:{facingMode:{ideal:cameraFacing.value}}}
      :{audio:true,video:false})
    if(disposed||!sameIdentity(identity,cameraIdentity(activeSession.value)))return
    const tracks=temp.getTracks()
    if(tracks.length===0||tracks.some(t=>t.readyState!=='live'))
      throw Error('camera.permission_stream_ended')
    granted=true
    devicePermissionStatus.value=which==='camera'
      ?'Камера доступна для текущей сессии.'
      :'Микрофон доступен для текущей сессии.'
  }catch(e){
    if(!disposed&&sameIdentity(identity,cameraIdentity(activeSession.value)))
      devicePermissionStatus.value=e instanceof Error?e.message:'camera.permission_denied'
  }finally{
    if(temp)stopTracks(temp)
    permissionBusy.value=false
  }
  // The approved UI has ONLY two permission actions inside Camera Settings.
  // They are also the explicit retry after a denied initial camera start.
  // First close the temporary preflight stream; do not race two live cameras.
  const relevant=permissionMode==='photo'?which==='camera'
    :permissionMode==='audio'?which==='microphone'
      :which==='camera'||(effectiveVideoAudio.value&&which==='microphone')
  if(granted&&relevant&&!disposed&&captureMode.value===permissionMode
    &&sameIdentity(identity,cameraIdentity(activeSession.value))
    &&!stream.value&&!starting.value)await openCamera()
}
async function openCamera():Promise<void> {
  cameraWanted=true
  await startCamera()
}
async function startCamera():Promise<void> {
  if(starting.value||stream.value||disposed||!cameraWanted)return
  error.value=''
  if(!activeSession.value){error.value='Сначала создайте или восстановите аккаунт';return}
  if(!navigator.mediaDevices?.getUserMedia){
    error.value=captureMode.value==='audio'
      ?'Браузер не поддерживает доступ к микрофону':'Браузер не поддерживает камеру'
    return
  }
  starting.value=true
  const identity=cameraIdentity(activeSession.value),generation=cameraGeneration
  const mode=captureMode.value
  let opened:MediaStream|null=null
  try{
    opened=await navigator.mediaDevices.getUserMedia({
      audio:mode==='audio'||mode==='video'&&effectiveVideoAudio.value,
      video:mode!=='audio'
        ?{facingMode:{ideal:cameraFacing.value},
          width:{ideal:mode==='video'
            ?effectiveVideoQuality.value==='1080p'?1920:effectiveVideoQuality.value==='480p'?854:1280
            // Request enough native detail for the approved Maximum 1600px
            // JPEG tier even when the user changes quality without restart.
            :1920}}:false,
    })
    await nextTick()
    if(!opened.getTracks().length||opened.getTracks().some(track=>track.readyState!=='live'))
      throw Error('camera.stream_ended')
    if(!cameraWanted||!ownsCamera(identity,generation)||!video.value){
      stopTracks(opened)
      return
    }
    stream.value=opened;streamIdentity=identity
    // Outside a recording, an OS/permission/hardware 'ended' event must
    // discard the stale preview and prevent capture of the last video frame.
    // MediaRecorder has its own fail-closed interruption handlers.
    const tracks=opened.getTracks()
    const onTrackEnded=()=>{
      if(stream.value!==opened||!ownsCamera(identity,generation)
        ||activeRecording||recording.value)return
      error.value=mode==='audio'?'camera.microphone_interrupted':'camera.stream_ended'
      closeCamera() // Explicit user retry only through approved Settings permissions.
    }
    const listened:MediaStreamTrack[]=[]
    for(const track of tracks){
      if(typeof track.addEventListener==='function'){
        track.addEventListener('ended',onTrackEnded)
        listened.push(track)
      }
    }
    releaseCaptureTrackListeners=()=>{
      for(const track of listened)track.removeEventListener('ended',onTrackEnded)
    }
    if(tracks.some(track=>track.readyState!=='live')){
      onTrackEnded()
      return
    }
    torchOn.value=false
    refreshHardwareZoom(mode==='audio'?undefined:opened.getVideoTracks?.()[0])
    if(mode!=='audio')await applyCameraHardwarePreferences()
    const preview=video.value
    if(captureMode.value!=='audio'){
      preview.srcObject=opened
      await preview.play()
    }
    if(!cameraWanted||!ownsCamera(identity,generation)||video.value!==preview){
      stopTracks(opened)
      if(stream.value===opened)releaseStream()
    }
  }catch(e){
    if(opened)stopTracks(opened)
    if(stream.value===opened)releaseStream()
    if(ownsCamera(identity,generation)){
      cameraWanted=false // Denial/play errors require an explicit retry.
      const errorName=e instanceof Error?e.name:''
      if(mode==='audio'&&['NotAllowedError','PermissionDeniedError','SecurityError'].includes(errorName))
        error.value='camera.microphone_permission_denied'
      else if(mode==='audio'&&['NotFoundError','DevicesNotFoundError'].includes(errorName))
        error.value='camera.microphone_unavailable'
      else error.value=e instanceof Error?e.message:'camera.unavailable'
    }
  }finally{
    starting.value=false
    // Serialize requests. Only an intervening ownership/cancel event can
    // schedule this follow-up; ordinary errors cannot create a retry loop.
    if(cameraWanted && !disposed && cameraGeneration!==generation
      &&activeSession.value && !stream.value)void nextTick().then(startCamera)
  }
}
function toggleGPSTracking():void{
  if(!activeSession.value||requiredFields.value?.requiredGps)return
  if(locationEnabled.value){
    desiredGpsTracking.value=false
    setLocationEnabled(false)
  }else obtainGPS()
}
function obtainGPS():void{
  const session=activeSession.value
  if(!session)return
  desiredGpsTracking.value=true
  setLocationEnabled(true)
  requestLocation(cameraLocationScope(session))
}
function refreshStaleCameraLocation():void{
  const session=activeSession.value
  if(session&&latestLocation.value&&locationState.value!=='ready')
    requestLocation(cameraLocationScope(session))
}
watch(locationState,state=>{if(state==='pending')refreshStaleCameraLocation()})
type CaptureGPSConsent=readonly [attempt:number,revision:number]
function consentedGPS(fix:GPSFix|null,[attempt,revision]:CaptureGPSConsent,at:number):GPSFix|null{
  if(!fix)return null
  normalizeGPS(fix,at)
  if(attempt!==gpsAttempt||!locationConsentIsCurrent(revision)||at-fix.recordedAt>GPS_CAPTURE_MAX_AGE_MS)return null
  return fix
}
function assertGPSConsent(fix:GPSFix|null,[attempt,revision]:CaptureGPSConsent):void{
  if(fix&&(attempt!==gpsAttempt||!locationConsentIsCurrent(revision)))
    throw Error('camera.gps_consent_changed')
}
function mediaMime(kind:'video'|'audio'):string{
  if(typeof MediaRecorder==='undefined')throw Error('camera.recorder_unavailable')
  const formats=kind==='video'
    ?['video/webm','video/mp4']
    :['audio/webm','audio/mp4','audio/ogg']
  const format=formats.find(mime=>MediaRecorder.isTypeSupported(mime))
  if(!format)throw Error('camera.media_format_unsupported')
  return format
}
async function beginRecording():Promise<void>{
  const mode=captureMode.value
  const identity=streamIdentity,generation=cameraGeneration
  const contextGeneration=captureContextGeneration
  if(mode==='photo'||recording.value||busy.value||torchBusy.value||!canCaptureType.value
    ||!stream.value||!ownsCamera(identity,generation))return
  const assertOwner=()=>{
    if(!ownsCamera(identity,generation)||contextGeneration!==captureContextGeneration
      ||captureMode.value!==mode)throw Error('camera.identity_changed')
  }
  busy.value=true;error.value='';message.value=''
  let acquiringLease:CameraWriterLease|null=null
  try{
    const required=route.query.assignmentId
    if(typeof required==='string'&&required&&selectedAssignment.value!==required)
      throw Error('assignment.policy_not_verified')
    const startedAt=Date.now()
    // Snapshot values BEFORE recording. Both policy preflight and AES-GCM
    // metadata encryption use these values, never mutable form state.
    const gpsAtStart=[gpsAttempt,locationRevision.value] as const
    const privateFields={
      category:category.value,description:description.value,gps:gps.value,
      tags:parseRulesCsv(privateTags.value,12,48),
    }
    privateFields.gps=consentedGPS(privateFields.gps,gpsAtStart,startedAt)
    assertOwner()
    // Snapshot verified owner policy BEFORE acquiring any recording bytes.
    // MediaFile v1 stays opaque; an independent account-signed capture
    // sidecar will later bind its exact ciphertext manifest digest.
    const intent=selectedAssignment.value
      ?await signedMediaCaptureIntent(
        selectedAssignment.value,mode,startedAt,privateFields)
      :undefined
    assertOwner()
    if(intent&&selectedAssignment.value!==intent.assignmentId)
      throw Error('camera.capture_context_changed')
    assertGPSConsent(privateFields.gps,gpsAtStart)
    const mime=mediaMime(mode)
    const streamRef=stream.value
    if(!streamRef)throw Error('camera.stream_unavailable')
    const tracks=streamRef.getTracks()
    if(!tracks.length||tracks.some(track=>track.readyState!=='live'))
      throw Error('camera.stream_ended')
    const worker=new MediaRecorder(streamRef,recordingOptions(
      mode,mime,effectiveAudioBitrate.value))
    // Create account-key-wrapped journal BEFORE accepting media bytes. Any
    // database/crypto failure refuses to start recording instead of leaving
    // a long-running plaintext-only recording in volatile memory.
    acquiringLease=await acquireCameraWriterLease(activeSession.value!.accountId)
    assertOwner()
    const draftId=await createEncryptedRecordingDraft(mode,mime,acquiringLease)
    assertOwner()
    const token={identity,generation,mode,intent,startedAt,mime,
      privateFields,saveOnStop:false,startedMono:performance.now(),
      stoppedMono:null as number|null,finishedAt:null as number|null,
      draftId,writeTail:Promise.resolve(),nextIndex:0,pendingBytes:0,
      writeError:null as Error|null,writerLease:acquiringLease}
    activeRecording=token
    // Transfer lock lifetime to the recording ticket. Always release only
    // after pending AEAD writes and final E2EE enqueue or interrupt.
    acquiringLease=null
    recordedSize=0
    recorder.value=worker
    // Hardware revoke/interruption can end a track without a MediaRecorder.stop
    // event. Fail closed immediately, never grant upload permission by timeout.
    const onTrackEnded=()=>{
      if(activeRecording!==token)return
      error.value='camera.recording_interrupted'
      closeCamera()
    }
    const listened:MediaStreamTrack[]=[]
    for(const track of tracks){
      if(typeof track.addEventListener==='function'){
        track.addEventListener('ended',onTrackEnded)
        listened.push(track)
      }
    }
    releaseRecordingTrackListeners=()=>{
      for(const track of listened)track.removeEventListener('ended',onTrackEnded)
    }
    if(tracks.some(track=>track.readyState!=='live')){
      onTrackEnded()
      return
    }
    recording.value=true
    recordingStartedAt.value=startedAt
    worker.ondataavailable=event=>{
      if(activeRecording!==token||!event.data.size)return
      const piece=event.data
      recordedSize+=piece.size
      if(recordedSize>MAX_MEDIA_BYTES||piece.size>8*1024*1024
        ||token.pendingBytes+piece.size>MAX_PENDING_CLEAR_BYTES){
        error.value='media.invalid_size'
        closeCamera()
        return
      }
      const index=token.nextIndex++
      token.pendingBytes+=piece.size
      // Explicit single-writer ordering: MediaRecorder callbacks are sync
      // but AES-GCM/IndexedDB are async. A failed commit must not skip an
      // index or allow Stop to publish a partially encrypted recording.
      token.writeTail=token.writeTail.then(async()=>{
        if(token.writeError)return
        await appendEncryptedRecordingSegment(token.draftId,index,piece)
      }).catch(e=>{
        token.writeError=e instanceof Error?e:Error('camera.recording_storage_failed')
        if(activeRecording===token){
          error.value='camera.recording_storage_failed'
          closeCamera()
        }
      }).finally(()=>{token.pendingBytes-=piece.size})
    }
    worker.onerror=()=>{error.value='camera.recording_failed';closeCamera()}
    worker.onstop=()=>{
      if(activeRecording!==token)return
      // Automatic browser/permission interruption is never permission to
      // persist a partial recording. Only user Stop or the bounded timer
      // may turn this ephemeral MediaRecorder buffer into a new MediaFile.
      if(!token.saveOnStop||token.stoppedMono===null||token.finishedAt===null
        ||tracks.some(track=>track.readyState!=='live')){
        error.value='camera.recording_interrupted'
        closeCamera();return
      }
      detachRecordingTrackListeners()
      if(recordingTimer!==null){clearTimeout(recordingTimer);recordingTimer=null}
      recorder.value=null;recording.value=false;recordingStartedAt.value=null
      activeRecording=null
      const bytes=recordedSize;recordedSize=0
      const finishedAt=token.finishedAt
      const durationMs=token.stoppedMono-token.startedMono
      // MediaRecorder.stop() by itself does NOT release the hardware.
      // Release microphone and camera immediately before encryption; a
      // second recording requires the explicit "Включить камеру" action.
      if(stream.value===streamRef){
        stopTracks(streamRef)
        stream.value=null;streamIdentity=null
        if(video.value)video.value.srcObject=null
        cameraWanted=false
      }
      void (async()=>{
        busy.value=true
        try{
          // Native final dataavailable may be encrypted AFTER onstop fires;
          // await every ordered ciphertext commit before any signed enqueue.
          await token.writeTail
          if(token.writeError)throw token.writeError
          assertOwner()
          if(bytes<128||bytes>MAX_MEDIA_BYTES)
            throw Error('media.invalid_size')
          // A formerly valid signed recording claim must not outlive a
          // newly verified local removal while MediaRecorder was active.
          if(token.intent)
            await assertNoVerifiedAssignmentRemoval(token.intent.assignmentId)
          if(!ownsCamera(identity,generation))return
          if(finishedAt<=startedAt)throw Error('camera.recording_duration_invalid')
          // Recheck sensitive consent before generic duration failures. A
          // revoked GPS permission must remain a distinct fail-closed reason.
          if(token.privateFields.gps&&consentedGPS(
            token.privateFields.gps,gpsAtStart,startedAt)!==token.privateFields.gps)
            throw Error('camera.gps_consent_changed')
          assertRecordingDuration(mode,durationMs)
          await sealEncryptedRecordingDraft(token.draftId,durationMs)
          assertOwner()
          // Decrypted bytes only exist in RAM at explicit finalization.
          // Existing MediaFile E2EE encrypts again before durable outbox.
          const recorded=await readCompletedEncryptedRecording(token.draftId)
          assertOwner()
          if(recorded.size!==bytes)throw Error('camera.recording_size_mismatch')
          const suffix=mime.includes('webm')?'webm'
            :mime.includes('ogg')?'ogg':'mp4'
          const file=new File([recorded],
            'recording-'+new Date(startedAt).toISOString()+'.'+suffix,
            {type:mime,lastModified:startedAt})
          const capture:MediaCaptureIntent|undefined=intent
            ?{...intent,finishedAt}:undefined
          const assertCurrent=()=>{
            assertOwner()
            if(intent&&selectedAssignment.value!==intent.assignmentId)
              throw Error('camera.capture_context_changed')
            assertGPSConsent(token.privateFields.gps,gpsAtStart)
          }
          assertCurrent()
          const id=await enqueueEncryptedMedia(file,capture,token.privateFields,assertCurrent)
          // Only after durable signed encrypted MediaFile exists may we GC
          // the scratch ciphertext. A failed GC cannot invalidate success.
          try{await deleteEncryptedRecordingDraft(token.draftId)}catch{}
          void refreshLocalRecordingDrafts()
          if(!ownsCamera(identity,generation))return
          message.value='Запись зашифрована и сохранена локально: '+id.slice(0,8)
        }catch(e){
          // No implicit publication of invalid or interrupted drafts.
          try{await interruptEncryptedRecordingDraft(token.draftId)}catch{}
          void refreshLocalRecordingDrafts()
          if(ownsCamera(identity,generation))
            error.value=e instanceof Error?e.message:'camera.media_failed'
        }finally{
          token.writerLease?.release()
          busy.value=false
        }
      })()
    }
    // Signed intent was captured before async policy/GPS preflight. Reserve
    // enough of its server-visible wall-clock window for both clocks to stay
    // under the same 300s/3000s ceiling when the native max timer fires.
    const stopBudgetMs=Math.min(
      signedRecordingBudget(mode,startedAt,Date.now()),
      (mode==='video'?effectiveVideoMax.value:effectiveAudioMax.value)*1000,
    )
    worker.start(1000)
    recordingTimer=setTimeout(()=>{
      if(activeRecording===token&&worker.state==='recording'){
        token.saveOnStop=true
        token.stoppedMono=performance.now()
        token.finishedAt=Date.now()
        worker.stop()
      }
    },stopBudgetMs)
  }catch(e){
    acquiringLease?.release()
    discardRecording()
    if(ownsCamera(identity,generation))
      error.value=e instanceof Error?e.message:'camera.recording_failed'
  }finally{busy.value=false}
}
function endRecording():void{
  const worker=recorder.value
  if(worker&&worker.state==='recording'){
    if(activeRecording){
      activeRecording.saveOnStop=true
      activeRecording.stoppedMono=performance.now()
      activeRecording.finishedAt=Date.now()
    }
    worker.stop()
  }
}

function closeCamera():void {
  cameraWanted=false;cameraGeneration++
  // Do not replay the previous photo's flash on mode/account changes or
  // after native hardware unexpectedly ends the stream.
  photoFlashRevision.value=0
  gpsAttempt++
  releaseStream()
}
async function capture():Promise<void> {
  const v=video.value
  const identity=streamIdentity,generation=cameraGeneration
  const liveTracks=()=>{
    const tracks=stream.value?.getTracks()
    return !!tracks?.length&&tracks.every(track=>track.readyState==='live')
  }
  const contextGeneration=captureContextGeneration
  if(busy.value||starting.value||cameraZoomBusy.value||torchBusy.value||!v||!stream.value||!ownsCamera(identity,generation)
    ||!liveTracks()||v.videoWidth<1||v.videoHeight<1)return
  // User-facing form preflight complements (never replaces) signed
  // assignment verification before ciphertext is committed.
  const blocked=cameraAssignmentBlockReason()
  if(blocked){
    message.value='';error.value=blocked
    if(!blindMode.value)openCameraSheet('assignment')
    return
  }
  const assertOwner=()=>{
    if(!cameraWanted||!ownsCamera(identity,generation)
      ||!liveTracks()||contextGeneration!==captureContextGeneration)
      throw new Error('camera.identity_changed')
  }
  const assignmentAtCapture=selectedAssignment.value
  const storageAtCapture=photoStorage.value
  const startedAt=Date.now()
  busy.value=true;error.value='';message.value=''
  try{
    if(captureMode.value!=='photo')throw Error('camera.photo_mode_changed')
    // Snapshot private fields at shutter click, before asynchronous JPEG
    // rendering. User edits during toBlob cannot silently change evidence.
    const gpsAtStart=[gpsAttempt,locationRevision.value] as const
    const privateFields={
      category:category.value,description:description.value,gps:gps.value,
      tags:parseRulesCsv(privateTags.value,12,48),
    }
    privateFields.gps=consentedGPS(privateFields.gps,gpsAtStart,startedAt)
    assertOwner()
    const format=cameraPhotoFormat(
      v.videoWidth,v.videoHeight,activeAssignmentPreset.value?.photoAspect??photoAspect.value,activeAssignmentPreset.value?.photoQuality??photoQuality.value)
    const canvas=document.createElement('canvas')
    canvas.width=format.width;canvas.height=format.height
    const ctx=canvas.getContext('2d')
    if(!ctx)throw new Error('camera.canvas_unavailable')
    ctx.drawImage(v,format.sx,format.sy,format.sw,format.sh,
      0,0,format.width,format.height)
    photoFlashRevision.value++
    const jpeg=await new Promise<Blob>((resolve,reject)=>{
      canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('camera.jpeg_failed')),
        'image/jpeg',format.jpegQuality)
    })
    assertOwner()
    // Canvas output strips source EXIF; no device gallery write occurs.
    // Do not silently record a personal photograph when the user entered
    // the camera via an assignment that has no authenticated policy.
    const required=route.query.assignmentId
    if(typeof required==='string'&&required&&selectedAssignment.value!==required)
      throw new Error('assignment.policy_not_verified')
    // An offline photo carries an independently verified, versioned and
    // device-signed snapshot of the assignment policy. Personal v1 stays available.
    const capturedAt=startedAt
    // The policy binding and encrypted metadata use the SAME fields
    // frozen at shutter click, not values edited while Canvas ran.
    privateFields.gps=consentedGPS(privateFields.gps,gpsAtStart,startedAt)
    assertOwner()
    const binding=assignmentAtCapture
      ?await signedCaptureBinding(assignmentAtCapture,capturedAt,privateFields)
      :undefined
    assertOwner()
    if(captureMode.value!=='photo'
      ||selectedAssignment.value!==assignmentAtCapture
      ||photoStorage.value!==storageAtCapture)
      throw Error('camera.capture_context_changed')
    const assertCurrent=()=>{
      assertOwner()
      if(captureMode.value!=='photo'||selectedAssignment.value!==assignmentAtCapture
        ||photoStorage.value!==storageAtCapture)throw Error('camera.capture_context_changed')
      assertGPSConsent(privateFields.gps,gpsAtStart)
    }
    assertCurrent()
    if(storageAtCapture==='p2'){
      const intent:MediaCaptureIntent|undefined=binding
        ?{
          assignmentId:binding.assignmentId,
          ownerAccountId:binding.ownerAccountId,
          contributorAccountId:activeSession.value!.accountId,
          policyRevision:binding.policyRevision,policyHash:binding.policyHash,
          mediaType:'photo',startedAt:capturedAt,
          finishedAt:Math.max(Date.now(),capturedAt+1),
        }:undefined
      const file=new File([jpeg],
        'capture-'+new Date(capturedAt).toISOString()+'.jpg',
        {type:'image/jpeg',lastModified:capturedAt})
      const mediaId=await enqueueEncryptedMedia(file,intent,privateFields,assertCurrent)
      assertOwner()
      message.value='Зашифровано и сохранено локально: '+mediaId.slice(0,8)
    }else{
      const photo=await captureEncrypted(jpeg,binding,privateFields,assertCurrent)
      assertOwner()
      message.value='Зашифровано и сохранено локально: '+photo.photoId.slice(0,8)
    }
  }catch(e){if(ownsCamera(identity,generation))error.value=e instanceof Error?e.message:'camera.capture_failed'}
  finally{busy.value=false}
}
// Restoring a trusted device after a page load is asynchronous. The camera
// must also start when that local identity appears, not just on first mount.
watch(activeSession,session=>{
  const identity=cameraIdentity(session)
  if(!sameIdentity(observedIdentity,identity)){
    closePrivateRecordingReview()
    devicePermissionStatus.value=''
    cameraSheet.value=null
    blindMode.value=false;torchOn.value=false
    // Hardware preferences are scoped to the CURRENT encrypted device key.
    // Never reuse prior account's zoom/torch/GPS intent during a key switch.
    desiredPhotoZoom.value=1;desiredTorch.value=false;desiredGpsTracking.value=false
    localDrafts.value=[];localDraftError.value=''
    observedIdentity=identity;cameraGeneration++
    releaseStream()
    policies.value=[];selectedAssignment.value='';policyNotice.value=''
    ++instructionGeneration;assignmentPrivate.value=null
    assignmentPrivateScope.value=''
    privateInstructionState.value='none'
    category.value='';customCategory.value=false;description.value='';privateTags.value=''
    gpsAttempt++
    message.value='';error.value=''
  }
  if(!session)return
  void refreshLocalRecordingDrafts(true)
  void refreshPolicies()
  void nextTick().then(startCamera)
},{flush:'sync'})
onMounted(()=>{
  cameraModeTarget.value=document.getElementById('camera-mode-slot')
  refreshStaleCameraLocation()
  if(activeSession.value){
    void refreshLocalRecordingDrafts(true)
    void refreshPolicies()
    void nextTick().then(startCamera)
  }
})
watch(availableCaptureModes,modes=>{
  if(!modes.includes(captureMode.value)&&modes[0]&&!recording.value&&!busy.value)
    captureMode.value=modes[0]
})
watch(selectedAssignment,()=>{
  captureContextGeneration++
  category.value='';customCategory.value=false;description.value='';privateTags.value=''
  gpsAttempt++
  if(recording.value)discardRecording()
  void loadPrivateInstructions()
},{flush:'sync'})
watch([()=>route.query.settings,activeSession,captureControlsBusy],([value])=>{
  if(value!=='1'||!activeSession.value||captureControlsBusy.value)return
  openCameraSheet('settings')
  if(cameraSheet.value==='settings'){
    const query={...route.query};delete query.settings
    void router.replace({path:route.path,query})
  }
},{immediate:true,flush:'post'})
watch(()=>route.query.assignmentId,()=>{
  captureContextGeneration++
  gpsAttempt++
  if(recording.value)discardRecording()
  void refreshPolicies()
},{flush:'sync'})
watch(()=>JSON.stringify(activeAssignmentPreset.value),()=>{
  captureContextGeneration++
  if(recording.value)discardRecording()
},{flush:'sync'})
watch([effectiveVideoAudio,effectiveVideoQuality],()=>{
  // Disabling video sound must revoke an already active microphone track;
  // a note about "next session" would otherwise create false privacy.
  if(disposed||!activeSession.value||captureMode.value!=='video'
    ||recording.value||busy.value)return
  closeCamera()
  cameraWanted=true
  void nextTick().then(startCamera)
})
watch(captureMode,()=>{
  gpsAttempt++
  closePrivateRecordingReview()
  closeCamera()
  if(!disposed&&activeSession.value){
    cameraWanted=true
    void nextTick().then(startCamera)
  }
})
onBeforeRouteLeave((_to,from)=>{
  dockTabMemory.save(tabMemoryLease,'camera',{route:from.fullPath,mode:captureMode.value})
})
onUnmounted(()=>{
  gpsAttempt++
  cameraSheet.value=null
  clearCameraShellActions(cameraHeaderOwner)
  if(recordingClockTimer!==null){clearInterval(recordingClockTimer);recordingClockTimer=null}
  closePrivateRecordingReview()
  disposed=true;++instructionGeneration;assignmentPrivate.value=null
  assignmentPrivateScope.value=''
  privateInstructionState.value='none';closeCamera()
})
</script>

<template>
<section class="approved-camera app" data-testid="camera-fieldwork">
<svg aria-hidden="true" style="width:0;height:0;position:absolute;overflow:hidden" xmlns="http://www.w3.org/2000/svg">
<symbol id="i-grid" viewbox="0 0 24 24"><rect height="18" rx="2" width="18" x="3" y="3"></rect><path d="M9 3v18M15 3v18M3 9h18M3 15h18"></path></symbol>
<symbol id="i-flip" viewBox="0 0 24 24"><path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/></symbol>
<symbol id="i-settings" viewbox="0 0 24 24"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15.1l1.2 1.4-2.1 2.1-1.5-1a8 8 0 0 1-2 .9l-.4 1.9h-3l-.5-1.9a8 8 0 0 1-2-.9l-1.6 1-2-2 1.1-1.5a8 8 0 0 1-.8-2L4 12.6v-3l1.9-.5a8 8 0 0 1 .8-2L5.6 5.6l2-2 1.6 1.1a8 8 0 0 1 2-.8l.5-1.9h3l.4 1.9a8 8 0 0 1 2 .8l1.5-1.1 2.1 2-1.2 1.5a8 8 0 0 1 .8 2l1.9.5v3l-1.9.5a8 8 0 0 1-.9 2z"></path></symbol>
<symbol id="i-eye-off" viewbox="0 0 24 24"><path d="M3 3l18 18M10.6 10.7a2 2 0 0 0 2.7 2.7"></path><path d="M7.3 5.4A11.9 11.9 0 0 1 12 4.4c4.5 0 8 3 10 7.6a16.8 16.8 0 0 1-3 4.3M16.5 18a12 12 0 0 1-4.5 1.6C7.5 19.6 4 16.6 2 12a15.9 15.9 0 0 1 3-4.2"></path></symbol>
<symbol id="i-camera" viewbox="0 0 24 24"><path d="M3 8h4l2-3h6l2 3h4v12H3z"></path><circle cx="12" cy="14" r="4"></circle></symbol>
<symbol id="i-folder" viewbox="0 0 24 24"><path d="M3 7V5a2 2 0 0 1 2-2h5l3 3h8v13H3z"></path></symbol>
<symbol id="i-list" viewbox="0 0 24 24"><rect height="18" rx="2" width="16" x="4" y="3"></rect><path d="M8 9h8M8 14h8"></path></symbol>
<symbol id="i-users" viewbox="0 0 24 24"><circle cx="9" cy="8" r="3"></circle><path d="M3 21v-2a6 6 0 0 1 12 0v2M17 6a3 3 0 0 1 0 6m1 5a5 5 0 0 1 3 4"></path></symbol>
<symbol id="i-user" viewbox="0 0 24 24"><circle cx="12" cy="8" r="4"></circle><path d="M4 21v-2a8 8 0 0 1 16 0v2"></path></symbol>
<symbol id="i-filter" viewbox="0 0 24 24"><path d="M3 5h18l-7 8v6l-4 2v-8z"></path></symbol>
<symbol id="i-map" viewbox="0 0 24 24"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15"></path></symbol>
<symbol id="i-check" viewbox="0 0 24 24"><path d="m4 12 5 5L20 6"></path></symbol>
<symbol id="i-x" viewbox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19"></path></symbol>
<symbol id="i-chevron" viewbox="0 0 24 24"><path d="m9 5 7 7-7 7"></path></symbol>
<symbol id="i-info" viewbox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle><path d="M12 10v6M12 7h.01"></path></symbol>
<symbol id="i-plus" viewbox="0 0 24 24"><path d="M12 4v16M4 12h16"></path></symbol>
<symbol id="i-zoom" viewbox="0 0 24 24"><circle cx="10" cy="10" r="6"></circle><path d="m15 15 6 6"></path></symbol>
<symbol id="i-share" viewbox="0 0 24 24"><path d="M12 16V3M7 8l5-5 5 5M4 14v7h16v-7"></path></symbol>
<symbol id="i-wifi-off" viewbox="0 0 24 24"><path d="M3 3l18 18M2 8a17 17 0 0 1 7-3M14 5a17 17 0 0 1 8 3M5 12a11 11 0 0 1 8-2M17 12a11 11 0 0 1 2 1M8 16a5 5 0 0 1 4-1M12 21h.01"></path></symbol>

<symbol id="i-flash" viewBox="0 0 24 24"><path d="M13 2 4 13h7l-1 9 10-12h-7z"/></symbol>
<symbol id="i-video" viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/></symbol>
<symbol id="i-stop" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"/></symbol>
<symbol id="i-chevron-down" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
<symbol id="i-pin" viewBox="0 0 24 24"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="2.5"/></symbol>
<symbol id="i-save" viewBox="0 0 24 24"><path d="M4 3h14l3 3v15H3V3zM7 3v7h10V3M7 21v-8h10v8"/></symbol>
<symbol id="i-volume" viewBox="0 0 24 24"><path d="M3 9v6h4l5 4V5L7 9zM16 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12"/></symbol>
<symbol id="i-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></symbol>
<symbol id="i-mic" viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></symbol>
</svg>
<Teleport :to="cameraModeTarget??'body'" :disabled="!cameraModeTarget">
<nav class="approved-camera mode-tabs" :aria-label="t('Режим съёмки')" data-testid="camera-mode-tabs">
  <button v-for="mode in (['photo','video','audio'] as const)" :key="mode" type="button"
    :class="{active:captureMode===mode}" :aria-pressed="captureMode===mode"
    :data-testid="'camera-mode-tab-'+mode" :disabled="captureControlsBusy||!availableCaptureModes.includes(mode)" @click="captureMode=mode">
    {{ mode==='photo'?t('Фото'):mode==='video'?t('Видео'):t('Аудио') }}
  </button>
</nav>
</Teleport>
<div class="camera-main" :aria-label="t('Камера')">
  <section class="stage" :aria-label="t('Предпросмотр камеры')">
    <div v-show="captureMode!=='audio'" class="finder" id="finder" data-testid="camera-viewfinder"
      :style="{aspectRatio:photoAspect.replace(':',' / ')}">
      <video ref="video" id="live-video" :class="{mirrored:previewMirrored}" autoplay muted playsinline
        :aria-label="t('Живой предпросмотр камеры')"></video>
      <div v-show="gridVisible" class="grid-overlay" id="grid" aria-hidden="true"></div>
      <i class="finder-corner tl"></i><i class="finder-corner tr"></i>
      <i class="finder-corner bl"></i><i class="finder-corner br"></i>
      <div v-if="recording&&captureMode==='video'" class="record-badge" id="record-badge"
        data-testid="camera-record-badge" :title="t('Максимальная длительность: ')+recordingMaxSeconds+t(' с')">
        <span class="rec-dot"></span><span id="record-time">{{recordingTime}}</span>
      </div>
      <div v-if="cameraZoomRange&&cameraZoom>1.01" class="zoom-indicator" id="zoom-indicator"
        data-testid="camera-zoom-indicator">{{cameraZoom.toFixed(1)}}×</div>
      <div v-if="photoFlashRevision>0" :key="photoFlashRevision" class="snap-flash show" id="snap-flash"
        data-testid="camera-snap-flash" aria-hidden="true"></div>
    </div>
    <div v-if="captureMode==='audio'" class="audio-stage" id="audio-stage" :class="{recording}"
      data-testid="camera-audio-view" :aria-label="t('Диктофон — запись без видео')">
      <span class="audio-emblem"><svg class="ico" aria-hidden="true"><use href="#i-mic"/></svg></span>
      <div class="audio-bars" aria-hidden="true"><i v-for="bar in 9" :key="bar"></i></div>
      <strong>{{ t('Диктофон') }}</strong><small>{{ t('Только аудио, без видеозаписи') }}</small>
      <span v-if="recording" class="audio-elapsed" id="audio-elapsed">{{recordingTime}}</span>
    </div>
    <p v-if="!blindMode&&(message||error)" class="toast" :class="{error}" :role="error?'alert':'status'"
      :data-testid="error?'camera-capture-error':'camera-recording-status'" id="capture-feedback">{{ t(error||message) }}</p>
  </section>
  <section class="bottom-controls" :aria-label="t('Управление съёмкой')">
    <div class="gps-line">
      <button v-show="gpsStatusVisible" type="button" class="gps-pill" id="gps-status"
        :class="{ready:!!gps}" :disabled="captureControlsBusy" data-testid="camera-gps-pill" @click="openCameraSheet('settings',true)">
        <span class="gps-dot" aria-hidden="true"></span>
        <span id="gps-text">{{gps?'GPS ±'+Math.round(gps.accuracyMeters)+t(' м · ')+formatCoordinatePair(gps):gpsError?t('GPS недоступен'):gpsLoading?t('GPS: поиск…'):gpsTracking?t('GPS: ожидание'):t('GPS выключен')}}</span>
      </button>
    </div>
    <div class="capture-row">
      <button type="button" class="context-action" data-testid="camera-open-assignment"
        :disabled="captureControlsBusy" @click="openCameraSheet('assignment')" :aria-label="t('Задание и данные снимка')">
        <svg class="ico" aria-hidden="true"><use href="#i-list"/></svg><strong>{{ t('Задание') }}</strong>
      </button>
      <div class="shutter-wrap">
        <button type="button" class="shutter" id="shutter" :class="{video:captureMode!=='photo',audio:captureMode==='audio',recording}"
          :aria-label="captureMode==='photo'?t('Сделать снимок'):recording?t('Остановить запись'):t('Начать запись')"
          :disabled="shutterDisabled" @click="useShutter"><span></span></button>
      </div>
      <button type="button" class="context-action" data-testid="camera-open-settings"
        :disabled="captureInProgress" @click="openCameraSheet('settings')" :aria-label="t('Настройки камеры и пресеты')">
        <svg class="ico" aria-hidden="true"><use href="#i-settings"/></svg><strong>{{ t('Настройки') }}</strong>
      </button>
    </div>
  </section>
</div>
<Teleport to="body">
      <div class="approved-camera sheet-layer" v-if="cameraSheet" data-testid="camera-details" @click.self="closeCameraSheet">
        <section v-if="cameraSheet==='settings'" class="sheet camera-config-card"
          data-testid="camera-settings-panel"
          role="dialog" aria-modal="true" aria-labelledby="camera-settings-title"
          @keydown.tab="trapCameraFocus">
          <div class="sheet-handle" aria-hidden="true"></div>
          <header class="sheet-heading">
            <strong id="camera-settings-title">{{ t('Настройки камеры') }}</strong>
            <button type="button" class="camera-sheet-close"
              data-testid="camera-sheet-close" :aria-label="t('Закрыть настройки')"
              @click="closeCameraSheet">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M5 5 19 19M19 5 5 19"/>
              </svg>
            </button>
          </header>
          <div v-if="starting" class="sheet-body camera-source-body">
            <p role="status" class="sheet-note">{{ t('Ожидаем доступ к камере или микрофону.') }}</p>
            <p v-if="activeAssignmentPreset" class="sheet-note" data-testid="active-assignment-preset">{{ t('Пресет камеры задания') }}: {{ activeAssignmentPreset.name }}. {{ t('Настройки устройства не перезаписываются.') }}</p>
          </div>
          <div v-else class="sheet-body camera-source-body">
          <section class="sheet-section camera-preset-section" data-testid="camera-presets">
            <span class="section-title">{{ t('Пресеты камеры') }}</span>
            <p v-if="activeAssignmentPreset" class="sheet-note" data-testid="active-assignment-preset">{{ t('Пресет камеры задания') }}: {{ activeAssignmentPreset.name }}. {{ t('Настройки устройства не перезаписываются.') }}</p>
            <div class="sheet-pill-row" role="group" :aria-label="t('Пресеты камеры')"
              data-testid="camera-preset-select" :data-selected-preset="selectedPresetId">
              <button v-for="preset in cameraPresetCatalog.presets" :key="preset.id"
                type="button" class="preset-pill" :class="{selected:selectedPresetId===preset.id}"
                :aria-pressed="selectedPresetId===preset.id" :data-preset-id="preset.id"
                :disabled="presetBusy||busy||recording"
                @click="selectedPresetId=preset.id;pickCameraPreset()">{{preset.name}}</button>
            </div>
            <label class="sheet-field" for="camera-preset-name">{{ t('Название пресета') }}<input id="camera-preset-name" v-model="presetName" maxlength="36"
              autocomplete="off" :disabled="presetBusy||busy||recording"
              data-testid="camera-preset-name"></label>
            <div class="sheet-actions">
              <button type="button" class="sheet-btn primary" data-testid="camera-preset-save"
                :disabled="presetBusy||busy||recording||!presetName.trim()"
                @click="writeCameraPreset('save')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 3h14l3 3v15H3V3zM7 3v7h10V3M7 21v-8h10v8"/></svg> {{ t('Сохранить пресет') }}</button>
              <button type="button" class="sheet-btn" data-testid="camera-preset-add"
                :disabled="presetBusy||captureControlsBusy"
                @click="writeCameraPreset('add')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg> {{ t('Добавить пресет') }}</button>
            </div>
            <p v-if="presetNotice" data-testid="camera-preset-status"
              role="status" class="sheet-note">{{ t(presetNotice) }}</p>
            <p class="sheet-note">{{ t('Параметры ниже можно сохранять в выбранный пресет.') }}</p>
          </section>

        <section class="sheet-section" :aria-label="t('Фото')">
          <span class="section-title">{{ t('Фото') }}</span>
          <label class="sheet-field" for="camera-photo-aspect">{{ t('Пропорции') }}<select id="camera-photo-aspect" v-model="photoAspect" :disabled="busy||recording"
            data-testid="camera-photo-aspect">
            <option value="1:1">1:1</option>
            <option value="4:3">4:3</option>
            <option value="3:2">3:2</option>
            <option value="16:9">16:9</option>
          </select></label>
          <label class="sheet-field" for="camera-photo-quality">{{ t('Качество фото') }}<select id="camera-photo-quality" v-model="photoQuality" :disabled="busy||recording"
            data-testid="camera-photo-quality">
            <option value="maximum">{{ t('Максимальное') }}</option>
            <option value="high">{{ t('Высокое') }}</option>
            <option value="medium">{{ t('Среднее') }}</option>
            <option value="low">{{ t('Низкое') }}</option>
          </select></label>
          <template v-if="cameraZoomRange&&captureMode==='photo'">
            <label class="sheet-slider" for="camera-photo-zoom">
              <span class="slider-head">{{ t('Масштаб') }} <strong>{{cameraZoom.toFixed(1)}}×</strong></span><input id="camera-photo-zoom" type="range" data-testid="camera-photo-zoom"
              :min="cameraZoomRange.min" :max="cameraZoomRange.max"
              :step="cameraZoomRange.step" :value="cameraZoom"
              :disabled="cameraZoomBusy||busy||recording||starting"
              @change="setCameraZoom"></label>
          </template>
          <p v-else class="sheet-note" data-testid="camera-photo-zoom-unavailable">
            Масштаб доступен только при поддержке подключённой камеры.
          </p>
        <label class="camera-appearance-setting setting-toggle"><span><strong>{{ t('Сетка кадрирования 3х3') }}</strong><small>{{ t('Не показывается на готовых кадрах.') }}</small></span><input type="checkbox" v-model="gridVisible" data-testid="camera-grid-setting"></label>
          <label class="camera-appearance-setting setting-toggle"><span><strong>{{ t('Фонарик') }}</strong><small>{{ t('Если поддерживается устройством') }}</small></span><input type="checkbox" data-testid="camera-photo-torch"
              :checked="torchOn"
              :disabled="!torchSupported||torchBusy||busy||recording||starting"
              @change="setTorchFromSettings"></label>
        </section>
        <section class="sheet-section" :aria-label="t('Видео')">
          <span class="section-title">{{ t('Видео') }}</span>
          <label class="sheet-field" for="camera-video-quality">{{ t('Качество видео') }}<select id="camera-video-quality" v-model="videoQuality"
            :disabled="busy||recording||starting" data-testid="camera-video-quality">
            <option value="480p">480p</option>
            <option value="720p">720p</option>
            <option value="1080p">1080p</option>
          </select></label>
          <p class="sheet-note">Разрешение запрашивается при следующем включении камеры.
            Фактическое разрешение зависит от устройства.</p>
          <label class="sheet-slider" for="camera-video-duration"><span class="slider-head">{{ t('Максимальная длительность видео') }} <strong>{{cameraDurationLabel(videoMaxSeconds)}}</strong></span><input id="camera-video-duration" v-model.number="videoMaxSeconds"
            type="range" min="5" max="300" step="5" :disabled="busy||recording"
            data-testid="camera-video-duration"></label>
          <label class="setting-toggle"><span><strong>{{ t('Записывать звук в видео') }}</strong><small>{{ t('Используется разрешённый микрофон.') }}</small></span><input type="checkbox" v-model="videoAudioEnabled"
              :disabled="captureControlsBusy" data-testid="camera-video-audio"></label>
        </section>
        <section class="sheet-section" :aria-label="t('Аудио')">
          <span class="section-title">{{ t('Аудио') }}</span>
          <label class="sheet-field" for="camera-audio-bitrate">{{ t('Качество аудио') }}<select id="camera-audio-bitrate" v-model.number="audioTargetBitrate"
            :disabled="recording||busy" data-testid="camera-audio-bitrate">
            <option v-for="rate in AUDIO_TARGET_BITRATES" :key="rate" :value="rate">
              {{ rate/1000 }} {{ t('кбит/с') }}
            </option>
          </select></label>
          <label class="sheet-slider" for="camera-audio-duration"><span class="slider-head">{{ t('Максимальная длительность аудио') }} <strong>{{cameraDurationLabel(audioMaxSeconds)}}</strong></span><input id="camera-audio-duration" v-model.number="audioMaxSeconds"
            type="range" min="5" max="3000" step="5" :disabled="busy||recording"
            data-testid="camera-audio-duration"></label>
          <p class="sheet-note">{{ t('Аудио записывается без видеопотока. Фактический битрейт зависит от браузера и кодека.') }}</p>
        </section>
        <section class="sheet-section" data-testid="camera-geolocation-section">
          <span class="section-title">{{ t('Геолокация') }}</span>
        <label class="setting-toggle" :class="{'setting-disabled':requiredFields?.requiredGps}"><span><strong>{{ t('Отслеживать GPS') }}</strong><small>{{requiredFields?.requiredGps?t('Включено обязательно по правилам задания'):t('Можно выключить для следующей съёмки')}}</small></span><input type="checkbox" data-testid="camera-gps-tracking"
            :checked="gpsTracking||!!requiredFields?.requiredGps"
            :disabled="!!requiredFields?.requiredGps||busy||recording"
            @change="toggleGPSTracking"></label>
        <p v-if="requiredFields?.requiredGps" class="sheet-note"
          data-testid="camera-gps-required">
          Отслеживание геолокации требуется подписанными правилами задания.
          Для получения координат нажмите «Определить координаты».
        </p>
        <label class="setting-toggle"><span><strong>{{ t('Показывать GPS над кнопкой «Снять»') }}</strong><small>{{ t('Это не влияет на запись координат.') }}</small></span><input type="checkbox" v-model="gpsStatusVisible" data-testid="camera-gps-visibility"></label>
        <p v-if="desiredGpsTracking&&!gpsTracking&&!gps" class="sheet-note"
          data-testid="camera-preset-gps-consent">
          Для GPS из пресета требуется новое разрешение. Нажмите «Определить координаты».
        </p>
        <div class="info-stat" data-testid="camera-gps-settings-status">
          <span>{{latestLocation&&!gps?t('Последняя позиция'):t('Текущий статус')}}</span>
          <b role="status">{{latestLocation?formatGPS(latestLocation):gpsError?t('GPS недоступен'):gpsLoading?t('Определяем…'):gpsTracking?t('Ожидает координаты'):t('Выключен')}}</b>
        </div>
        <button type="button" class="sheet-btn" :disabled="gpsLoading||captureControlsBusy" data-testid="camera-gps-locate" @click="obtainGPS">
          <svg class="ico" aria-hidden="true"><use href="#i-pin"/></svg> {{gpsLoading?t('Определяем…'):t('Определить координаты')}}
        </button>
        <p v-if="gpsError" class="sheet-note" role="status">{{ t(gpsErrorText) }}</p>
        <p class="sheet-note">{{ t('Геолокация запрашивается с разрешения устройства. Браузер может приостанавливать GPS при сворачивании приложения.') }}</p>
        </section>
        <section class="sheet-section" data-testid="camera-permissions">
          <span class="section-title">{{ t('Разрешения устройства') }}</span>
          <div class="sheet-actions">
            <button type="button" class="sheet-btn" data-testid="camera-permission-camera"
              :disabled="permissionBusy||busy||recording||starting"
              @click="requestDevicePermission('camera')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="14" r="4"/></svg> {{ t('Разрешить камеру') }}</button>
            <button type="button" class="sheet-btn" data-testid="camera-permission-microphone"
              :disabled="permissionBusy||busy||recording||starting"
              @click="requestDevicePermission('microphone')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg> {{ t('Разрешить микрофон') }}</button>
          </div>
          <p class="sheet-note">Камера нужна для фото и видео; микрофон — для аудио и видео со звуком.
            Браузер запросит разрешение отдельно.</p>
          <p v-if="devicePermissionStatus" role="status"
            data-testid="camera-permission-status">{{ t(devicePermissionStatus) }}</p>
        </section>
      <section v-if="localDrafts.length" class="sheet-section"
        data-testid="camera-encrypted-draft-recovery">
        <h2>{{ t('Сохранённые зашифрованные фрагменты') }}</h2>
        <p class="sheet-note">{{ t('После прерывания доступны только для приватного просмотра на этом устройстве. Частичный файл может не воспроизводиться из-за формата браузера. Ничего не отправляется в облако автоматически.') }}</p>
        <ul>
          <li v-for="draft in localDrafts" :key="draft.recordingId"
            :data-testid="'camera-encrypted-draft-'+draft.recordingId">
            {{ draft.kind==='audio'?t('Аудио'):t('Видео') }} ·
            {{ draft.chunkCount }} {{ t('фрагментов') }} ·
            {{ Math.ceil(draft.plainBytes/1024) }} {{ t('КиБ') }} ·
            {{ draft.state==='writing'?t('Возможна незавершённая запись в другой вкладке'):draft.state==='interrupted'?t('Прервана'):t('Не отправлена') }}
            <div class="action-row">
              <button v-if="draft.state==='writing'" type="button"
                :disabled="recording||busy" @click="checkAbandonedPrivateRecordingDraft(draft.recordingId)">
                Проверить прерванную запись
              </button>
              <button v-if="draft.state!=='writing'" type="button" :disabled="recording||busy"
                @click="reviewPrivateRecordingDraft(draft.recordingId)">
                Просмотреть локально
              </button>
              <button v-if="draft.state!=='writing'" type="button" :disabled="recording||busy"
                @click="removePrivateRecordingDraft(draft.recordingId)">
                Удалить фрагменты
              </button>
            </div>
          </li>
        </ul>
        <div v-if="privateReviewUrl" data-testid="camera-private-draft-preview">
          <audio v-if="privateReviewKind==='audio'" controls :src="privateReviewUrl"
            :aria-label="t('Приватный предпросмотр аудиофрагментов')"/>
          <video v-else controls playsinline :src="privateReviewUrl"
            :aria-label="t('Приватный предпросмотр видеофрагментов')"/>
          <button type="button" @click="closePrivateRecordingReview">{{ t('Закрыть предпросмотр') }}</button>
        </div>
      </section>
      <p v-if="localDraftError" role="alert" class="error-text"
        data-testid="camera-draft-error">{{ t(localDraftError) }}</p>
          </div>
        </section>
        <section v-else class="sheet camera-assignment-card"
          data-testid="camera-assignment-panel"
          role="dialog" aria-modal="true" aria-labelledby="camera-assignment-title"
          @keydown.tab="trapCameraFocus">
          <div class="sheet-handle" aria-hidden="true"></div>
          <header class="sheet-heading">
            <strong id="camera-assignment-title">{{ t('Задание и данные съёмки') }}</strong>
            <button type="button" class="camera-sheet-close"
              data-testid="camera-sheet-close" :aria-label="t('Закрыть задание')"
              @click="closeCameraSheet">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M5 5 19 19M19 5 5 19"/>
              </svg>
            </button>
          </header>
          <div class="sheet-body camera-source-body">
            <div class="sheet-section">
              <span class="section-title">{{ t('Задание') }}</span>
              <label class="sheet-field">
                Выбрать задание
                <select id="camera-assignment" v-model="selectedAssignment" :disabled="captureControlsBusy"
                  @change="rememberCaptureAssignment">
                  <option value="">{{ t('Личная съёмка') }}</option>
                  <option v-for="policy in policies" :key="policy.assignmentId" :value="policy.assignmentId">
                    {{selectedAssignment===policy.assignmentId&&visiblePrivateInstructions
                      ?visiblePrivateInstructions.title:assignmentTitles[policy.assignmentId]??t('Задание #')+policy.assignmentId.slice(0,8)}}
                  </option>
                </select>
              </label>
              <div class="instruction" id="task-instructions" data-testid="camera-private-instructions">
                <template v-if="selectedAssignment&&visiblePrivateInstructions">
                  <div v-if="visiblePrivateInstructions.instructions">{{visiblePrivateInstructions.instructions}}</div>
                  <div v-if="currentMediaInstruction" data-testid="camera-media-instruction">{{currentMediaInstruction}}</div>
                </template>
                <span v-else-if="policyNotice" role="status">{{ t(policyNotice) }}</span>
                <span v-else-if="selectedAssignment" role="status">
                  {{privateInstructionState==='loading'?t('Загружаем инструкции…'):t('Инструкции задания недоступны.')}}
                </span>
                <span v-else>{{ t('Личная съёмка без требований задания.') }}</span>
              </div>
              <span v-if="requiredFields?.requiredGps" class="tag" data-testid="camera-required-gps">
                GPS обязателен по правилам задания
              </span>
              <span v-if="requiredFields?.requiredCategory" class="tag" data-testid="camera-required-category">
                Категория обязательна по правилам задания
              </span>
            </div>
            <div class="sheet-section" data-testid="camera-capture-fields">
              <span class="section-title">{{ t('Данные следующих снимков') }}</span>
              <label class="sheet-field" for="camera-category">Категория
                <select v-if="requiredAdvanced?.allowedCategories.length" id="camera-category"
                  v-model="category" data-testid="camera-category-select" :required="!!requiredFields?.requiredCategory">
                  <option value="">{{ t('Без категории') }}</option>
                  <option v-for="name in requiredAdvanced.allowedCategories" :key="name" :value="name">{{name}}</option>
                </select>
                <select v-else id="camera-category" :value="customCategory?'custom':''" data-testid="camera-category-select"
                  @change="customCategory=($event.target as HTMLSelectElement).value==='custom';if(!customCategory)category=''">
                  <option value="">{{ t('Без категории') }}</option>
                  <option value="custom">{{category||t('Ввести категорию…')}}</option>
                </select>
              </label>
              <label v-if="customCategory&&!requiredAdvanced?.allowedCategories.length" class="sheet-field">
                Название категории
                <input v-model="category" type="text" maxlength="64" autocomplete="off">
              </label>
              <label class="sheet-field">
                Описание съёмки
                <textarea id="camera-description" v-model="description" maxlength="4000"
                  rows="3" :placeholder="t('Информация для будущих кадров')"/>
              </label>
              <label v-if="requiredAdvanced?.requiredTags.length" class="sheet-field">
                Обязательные теги
                <input id="camera-tags" v-model="privateTags" type="text" autocomplete="off" data-testid="camera-tags"
                  :placeholder="requiredAdvanced.requiredTags.join(', ')" maxlength="600">
              </label>
              <p class="sheet-note">{{ t('Категория, ракурс и описание применяются к следующим материалам.') }}</p>
            </div>
            <p v-if="cameraAssignmentIssue&&error" class="sheet-note" role="status">{{cameraAssignmentIssue}}</p>
            <button type="button" class="sheet-btn primary" data-testid="camera-assignment-finish"
              :disabled="!!cameraAssignmentIssue" @click="finishCameraAssignment">{{ t('Готово') }}</button>
          </div>
        </section>
      </div>
      <div v-if="blindMode" class="approved-camera privacy-cover" id="privacy-cover"
        data-testid="camera-blind-overlay" role="dialog" aria-modal="true" aria-labelledby="camera-blind-title"
        @keydown="onBlindKeydown">
        <span class="eye-icon"><svg class="ico" aria-hidden="true"><use href="#i-eye-off"/></svg></span>
        <h2 id="camera-blind-title">{{ t('Слепой режим') }}</h2>
        <p>{{ t('Что-бы другие не видели, что вы делаете 👻') }}</p>
        <div v-if="recording" class="blind-timer" id="blind-timer">
          <span class="rec-dot" aria-hidden="true"></span><span id="blind-record-time">{{recordingTime}}</span>
        </div>
        <div class="blind-controls">
          <button type="button" class="blind-shutter" id="blind-shutter" data-testid="camera-blind-shutter"
            :class="{video:captureMode!=='photo',audio:captureMode==='audio',recording}" :disabled="shutterDisabled"
            :aria-label="captureMode==='photo'?t('Снять в слепом режиме'):recording?t('Остановить запись'):captureMode==='audio'?t('Начать запись аудио'):t('Начать запись видео')"
            @click="useShutter"><span></span></button>
          <p class="blind-note" id="blind-note">
            {{captureMode==='photo'?t('Если клавиши громкости недоступны — нажмите кнопку'):
              captureMode==='audio'?t('Нажмите для начала или завершения аудиозаписи'):t('Нажмите для начала или завершения видеозаписи')}}
          </p>
        </div>
        <button type="button" class="blind-back" @click="toggleBlindMode">{{ t('Вернуться назад') }}</button>
      </div>
</Teleport>
</section>
</template>
<style scoped src="../ui/approved/camera.css"></style>
