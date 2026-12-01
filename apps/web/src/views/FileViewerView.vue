<script setup lang="ts">
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import {t} from '../ui/fieldwork/ui-language'
import { formatCoordinatePair,formatGPS } from '../ui/fieldwork/format-gps'
import {createPhotoSwipe} from '../ui/fieldwork/photo-swipe'
import {dockRoot} from '../ui/fieldwork/dock-tab-memory'
import {computed,nextTick,onBeforeUnmount,onMounted,onUnmounted,ref,watch} from 'vue'
import {onBeforeRouteLeave,onBeforeRouteUpdate,RouterLink,useRoute,useRouter} from 'vue-router'
import {
  armBrowserReturn,discardBrowserReturnContext,
  peekOriginPager,peekOriginBreadcrumb,peekOriginWindow,noteViewerPosition,
} from '../features/browser/application/browser-return-context'
import {activeSession} from '../features/identity/application/session'
import {sameSessionDevice} from '../features/identity/application/session-device'
import PublicCardPublication from '../features/media/ui/PublicCardPublication.vue'
import {readPublicationSource} from '../features/media/application/public-card-publisher'
import {cachedPublicSource,flushAssignmentOutbox,listAssignmentOperations,queuePublicPolicy,readPublicPolicyDraft}
  from '../features/assignments/application/assignment-outbox'
import type {PublicationSource,PublicPolicyDraft,PublicPolicyField}
  from '../features/media/application/public-card-policy'
import {contentEditState,flushContentEdits,queueContentEdit,readContentHead,type ContentHead}
  from '../features/local-storage/application/private-content-revision'
import {getCachedAssignmentForEdit,getServerAssignmentForEdit,listCachedAssignmentSnapshots,assignmentFilesOpenAt,signedPolicyRequirements,signedAdvancedRequirements,
  verifySignedAssignmentPolicy,effectiveAssignmentEnvelope,type AssignmentListing} from '../features/assignments/application/assignment-outbox'
import {assignmentEditScopes,requireAssignmentEditing,ownerPhotoEditIntent} from '../features/assignments/application/assignment-edit-guard'
import {assignmentFileName,signedNumberFiles} from '../features/assignments/domain/assignment-file-number'
import {localDatetime} from '../features/assignments/application/schedule-editor'
import {openOwnerAssignment} from '../features/assignments/infrastructure/assignment-crypto'
import {validateAdvancedFields} from '../features/assignments/domain/advanced-rules'
const publicationOpen=ref(false)
const downloadOpen=ref(false)
let downloadIntent:{url:string;session:NonNullable<typeof activeSession.value>}|null=null
function cancelDownload():void{downloadOpen.value=false;downloadIntent=null;void nextTick(()=>(document.querySelector<HTMLButtonElement>('[data-testid="viewer-header-more"]')??document.querySelector<HTMLButtonElement>('.shell-header button[aria-label="'+t('Скачать')+'"]'))?.focus())}
const photoFullscreen=ref(false)
const photoFullscreenDialog=ref<HTMLElement|null>(null)
function closePhotoFullscreen():void{
  photoFullscreen.value=false
  void nextTick(()=>photoElement.value?.closest('button')?.focus())
}
async function openPhotoFullscreen():Promise<void>{
  if(!fileUrl.value||preview.value?.type!=='photo')return
  const source=fileUrl.value,identity=activeSession.value
  if(document.fullscreenElement){
    try{await document.exitFullscreen()}catch{return}
  }
  if(fileUrl.value!==source||!sameSessionDevice(identity,activeSession.value))return
  photoFullscreen.value=true
  void nextTick(()=>photoFullscreenDialog.value?.querySelector<HTMLButtonElement>('button')?.focus())
}
function fullscreenTab(event:KeyboardEvent):void{
  const controls=[...photoFullscreenDialog.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[]]
  const first=controls[0],last=controls.at(-1)
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
}
import {pauseViewerPlayback} from '../features/browser/application/viewer-playback'
import {setViewerShellActions}
  from '../features/browser/application/viewer-shell-actions'
import {
  listLocalPhotos,listCloudPhotos,readLocalPhoto,readCloudPhoto,
  readLocalPhotoMetadata,readCloudPhotoMetadata,type PhotoDetailsEdit,
} from '../features/photo-sync/application/p1-photo'
import type {StoredPhoto,CloudPhoto} from '../features/photo-sync/application/p1-photo'
import {
  listLocalMedia,listCloudMedia,readLocalMedia,readCloudMedia,
} from '../features/media/application/media-outbox'
import type {StoredMedia,CloudMedia} from '../features/media/application/media-outbox'
import type {ManualCoordinates} from '../features/media/domain/media-crypto'
import {enqueueEncryptedMedia} from '../features/media/application/media-outbox'
import {registerSafeDerivativeCandidate} from '../features/media/application/safe-derivatives'
import {
  isPersonalMediaCopyChanged,mayCopyPersonalMediaSource,parsePersonalCoordinates,
  validatePersonalMediaCopy,
} from '../features/browser/application/personal-media-copy'
import type {PersonalMediaCopyDraft} from '../features/browser/application/personal-media-copy'
import {captureVideoStill,stillName} from '../features/browser/application/video-still'
import {exportRealVideoClip} from '../features/browser/application/video-clip-export'
import {audioClipName,makeWavClip,probeBoundedAudioDuration} from '../features/browser/application/audio-wav'
import {cropFileName,cropPhoto} from '../features/browser/application/photo-crop'
import {describePhotoExportError}
  from '../features/browser/application/photo-export-budget'
import {drawLivePhotoPreview}
  from '../features/browser/application/photo-live-preview'
import {choosePhotoAspect} from '../features/browser/application/photo-aspect-presets'
import type {PhotoAspectPreset} from '../features/browser/application/photo-aspect-presets'
import type {CropSelection,CroppedPhoto} from '../features/browser/application/photo-crop'
import type {PhotoAdjustments} from '../features/browser/application/photo-effects'
import {flattenPhotoAnnotations,MAX_TEXT_MARKS,validateTextMarks} from '../features/browser/application/photo-text'
import {MAX_SHAPE_MARKS} from '../features/browser/application/photo-shapes'
import type {PhotoShapeMark,ShapeKind} from '../features/browser/application/photo-shapes'
import {
  drawPhotoStrokes,MAX_PHOTO_STROKES,MAX_STROKE_POINTS,
  MAX_TOTAL_STROKE_POINTS,
} from '../features/browser/application/photo-strokes'
import type {PhotoStroke,StrokeTool,StrokePoint} from '../features/browser/application/photo-strokes'
import {MAX_PHOTO_BLACKOUTS} from '../features/browser/application/photo-blackouts'
import type {PhotoBlackout} from '../features/browser/application/photo-blackouts'
import {
  initialPhotoHistory,recordPhotoEdit,travelPhotoHistory,
  canPhotoUndo,canPhotoRedo,
} from '../features/browser/application/photo-history'
import type {PhotoEditHistory,PhotoEditSnapshot} from '../features/browser/application/photo-history'
import type {PhotoTextMark} from '../features/browser/application/photo-text'
import {
  photoInlinePoint,prepareInlineText,
} from '../features/browser/application/photo-inline-placement'
import type {WavClip} from '../features/browser/application/audio-wav'
import type {VideoStill} from '../features/browser/application/video-still'
import {buildCatalog,filterCatalog} from '../features/browser/application/catalog'
import {makeBrowserFolderThumbnail} from '../features/browser/application/browser-folder-thumbnail'
import MediaSharePanel from '../features/media/ui/MediaSharePanel.vue'
import SharePanel from '../features/sharing/SharePanel.vue'
import {appendAuthenticatedCatalogPage}
  from '../features/browser/application/authenticated-catalog-page'
import {findViewerTargetInBoundedIndex}
  from '../features/browser/application/viewer-index-target'
import type {CatalogItem,CatalogType} from '../features/browser/application/catalog'
import {
  adjacentFiles,parseViewerTarget,safeDownloadName,viewerKey,
} from '../features/browser/application/viewer-navigation'

type PrivateGPS={latitude:number;longitude:number;accuracyMeters:number}
type Preview={
  type:CatalogType;mime:string;name:string;description:string
  category:string;tags:string[];gps:PrivateGPS|null
  coordinates?:ManualCoordinates;assignmentCapture?:boolean;assignmentId?:string;localAssignmentMedia?:boolean
  capturedAt:number|null;origin:'local'|'cloud'
}
const route=useRoute()
const router=useRouter()
const editorMode=computed(()=>route.name==='browser-editor')
const editorTab=ref<'info'|'media'|'review'>(
  route.query.tab==='media'?'media':'info',
)
const nativePhotoWorkspace=computed(()=>editorMode.value&&route.query.tab==='media'&&preview.value?.type==='photo'&&!!fileUrl.value&&!!activeSession.value)
const photoTools=[
  {id:'frame',label:'Кадр'},{id:'color',label:'Цвет'},{id:'draw',label:'Рисовать'},
  {id:'text',label:'Текст'},{id:'shape',label:'Фигуры'},{id:'mask',label:'Маски'},
] as const
type PhotoTool=typeof photoTools[number]['id']
const photoTool=ref<PhotoTool>('frame')
const nativeTools=photoTools.filter(tool=>tool.id!=='shape')
const photoDimensions=ref('')
function updatePhotoDimensions(event:Event):void{
  const image=event.currentTarget
  if(image instanceof HTMLImageElement&&image.currentSrc===fileUrl.value)
    photoDimensions.value=`${image.naturalWidth} × ${image.naturalHeight}`
}
async function selectPhotoTool(tool:PhotoTool):Promise<void>{
  if(inlinePhotoText.value)commitInlinePhotoText()
  if(inlinePhotoText.value)return
  photoTool.value=tool
  if(tool!=='draw')activePaintTool.value=null
  if(tool==='draw'||tool==='text'||tool==='shape'||tool==='mask'){
    if(showBefore.value)showBefore.value=false
    if(!cropResult.value)await createCroppedPhoto()
    if(photoTool.value==='draw'&&cropResult.value&&!activePaintTool.value)choosePhotoTool('brush')
  }
}
const editorBody=ref<HTMLElement|null>(null)
function selectEditorTab(tab:'info'|'media'|'review'):void{
  if(cropBusy.value||privateCopyBusy.value)return
  commitInlinePhotoText()
  if(inlinePhotoText.value)return
  editorTab.value=tab
  nextTick(()=>{if(editorBody.value)editorBody.value.scrollTop=0})
}
const stage=ref<HTMLElement|null>(null)
const panel=ref<'info'|'editor'|null>(null)
const sheetClose=ref<HTMLButtonElement|null>(null)
let panelOpener:HTMLElement|null=null
async function openPanel(kind:'info'|'editor',photoWorkspace=false):Promise<void>{
  if(!fileUrl.value||!preview.value)return
  if(kind==='editor'){
    if(!current.value)return
    try{await ensureFileEditable()}catch(e){error.value=explain(e);return}
    editorTab.value=preview.value.type==='photo'&&!photoWorkspace?'info':'media'
    await router.push({name:'browser-editor',params:{
      protocol:current.value.protocol,id:current.value.id,
    },query:preview.value.type==='photo'&&!photoWorkspace?{}:{tab:'media'}})
    return
  }
  panelOpener=document.activeElement instanceof HTMLElement
    ?document.activeElement:null
  panel.value=kind
  await nextTick()
  sheetClose.value?.focus()
}
function closePanel():void{
  if(editorMode.value){void cancelEditor();return}
  panel.value=null
  const previous=panelOpener
  panelOpener=null
  if(previous?.isConnected)void nextTick(()=>previous.focus())
  else if(!editorMode.value)void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="viewer-header-more"]')?.focus())
}
function onSheetKeydown(event:KeyboardEvent):void{
  if(editorMode.value)return
  if(event.key==='Escape'){
    event.preventDefault();event.stopPropagation();closePanel();return
  }
  if(event.key!=='Tab')return
  const sheet=sheetClose.value?.closest('[role="dialog"]')
  if(!sheet)return
  const candidates=Array.from(sheet.querySelectorAll<HTMLElement>(
    'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
  )).filter(element=>element.getClientRects().length>0)
  const first=candidates[0],last=candidates.at(-1)
  if(!first||!last)return
  if(event.shiftKey&&document.activeElement===first){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&document.activeElement===last){
    event.preventDefault();first.focus()
  }
}
const photoElement=ref<HTMLImageElement|null>(null)
const livePreviewCanvas=ref<HTMLCanvasElement|null>(null)
const livePreviewReady=ref(false)
const livePreviewError=ref('')
let livePreviewFrame:number|null=null
const cropLeft=ref(0),cropTop=ref(0),cropWidth=ref(100),cropHeight=ref(100)
const cropTurns=ref<CropSelection['turns']>(0)
const cropAspectPreset=ref<PhotoAspectPreset|'custom'>('original')
const photoFrameClass=computed(()=>showBefore.value?'':{
  'original':'',custom:'','1:1':'square','4:3':'four','16:9':'wide',
}[cropAspectPreset.value])
const photoBrightness=ref(100),photoContrast=ref(100),photoSaturation=ref(100)
const photoAdjustments=computed<PhotoAdjustments>(()=>({
  brightness:photoBrightness.value,contrast:photoContrast.value,
  saturation:photoSaturation.value,
}))
const cropSelection=computed<CropSelection>(()=>{
  const aspect=cropAspectPreset.value
  return {
    left:cropLeft.value,top:cropTop.value,
    width:cropWidth.value,height:cropHeight.value,turns:cropTurns.value,
    aspect:aspect==='original'||aspect==='custom'?undefined:aspect,
  }
})
const cropResult=ref<CroppedPhoto|null>(null)
const showBefore=ref(false)
const cropUrl=ref('')
const cropBusy=ref(false)
const cropError=ref('')
const cropNotice=ref('')
const cropSavedId=ref<string|null>(null)
const cropReplacement=ref(false)
const safeCandidateIntent=ref(false)
const safeSourceEligible=computed(()=>current.value?.protocol==='media'
  &&mediaLocal.value.some(row=>row.mediaId===current.value?.id
    &&row.mediaType==='photo'&&row.state==='synced'))
const photoComposition=ref<HTMLElement|null>(null)
const compositionWidth=ref(0)
let compositionObserver:ResizeObserver|null=null
const textMarks=ref<PhotoTextMark[]>([])
const photoBlackouts=ref<PhotoBlackout[]>([])
const selectedBlackoutId=ref<string|null>(null)
const selectedBlackout=computed(()=>photoBlackouts.value.find(
  item=>item.id===selectedBlackoutId.value)??null)
const strokeMarks=ref<PhotoStroke[]>([])
const draftStroke=ref<PhotoStroke|null>(null)
const paintCanvas=ref<HTMLCanvasElement|null>(null)
const activePaintTool=ref<StrokeTool|null>(null)
const paintColor=ref('#1ed760')
const paintWidth=ref(8)
const textDefaults=ref({color:'#ffffff',size:5})
const shapeKind=ref<ShapeKind>('arrow')
const shapeStyle=ref({stroke:'#1ed760',strokeWidth:6,fill:'#60a5fa',filled:false})
const draftShape=ref<PhotoShapeMark|null>(null)
let shapePointer:{id:number;x:number;y:number}|null=null
const displayedShapes=computed(()=>draftShape.value
  ?[...shapeMarks.value,draftShape.value]:shapeMarks.value)
const paintHistory=ref<PhotoEditHistory>(initialPhotoHistory())
let restoringPhotoHistory=false
const canUndoPhoto=computed(()=>canPhotoUndo(paintHistory.value))
const canRedoPhoto=computed(()=>canPhotoRedo(paintHistory.value))
let strokePointer:number|null=null
const shapeMarks=ref<PhotoShapeMark[]>([])
const selectedShapeId=ref<string|null>(null)
const selectedShape=computed(()=>shapeMarks.value.find(
  mark=>mark.id===selectedShapeId.value)??null)
let draggingShape:DragMark|null=null
let draggingBlackout:DragMark|null=null
const selectedTextId=ref<string|null>(null)
const inlinePhotoText=ref<PhotoTextMark|null>(null)
const inlineTextInput=ref<HTMLTextAreaElement|null>(null)
const inlineTextError=ref('')
const selectedText=computed(()=>textMarks.value.find(
  item=>item.id===selectedTextId.value)??null)
const composedPhotoUrl=ref('')
let composedPhotoBlob:Blob|null=null
let textRevision=0
type DragMark={
  id:string;pointerId:number;startX:number;startY:number
  originalX:number;originalY:number;width:number;height:number
}
let cropEpoch=0
const videoElement=ref<HTMLVideoElement|null>(null)
type VideoTrimRange={start:number;end:number}
const videoDuration=ref(0)
const videoTrimStart=ref(0)
const videoTrimEnd=ref(0)
const videoApplied=ref<VideoTrimRange|null>(null)
const videoTrimHistory=ref<VideoTrimRange[]>([])
const videoHistoryIndex=ref(0)
const videoPreviewActive=ref(false)
const videoTrimNotice=ref('')
const videoClipBusy=ref(false)
const videoClipError=ref('')
const videoClipNotice=ref('')
const videoClipSavedId=ref<string|null>(null)
let videoClipEpoch=0
let videoClipAbort:AbortController|null=null
const videoSelectedLength=computed(()=>Math.max(0,videoTrimEnd.value-videoTrimStart.value))
const videoRangeValid=computed(()=>videoDuration.value>0
  &&videoSelectedLength.value>=0.1
  &&videoTrimStart.value>=0&&videoTrimEnd.value<=videoDuration.value+0.01)
const audioElement=ref<HTMLAudioElement|null>(null)
const audioDuration=ref(0)
const trimStart=ref(0)
const trimEnd=ref(0)
const audioClip=ref<WavClip|null>(null)
const audioClipUrl=ref('')
const audioClipBusy=ref(false)
const audioClipError=ref('')
const audioClipNotice=ref('')
const audioClipSavedId=ref<string|null>(null)
let audioClipEpoch=0
const still=ref<VideoStill|null>(null)
const stillUrl=ref('')
const stillBusy=ref(false)
const stillError=ref('')
const stillNotice=ref('')
const stillSavedId=ref<string|null>(null)
let stillEpoch=0
const current=computed(()=>parseViewerTarget(route.params.protocol,route.params.id))
const originFolderNames=computed(()=>{
  const session=activeSession.value,target=current.value
  return session&&target?peekOriginBreadcrumb(
    session.accountId,session.deviceId,viewerKey(target)):[]
})
const photoLocal=ref<StoredPhoto[]>([])
const photoCloud=ref<CloudPhoto[]>([])
const mediaLocal=ref<StoredMedia[]>([])
const mediaCloud=ref<CloudMedia[]>([])
const photoCursor=ref<string|null>(null)
const mediaCursor=ref<string|null>(null)
const indexBusy=ref(false)
const indexIncomplete=ref(false)
const busy=ref(false)
const error=ref('')
const notice=ref('')
const fileUrl=ref('')
const fileBlob=ref<Blob|null>(null)
const preview=ref<Preview|null>(null)
const offlineNumberedAssignments=ref<Set<string>>(new Set())
const editScopes=computed(()=>{
  const target=current.value
  if(!target)return []
  const local=target.protocol==='photo'?photoLocal.value.find(row=>row.photoId===target.id):mediaLocal.value.find(row=>row.mediaId===target.id)
  const cloud=target.protocol==='photo'?photoCloud.value.find(row=>row.photoId===target.id):mediaCloud.value.find(row=>row.mediaId===target.id)
  return assignmentEditScopes(preview.value,local,cloud)
})
const editScopeKey=computed(()=>editScopes.value.join(','))
const checkedEdit=ref<{key:string;allowed:boolean}|null>(null)
const canEditFile=computed(()=>{
  if(!preview.value||!current.value||!activeSession.value)return false
  if(!editScopes.value.length){
    // Cloud-only files need a catalog binding before a personal edit is offered.
    return preview.value.origin==='local'||(!indexBusy.value&&(current.value.protocol==='photo'
      ?photoCloud.value.some(x=>x.photoId===current.value?.id)
      :mediaCloud.value.some(x=>x.mediaId===current.value?.id)))
  }
  return checkedEdit.value?.key===editScopeKey.value&&checkedEdit.value.allowed
})
watch([editScopeKey,activeSession,current,preview],async([key,session],_previous,cleanup)=>{
  let canceled=false
  cleanup(()=>{canceled=true})
  checkedEdit.value=null
  if(!session||!key)return
  try{
    await requireAssignmentEditing(key.split(','))
    if(!canceled)checkedEdit.value={key,allowed:true}
  }catch{if(!canceled)checkedEdit.value={key,allowed:false}}
},{immediate:true})
async function ensureFileEditable():Promise<void>{
  const session=activeSession.value,target=current.value
  if(!session||!target||!preview.value)throw Error('assignment.edit_disabled')
  // Index hydration may discover an additional assignment scope while the
  // authorization request is in flight. Recheck the complete new scope,
  // never authorize using the old one; do not retry across trust boundaries.
  for(let attempt=0;attempt<3;attempt++){
    const key=editScopeKey.value
    if(!key&&!canEditFile.value)throw Error('assignment.edit_disabled')
    try{await requireAssignmentEditing(editScopes.value)}
    catch(e){checkedEdit.value={key,allowed:false};throw e}
    if(!sameSessionDevice(session,activeSession.value)||!current.value
      ||viewerKey(target)!==viewerKey(current.value)||!preview.value)
      throw Error('assignment.edit_disabled')
    if(key!==editScopeKey.value)continue
    if(key)checkedEdit.value={key,allowed:true}
    return
  }
  throw Error('assignment.edit_disabled')
}

const numberedPreviewName=computed(()=>{
  const target=current.value,p=preview.value
  if(!target||!p)return ''
  const row=target.protocol==='photo'?photoCloud.value.find(x=>x.photoId===target.id):mediaCloud.value.find(x=>x.mediaId===target.id)
  if(row)return assignmentFileName(row.assignmentId,row.assignmentFileNumber,p.name,p.mime)??p.name
  const local=target.protocol==='photo'?photoLocal.value.find(x=>x.photoId===target.id):mediaLocal.value.find(x=>x.mediaId===target.id)
  const cached=local?.assignmentCatalogBinding
  return cached&&offlineNumberedAssignments.value.has(cached.assignmentId)
    ?assignmentFileName(cached.assignmentId,cached.fileNumber,p.name,p.mime)??p.name:p.name
})
const privateCopyDraft=ref<PersonalMediaCopyDraft>({
  name:'',description:'',category:'',tags:[],coordinates:'',
})
const privateCopyBusy=ref(false)
const privateCopyError=ref('')
const privateCopySavedId=ref<string|null>(null)
const privateTagText=ref('')
const privateTagEditIndex=ref<number|null>(null)
const editorDialog=ref<HTMLDialogElement|null>(null)
const editorDialogKind=ref<'tags'|'save'|'cancel'|null>(null)
const editorTagError=ref('')
let resolveEditorConfirmation:((confirmed:boolean)=>void)|null=null

async function showEditorDialog(kind:'tags'|'save'|'cancel'):Promise<void>{
  editorDialogKind.value=kind
  await nextTick()
  const dialog=editorDialog.value
  if(editorDialogKind.value===kind&&dialog?.isConnected&&!dialog.open)dialog.showModal()
}
function closeEditorDialog(confirmed=false):void{
  editorDialog.value?.close()
  if(editorDialogKind.value==='tags')closePrivateTagEditor()
  editorDialogKind.value=null
  const resolve=resolveEditorConfirmation
  resolveEditorConfirmation=null
  resolve?.(confirmed)
}
function confirmEditorAction(kind:'save'|'cancel'):Promise<boolean>{
  if(editorDialogKind.value)return Promise.resolve(false)
  return new Promise(resolve=>{
    resolveEditorConfirmation=resolve
    void showEditorDialog(kind)
  })
}
const editorCategories=computed(()=>{
  const custom=detailAssignment.value&&signedAdvancedRequirements(detailAssignment.value,'photo').allowedCategories
  return [...new Set([preview.value?.category??'',
    ...(custom?.length?custom:['Фасад','Детали','Интерьер','Документация','Другое'])].filter(Boolean))]
})
const existingEditorTags=computed(()=>[...new Set([
  ...(preview.value?.tags??[]),...privateCopyDraft.value.tags,
])])
const editorPublicFields:ReadonlyArray<{field:PublicPolicyField;label:string;name:string}>=[
  {field:'addedAt',label:'Дата добавления',name:'added'},
  {field:'modifiedAt',label:'Дата изменения',name:'edited'},
  {field:'gps',label:'GPS координаты',name:'gps'},
  {field:'description',label:'Описание',name:'description'},
  {field:'tags',label:'Теги',name:'tags'},
  {field:'metadata',label:'Метаданные',name:'metadata'},
]
const editorPublicSource=ref<PublicationSource|null>(null)
const editorPublicDraft=ref<PublicPolicyDraft|null>(null)
const editorPublicBaseline=ref('')
const editorPublicVersion=ref({revision:0,hash:'0'.repeat(64)})
const editorPublicPending=ref(false)
const editorPublicBusy=ref(false)
const editorPublicError=ref('')
const editorPublicChanged=computed(()=>!!editorPublicDraft.value
  &&JSON.stringify(editorPublicDraft.value)!==editorPublicBaseline.value)
const editorPublicEditable=computed(()=>editorPublicSource.value?.ceilingEnabled===true
  &&!!editorPublicDraft.value&&!editorPublicPending.value&&!editorPublicBusy.value)
watch([current,preview,editorMode],async([target,source,editing],_previous,cleanup)=>{
  let stale=false
  cleanup(()=>{stale=true})
  editorPublicSource.value=null
  editorPublicDraft.value=null
  editorPublicBaseline.value=''
  editorPublicPending.value=false
  editorPublicError.value=''
  if(!editing||!target||source?.type!=='photo'||!activeSession.value||source.localAssignmentMedia)return
  try{
    const live=activeSession.value.online&&navigator.onLine
    const scope=await cachedPublicSource(target.protocol,target.id,
      live?await readPublicationSource(target.protocol,target.id):undefined)
    const local=await readPublicPolicyDraft(target.protocol,target.id)
    if(stale||!scope)return
    editorPublicSource.value=scope
    editorPublicDraft.value={
      enabled:local.contract?.enabled??true,
      fields:{...(local.contract?.fields??scope.fileDefaults)},
    }
    editorPublicBaseline.value=JSON.stringify(editorPublicDraft.value)
    editorPublicPending.value=local.pending
    editorPublicVersion.value={revision:local.contract?.revision??0,hash:local.hash}
  }catch{
    if(!stale)editorPublicError.value='Настройки Public Card доступны для синхронизированных фото с разрешённым доступом.'
  }
})
function updatePhotoPublicField(field:PublicPolicyField,event:Event):void{
  if(!editorPublicEditable.value||!editorPublicDraft.value||!editorPublicSource.value?.ceilingFields[field])return
  editorPublicDraft.value.fields[field]=(event.target as HTMLInputElement).checked
}
async function savePhotoPublicPolicy():Promise<boolean>{
  const target=current.value,source=editorPublicSource.value,draft=editorPublicDraft.value
  const session=activeSession.value,epoch=fileEpoch
  if(!target||!source||!draft||!session||!editorPublicEditable.value)return false
  const sameFile=()=>sameSession(session,epoch)&&editorMode.value
  editorPublicBusy.value=true
  editorPublicError.value=''
  try{
    const {revision,hash}=editorPublicVersion.value
    const id=await queuePublicPolicy(target.protocol,target.id,draft,revision,hash)
    await flushAssignmentOutbox()
    const result=(await listAssignmentOperations()).find(op=>op.id===id)
    if(!sameFile())return false
    if(result?.state==='conflict')throw Error('public_card.policy_changed')
    editorPublicBaseline.value=JSON.stringify(draft)
    editorPublicPending.value=result?.state!=='sent'
    notice.value=editorPublicPending.value
      ?'Настройки Public Card ожидают синхронизации.'
      :'Настройки Public Card сохранены.'
    return true
  }catch{
    if(sameFile())editorPublicError.value='Не удалось сохранить настройки Public Card. Откройте фото снова и проверьте правила.'
    return false
  }finally{editorPublicBusy.value=false}
}
function personalDraftFromPreview(source:Preview):PersonalMediaCopyDraft{
  const position=source.coordinates??source.gps
  return {name:source.name,description:source.description,
    category:source.category,tags:[...source.tags],
    coordinates:position?formatCoordinatePair(position):''}
}
function resetPrivateCopyDraft():void{
  privateCopyDraft.value=preview.value
    ?personalDraftFromPreview(preview.value)
    :{name:'',description:'',category:'',tags:[],coordinates:''}
  privateCopyBusy.value=false
  privateCopyError.value=''
  privateCopySavedId.value=null
  privateTagText.value=''
  privateTagEditIndex.value=null
}
const personalCopyEligible=computed(()=>{
  const target=current.value,source=preview.value
  if(!target||!source||!activeSession.value||!fileBlob.value||!fileUrl.value||editScopes.value.length)return false
  if(target.protocol==='photo'){
    if(source.assignmentCapture)return false
    if(source.origin==='local')return photoLocal.value.some(row=>row.photoId===target.id
      &&mayCopyPersonalMediaSource(row))
    return !!activeSession.value.online&&photoCloud.value.some(row=>row.photoId===target.id
      &&row.assignmentId===undefined&&row.expiresAt>Date.now())
  }
  return source.origin==='local'&&mediaLocal.value.some(row=>row.mediaId===target.id
    &&mayCopyPersonalMediaSource(row))
})
const detailHead=ref<ContentHead>()
const detailAssignment=ref<AssignmentListing>()
const detailAssignmentTitle=ref('')
watch([current,preview,editorMode],async([target,source,editing],_prior,cleanup)=>{
  let canceled=false
  cleanup(()=>{canceled=true})
  detailHead.value=undefined
  detailAssignment.value=undefined
  detailAssignmentTitle.value=''
  if(!editing||target?.protocol!=='photo'||!source?.assignmentId)return
  try{
    const [head,assignment]=await Promise.all([
      readContentHead('photo',target.id),
      activeSession.value?.online
        ?getServerAssignmentForEdit(source.assignmentId)
        :getCachedAssignmentForEdit(source.assignmentId),
    ])
    if(!assignment||assignment.ownerAccountId!==activeSession.value?.accountId)return
    const session=activeSession.value
    if(!session)return
    await verifySignedAssignmentPolicy(assignment,!session.online)
    const privateDetails=await openOwnerAssignment(session.pkg,assignment.assignmentId,
      assignment.privateEnvelope,effectiveAssignmentEnvelope(assignment))
    if(canceled||activeSession.value?.accountId!==session.accountId)return
    detailAssignmentTitle.value=privateDetails.title
    if(!head?.editable)return
    detailHead.value=head
    detailAssignment.value=assignment
  }catch{ /* Keep private inputs read-only until the signed assignment is available. */ }
})
const assignmentDetailsEditable=computed(()=>!!detailHead.value&&!!detailAssignment.value)
const photoDetailsEditable=computed(()=>personalCopyEligible.value||assignmentDetailsEditable.value)
const canCopyPhoto=computed(()=>personalCopyEligible.value&&preview.value?.type==='photo'&&preview.value.origin==='local'
  &&!!photoDimensions.value&&typeof ClipboardItem!=='undefined'&&!!navigator.clipboard?.write)
async function copyViewerPhoto():Promise<void>{
  const image=photoElement.value
  const session=activeSession.value
  const epoch=fileEpoch
  if(!canCopyPhoto.value||!image||image.currentSrc!==fileUrl.value||!session)return
  error.value='';notice.value=''
  try{
    const scale=Math.min(1,2048/Math.max(image.naturalWidth,image.naturalHeight))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale))
    canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
    const context=canvas.getContext('2d')
    if(!context)throw Error('canvas unavailable')
    context.drawImage(image,0,0,canvas.width,canvas.height)
    const png=new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>{
      if(blob&&sameSession(session,epoch)&&canCopyPhoto.value)resolve(blob)
      else reject(Error('copy source unavailable'))
    },'image/png'))
    await navigator.clipboard.write([new ClipboardItem({'image/png':png})])
    if(sameSession(session,epoch))notice.value='Фото скопировано.'
  }catch{
    if(sameSession(session,epoch))error.value='Не удалось скопировать фото.'
  }
}
const privateCopyChanged=computed(()=>!!preview.value
  &&!privateCopySavedId.value
  &&isPersonalMediaCopyChanged(
    personalDraftFromPreview(preview.value),privateCopyDraft.value))
const coordinateError=computed(()=>{
  try{parsePersonalCoordinates(privateCopyDraft.value.coordinates??'');return ''}
  catch{return 'Введите широту от −90 до 90 и долготу от −180 до 180 через запятую.'}
})
const privateCopyValidation=computed(()=>{
  const source=preview.value
  if(!source||!photoDetailsEditable.value||!privateCopyChanged.value)return null
  const draft=privateCopyDraft.value
  const original=personalDraftFromPreview(source).coordinates
  // Copy a measured point only when the user explicitly changes it. A
  // previously entered manual point remains editable as private metadata.
  const coordinateChanged=(draft.coordinates??'').trim()!==original
  try{
    const checked=validatePersonalMediaCopy(source.name,{
      ...draft,coordinates:coordinateChanged?draft.coordinates:'',
    })
    return !coordinateChanged&&source.coordinates
      ?{...checked,fields:{...checked.fields,coordinates:source.coordinates}}
      :checked
  }catch{return null}
})
function openPrivateTagEditor(index:number|null):void{
  if(!photoDetailsEditable.value||privateCopyBusy.value)return
  privateTagEditIndex.value=index
  privateTagText.value=index===null?'':(privateCopyDraft.value.tags[index]??'')
  editorTagError.value=''
  void showEditorDialog('tags')
}
function closePrivateTagEditor():void{
  privateTagText.value=''
  privateTagEditIndex.value=null
}
function commitPrivateTag():void{
  if(!photoDetailsEditable.value||privateCopyBusy.value)return
  const index=privateTagEditIndex.value
  const next=[...privateCopyDraft.value.tags]
  if(index!==null&&index>=0&&index<next.length)
    next[index]=privateTagText.value.trim()
  else next.push(privateTagText.value.trim())
  try{
    const valid=validatePersonalMediaCopy(preview.value!.name,{
      ...privateCopyDraft.value,tags:next,
    })
    privateCopyDraft.value.tags=[...(valid.fields.tags??[])]
    closeEditorDialog()
  }catch{
    editorTagError.value='Тег должен быть непустым, уникальным, до 48 байт. Максимум 12 тегов.'
  }
}
function togglePrivateTag(tag:string):void{
  if(!photoDetailsEditable.value||privateCopyBusy.value)return
  const index=privateCopyDraft.value.tags.indexOf(tag)
  if(index>=0){removePrivateTag(index);return}
  if(privateCopyDraft.value.tags.length>=12){
    editorTagError.value='Максимум 12 тегов.'
    return
  }
  privateCopyDraft.value.tags=[...privateCopyDraft.value.tags,tag]
  editorTagError.value=''
}
function removePrivateTag(index:number):void{
  if(!photoDetailsEditable.value||privateCopyBusy.value)return
  privateCopyDraft.value.tags=privateCopyDraft.value.tags.filter((_,i)=>i!==index)
  closePrivateTagEditor()
}
const files=computed(()=>buildCatalog(
  photoLocal.value,photoCloud.value,mediaLocal.value,mediaCloud.value,
))
const fileExpiresAt = computed(() => {
  const target = current.value
  return target ? files.value.find(item => item.key === viewerKey(target))?.expiresAt ?? null : null
})
const adjacent=computed(()=>{
  const identity=activeSession.value,target=current.value
  if(!target)return {previous:null,next:null,position:0,total:0}
  if(identity){
    const scoped=peekOriginPager(
      identity.accountId,identity.deviceId,viewerKey(target))
    if(scoped)return scoped
  }
  // Direct deep links with no known Browser origin retain the verified
  // bounded index navigation from V-38.
  return adjacentFiles(files.value,target)
})
const stripEntries=computed(()=>{
  const identity=activeSession.value,target=current.value
  if(!identity||!target||editorMode.value||preview.value?.type!=='photo')return []
  const scoped=peekOriginWindow(identity.accountId,identity.deviceId,viewerKey(target))
  if(scoped)return scoped
  const ordered=filterCatalog(files.value,{type:'all',query:'',sort:'newest'})
  const index=ordered.findIndex(row=>row.key===viewerKey(target))
  if(index<0)return []
  const start=Math.max(0,Math.min(index-3,ordered.length-7))
  return ordered.slice(start,start+7).map(row=>({source:row.source,id:row.id}))
})
const stripKey=(item:{source:'photo'|'media';id:string})=>item.source+':'+item.id
const stripUrls=ref<Record<string,string>>({})
let stripEpoch=0
function clearStrip():void{
  ++stripEpoch
  for(const url of Object.values(stripUrls.value))URL.revokeObjectURL(url)
  stripUrls.value={}
}
async function warmStrip():Promise<void>{
  clearStrip()
  const token=stripEpoch,session=activeSession.value,target=current.value
  if(!session||!target||!fileBlob.value||editorMode.value)return
  for(const entry of stripEntries.value){
    if(token!==stripEpoch||!sameSessionDevice(session,activeSession.value))return
    const key=stripKey(entry)
    const row=files.value.find(x=>x.key===key)
    if(row&&row.expiresAt<=Date.now())continue
    try{
      let blob:Blob
      if(key===viewerKey(target))blob=fileBlob.value
      // Do not pull unbounded cloud originals merely to populate a strip.
      // Locally encrypted photos are decoded sequentially and immediately
      // reduced to small, volatile thumbnails. Other files keep type glyphs.
      else if(row?.local&&row.type==='photo')
        blob=row.source==='photo'?await readLocalPhoto(row.id):(await readLocalMedia(row.id)).blob
      else continue
      const thumb=await makeBrowserFolderThumbnail(blob,96)
      if(token!==stripEpoch||!sameSessionDevice(session,activeSession.value))return
      stripUrls.value={...stripUrls.value,[key]:URL.createObjectURL(thumb)}
    }catch{/* No fabricated preview or fallback to a different file. */}
  }
}
watch([stripEntries,fileBlob,activeSession,editorMode],()=>{void warmStrip()})
const shareDialog=ref<HTMLDialogElement|null>(null)
const shareOpen=ref(false)
const sharePhotoRows=computed(()=>current.value?.protocol==='photo'?photoLocal.value.filter(x=>x.photoId===current.value?.id&&x.state==='synced'):[])
const shareMediaRows=computed(()=>current.value?.protocol==='media'?mediaLocal.value.filter(x=>x.mediaId===current.value?.id&&x.state==='synced'):[])
const viewerOnline=ref(typeof navigator==='undefined'||navigator.onLine)
function updateViewerOnline():void{
  viewerOnline.value=navigator.onLine
  if(!viewerOnline.value)closeShare()
}
const canShareFile=computed(()=>viewerOnline.value&&!!fileUrl.value&&!!activeSession.value?.online&&(
  sharePhotoRows.value.length+shareMediaRows.value.length===1
  ||current.value?.protocol==='media'&&preview.value?.origin==='cloud'))
function closeShare():void{
  const wasOpen=shareOpen.value
  shareOpen.value=false
  if(shareDialog.value?.open)shareDialog.value.close()
  if(wasOpen)void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="viewer-action-share"]')?.focus())
}
async function openShare():Promise<void>{
  if(!canShareFile.value)return
  shareOpen.value=true
  await nextTick()
  if(shareOpen.value&&shareDialog.value&&!shareDialog.value.open)shareDialog.value.showModal()
}
let catalogEpoch=0
let fileEpoch=0
const photoSwipe=createPhotoSwipe()

const croppedFileName=computed(()=>{
  if(!preview.value||!cropResult.value)return ''
  const base=cropFileName(preview.value.name,cropSelection.value,
    photoAdjustments.value)
  const layers=[
    textMarks.value.length?'text':'',
    shapeMarks.value.length?'shape':'',
    strokeMarks.value.length?'draw':'',
    photoBlackouts.value.length?'blackout':'',
  ].filter(Boolean).join('-')
  return layers?base.replace(/\.jpg$/,'-'+layers+'.jpg'):base
})
function clearComposition():void{
  if(composedPhotoUrl.value)URL.revokeObjectURL(composedPhotoUrl.value)
  composedPhotoUrl.value=''
  composedPhotoBlob=null
}
function invalidateTextOutput():void{
  ++textRevision
  clearComposition()
  cropSavedId.value=null
  cropNotice.value=''
  cropError.value=''
}
function currentPhotoEdits():PhotoEditSnapshot{
  return {
    text:textMarks.value,shapes:shapeMarks.value,strokes:strokeMarks.value,
    blackouts:photoBlackouts.value,
    view:{
      crop:{...cropSelection.value},effects:{...photoAdjustments.value},
      aspect:cropAspectPreset.value,
    },
  }
}
function commitPhotoEdit():void{
  paintHistory.value=recordPhotoEdit(paintHistory.value,currentPhotoEdits())
}
function travelPhotoEdit(delta:-1|1):void{
  if(cropBusy.value||draftStroke.value||showBefore.value)return
  const next=travelPhotoHistory(paintHistory.value,delta)
  if(!next)return
  paintHistory.value=next.history
  const view=next.snapshot.view
  const previous=currentPhotoEdits().view
  const changeView=!!view&&JSON.stringify(view)!==JSON.stringify(previous)
  if(changeView&&view){
    // The previous JPEG is bound to a DIFFERENT crop/effect snapshot.
    // Revoke it before changing UI controls to prevent stale-save races.
    clearCrop()
    restoringPhotoHistory=true
    cropLeft.value=view.crop.left;cropTop.value=view.crop.top
    cropWidth.value=view.crop.width;cropHeight.value=view.crop.height
    cropTurns.value=view.crop.turns
    photoBrightness.value=view.effects.brightness
    photoContrast.value=view.effects.contrast
    photoSaturation.value=view.effects.saturation
    cropAspectPreset.value=view.aspect
    void nextTick(()=>{restoringPhotoHistory=false})

  }
  textMarks.value=[...next.snapshot.text]
  shapeMarks.value=[...next.snapshot.shapes]
  strokeMarks.value=[...next.snapshot.strokes]
  photoBlackouts.value=[...next.snapshot.blackouts]
  if(!photoBlackouts.value.some(mark=>mark.id===selectedBlackoutId.value))
    selectedBlackoutId.value=null
  if(!textMarks.value.some(mark=>mark.id===selectedTextId.value))
    selectedTextId.value=null
  if(!shapeMarks.value.some(mark=>mark.id===selectedShapeId.value))
    selectedShapeId.value=null
  invalidateTextOutput()
  if(changeView&&(photoTool.value==='draw'||photoTool.value==='text'||photoTool.value==='shape'||photoTool.value==='mask'))
    void createCroppedPhoto()
}
function resetPhotoDraft():void{
  if(cropBusy.value||!editorMediaUnsaved.value||!window.confirm(t('Отменить изменения фотографии?')))return
  showBefore.value=false
  resetPhotoAnnotations()
  clearCrop()
  cropLeft.value=0;cropTop.value=0
  cropWidth.value=100;cropHeight.value=100;cropTurns.value=0
  cropAspectPreset.value='original'
  photoBrightness.value=100;photoContrast.value=100;photoSaturation.value=100
  photoTool.value='frame'
}
function resetPhotoAnnotations():void{
  if(cropBusy.value||draftStroke.value||showBefore.value)return
  if(!textMarks.value.length&&!shapeMarks.value.length
    &&!strokeMarks.value.length&&!photoBlackouts.value.length)return
  textMarks.value=[]
  shapeMarks.value=[]
  strokeMarks.value=[]
  photoBlackouts.value=[]
  selectedBlackoutId.value=null
  selectedTextId.value=null
  selectedShapeId.value=null
  invalidateTextOutput()
  commitPhotoEdit()
}
function replaceBlackouts(marks:PhotoBlackout[]):void{
  if(cropBusy.value||showBefore.value)return
  photoBlackouts.value=marks
  invalidateTextOutput()
  if(!draggingBlackout)commitPhotoEdit()
}
function addPhotoBlackout():void{
  if(!cropResult.value||cropBusy.value||showBefore.value
    ||photoBlackouts.value.length>=MAX_PHOTO_BLACKOUTS)return
  const item:PhotoBlackout={
    id:crypto.randomUUID(),x:25,y:25,width:25,height:25,
  }
  replaceBlackouts([...photoBlackouts.value,item])
  selectedBlackoutId.value=item.id
}
function selectPhotoBlackout(id:string):void{
  if(cropBusy.value||showBefore.value)return
  selectedBlackoutId.value=id
  clearComposition()
}
function editPhotoBlackout(
  key:'x'|'y'|'width'|'height',event:Event,
):void{
  const item=selectedBlackout.value
  const value=Number((event.target as HTMLInputElement).value)
  if(!item||cropBusy.value||showBefore.value||!Number.isSafeInteger(value))return
  const max=key==='x'?100-item.width:key==='y'?100-item.height
    :key==='width'?100-item.x:100-item.y
  const min=key==='x'||key==='y'?0:5
  if(max<min)return
  replaceBlackouts(photoBlackouts.value.map(m=>m.id===item.id
    ?{...m,[key]:Math.max(min,Math.min(max,value))}:m))
}
function deletePhotoBlackout(id:string):void{
  if(cropBusy.value||showBefore.value)return
  replaceBlackouts(photoBlackouts.value.filter(item=>item.id!==id))
  if(selectedBlackoutId.value===id)selectedBlackoutId.value=null
}
function beginBlackoutDrag(event:PointerEvent,id:string):void{
  const composition=photoComposition.value
  const item=photoBlackouts.value.find(mark=>mark.id===id)
  if(!composition||!item||cropBusy.value||showBefore.value
    ||event.pointerType==='mouse'&&event.button!==0)return
  const rect=composition.getBoundingClientRect()
  if(rect.width<1||rect.height<1)return
  selectedBlackoutId.value=id
  clearComposition()
  draggingBlackout={
    id,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,
    originalX:item.x,originalY:item.y,width:rect.width,height:rect.height,
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  event.preventDefault()
}
function moveBlackoutDrag(event:PointerEvent):void{
  const drag=draggingBlackout
  if(!drag||drag.pointerId!==event.pointerId||cropBusy.value||showBefore.value)
    return
  const item=photoBlackouts.value.find(mark=>mark.id===drag.id)
  if(!item)return
  const x=Math.max(0,Math.min(100-item.width,Math.round(
    drag.originalX+(event.clientX-drag.startX)/drag.width*100)))
  const y=Math.max(0,Math.min(100-item.height,Math.round(
    drag.originalY+(event.clientY-drag.startY)/drag.height*100)))
  if(x===item.x&&y===item.y)return
  replaceBlackouts(photoBlackouts.value.map(mark=>mark.id===drag.id
    ?{...mark,x,y}:mark))
}
function endBlackoutDrag(event:PointerEvent):void{
  if(draggingBlackout?.pointerId!==event.pointerId)return
  const element=event.currentTarget as HTMLElement
  if(element.hasPointerCapture(event.pointerId))
    element.releasePointerCapture(event.pointerId)
  draggingBlackout=null
  commitPhotoEdit()
}
function replaceTextMarks(updated:PhotoTextMark[]):void{
  if(cropBusy.value)return
  textMarks.value=updated
  invalidateTextOutput()
  commitPhotoEdit()
}
function clearTextMarks():void{
  safeCandidateIntent.value=false
  ++textRevision
  textMarks.value=[]
  shapeMarks.value=[]
  strokeMarks.value=[]
  photoBlackouts.value=[]
  selectedBlackoutId.value=null
  draggingBlackout=null
  draftStroke.value=null
  strokePointer=null
  activePaintTool.value=null
  paintHistory.value=initialPhotoHistory()
  selectedTextId.value=null
  inlinePhotoText.value=null
  inlineTextError.value=''
  selectedShapeId.value=null
  draggingShape=null
  clearComposition()
}
function replaceShapeMarks(marks:PhotoShapeMark[]):void{
  if(cropBusy.value)return
  shapeMarks.value=marks
  invalidateTextOutput()
  if(!draggingShape)commitPhotoEdit()
}
const shapeTypes:readonly {kind:ShapeKind;label:string}[]=[
  {kind:'arrow',label:'Стрелка'},
  {kind:'circle',label:'Круг'},
  {kind:'square',label:'Квадрат'},
  {kind:'triangle',label:'Треугольник'},
  {kind:'star',label:'Звезда'},
]
function choosePhotoShapeKind(kind:ShapeKind):void{
  shapeKind.value=kind
  selectedShapeId.value=null
}
function shapeCoordinates(event:PointerEvent):{x:number;y:number}|null{
  const rect=photoComposition.value?.getBoundingClientRect()
  if(!rect||rect.width<1||rect.height<1)return null
  return {
    x:Math.max(0,Math.min(100,Math.round((event.clientX-rect.left)*100/rect.width))),
    y:Math.max(0,Math.min(100,Math.round((event.clientY-rect.top)*100/rect.height))),
  }
}
function beginShapeGesture(event:PointerEvent):void{
  if(photoTool.value!=='shape'||showBefore.value||cropBusy.value||shapePointer
    ||shapeMarks.value.length>=MAX_SHAPE_MARKS||event.button!==0)return
  const point=shapeCoordinates(event)
  if(!point)return
  clearComposition()
  shapePointer={id:event.pointerId,...point}
  selectedShapeId.value=null
  draftShape.value={id:crypto.randomUUID(),kind:shapeKind.value,
    ...shapeStyle.value,x:Math.min(point.x,95),y:Math.min(point.y,95),width:5,height:5}
  ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
  event.preventDefault()
}
function updateShapeGesture(event:PointerEvent):void{
  if(shapePointer?.id!==event.pointerId||!draftShape.value)return
  const point=shapeCoordinates(event)
  if(!point)return
  draftShape.value={
    ...draftShape.value,
    x:Math.min(shapePointer.x,point.x,95),
    y:Math.min(shapePointer.y,point.y,95),
    width:Math.max(5,Math.abs(point.x-shapePointer.x)),
    height:Math.max(5,Math.abs(point.y-shapePointer.y)),
  }
}
function finishShapeGesture(event:PointerEvent):void{
  if(shapePointer?.id!==event.pointerId)return
  if(event.type==='pointerup')updateShapeGesture(event)
  const mark=draftShape.value
  shapePointer=null
  draftShape.value=null
  if(event.type==='pointerup'&&mark&&!cropBusy.value){
    replaceShapeMarks([...shapeMarks.value,mark])
    selectedShapeId.value=mark.id
  }
}
function selectPhotoShape(id:string):void{
  if(cropBusy.value)return
  selectedShapeId.value=id
  const mark=selectedShape.value
  if(mark)shapeKind.value=mark.kind
  clearComposition()
}
function editPhotoShape(change:Partial<typeof shapeStyle.value>):void{
  if(cropBusy.value)return
  shapeStyle.value={...shapeStyle.value,...change}
  if(!selectedShape.value)return
  const id=selectedShape.value.id
  replaceShapeMarks(shapeMarks.value.map(mark=>
    mark.id===id?{...mark,...change,id}:mark))
}
function deletePhotoShape(id:string):void{
  if(cropBusy.value)return
  replaceShapeMarks(shapeMarks.value.filter(mark=>mark.id!==id))
  if(selectedShapeId.value===id)selectedShapeId.value=null
}
function setShapeColor(field:'stroke'|'fill',event:Event):void{
  editPhotoShape({[field]:(event.target as HTMLInputElement).value})
}
function setShapeFilled(event:Event):void{
  editPhotoShape({filled:(event.target as HTMLInputElement).checked})
}
function setShapeStrokeWidth(event:Event):void{
  const value=Number((event.target as HTMLInputElement).value)
  if(Number.isSafeInteger(value)&&value>=1&&value<=28)
    editPhotoShape({strokeWidth:value})
}
function startShapeDrag(event:PointerEvent,id:string):void{
  const composition=photoComposition.value
  const mark=shapeMarks.value.find(item=>item.id===id)
  if(!composition||!mark||cropBusy.value
    ||event.pointerType==='mouse'&&event.button!==0)return
  const rect=composition.getBoundingClientRect()
  if(rect.width<1||rect.height<1)return
  selectPhotoShape(id)
  draggingShape={
    id,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,
    originalX:mark.x,originalY:mark.y,width:rect.width,height:rect.height,
  }
  const shape=event.currentTarget as SVGElement
  shape.focus({preventScroll:true})
  shape.setPointerCapture(event.pointerId)
  event.preventDefault()
}
function moveShapeDrag(event:PointerEvent):void{
  const drag=draggingShape
  if(!drag||drag.pointerId!==event.pointerId||cropBusy.value)return
  const mark=shapeMarks.value.find(item=>item.id===drag.id)
  if(!mark)return
  const x=Math.max(0,Math.min(100-mark.width,Math.round(
    drag.originalX+(event.clientX-drag.startX)/drag.width*100)))
  const y=Math.max(0,Math.min(100-mark.height,Math.round(
    drag.originalY+(event.clientY-drag.startY)/drag.height*100)))
  if(x===mark.x&&y===mark.y)return
  replaceShapeMarks(shapeMarks.value.map(item=>
    item.id===drag.id?{...item,x,y}:item))
}
function endShapeDrag(event:PointerEvent):void{
  const drag=draggingShape
  if(drag?.pointerId!==event.pointerId)return
  const target=event.currentTarget as Element
  if(target.hasPointerCapture(event.pointerId))
    target.releasePointerCapture(event.pointerId)
  if(event.type==='pointercancel'){
    // Browser interruption must NOT turn a partial gesture into a saved
    // shape location or an Undo step. Restore before ending the drag.
    replaceShapeMarks(shapeMarks.value.map(mark=>mark.id===drag.id
      ?{...mark,x:drag.originalX,y:drag.originalY}:mark))
    draggingShape=null
    return
  }
  draggingShape=null
  commitPhotoEdit()
}
/** A tap on the actual visible image opens a VOLATILE text draft, not a mark.
 * No list item or exportable annotation exists until explicit completion. */
async function beginInlinePhotoTextAt(event:MouseEvent):Promise<void>{
  if(photoTool.value!=='text'||!cropResult.value||cropBusy.value||showBefore.value||activePaintTool.value
    ||textMarks.value.length>=MAX_TEXT_MARKS)return
  if(inlinePhotoText.value){
    commitInlinePhotoText()
    if(inlinePhotoText.value)return
  }
  const target=event.currentTarget
  if(!(target instanceof HTMLImageElement))return
  try{
    const {x,y}=photoInlinePoint(
      event.clientX,event.clientY,target.getBoundingClientRect())
    inlinePhotoText.value={
      id:crypto.randomUUID(),text:'',x,y,...textDefaults.value,
    }
    inlineTextError.value=''
    await nextTick()
    inlineTextInput.value?.focus()
  }catch(e){inlineTextError.value=explain(e)}
}
async function editInlinePhotoText(id:string):Promise<void>{
  if(!cropResult.value||cropBusy.value||showBefore.value||activePaintTool.value)
    return
  const mark=textMarks.value.find(item=>item.id===id)
  if(!mark)return
  if(inlinePhotoText.value?.id!==id&&inlinePhotoText.value){
    commitInlinePhotoText()
    if(inlinePhotoText.value)return
  }
  selectedTextId.value=id
  inlinePhotoText.value={...mark}
  inlineTextError.value=''
  await nextTick()
  inlineTextInput.value?.focus()
  inlineTextInput.value?.select()
}
function updateInlinePhotoText(event:Event):void{
  const draft=inlinePhotoText.value
  if(!draft)return
  inlinePhotoText.value={
    ...draft,text:(event.target as HTMLTextAreaElement).value,
  }
  inlineTextError.value=''
  const input=event.target as HTMLTextAreaElement
  input.style.height='auto'
  input.style.height=Math.max(input.scrollHeight,input.clientHeight)+'px'
}
function cancelInlinePhotoText():void{
  inlinePhotoText.value=null
  inlineTextError.value=''
}
function commitInlinePhotoText():void{
  const draft=inlinePhotoText.value
  if(!draft||cropBusy.value)return
  try{
    const mark=prepareInlineText(draft)
    if(mark){
      const existing=textMarks.value.some(item=>item.id===mark.id)
      if(!existing&&textMarks.value.length>=MAX_TEXT_MARKS)
        throw Error('viewer.text_invalid_count')
      replaceTextMarks(existing
        ?textMarks.value.map(item=>item.id===mark.id?mark:item)
        :[...textMarks.value,mark])
      selectedTextId.value=mark.id
    }
    // Blank input creates no mark. Blank replacement preserves the old mark.
    cancelInlinePhotoText()
  }catch(e){
    inlineTextError.value=explain(e)
  }
}
async function beginCenteredPhotoText():Promise<void>{
  if(photoTool.value!=='text'||!cropResult.value||cropBusy.value||showBefore.value
    ||inlinePhotoText.value||textMarks.value.length>=MAX_TEXT_MARKS)return
  inlinePhotoText.value={id:crypto.randomUUID(),text:'',x:50,y:50,...textDefaults.value}
  inlineTextError.value=''
  await nextTick()
  inlineTextInput.value?.focus()
}
function editPhotoText(change:Partial<typeof textDefaults.value>):void{
  if(cropBusy.value)return
  textDefaults.value={...textDefaults.value,...change}
  if(inlinePhotoText.value)inlinePhotoText.value={...inlinePhotoText.value,...change}
  if(!selectedText.value)return
  const id=selectedText.value.id
  replaceTextMarks(textMarks.value.map(mark=>
    mark.id===id?{...mark,...change,id}:mark))
}
function setTextColor(event:Event):void{
  editPhotoText({color:(event.target as HTMLInputElement).value})
}
function setTextSize(event:Event):void{
  const value=Number((event.target as HTMLInputElement).value)
  if(Number.isSafeInteger(value)&&value>=2&&value<=12)
    editPhotoText({size:value})
}
function deletePhotoText(id:string):void{
  if(cropBusy.value)return
  replaceTextMarks(textMarks.value.filter(mark=>mark.id!==id))
  if(selectedTextId.value===id)selectedTextId.value=null
}
function photoTextFont(mark:PhotoTextMark):string{
  const width=compositionWidth.value||cropResult.value?.width||200
  return Math.max(1,Math.round(width*mark.size/100))+'px'
}
function choosePhotoTool(tool:StrokeTool):void{
  if(cropBusy.value||!cropResult.value||showBefore.value)return
  if(composedPhotoUrl.value)invalidateTextOutput()
  activePaintTool.value=tool
}
function setPaintColor(event:Event):void{
  paintColor.value=(event.target as HTMLInputElement).value
}
function setPaintWidth(event:Event):void{
  const next=Number((event.target as HTMLInputElement).value)
  if(Number.isSafeInteger(next)&&next>=2&&next<=36)
    paintWidth.value=next
}
function strokePoint(event:PointerEvent,canvas:HTMLCanvasElement):StrokePoint|null{
  const rect=canvas.getBoundingClientRect()
  if(rect.width<1||rect.height<1)return null
  return {
    x:Math.max(0,Math.min(1000,Math.round(
      (event.clientX-rect.left)/rect.width*1000))),
    y:Math.max(0,Math.min(1000,Math.round(
      (event.clientY-rect.top)/rect.height*1000))),
  }
}
function beginPaintStroke(event:PointerEvent):void{
  const canvas=paintCanvas.value,tool=activePaintTool.value
  if(!canvas||!tool||!cropResult.value||cropBusy.value||showBefore.value
    ||draftStroke.value||strokeMarks.value.length>=MAX_PHOTO_STROKES
    ||event.pointerType==='mouse'&&event.button!==0)return
  if(tool==='eraser'&&!strokeMarks.value.length)return
  const total=strokeMarks.value.reduce((n,item)=>n+item.points.length,0)
  if(total>=MAX_TOTAL_STROKE_POINTS)return
  const point=strokePoint(event,canvas)
  if(!point)return
  strokePointer=event.pointerId
  draftStroke.value={
    id:crypto.randomUUID(),tool,color:paintColor.value,
    width:paintWidth.value,points:[point],
  }
  canvas.setPointerCapture(event.pointerId)
  event.preventDefault()
}
function updatePaintStroke(event:PointerEvent):void{
  const stroke=draftStroke.value,canvas=paintCanvas.value
  if(!stroke||!canvas||strokePointer!==event.pointerId
    ||cropBusy.value)return
  const point=strokePoint(event,canvas)
  const last=stroke.points[stroke.points.length-1]
  if(!point||last&&last.x===point.x&&last.y===point.y)return
  const total=strokeMarks.value.reduce((n,item)=>n+item.points.length,0)
  if(stroke.points.length>=MAX_STROKE_POINTS
    ||total+stroke.points.length>=MAX_TOTAL_STROKE_POINTS)return
  draftStroke.value={...stroke,points:[...stroke.points,point]}
}
function finishPaintStroke(event:PointerEvent,cancel=false):void{
  const canvas=paintCanvas.value,stroke=draftStroke.value
  if(strokePointer!==event.pointerId)return
  strokePointer=null
  if(canvas?.hasPointerCapture(event.pointerId))
    canvas.releasePointerCapture(event.pointerId)
  draftStroke.value=null
  if(cancel||!stroke||cropBusy.value)return
  strokeMarks.value=[...strokeMarks.value,stroke]
  invalidateTextOutput()
  commitPhotoEdit()
}
function renderPaintCanvas():void{
  const canvas=paintCanvas.value,result=cropResult.value
  if(!canvas||!result||composedPhotoUrl.value)return
  const scale=Math.min(1,900/result.width,900/result.height,
    (canvas.clientWidth||result.width)*(window.devicePixelRatio||1)/result.width)
  const width=Math.max(1,Math.round(result.width*scale))
  const height=Math.max(1,Math.round(result.height*scale))
  if(canvas.width!==width||canvas.height!==height){
    canvas.width=width;canvas.height=height
  }
  const ctx=canvas.getContext('2d')
  if(!ctx)return
  ctx.clearRect(0,0,width,height)
  const strokes=draftStroke.value
    ?[...strokeMarks.value,draftStroke.value]:strokeMarks.value
  if(strokes.length)drawPhotoStrokes(ctx,width,height,strokes)
}
function toggleBeforeAfter():void{
  if(cropBusy.value||strokePointer!==null)return
  showBefore.value=!showBefore.value
}
function clearLivePhotoPreview():void{
  if(livePreviewFrame!==null)cancelAnimationFrame(livePreviewFrame)
  livePreviewFrame=null
  const canvas=livePreviewCanvas.value
  if(canvas){canvas.width=0;canvas.height=0}
  livePreviewReady.value=false;livePreviewError.value=''
}
function scheduleLivePhotoPreview():void{
  if(livePreviewFrame!==null)cancelAnimationFrame(livePreviewFrame)
  livePreviewFrame=null
  const image=photoElement.value,canvas=livePreviewCanvas.value
  if(!editorMode.value||editorTab.value!=='media'
    ||preview.value?.type!=='photo'||!fileUrl.value||!activeSession.value
    ||cropResult.value||!image||!canvas){
    clearLivePhotoPreview()
    return
  }
  if(!image.complete||!image.naturalWidth||image.currentSrc!==fileUrl.value){
    // The user may have selected a new encrypted source: never display
    // pixels from the previous frame while its new Blob URL is loading.
    clearLivePhotoPreview()
    return
  }
  const source=fileUrl.value,epoch=fileEpoch
  const session=activeSession.value,target=current.value
  livePreviewFrame=requestAnimationFrame(()=>{
    livePreviewFrame=null
    if(!session||activeSession.value!==session||fileEpoch!==epoch
      ||fileUrl.value!==source||!current.value||!target
      ||viewerKey(current.value)!==viewerKey(target)
      ||!editorMode.value||editorTab.value!=='media'
      ||cropResult.value||photoElement.value!==image
      ||livePreviewCanvas.value!==canvas||image.currentSrc!==source){
      clearLivePhotoPreview()
      return
    }
    try{
      drawLivePhotoPreview(
        image,canvas,{...cropSelection.value},{...photoAdjustments.value},{
          text:textMarks.value,shapes:shapeMarks.value,
          strokes:strokeMarks.value,blackouts:photoBlackouts.value,
        },
      )
      livePreviewReady.value=true;livePreviewError.value=''
    }catch(e){
      // No partial raster or stale preview can appear after a failed draw.
      canvas.width=0;canvas.height=0;livePreviewReady.value=false
      livePreviewError.value=explain(e)
    }
  })
}
function clearCrop():void{
  showBefore.value=false
  clearComposition()
  ++cropEpoch
  if(cropUrl.value)URL.revokeObjectURL(cropUrl.value)
  cropUrl.value=''
  cropResult.value=null
  cropBusy.value=false
  cropError.value=''
  cropNotice.value=''
  cropSavedId.value=null;cropReplacement.value=false
}
function applyPhotoAspect(preset:PhotoAspectPreset):void{
  const image=photoElement.value
  if(!image||!image.complete||!image.naturalWidth||!image.naturalHeight
    ||cropBusy.value||preview.value?.type!=='photo')return
  try{
    const next=choosePhotoAspect(
      image.naturalWidth,image.naturalHeight,cropSelection.value,preset)
    cropLeft.value=next.left;cropTop.value=next.top
    cropWidth.value=next.width;cropHeight.value=next.height
    cropAspectPreset.value=preset
  }catch(e){
    cropError.value=explain(e)
  }
}
function changePhotoRotation(next:CropSelection['turns']):void{
  if(cropBusy.value||preview.value?.type!=='photo')return
  cropTurns.value=next
  if(cropAspectPreset.value!=='custom'
    &&cropAspectPreset.value!=='original')
    applyPhotoAspect(cropAspectPreset.value)
}
function turnPhoto(delta:-1|1):void{
  const next=((cropTurns.value+delta+4)%4) as CropSelection['turns']
  changePhotoRotation(next)
}
const audioClipFileName=computed(()=>{
  if(!preview.value||!audioClip.value)return ''
  return audioClipName(preview.value.name,
    audioClip.value.startMs,audioClip.value.endMs)
})
function clearAudioClip():void{
  ++audioClipEpoch
  if(audioClipUrl.value)URL.revokeObjectURL(audioClipUrl.value)
  audioClipUrl.value=''
  audioClip.value=null
  audioClipBusy.value=false
  audioClipError.value=''
  audioClipNotice.value=''
  audioClipSavedId.value=null
}
let audioDurationProbeEpoch=0
let audioDurationProbeSource:Blob|null=null
let audioDurationProbeTask:Promise<number>|null=null
function setAudioDuration(duration:number):void{
  if(!Number.isFinite(duration)||duration<=0)return
  if(audioDuration.value>0){
    // Repeated metadata events must not overwrite user-edited trim bounds.
    audioDuration.value=duration
    return
  }
  audioDuration.value=duration
  trimStart.value=0
  trimEnd.value=Math.min(duration,60)
  audioClipError.value=''
}
function onAudioMetadata():void{
  const duration=audioElement.value?.duration
  if(duration&&Number.isFinite(duration)&&duration>0){
    setAudioDuration(duration)
    return
  }
  // Native MediaRecorder WebM/Opus commonly omits duration in the segment
  // header; HTMLAudioElement reports Infinity although the samples are valid.
  // Only a previously AUTHENTICATED, decrypted and bounded local Blob can be
  // decoded in memory to establish editing duration. This does NOT change
  // the source media, persist PCM, export to OS or bypass MediaFile ACL.
  const session=activeSession.value,source=fileBlob.value,url=fileUrl.value
  const epoch=fileEpoch
  if(!session||!source||!url||preview.value?.type!=='audio'
    ||audioDuration.value>0)return
  const request=++audioDurationProbeEpoch
  if(audioDurationProbeSource!==source||!audioDurationProbeTask){
    audioDurationProbeSource=source
    audioDurationProbeTask=probeBoundedAudioDuration(source)
  }
  void audioDurationProbeTask.then(decodedDuration=>{
    if(request!==audioDurationProbeEpoch||!sameSession(session,epoch)
      ||fileUrl.value!==url||fileBlob.value!==source
      ||preview.value?.type!=='audio')return
    setAudioDuration(decodedDuration)
  }).catch(()=>{
    if(request!==audioDurationProbeEpoch||!sameSession(session,epoch)
      ||fileUrl.value!==url||fileBlob.value!==source
      ||preview.value?.type!=='audio')return
    audioClipError.value='Не удалось определить длительность аудио. '
      +'Для локальной обрезки поддерживаются файлы до 32 МиБ с доступным кодеком.'
  })
}
// Video Editor 1.1: in-memory edit decision list only. This never creates
// MP4 ciphertext, replaces the source asset or asserts a server ACK.
function onVideoMetadata():void{
  const video=videoElement.value
  if(!video||preview.value?.type!=='video'||!fileUrl.value)return
  let duration=video.duration
  if(!Number.isFinite(duration)||duration<=0){
    const range=video.seekable
    duration=range.length?range.end(range.length-1):0
  }
  if(!Number.isFinite(duration)||duration<=0)return
  if(!videoDuration.value){
    videoDuration.value=duration
    videoTrimStart.value=0
    videoTrimEnd.value=duration
    videoTrimHistory.value=[{start:0,end:duration}]
    videoHistoryIndex.value=0
  }else{
    // Duration changes from the same source may occur after progressive
    // decoding: preserve user-selected bounds instead of wiping the draft.
    videoDuration.value=duration
    videoTrimEnd.value=Math.min(videoTrimEnd.value,duration)
  }
}
function stopVideoPreview():void{
  videoPreviewActive.value=false
  videoElement.value?.pause()
}
function onVideoTimeUpdate():void{
  const video=videoElement.value
  if(!videoPreviewActive.value||!video)return
  if(video.currentTime+0.035>=videoTrimEnd.value){
    stopVideoPreview()
    videoTrimNotice.value='Предпросмотр фрагмента завершён. Оригинал не изменён.'
  }
}
async function previewVideoSelection():Promise<void>{
  const video=videoElement.value,origin=fileUrl.value
  if(!video||!videoRangeValid.value||!origin||video.currentSrc!==origin
    ||preview.value?.type!=='video')return
  stopVideoPreview()
  try{
    video.currentTime=videoTrimStart.value
    videoPreviewActive.value=true
    await video.play()
  }catch{
    videoPreviewActive.value=false
    videoTrimNotice.value='Воспроизведение выбранного диапазона недоступно в этом браузере.'
  }
}
function applyVideoSelection():void{
  if(!videoRangeValid.value||preview.value?.type!=='video')return
  stopVideoPreview()
  const range={start:videoTrimStart.value,end:videoTrimEnd.value}
  const history=videoTrimHistory.value.slice(0,videoHistoryIndex.value+1)
  history.push(range)
  videoTrimHistory.value=history.slice(-50)
  videoHistoryIndex.value=videoTrimHistory.value.length-1
  videoApplied.value={...range}
  videoTrimNotice.value='Границы применены только к локальному просмотру. MP4 не создан и оригинал не изменён.'
}
function travelVideoSelection(direction:-1|1):void{
  const next=videoHistoryIndex.value+direction
  if(next<0||next>=videoTrimHistory.value.length)return
  stopVideoPreview()
  videoHistoryIndex.value=next
  const range=videoTrimHistory.value[next]!
  videoTrimStart.value=range.start
  videoTrimEnd.value=range.end
  videoApplied.value=next===0?null:{...range}
  videoTrimNotice.value='Границы восстановлены из локальной истории. MP4 не создан.'
}
function resetVideoSelection():void{
  stopVideoPreview()
  if(videoDuration.value>0){
    videoTrimStart.value=0
    videoTrimEnd.value=videoDuration.value
    videoTrimHistory.value=[{start:0,end:videoDuration.value}]
    videoHistoryIndex.value=0
  }
  videoApplied.value=null
  videoTrimNotice.value='Выбрано исходное видео без обрезки. Оригинал не изменён.'
}
/** Revokes transient encoder work on file/account/selection/editor changes. */
function clearVideoClip():void{
  ++videoClipEpoch
  videoClipAbort?.abort()
  videoClipAbort=null
  videoClipBusy.value=false
  videoClipError.value=''
  videoClipNotice.value=''
  videoClipSavedId.value=null
}
/**
 * Generates a real new video derivative. This is a PERSONAL E2EE media file,
 * never an in-place edit or inherited assignment grant/ACL/GPS/TTL.
 * The original verified blob source and every trust/route boundary are
 * rechecked before encryption, after encode, and during outbox persistence.
 */
async function saveVideoClipToBrowser():Promise<void>{
  const session=activeSession.value,source=videoElement.value
  const target=current.value,origin=fileUrl.value
  const sourceName=preview.value?.name,originalEpoch=fileEpoch
  if(!session||!source||!target||!origin||!sourceName
    ||preview.value?.type!=='video'||!editorMode.value
    ||!videoRangeValid.value||videoClipBusy.value
    ||source.currentSrc!==origin)return
  stopVideoPreview()
  clearVideoClip()
  const clipEpoch=videoClipEpoch
  const controller=new AbortController()
  videoClipAbort=controller
  videoClipBusy.value=true
  const startMs=Math.round(videoTrimStart.value*1000)
  const endMs=Math.round(videoTrimEnd.value*1000)
  const targetKey=viewerKey(target)
  const assertAuthorized=()=>{
    if(controller.signal.aborted||!sameSession(session,originalEpoch)
      ||!editorMode.value||fileUrl.value!==origin
      ||preview.value?.type!=='video'
      ||!current.value||viewerKey(current.value)!==targetKey
      ||source.currentSrc!==origin
      ||Math.round(videoTrimStart.value*1000)!==startMs
      ||Math.round(videoTrimEnd.value*1000)!==endMs)
      throw Error('viewer.video_clip_auth_changed')
  }
  videoClipError.value=''
  videoClipNotice.value='Создаём видеофрагмент локально…'
  try{
    await ensureFileEditable()
    const clip=await exportRealVideoClip({
      source,sourceName,startMs,endMs,
      signal:controller.signal,assertAuthorized,
    })
    await ensureFileEditable()
    assertAuthorized()
    // Only the signed Local-First AES-GCM MediaFile outbox can persist it.
    // No plaintext gallery/cache, OS download or automatic public share.
    const id=await enqueueEncryptedMedia(
      clip.file,undefined,{},assertAuthorized)
    if(clipEpoch===videoClipEpoch&&sameSession(session,originalEpoch)){
      videoClipSavedId.value=id
      videoClipNotice.value='Видеофрагмент '+clip.mime
        +' зашифрован и сохранён в локальной очереди Browser. '
        +'Подтверждение облачной синхронизации отдельно.'
      void refreshIndex()
    }
  }catch(error){
    if(clipEpoch===videoClipEpoch&&sameSession(session,originalEpoch)){
      const code=explain(error)
      videoClipError.value=code==='viewer.video_clip_unsupported'
        ?'Этот браузер не поддерживает создание клипа из видео. Оригинал не изменён.'
        :code==='viewer.video_clip_timeout'
        ?'Время создания клипа истекло. Оригинал не изменён.'
        :code==='viewer.video_clip_too_large'
        ?'Клип превышает допустимый размер 128 МиБ.'
        :code==='viewer.video_clip_invalid_range'
        ?'Выбран некорректный диапазон видео (не более 300 секунд).'
        :'Не удалось создать видеоклип ('+code+'). Оригинал не изменён.'
      videoClipNotice.value=''
    }
  }finally{
    if(clipEpoch===videoClipEpoch&&sameSession(session,originalEpoch)){
      videoClipBusy.value=false
      videoClipAbort=null
    }
  }
}

function clearVideoTrim():void{
  clearVideoClip()
  stopVideoPreview()
  videoDuration.value=0
  videoTrimStart.value=0;videoTrimEnd.value=0
  videoApplied.value=null
  videoTrimHistory.value=[]
  videoHistoryIndex.value=0
  videoTrimNotice.value=''
}
const stillFileName=computed(()=>{
  if(!preview.value||!still.value)return ''
  return stillName(preview.value.name,still.value.timeMs)
})
function clearStill():void{
  ++stillEpoch
  if(stillUrl.value)URL.revokeObjectURL(stillUrl.value)
  stillUrl.value=''
  still.value=null
  stillBusy.value=false
  stillError.value=''
  stillNotice.value=''
  stillSavedId.value=null
}
function clearBlob():void{
  photoSwipe.cancel()
  clearStrip()
  closeShare()
  photoDimensions.value=''
  downloadOpen.value=false;downloadIntent=null
  publicationOpen.value=false
  // The accepted File Viewer keeps media in one fixed stage. Stop BOTH
  // players synchronously before replacing/revoking their encrypted Blob URL;
  // clearing the video trim preview alone did not stop ordinary audio.
  pauseViewerPlayback(videoElement.value,audioElement.value)
  clearLivePhotoPreview()
  panel.value=null
  panelOpener=null
  clearTextMarks()
  clearCrop()
  cropLeft.value=0;cropTop.value=0
  cropWidth.value=100;cropHeight.value=100;cropTurns.value=0
  cropAspectPreset.value='original'
  photoBrightness.value=100;photoContrast.value=100;photoSaturation.value=100
  clearStill()
  clearVideoTrim()
  clearAudioClip()
  // Invalidate in-flight local audio PCM decode on file/account/route change.
  ++audioDurationProbeEpoch
  audioDurationProbeSource=null
  audioDurationProbeTask=null
  audioDuration.value=0
  trimStart.value=0
  trimEnd.value=0
  ++fileEpoch
  if(fileUrl.value)URL.revokeObjectURL(fileUrl.value)
  fileUrl.value=''
  fileBlob.value=null
  preview.value=null
  draftShape.value=null
  shapePointer=null
  resetPrivateCopyDraft()
  busy.value=false
}
function clearIndex():void{
  ++catalogEpoch
  offlineNumberedAssignments.value=new Set()
  photoLocal.value=[];photoCloud.value=[]
  mediaLocal.value=[];mediaCloud.value=[]
  photoCursor.value=null;mediaCursor.value=null
  indexIncomplete.value=false
}
function sameSession(session:typeof activeSession.value,epoch:number):boolean{
  const active=activeSession.value
  return !!session&&!!active&&epoch===fileEpoch
    &&active.accountId===session.accountId
    &&active.deviceId===session.deviceId
    &&active.device===session.device
    &&active.pkg===session.pkg
}
function explain(error:unknown):string{
  return error instanceof Error?error.message:'viewer.unavailable'
}
function offline():boolean{
  return typeof navigator!=='undefined'&&navigator.onLine===false
}
/** Index metadata is opaque. No file plaintext, filename or GPS is indexed. */
async function refreshIndex():Promise<void>{
  const session=activeSession.value
  // Preserve known-good local-first lists during a same-account refresh.
  // Identity changes explicitly clear all rows in the session watcher.
  ++catalogEpoch
  const epoch=catalogEpoch
  indexIncomplete.value=false
  if(!session){clearIndex();return}
  indexBusy.value=true
  try{
    const [photos,media]=await Promise.all([listLocalPhotos(),listLocalMedia()])
    if(session!==activeSession.value||epoch!==catalogEpoch)return
    photoLocal.value=photos;mediaLocal.value=media
    const cached=await listCachedAssignmentSnapshots().catch(()=>[])
    if(session!==activeSession.value||epoch!==catalogEpoch)return
    offlineNumberedAssignments.value=new Set(cached.filter(row=>assignmentFilesOpenAt(row,Date.now())&&signedNumberFiles(row)).map(row=>row.assignmentId))
    if(!session.online||offline())return
    const [p,m]=await Promise.allSettled([listCloudPhotos(),listCloudMedia()])
    if(session!==activeSession.value||epoch!==catalogEpoch)return
    // An ordinary server 50-row index is not trusted navigation authority:
    // reject forged cursors just like Browser's existing List / Load more.
    // Only the currently requested protocol may load additional opaque IDs,
    // bounded to 10 pages (500 records), never decrypted search metadata.
    const target=current.value
    const targetKey=target?viewerKey(target):null
    const relevant=()=>session===activeSession.value
      &&epoch===catalogEpoch
      &&(!targetKey||(current.value!==null
        &&targetKey===viewerKey(current.value)))
    let badPage=p.status==='rejected'||m.status==='rejected'
    if(p.status==='fulfilled'){
      try{
        const localTarget=target?.protocol==='photo'
          &&photos.some(row=>row.photoId===target.id)
        const checked=target?.protocol==='photo'&&!localTarget
          ?await findViewerTargetInBoundedIndex(
            p.value,target.id,after=>listCloudPhotos(after),
            row=>row.photoId,relevant)
          :appendAuthenticatedCatalogPage(
            [],p.value,null,row=>row.photoId)
        if(!relevant())return
        photoCloud.value=checked.items
        photoCursor.value=checked.nextCursor
        if('found' in checked&&!checked.found
          &&'complete' in checked&&checked.complete===false)
          indexIncomplete.value=true
      }catch(e){
        if(!relevant())return
        badPage=true
      }
    }
    if(m.status==='fulfilled'){
      try{
        const refreshedLocal=await listLocalMedia()
        if(!relevant())return
        mediaLocal.value=refreshedLocal
        if(target?.protocol==='media'&&media.some(row=>row.mediaId===target.id)
          &&!refreshedLocal.some(row=>row.mediaId===target.id)){
          // A previously cached row has been removed after authenticated
          // reconciliation. Do not leave its old plaintext Blob URL visible.
          clearBlob();busy.value=false
          error.value='Оригинал заменён в задании.'
        }
        const localTarget=target?.protocol==='media'
          &&refreshedLocal.some(row=>row.mediaId===target.id)
        const checked=target?.protocol==='media'&&!localTarget
          ?await findViewerTargetInBoundedIndex(
            m.value,target.id,after=>listCloudMedia(after),
            row=>row.mediaId,relevant)
          :appendAuthenticatedCatalogPage(
            [],m.value,null,row=>row.mediaId)
        if(!relevant())return
        mediaCloud.value=checked.items
        mediaCursor.value=checked.nextCursor
        if('found' in checked&&!checked.found
          &&'complete' in checked&&checked.complete===false)
          indexIncomplete.value=true
      }catch(e){
        if(!relevant())return
        badPage=true
      }
    }
    if(badPage)
      notice.value='Часть облачного каталога недоступна или курсор неверен. '
        +'Ранее проверенные файлы сохранены; повреждённые страницы не добавлены.'
  }catch(e){
    if(session===activeSession.value&&epoch===catalogEpoch)notice.value=explain(e)
  }finally{if(epoch===catalogEpoch)indexBusy.value=false}
}
async function loadMore():Promise<void>{
  const session=activeSession.value
  if(!session?.online||offline()||indexBusy.value
    ||(!photoCursor.value&&!mediaCursor.value))return
  const epoch=catalogEpoch
  const pc=photoCursor.value,mc=mediaCursor.value
  indexBusy.value=true
  const [p,m]=await Promise.allSettled([
    pc?listCloudPhotos(pc):Promise.resolve(null),
    mc?listCloudMedia(mc):Promise.resolve(null),
  ])
  if(session===activeSession.value&&epoch===catalogEpoch){
    let badPage=p.status==='rejected'||m.status==='rejected'
    if(p.status==='fulfilled'&&p.value){
      try{
        const checked=appendAuthenticatedCatalogPage(
          photoCloud.value,p.value,pc,row=>row.photoId)
        photoCloud.value=checked.items
        photoCursor.value=checked.nextCursor
      }catch{badPage=true}
    }
    if(m.status==='fulfilled'&&m.value){
      try{
        const checked=appendAuthenticatedCatalogPage(
          mediaCloud.value,m.value,mc,row=>row.mediaId)
        mediaCloud.value=checked.items
        mediaCursor.value=checked.nextCursor
      }catch{badPage=true}
    }
    if(badPage)
      notice.value='Неверная или недоступная страница облачного индекса. '
        +'Ранее проверенные файлы и курсоры сохранены.'
    indexBusy.value=false
  }
}
async function openFile():Promise<void>{
  clearBlob()
  error.value='';notice.value=''
  const session=activeSession.value,target=current.value
  if(!session||!target)return
  const epoch=++fileEpoch
  busy.value=true
  try{
    let blob:Blob
    let data:Preview
    let origin:'local'|'cloud'='local'
    if(target.protocol==='photo'){
      let metadata:Awaited<ReturnType<typeof readLocalPhotoMetadata>>
      try{
        [blob,metadata]=await Promise.all([
          readLocalPhoto(target.id),readLocalPhotoMetadata(target.id,true),
        ])
      }catch(e){
        // Missing local ciphertext may be fetched after authentication.
        // Integrity/authentication failures must NOT be concealed by fallback.
        if(!(e instanceof Error&&e.message==='photo.not_available'))throw e
        if(!session.online||offline())throw Error('viewer.only_cloud_offline')
        origin='cloud'
        ;[blob,metadata]=await Promise.all([
          readCloudPhoto(target.id),readCloudPhotoMetadata(target.id),
        ])
      }
      data={
        type:'photo',mime:'image/jpeg',name:metadata.fileName??target.id.slice(0,8)+'.jpg',
        description:metadata.description??'',category:metadata.category??'',
        tags:metadata.tags??[],gps:metadata.gps??null,
        assignmentCapture:metadata.assignmentCapture!==undefined,assignmentId:metadata.assignmentCapture?.assignmentId,
        coordinates:metadata.coordinates,
        capturedAt:metadata.capturedAt,
        origin,
      }
    }else{
      let result:Awaited<ReturnType<typeof readLocalMedia>>
      try{result=await readLocalMedia(target.id)}
      catch(e){
        if(!(e instanceof Error&&e.message==='media.not_available'))throw e
        if(!session.online||offline())throw Error('viewer.only_cloud_offline')
        origin='cloud'
        result=await readCloudMedia(target.id)
      }
      blob=result.blob
      const m=result.metadata
      const boundIds=assignmentEditScopes(result,mediaCloud.value.find(row=>row.mediaId===target.id))
      const localAssignmentMedia=boundIds.length>0
      const type:CatalogType=m.mime.startsWith('image/')?'photo'
        :m.mime.startsWith('video/')?'video'
          :m.mime.startsWith('audio/')?'audio'
            :(()=>{throw Error('viewer.unsupported_media')})()
      data={
        type,mime:m.mime,name:m.fileName,
        description:m.description??'',category:m.category??'',
        tags:m.tags??[],gps:m.gps??null,coordinates:m.coordinates,
        capturedAt:m.createdAt,localAssignmentMedia,assignmentId:boundIds[0],
        origin,
      }
    }
    if(!sameSession(session,epoch)
      ||viewerKey(target)!==viewerKey(current.value??target)
      ||!current.value)return
    fileBlob.value=blob
    fileUrl.value=URL.createObjectURL(blob)
    preview.value=data
    resetPrivateCopyDraft()
  }catch(e){
    if(sameSession(session,epoch))error.value=explain(e)
  }finally{if(sameSession(session,epoch))busy.value=false}
}
async function navigate(item:CatalogItem|{source:'photo'|'media';id:string}|null):Promise<void>{
  if(!item||busy.value)return
  // Adjacent arrows, keyboard and swipe are one in-Viewer journey, not
  // separate browser-history pages. Back must return to the origin Browser.
  // File ACL/E2EE is rechecked on each target by the route watcher.
  await router.replace({
    name:'browser-viewer',params:{protocol:item.source,id:item.id},
  })
}
function onKeyDown(event:KeyboardEvent):void{
  if(event.defaultPrevented||event.altKey||publicationOpen.value||shareOpen.value)return
  if(photoFullscreen.value){
    if(event.key==='Escape'){event.preventDefault();closePhotoFullscreen()}
    else if(!event.ctrlKey&&!event.metaKey&&!busy.value){
      if(event.key==='ArrowLeft'&&adjacent.value.previous){event.preventDefault();void navigate(adjacent.value.previous)}
      else if(event.key==='ArrowRight'&&adjacent.value.next){event.preventDefault();void navigate(adjacent.value.next)}
    }
    return
  }
  if(editorMode.value){
    if(event.key==='Escape'){
      event.preventDefault()
      if(editorDialogKind.value)closeEditorDialog()
      else void cancelEditor()
      return
    }
    // The editor uses arrow keys for range/brush movement, not pager history.
    if(!((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'))
      return
  }
  if(panel.value){
    if(event.key==='Escape'){event.preventDefault();closePanel();return}
    // The editor remains a real editing surface: retain the existing
    // Ctrl/Cmd+Z history shortcut, but never navigate files behind a sheet.
    if(panel.value!=='editor'
      ||!((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'))
      return
  }
  const editing=event.target instanceof HTMLElement&&!!event.target.closest(
    'input,textarea,select,video,audio,button,[contenteditable="true"]')
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'
    &&!editing&&cropResult.value){
    const direction=event.shiftKey?1:-1
    if(direction===-1?canUndoPhoto.value:canRedoPhoto.value){
      event.preventDefault()
      travelPhotoEdit(direction)
    }
    return
  }
  if(event.ctrlKey||event.metaKey||editing)return
  if(event.key==='ArrowLeft'&&adjacent.value.previous){
    event.preventDefault();void navigate(adjacent.value.previous)
  }else if(event.key==='ArrowRight'&&adjacent.value.next){
    event.preventDefault();void navigate(adjacent.value.next)
  }else if(event.key==='Escape'&&!document.fullscreenElement){
    event.preventDefault();void router.push('/browser')
  }
}
function canSwipePhoto():boolean{
  return !!activeSession.value&&!!fileUrl.value&&preview.value?.type==='photo'
    &&!busy.value&&!editorMode.value&&!panel.value&&!publicationOpen.value&&!downloadOpen.value
}
function onTouchStart(event:TouchEvent):void{
  photoSwipe.cancel()
  if(canSwipePhoto())photoSwipe.start(event.touches)
}
function onTouchMove(event:TouchEvent):void{photoSwipe.move(event.touches)}
function onTouchCancel():void{photoSwipe.cancel()}
function onTouchEnd(event:TouchEvent):void{
  const action=photoSwipe.end(event.changedTouches,event.touches.length,
    photoFullscreen.value||!!document.fullscreenElement)
  if(!action||!canSwipePhoto())return
  // Consume only a recognized gesture, not taps, scroll or pinch. Avoid the
  // synthetic click that otherwise opens fullscreen after a swipe on a button.
  if(event.cancelable)event.preventDefault()
  if(action==='dismiss'){
    if(photoFullscreen.value)closePhotoFullscreen()
    else if(document.fullscreenElement)void document.exitFullscreen().catch(()=>{})
  }else void navigate(action==='previous'?adjacent.value.previous:adjacent.value.next)
}
async function toggleFullscreen():Promise<void>{
  try{
    if(document.fullscreenElement)await document.exitFullscreen()
    else if(stage.value?.requestFullscreen)await stage.value.requestFullscreen()
    else notice.value='Полноэкранный режим не поддерживается браузером.'
  }catch{notice.value='Полноэкранный режим недоступен.'}
}
async function createCroppedPhoto():Promise<void>{
  const session=activeSession.value
  const img=photoElement.value,target=current.value
  const source=fileUrl.value,currentEpoch=fileEpoch
  if(!session||!img||!target||!source||cropBusy.value||showBefore.value
    ||preview.value?.type!=='photo')return
  const selection={...cropSelection.value}
  const adjustments={...photoAdjustments.value}
  clearCrop()
  const epoch=cropEpoch
  cropBusy.value=true
  try{
    if(img.currentSrc!==source)throw Error('viewer.crop_wrong_source')
    const result=await cropPhoto(img,selection,adjustments)
    if(!sameSession(session,currentEpoch)||epoch!==cropEpoch
      ||fileUrl.value!==source||!current.value
      ||viewerKey(current.value)!==viewerKey(target))return
    cropResult.value=result
    cropUrl.value=URL.createObjectURL(result.blob)
  }catch(e){
    if(sameSession(session,currentEpoch)&&epoch===cropEpoch)
      cropError.value=describePhotoExportError(e)
  }finally{
    if(sameSession(session,currentEpoch)&&epoch===cropEpoch)
      cropBusy.value=false
  }
}
async function preparedCropWithText(
  source:Blob,marks:readonly PhotoTextMark[],
  shapes:readonly PhotoShapeMark[],
  strokes:readonly PhotoStroke[],
  blackouts:readonly PhotoBlackout[],
):Promise<Blob>{
  validateTextMarks(marks)
  if(!marks.length&&!shapes.length&&!strokes.length&&!blackouts.length)
    return source
  return (await flattenPhotoAnnotations(
    source,marks,shapes,strokes,blackouts)).blob
}
function setComposedCrop(blob:Blob):void{
  clearComposition()
  composedPhotoBlob=blob
  composedPhotoUrl.value=URL.createObjectURL(blob)
}
async function saveCroppedPhoto():Promise<void>{
  // A draft is deliberately not an exported mark yet. Require an explicit
  // finish to avoid silently saving an image without typed private text.
  if(inlinePhotoText.value){
    inlineTextError.value='Завершите ввод надписи перед сохранением JPEG.'
    return
  }
  const session=activeSession.value,result=cropResult.value
  const details=privateCopyChanged.value?privateCopyValidation.value:null
  if(privateCopyChanged.value&&!details)return
  const name=details?.name??croppedFileName.value
  const epoch=cropEpoch,currentEpoch=fileEpoch
  const version=textRevision
  const marks=textMarks.value.map(mark=>({...mark}))
  const shapes=shapeMarks.value.map(shape=>({...shape}))
  const strokes=strokeMarks.value.map(stroke=>({...stroke,
    points:stroke.points.map(point=>({...point})),
  }))
  const blackouts=photoBlackouts.value.map(item=>({...item}))
  const markedCandidate=safeCandidateIntent.value&&blackouts.length>0
  const sourceMediaId=current.value?.protocol==='media'?current.value.id:null
  if(!session||!result||!name||cropBusy.value||showBefore.value
    ||preview.value?.type!=='photo'||cropSavedId.value)return
  cropBusy.value=true;cropError.value='';cropNotice.value=''
  try{
    await ensureFileEditable()
    const flattened=composedPhotoBlob??await preparedCropWithText(
      result.blob,marks,shapes,strokes,blackouts)
    if(!sameSession(session,currentEpoch)||epoch!==cropEpoch
      ||version!==textRevision)return
    await ensureFileEditable()
    // Ordinary owner P2 edits remain in their assignment. Explicit Safe
    // export remains a separate, independently reviewed candidate.
    const assignmentEdit=sourceMediaId&&!markedCandidate
      ?await ownerPhotoEditIntent(editScopes.value,sourceMediaId):undefined
    if(!sameSession(session,currentEpoch)||epoch!==cropEpoch||version!==textRevision)return
    if(assignmentEdit?.replacement&&!window.confirm(t('Заменить оригинал? Исходное фото будет удалено только после подтверждения новой зашифрованной версии сервером.')))return
    const id=await enqueueEncryptedMedia(new File([flattened],name,{type:'image/jpeg'}),
      undefined,details?.fields,()=>{
        if(!sameSession(session,currentEpoch)||epoch!==cropEpoch||version!==textRevision||!canEditFile.value
          ||(details&&(!personalCopyEligible.value||(fileExpiresAt.value??0)<=Date.now())))
          throw Error('copy.source_changed')
      },undefined,assignmentEdit)
    if(sameSession(session,currentEpoch)&&epoch===cropEpoch
      &&version===textRevision){
      if(marks.length||shapes.length||strokes.length||blackouts.length)
        setComposedCrop(flattened)
      cropSavedId.value=id;cropReplacement.value=!!assignmentEdit?.replacement
      if(details)privateCopySavedId.value=id
      cropNotice.value=assignmentEdit?.replacement
        ?t('Замена ожидает подтверждения сервера. До этого оригинал сохранён.')
        :assignmentEdit
        ?'Новая версия зашифрована в очереди задания. Оригинал сохранён. Подтверждение сервера отдельно.'
        :'Новая JPEG-копия зашифрована в очереди Browser. Облачная синхронизация подтверждается отдельно.'
      if(markedCandidate&&sourceMediaId){
        try{
          await registerSafeDerivativeCandidate(sourceMediaId,id)
          if(sameSession(session,currentEpoch)&&epoch===cropEpoch
            &&version===textRevision)
            cropNotice.value+=' Копия отмечена как кандидат Safe для адресной передачи после подтверждённой синхронизации.'
        }catch{
          if(sameSession(session,currentEpoch)&&epoch===cropEpoch
            &&version===textRevision)
            cropNotice.value+=' Связь Safe не зарегистрирована: источник должен быть доступен локально как MediaFile. Передача закрытой копии не разрешена.'
        }
      }
      void refreshIndex()
    }
  }catch(e){
    if(sameSession(session,currentEpoch)&&epoch===cropEpoch)
      cropError.value=describePhotoExportError(e)
  }finally{
    if(sameSession(session,currentEpoch)&&epoch===cropEpoch)
      cropBusy.value=false
  }
}
async function makeAudioFragment():Promise<void>{
  const session=activeSession.value
  const target=current.value
  const source=fileBlob.value,origin=fileUrl.value
  const currentEpoch=fileEpoch
  if(!session||!target||!source||!origin||audioClipBusy.value
    ||preview.value?.type!=='audio'||audioDuration.value<=0)return
  clearAudioClip()
  const epoch=audioClipEpoch
  audioClipBusy.value=true
  try{
    if(audioElement.value?.currentSrc!==origin)
      throw Error('viewer.audio_wrong_source')
    const fragment=await makeWavClip(source,trimStart.value,trimEnd.value)
    if(!sameSession(session,currentEpoch)||epoch!==audioClipEpoch
      ||fileUrl.value!==origin||!current.value
      ||viewerKey(current.value)!==viewerKey(target))return
    audioClip.value=fragment
    audioClipUrl.value=URL.createObjectURL(fragment.blob)
    audioClipNotice.value='WAV-фрагмент подготовлен локально. Он ещё не сохранён.'
  }catch(e){
    if(sameSession(session,currentEpoch)&&epoch===audioClipEpoch)
      audioClipError.value=explain(e)
  }finally{
    if(sameSession(session,currentEpoch)&&epoch===audioClipEpoch)
      audioClipBusy.value=false
  }
}
async function saveAudioFragment():Promise<void>{
  const session=activeSession.value,fragment=audioClip.value
  const name=audioClipFileName.value
  const epoch=audioClipEpoch,currentEpoch=fileEpoch
  if(!session||!fragment||!name||audioClipBusy.value
    ||preview.value?.type!=='audio')return
  audioClipBusy.value=true
  audioClipError.value='';audioClipNotice.value=''
  try{
    await ensureFileEditable()
    // A new independently encrypted personal file, never an unauthorized
    // version replacement and never inherited sharing/assignment/GPS.
    const id=await enqueueEncryptedMedia(
      new File([fragment.blob],name,{type:'audio/wav'}),undefined,{},()=>{
        if(!sameSession(session,currentEpoch)||epoch!==audioClipEpoch||!canEditFile.value)throw Error('assignment.edit_disabled')
      })
    if(sameSession(session,currentEpoch)&&epoch===audioClipEpoch){
      audioClipSavedId.value=id
      audioClipNotice.value='WAV зашифрован в локальной очереди Browser. Статус облака проверяется отдельно.'
      void refreshIndex()
    }
  }catch(e){
    if(sameSession(session,currentEpoch)&&epoch===audioClipEpoch)
      audioClipError.value=explain(e)
  }finally{
    if(sameSession(session,currentEpoch)&&epoch===audioClipEpoch)
      audioClipBusy.value=false
  }
}
async function downloadAudioFragment():Promise<void>{
  try{await ensureFileEditable()}catch(e){audioClipError.value=explain(e);return}
  if(!activeSession.value||!audioClip.value||!audioClipUrl.value
    ||!audioClipFileName.value||audioClipBusy.value
    ||preview.value?.type!=='audio')return
  if(!window.confirm(t('Скачать WAV-фрагмент на устройство? Незашифрованная копия окажется вне защищённого Browser.')))return
  const anchor=document.createElement('a')
  anchor.href=audioClipUrl.value
  anchor.download=audioClipFileName.value
  anchor.rel='noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}
async function createStill():Promise<void>{
  const session=activeSession.value
  const video=videoElement.value
  const target=current.value
  const url=fileUrl.value
  const currentEpoch=fileEpoch
  if(!session||!video||!target||preview.value?.type!=='video'||!url
    ||stillBusy.value)return
  clearStill()
  const epoch=stillEpoch
  stillBusy.value=true
  try{
    // Never draw the frame from a different file or account, and never use
    // a remote media URL. The video source is the verified local Blob URL.
    if(video.currentSrc!==url)throw Error('viewer.frame_wrong_source')
    const captured=await captureVideoStill(video)
    if(!sameSession(session,currentEpoch)||epoch!==stillEpoch
      ||fileUrl.value!==url||!current.value
      ||viewerKey(current.value)!==viewerKey(target))return
    still.value=captured
    stillUrl.value=URL.createObjectURL(captured.blob)
    stillNotice.value='JPEG создан локально. Он не сохранён на устройство или в облако.'
  }catch(e){
    if(sameSession(session,currentEpoch)&&epoch===stillEpoch)
      stillError.value=explain(e)
  }finally{
    if(sameSession(session,currentEpoch)&&epoch===stillEpoch)
      stillBusy.value=false
  }
}
async function saveStillToBrowser():Promise<void>{
  const session=activeSession.value
  const asset=still.value
  const name=stillFileName.value
  const originalEpoch=fileEpoch,epoch=stillEpoch
  if(!session||!asset||!name||stillBusy.value||preview.value?.type!=='video')
    return
  stillBusy.value=true
  stillError.value='';stillNotice.value=''
  try{
    await ensureFileEditable()
    // A separate personal E2EE photo. Never inherit source file grants,
    // assignment provenance, GPS or retention by implication.
    const id=await enqueueEncryptedMedia(
      new File([asset.blob],name,{type:'image/jpeg'}),undefined,{},()=>{
        if(!sameSession(session,originalEpoch)||epoch!==stillEpoch||!canEditFile.value)throw Error('assignment.edit_disabled')
      })
    if(sameSession(session,originalEpoch)&&epoch===stillEpoch){
      stillSavedId.value=id
      stillNotice.value='Стоп-кадр зашифрован и сохранён в локальной очереди Browser. Подтверждение облачной синхронизации отдельно.'
      // Makes newly encrypted media visible to the adjacent-file index.
      void refreshIndex()
    }
  }catch(e){
    if(sameSession(session,originalEpoch)&&epoch===stillEpoch)
      stillError.value=explain(e)
  }finally{
    if(sameSession(session,originalEpoch)&&epoch===stillEpoch)
      stillBusy.value=false
  }
}
async function downloadStill():Promise<void>{
  try{await ensureFileEditable()}catch(e){stillError.value=explain(e);return}
  if(!activeSession.value||!still.value||!stillUrl.value||!stillFileName.value
    ||stillBusy.value||preview.value?.type!=='video')return
  if(!window.confirm(t('Скачать JPEG-стоп-кадр на устройство? Он окажется вне зашифрованного Browser и может попасть в системные файлы/галерею.')))return
  const anchor=document.createElement('a')
  anchor.href=stillUrl.value
  anchor.download=stillFileName.value
  anchor.rel='noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}
function download():void{
  if(!fileBlob.value||!fileUrl.value||!preview.value||!activeSession.value)return
  downloadIntent={url:fileUrl.value,session:activeSession.value}
  downloadOpen.value=true
  void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="viewer-download-cancel"]')?.focus())
}
function downloadTab(event:KeyboardEvent):void{
  const root=(event.currentTarget as HTMLElement),buttons=[...root.querySelectorAll<HTMLButtonElement>('button')]
  if(buttons.length!==2)return
  event.preventDefault()
  ;(document.activeElement===buttons[0]?buttons[1]:buttons[0])?.focus()
}
function confirmDownload():void{
  const intent=downloadIntent
  cancelDownload()
  if(!intent||!sameSessionDevice(intent.session,activeSession.value)
    ||intent.url!==fileUrl.value||!fileBlob.value||!preview.value)return
  const anchor=document.createElement('a')
  anchor.href=intent.url
  anchor.download=safeDownloadName(numberedPreviewName.value,'file')
  anchor.rel='noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}
// This is not an in-place metadata revision. Copying private metadata is
// an explicit new AES-GCM MediaFile, rechecked against its personal source
// at commit. Assignment capture, measured GPS, ACL and TTL do not carry over.
async function savePersonalMetadataCopy():Promise<void>{
  const session=activeSession.value,target=current.value,source=preview.value
  const epoch=fileEpoch,checked=privateCopyValidation.value
  if(!session||!target||!source||!checked
    ||!editorMode.value||!personalCopyEligible.value||privateCopyBusy.value)
    return
  if(!await confirmEditorAction('save')
    ||!sameSession(session,epoch)||current.value?.id!==target.id)return
  privateCopyBusy.value=true;privateCopyError.value=''
  try{
    let original:Blob
    if(target.protocol==='photo'){
      if(source.origin==='local'){
        const row=(await listLocalPhotos()).find(row=>row.photoId===target.id)
        if(!mayCopyPersonalMediaSource(row))throw Error('copy.source_not_personal')
        const metadata=await readLocalPhotoMetadata(target.id)
        if(metadata.assignmentCapture)throw Error('copy.source_not_personal')
        original=await readLocalPhoto(target.id)
      }else{
        if(!personalCopyEligible.value)throw Error('copy.source_not_personal')
        const [blob,metadata]=await Promise.all([
          readCloudPhoto(target.id),readCloudPhotoMetadata(target.id),
        ])
        if(metadata.assignmentCapture)throw Error('copy.source_not_personal')
        original=blob
      }
    }else{
      const eligible=(await listLocalMedia()).find(row=>row.mediaId===target.id
        &&mayCopyPersonalMediaSource(row))
      if(!eligible)throw Error('copy.source_not_personal')
      const result=await readLocalMedia(target.id)
      if(result.metadata.fileName!==source.name||result.metadata.mime!==source.mime
        ||result.blob.size!==eligible.plainBytes)throw Error('copy.source_changed')
      original=result.blob
    }
    const stillEditingSource=()=>sameSession(session,epoch)&&editorMode.value
      &&current.value?.id===target.id&&personalCopyEligible.value
      &&(fileExpiresAt.value??0)>Date.now()
    if(!stillEditingSource())return
    const id=await enqueueEncryptedMedia(
      new File([original],checked.name,{type:source.mime}),
      undefined,checked.fields,()=>{
        if(!stillEditingSource())throw Error('copy.source_changed')
      },
    )
    if(!sameSession(session,epoch)||!editorMode.value||!current.value
      ||current.value.id!==target.id)return
    privateCopySavedId.value=id
    notice.value='Личная копия зашифрована в локальной очереди Browser. '
      +'Исходный файл не изменён. Подтверждение облака отдельно.'
    void refreshIndex()
    await returnFromEditor()
  }catch(e){
    if(sameSession(session,epoch)&&editorMode.value)
      privateCopyError.value=explain(e)
  }finally{
    if(sameSession(session,epoch))privateCopyBusy.value=false
  }
}
async function saveAssignmentPhotoDetails():Promise<boolean>{
  const source=preview.value,target=current.value,head=detailHead.value
  const session=activeSession.value,epoch=fileEpoch,checked=privateCopyValidation.value
  const assignment=detailAssignment.value
  if(!source||!target||!head||!checked||!session||!assignment)return false
  privateCopyBusy.value=true
  privateCopyError.value=''
  try{
    await ensureFileEditable()
    const draft=privateCopyDraft.value
    const retainedDeviceGPS=!!source.gps&&draft.coordinates===personalDraftFromPreview(source).coordinates
    const coordinates=retainedDeviceGPS?'capture':parsePersonalCoordinates(draft.coordinates??'')??null
    const rules=signedPolicyRequirements(assignment)
    if(rules.requiredGps&&!coordinates)throw Error('Для задания нужны координаты.')
    if(rules.requiredCategory&&!checked.fields.category)throw Error('Для задания нужна категория.')
    if((checked.fields.description?.length??0)<rules.descriptionMinLength)
      throw Error('Добавьте описание нужной длины по правилам задания.')
    validateAdvancedFields(checked.fields,signedAdvancedRequirements(assignment,'photo'))
    const edit:PhotoDetailsEdit={fileName:checked.name,description:checked.fields.description??'',
      category:checked.fields.category??'',tags:checked.fields.tags??[],coordinates}
    if(!sameSession(session,epoch))return false
    await queueContentEdit('photo',target.id,head,edit)
    await flushContentEdits()
    if(!sameSession(session,epoch))return false
    const state=await contentEditState('photo',target.id)
    if(state==='conflict')throw Error('У фото есть более новая версия. Обновите фото и повторите правку.')
    privateCopySavedId.value=target.id
    notice.value=state==='synced'?'Информация о фото сохранена.':'Информация сохранена на устройстве и ожидает синхронизации.'
    return true
  }catch(e){
    if(sameSession(session,epoch))privateCopyError.value=explain(e)
    return false
  }finally{if(sameSession(session,epoch))privateCopyBusy.value=false}
}
const editorMediaUnsaved=computed(()=>{
  if(!editorMode.value||!preview.value)return false
  if(preview.value.type==='photo'){
    if(inlinePhotoText.value?.text.trim())return true
    if(cropSavedId.value)return false
    return cropLeft.value!==0
      ||cropTop.value!==0||cropWidth.value!==100||cropHeight.value!==100
      ||cropTurns.value!==0||photoBrightness.value!==100
      ||photoContrast.value!==100||photoSaturation.value!==100
      ||textMarks.value.length>0||shapeMarks.value.length>0
      ||strokeMarks.value.length>0||photoBlackouts.value.length>0
  }
  if(preview.value.type==='audio')
    return !audioClipSavedId.value&&(
      !!audioClip.value||audioClipBusy.value||trimStart.value!==0
      ||(audioDuration.value>0
        &&Math.abs(trimEnd.value-Math.min(audioDuration.value,60))>0.051))
  return (!stillSavedId.value&&(!!still.value||stillBusy.value))
    ||videoClipBusy.value
    ||(!videoClipSavedId.value&&(!!videoApplied.value
      ||(videoDuration.value>0&&(videoTrimStart.value>0.001
        ||Math.abs(videoTrimEnd.value-videoDuration.value)>0.051))))
})
const editorReady=computed(()=>{
  if(!editorMode.value||!activeSession.value||!fileUrl.value||!preview.value||!canEditFile.value
    ||busy.value||privateCopyBusy.value||editorPublicBusy.value||editorDialogKind.value
    ||!!inlinePhotoText.value)return false
  if(privateCopyChanged.value&&!privateCopyValidation.value)return false
  if(preview.value.type==='photo')
    return !cropBusy.value&&!cropSavedId.value&&!draftShape.value&&!draftStroke.value
      &&(editorMediaUnsaved.value||!!privateCopyValidation.value||editorPublicChanged.value)
  if(editorTab.value==='review')return false
  if(editorTab.value==='info')
    return !!privateCopyValidation.value&&!editorMediaUnsaved.value
  if(privateCopyChanged.value)return false
  if(preview.value.type==='audio')
    return !!audioClip.value&&!audioClipBusy.value&&!audioClipSavedId.value
  return !!still.value&&!stillBusy.value&&!stillSavedId.value
})
const editorUnsaved=computed(()=>editorMode.value
  &&(privateCopyChanged.value||editorMediaUnsaved.value||editorPublicChanged.value
    ||!!inlinePhotoText.value?.text.trim()
    ||(editorDialogKind.value==='tags'&&privateTagText.value.trim().length>0)))
function resetEditorDraft():void{
  restoringPhotoHistory=true
  draftShape.value=null
  shapePointer=null
  shapeKind.value='arrow'
  shapeStyle.value={stroke:'#1ed760',strokeWidth:6,fill:'#60a5fa',filled:false}
  textDefaults.value={color:'#ffffff',size:5}
  photoTool.value='frame'
  clearTextMarks()
  clearCrop()
  cropLeft.value=0;cropTop.value=0
  cropWidth.value=100;cropHeight.value=100;cropTurns.value=0
  cropAspectPreset.value='original'
  photoBrightness.value=100;photoContrast.value=100;photoSaturation.value=100
  void nextTick(()=>{restoringPhotoHistory=false})
  clearAudioClip()
  trimStart.value=0
  trimEnd.value=Math.min(audioDuration.value,60)
  clearStill()
  clearVideoTrim()
  resetPrivateCopyDraft()
  if(editorPublicBaseline.value)editorPublicDraft.value=JSON.parse(editorPublicBaseline.value) as PublicPolicyDraft
}
function editorViewerPath():string|null{
  const target=current.value
  return target?'/browser/file/'+target.protocol+'/'+target.id:null
}
async function returnFromEditor():Promise<void>{
  const path=editorViewerPath()
  if(!path)return
  // Editor is normally pushed from Viewer. Pop that one editor entry so
  // the next native Back goes straight to Browser, not a duplicate Viewer.
  if(window.history.state?.back===path)await router.back()
  else await router.replace(path) // validated direct editor deep link/reload
}
async function cancelEditor():Promise<void>{
  if(!editorMode.value)return
  await returnFromEditor()
}
async function saveEditor():Promise<void>{
  if(!editorReady.value||!editorMode.value||!preview.value||!current.value)return
  try{await ensureFileEditable()}catch(e){error.value=explain(e);return}
  if(editorPublicChanged.value){
    if(!await savePhotoPublicPolicy())return
    if(!editorMediaUnsaved.value&&!privateCopyChanged.value){
      await returnFromEditor()
      return
    }
  }
  if(assignmentDetailsEditable.value&&privateCopyChanged.value){
    if(!await saveAssignmentPhotoDetails())return
    if(!editorMediaUnsaved.value){await returnFromEditor();return}
  }
  if(preview.value.type==='photo'&&!editorMediaUnsaved.value
    ||preview.value.type!=='photo'&&editorTab.value==='info'){
    await savePersonalMetadataCopy()
    return
  }
  const before=viewerKey(current.value)
  const kind=preview.value.type
  if(kind==='photo'){
    showBefore.value=false
    if(!cropResult.value)await createCroppedPhoto()
    if(!current.value||viewerKey(current.value)!==before||!editorMode.value)return
    await saveCroppedPhoto()
  }
  else if(kind==='audio')await saveAudioFragment()
  else await saveStillToBrowser()
  if(!activeSession.value||!editorMode.value||!current.value
    ||viewerKey(current.value)!==before)return
  const success=kind==='photo'?!!cropSavedId.value
    :kind==='audio'?!!audioClipSavedId.value:!!stillSavedId.value
  if(success){
    if(kind==='photo'&&cropReplacement.value&&cropSavedId.value){
      const id=cropSavedId.value
      await router.replace('/browser/file/media/'+id)
      return
    }
    notice.value='Производный файл зашифрован в локальной очереди Browser. Подтверждение облака отдельно.'
    await returnFromEditor()
  }
}
// A same-account online/offline proof may replace the Session while an
// animation frame is queued. That stale frame correctly fails closed; the new
// session must independently schedule its own bounded volatile preview.
watch([
  photoElement,livePreviewCanvas,fileUrl,activeSession,editorMode,editorTab,cropResult,
  cropLeft,cropTop,cropWidth,cropHeight,cropTurns,
  photoBrightness,photoContrast,photoSaturation,
  textMarks,shapeMarks,strokeMarks,photoBlackouts,
],scheduleLivePhotoPreview,{flush:'post'})
watch([paintCanvas,strokeMarks,draftStroke,cropResult,compositionWidth],()=>{
  renderPaintCanvas()
},{flush:'post'})
watch(photoComposition,element=>{
  compositionObserver?.disconnect()
  compositionObserver=null
  compositionWidth.value=0
  if(!element||typeof ResizeObserver==='undefined')return
  compositionWidth.value=element.getBoundingClientRect().width
  compositionObserver=new ResizeObserver(entries=>{
    compositionWidth.value=entries[0]?.contentRect.width??0
  })
  compositionObserver.observe(element)
})
watch([cropLeft,cropTop,cropWidth,cropHeight,cropTurns,cropAspectPreset],()=>{
  if(restoringPhotoHistory||preview.value?.type!=='photo'||!editorMode.value)
    return
  // A new crop/adjustment invalidates the old JPEG RASTER, not the user's
  // volatile overlay drafts. Clearing annotations here silently deleted
  // text, shapes, strokes, blackout masks and all Undo history. Preserve
  // those layers until the user explicitly resets them or leaves the file.
  clearCrop() // revokes stale blob URL and prevents save of old pixels
  commitPhotoEdit()
})
watch([photoBrightness,photoContrast,photoSaturation],()=>{
  if(!restoringPhotoHistory&&preview.value?.type==='photo'&&editorMode.value)clearCrop()
})
watch([trimStart,trimEnd],()=>{clearAudioClip()})
watch([videoTrimStart,videoTrimEnd],()=>{
  if(videoPreviewActive.value)stopVideoPreview()
  if(videoClipBusy.value||videoClipSavedId.value)clearVideoClip()
})
watch(editorMode,opened=>{
  photoSwipe.cancel()
  if(opened)photoFullscreen.value=false
  if(!opened){
    closeEditorDialog()
    if(videoClipBusy.value)clearVideoClip()
  }
})
watch(preview,value=>{if(value&&value.type!=='photo')closePhotoFullscreen()})
watch([panel,publicationOpen,downloadOpen,photoFullscreen,shareOpen],()=>photoSwipe.cancel(),{flush:'sync'})
// The shared Shell exposes only a callable action. All media content,
// filenames and permissions remain inside FileViewerView. The callback
// is cleared on lock, route change and unmount.
watch([fileUrl,preview,activeSession,editorMode,editorReady,canEditFile,canCopyPhoto,canShareFile,nativePhotoWorkspace,canUndoPhoto,canRedoPhoto,showBefore,cropBusy,draftStroke],()=>{
  if(editorMode.value){
    setViewerShellActions({download,editor:{
      cancel:()=>{void cancelEditor()},
      save:()=>{void saveEditor()},
      canSave:editorReady.value,
      photoWorkspace:nativePhotoWorkspace.value,
      undo:()=>travelPhotoEdit(-1),redo:()=>travelPhotoEdit(1),
      canUndo:canUndoPhoto.value&&!showBefore.value&&!cropBusy.value&&!draftStroke.value,
      canRedo:canRedoPhoto.value&&!showBefore.value&&!cropBusy.value&&!draftStroke.value,
    }})
  }else{
    setViewerShellActions(activeSession.value&&fileUrl.value&&preview.value
      ?{download,share:canShareFile.value?()=>{void openShare()}:undefined,copyPhoto:canCopyPhoto.value?()=>{void copyViewerPhoto()}:undefined,
        photo:preview.value.type==='photo'?{
          edit:canEditFile.value?()=>{void openPanel('editor',true)}:undefined,editInfo:canEditFile.value?()=>{void openPanel('editor')}:undefined,
          info:()=>{void openPanel('info')},publish:()=>{if(fileUrl.value&&fileBlob.value)publicationOpen.value=true},
          fullscreen:()=>{void openPhotoFullscreen()},
        }:undefined}:null)
  }
},{immediate:true})
watch(editorMode,opened=>{
  panel.value=null
  editorTab.value=route.query.tab==='media'?'media':'info'
  if(opened)resetPrivateCopyDraft()
})
watch(activeSession,(next,previous)=>{
  // A CSRF/session reauthentication may replace Session with a new object
  // containing the SAME key package and physical device. Never erase a
  // user's current trim bounds or volatile preview just for online status.
  // A new key package/device/account is a REAL trust boundary: wipe.
  if(next&&previous&&sameSessionDevice(next,previous)){
    void refreshIndex()
    // Bootstrap deliberately exposes cached, offline-only state before the
    // signed device proof completes. A cloud-only deep link attempted during
    // that window needs a retry after online proof, not a permanent offline
    // error. Never restart an already opened preview/unsaved editor work.
    if(!previous.online&&next.online&&!fileUrl.value)
      void openFile()
    return
  }
  closeEditorDialog()
  photoFullscreen.value=false
  clearBlob();clearIndex()
  void refreshIndex()
  void openFile()
},{immediate:true})
watch([()=>route.params.protocol,()=>route.params.id],()=>{
  photoSwipe.cancel()
  const identity=activeSession.value,target=current.value
  if(identity&&target)
    noteViewerPosition(identity.accountId,identity.deviceId,viewerKey(target))
  void openFile()
  // A deep link from Browser may point beyond Viewer's initial 50 rows.
  // Rebuild only when the new opaque ID is not in the loaded index.
  if(current.value&&!files.value.some(row=>row.key===viewerKey(current.value!)))
    void refreshIndex()
})
// Browser history Back, the shell dock and the explicit breadcrumb all
// converge here. Never put a private search term or folder path into a URL.
async function confirmEditorExit():Promise<boolean>{
  if(!editorMode.value)return true
  if(editorPublicBusy.value||(privateCopyBusy.value&&!privateCopySavedId.value))return false
  if(editorDialogKind.value)return false
  if(!editorUnsaved.value)return true
  if(!await confirmEditorAction('cancel'))return false
  resetEditorDraft()
  return true
}
// Vue Router REUSES this component for /browser/file/:protocol/:id/edit
// when the user changes only the file ID. onBeforeRouteLeave is NOT called
// for that transition, yet openFile() would drop the volatile edit buffer.
onBeforeRouteUpdate((to,from)=>{
  if(from.name!=='browser-editor')return true
  const changed=String(to.params.id)!==String(from.params.id)
    ||String(to.params.protocol)!==String(from.params.protocol)
  // An editor-to-viewer transition for the SAME file is still an exit
  // from the volatile edit buffer. Some router paths reuse FileViewerView
  // rather than invoking a component leave hook.
  const exitsEditor=to.name!=='browser-editor'
  return !(changed||exitsEditor)||confirmEditorExit()
})
onBeforeRouteLeave(async(to)=>{
  if(!await confirmEditorExit())return false
  if(to.path==='/browser'){
    const identity=activeSession.value
    if(identity)armBrowserReturn(identity.accountId,identity.deviceId)
    else discardBrowserReturnContext()
  }else if(to.name!=='browser-viewer'&&to.name!=='browser-editor'&&!dockRoot(to.path))
    discardBrowserReturnContext()
  // Other private Dock sections suspend the Browser journey; only its
  // identity-bound opaque pager survives, never decrypted media or playback.
})
function warnBeforeViewerUnload(event:BeforeUnloadEvent):void{
  // Native reload/tab close cannot await local media encryption or preserve
  // volatile photo annotations / audio/video trim bounds. Only warn while
  // an active editor owns unsaved changes or an in-flight metadata copy.
  if(!editorMode.value
    ||(!editorUnsaved.value
      &&!(privateCopyBusy.value&&!privateCopySavedId.value)))return
  event.preventDefault()
  event.returnValue=''
}
onMounted(()=>{
  window.addEventListener('online',updateViewerOnline)
  window.addEventListener('offline',updateViewerOnline)
  window.addEventListener('keydown',onKeyDown)
  window.addEventListener('beforeunload',warnBeforeViewerUnload)
})
// Refs are still available BEFORE Vue removes the audio/video DOM nodes.
// onUnmounted alone is too late to reliably stop active native playback.
onBeforeUnmount(()=>pauseViewerPlayback(videoElement.value,audioElement.value))
onUnmounted(()=>{
  closeEditorDialog()
  setViewerShellActions(null)
  compositionObserver?.disconnect()
  window.removeEventListener('online',updateViewerOnline)
  window.removeEventListener('offline',updateViewerOnline)
  window.removeEventListener('keydown',onKeyDown)
  window.removeEventListener('beforeunload',warnBeforeViewerUnload)
  clearBlob();clearIndex()
})
</script>

<template>
  <section class="foundation-content file-viewer"
    :class="{'file-viewer-editor-route':editorMode,'native-photo-workspace':nativePhotoWorkspace,'native-photo-viewer':!editorMode&&preview?.type==='photo'&&!!fileUrl}"
    data-testid="file-viewer">

    <div v-if="!activeSession" class="foundation-card">
      <p>{{ t('Для просмотра зашифрованных файлов необходим вход.') }}</p>
      <RouterLink to="/settings">{{ t('Открыть доступ') }}</RouterLink>
    </div>
    <div v-else-if="!current" role="alert" class="error-text">
      Некорректный адрес файла.
    </div>
    <div v-else-if="editorMode&&preview&&!canEditFile" class="foundation-card" data-testid="assignment-edit-denied">
      <p role="status">{{ t('Редактирование запрещено правилами задания или разрешение ещё не подтверждено.') }}</p>
      <button type="button" @click="cancelEditor">{{ t('Назад') }}</button>
    </div>
    <template v-else>
      <div v-if="downloadOpen" class="download-pop" role="dialog" aria-modal="true" :aria-label="t('Скачать файл?')"
        data-testid="viewer-download-popover" @keydown.esc.stop.prevent="cancelDownload" @keydown.tab="downloadTab">
        <strong>{{ t('Скачать файл?') }}</strong>
        <p>{{ t('Скачать расшифрованный файл на устройство? Копия будет доступна вне защищённого приложения.') }}</p>
        <div class="download-buttons"><button type="button" data-testid="viewer-download-cancel" @click="cancelDownload">{{ t('Отмена') }}</button><button type="button" data-testid="viewer-download-confirm" @click="confirmDownload">{{ t('Скачать') }}</button></div>
      </div>
      <div v-if="!editorMode" id="viewer" class="file-viewer-fixed viewer" data-testid="file-viewer-fixed">
        <nav class="file-viewer-path browser-path"
          data-testid="file-viewer-path" :aria-label="t('Путь в каталоге')">
          <RouterLink to="/browser" class="file-viewer-back path-back" :aria-label="t('Назад в Browser')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 5-7 7 7 7M8 12h12"/></svg></RouterLink>
          <div class="path-breadcrumbs"><RouterLink to="/browser" :class="{current:!originFolderNames.length}">{{ t('Все') }}</RouterLink>
            <template v-for="(folder,i) in originFolderNames" :key="i"><span>›</span><RouterLink to="/browser" :class="{current:i===originFolderNames.length-1}">{{folder}}</RouterLink></template>
          </div>
        </nav>
      <div ref="stage" id="image-stage" class="file-viewer-stage image-stage"
        data-testid="file-viewer-stage"
        @touchstart.passive="onTouchStart" @touchmove.passive="onTouchMove"
        @touchcancel.passive="onTouchCancel" @touchend="onTouchEnd">
        <div id="media-content" class="media-content">
          <div v-if="busy" role="status" class="file-viewer-wait">{{ t('Открываем защищённый файл…') }}</div>
          <button v-else-if="fileUrl&&preview?.type==='photo'" type="button" class="photo-trigger"
            :aria-label="t('На весь экран')" @click="openPhotoFullscreen">
            <img ref="photoElement" :src="fileUrl" :alt="preview.name" draggable="false"
              data-testid="file-viewer-image" @load="updatePhotoDimensions">
          </button>
          <div v-else-if="fileUrl&&preview?.type==='video'" class="video-shell">
            <video :key="fileUrl" ref="videoElement" :src="fileUrl" controls playsinline preload="metadata"
              data-testid="file-viewer-video"/>
            <button type="button" class="video-maximize" :aria-label="t('На весь экран')" @click="toggleFullscreen">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/></svg>
            </button>
          </div>
          <div v-else-if="fileUrl&&preview?.type==='audio'" class="audio-shell">
            <div class="audio-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13M9 10l12-2"/><ellipse cx="6" cy="19" rx="3" ry="2"/><ellipse cx="18" cy="17" rx="3" ry="2"/></svg>
            </div>
            <audio :key="fileUrl" ref="audioElement" :src="fileUrl" controls preload="metadata"
              @loadedmetadata="onAudioMetadata" data-testid="file-viewer-audio"/>
          </div>
          <p v-else class="muted">{{ t('Файл не открыт.') }}</p>
        </div>
      </div>
      <section id="file-summary" class="file-viewer-summary photo-summary" :aria-label="t('Сведения о файле')" data-testid="file-viewer-summary">
        <div class="name-row">
          <strong id="file-name" class="photo-name">{{preview?.name??t('Защищённый файл')}}</strong>
          <small id="file-id" class="photo-id">#{{current.id.slice(0,8)}}</small>
        </div>
        <p id="file-description" class="photo-description">{{preview?.description||t('Описание отсутствует')}}</p>
        <div class="date-row">
          <div><small>{{ t('Создано') }}</small><span id="file-created">{{preview?.capturedAt
            ?new Date(preview.capturedAt).toLocaleDateString(displayedLanguage,{day:'numeric',month:'short',year:'numeric'}):'—'}}</span></div>
          <div><small>{{ t('Удаление') }}</small><span id="file-expiration">{{fileExpiresAt
            ?new Date(fileExpiresAt).toLocaleDateString(displayedLanguage,{day:'numeric',month:'short',year:'numeric'}):'—'}}
            <em v-if="fileExpiresAt&&fileExpiresAt>Date.now()"> · {{Math.ceil((fileExpiresAt-Date.now())/86400000)}} дн.</em>
          </span></div>
        </div>
      </section>
      <PublicCardPublication v-if="publicationOpen&&current&&fileBlob&&preview?.type==='photo'"
        :key="viewerKey(current)" :source-kind="current.protocol" :source-id="current.id"
        :source="fileBlob" :source-name="preview.name" :source-description="preview.description"
        :source-coordinates="preview.coordinates??preview.gps??undefined" :source-tags="preview.tags"
        :source-date="preview.capturedAt??undefined" :require-signed-submission="preview.localAssignmentMedia"
        @close="publicationOpen=false"/>
      <nav v-if="preview?.type!=='photo'||!fileUrl" class="file-viewer-actions action-tiles" :aria-label="t('Действия с файлом')"
        data-testid="file-viewer-actions">
        <button type="button" data-action="info" :disabled="!fileUrl" data-testid="viewer-action-info"
          @click="openPanel('info')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg><span>{{ t('Информация') }}</span></button>
        <button v-if="preview?.type==='photo'" type="button" data-action="public" :disabled="!fileUrl" data-testid="viewer-action-publish" @click="publicationOpen=true" :aria-label="t('Публичная карточка')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 5"/></svg><span>{{ t('Публичная карточка') }}</span></button>
        <button v-else type="button" data-action="public" disabled :title="t('Публикация недоступна для этого файла')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 5"/></svg><span>{{ t('Публичная карточка') }}</span></button>
        <button type="button" data-action="edit" :disabled="!fileUrl||!canEditFile" data-testid="viewer-action-edit"
          @click="openPanel('editor')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 16-.5 4.5L8 20l11-11-4-4L4 16zM13 7l4 4"/></svg><span>{{ t('Редактировать') }}</span></button>
      </nav>
      <div class="file-viewer-navigation" :class="{'native-strip-navigation':preview?.type==='photo'&&stripEntries.length>1}">
      <nav v-if="preview?.type==='photo'&&stripEntries.length>1" class="viewer-thumb-strip" data-testid="viewer-thumbnail-strip" :aria-label="t('Соседние файлы')">
        <button v-for="entry in stripEntries" :key="stripKey(entry)" type="button"
          :data-testid="'viewer-thumbnail-'+stripKey(entry)"
          :aria-current="stripKey(entry)===viewerKey(current)?'true':undefined"
          :aria-label="t('Открыть файл')+' '+entry.id.slice(0,8)"
          :disabled="busy" @click="navigate(entry)">
          <img v-if="stripUrls[stripKey(entry)]" :src="stripUrls[stripKey(entry)]" alt="" draggable="false">
          <svg v-else viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>
        </button>
      </nav>
      <div class="pager">
        <button type="button" :aria-label="t('Предыдущий файл')"
          :disabled="!adjacent.previous||busy"
          @click="navigate(adjacent.previous)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>
        <span id="page-count" class="page-count" data-testid="file-viewer-position">
          {{ adjacent.position?adjacent.position+t(' из ')+adjacent.total:
            t('Вне загруженного списка') }}
        </span>
        <button type="button" :aria-label="t('Следующий файл')"
          :disabled="!adjacent.next||busy"
          @click="navigate(adjacent.next)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>
      </div>
      </div>
      </div>
      <dialog v-if="shareOpen" ref="shareDialog" class="viewer-share-dialog" data-testid="viewer-share-sheet"
        :aria-label="t('Поделиться файлом')" @cancel.prevent="closeShare" @click.self="closeShare">
        <header><strong>{{ t('Поделиться') }}</strong><button type="button" :aria-label="t('Закрыть обмен')" @click="closeShare">✕</button></header>
        <p>{{ t('Выбран файл') }} {{ current.id.slice(0,8) }}</p>
        <SharePanel v-if="current.protocol==='photo'" :local-photos="sharePhotoRows" :selected-photo-id="current.id"/>
        <MediaSharePanel v-else :local-media="shareMediaRows" :selected-media-id="current.id"/>
        <button type="button" class="viewer-share-public" v-if="preview?.type==='photo'" @click="closeShare();publicationOpen=true">{{ t('Публичная карточка') }}</button>
      </dialog>
      <div v-show="panel!==null||editorMode" class="file-viewer-overlay"
        data-testid="file-viewer-sheet-layer" @click.self="closePanel">
        <section class="file-viewer-sheet" :class="{'approved-viewer-sheet':!editorMode,'approved-editor':editorMode}"
          :role="editorMode?undefined:'dialog'"
          :aria-modal="editorMode?undefined:'true'"
          :aria-label="editorMode?undefined:panel==='editor'?t('Редактирование файла'):t('Информация о файле')"
          @keydown="onSheetKeydown">
          <div v-if="!editorMode" class="sheet-handle" aria-hidden="true"></div>
          <header v-if="!editorMode" class="file-viewer-sheet-heading sheet-heading">
            <strong>{{ panel==='editor'?t('Редактирование'):t('Информация о файле') }}</strong>
            <button ref="sheetClose" type="button" data-testid="viewer-panel-close"
              :aria-label="t('Закрыть')" @click="closePanel">✕</button>
          </header>
          <template v-else>
            <nav v-if="!nativePhotoWorkspace" class="path" :aria-label="t('Путь редактора')">
              <button type="button" @click="cancelEditor" :aria-label="t('Назад')"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 5-7 7 7 7M8 12h12"/></svg></button>
              <div class="crumbs">
                <button type="button" @click="router.push('/browser')">Browser</button>
                <template v-for="(folder,i) in originFolderNames" :key="i"><span>›</span><span>{{folder}}</span></template>
                <span>›</span><button type="button" @click="cancelEditor">{{preview?.name??t('Файл')}}</button>
              </div>
            </nav>
            <div v-if="!nativePhotoWorkspace" class="title"><h1>{{ preview?.type==='photo'?t('Редактировать фото'):
              preview?.type==='audio'?t('Редактировать аудио'):t('Редактировать видео') }}</h1></div>
            <nav v-if="!nativePhotoWorkspace" class="tabs" :aria-label="t('Вкладки редактора')" data-testid="file-editor-tabs">
              <button type="button" :class="{active:editorTab==='info'}" :aria-current="editorTab==='info'?'page':undefined"
                @click="selectEditorTab('info')">{{ t('Информация') }}</button>
              <button type="button" :class="{active:editorTab==='media'}" :aria-current="editorTab==='media'?'page':undefined"
                @click="selectEditorTab('media')">{{ preview?.type==='photo'?t('Фото'):preview?.type==='audio'?t('Аудио'):t('Видео') }}</button>
              <button type="button" :class="{active:editorTab==='review'}" :aria-current="editorTab==='review'?'page':undefined"
                @click="selectEditorTab('review')">{{ t('Проверка') }}</button>
            </nav>
          </template>
          <div ref="editorBody" class="file-viewer-sheet-body" :class="{scroll:editorMode,'sheet-content':!editorMode}">
            <p v-if="editorMode&&busy" role="status" class="file-viewer-wait">
              Открываем защищённый файл…
            </p>
            <p v-if="editorMode&&error" role="alert" class="error-text">{{ t(error) }}</p>
            <p v-if="editorMode&&!activeSession" role="alert" class="error-text">
              Для редактирования требуется подтверждённая сессия.
            </p>
            <div v-show="panel==='editor'||(editorMode&&editorTab==='media')"
              class="file-viewer-editor-sections" :class="{page:editorMode}">
              <div v-if="editorMode&&fileUrl&&preview" class="file-editor-source" :class="{'photo-source':preview.type==='photo'}"
                data-testid="file-editor-source">
                <img v-if="preview.type==='photo'" ref="photoElement"
                  :src="fileUrl" :alt="preview.name" draggable="false"
                  @load="updatePhotoDimensions($event);scheduleLivePhotoPreview()"
                  data-testid="file-viewer-image">
                <video v-else-if="preview.type==='video'" :key="fileUrl"
                  ref="videoElement" :src="fileUrl" controls playsinline preload="metadata"
                  @loadedmetadata="onVideoMetadata" @durationchange="onVideoMetadata"
                  @timeupdate="onVideoTimeUpdate"
                  data-testid="file-viewer-video"/>
                <audio v-else :key="fileUrl" ref="audioElement" :src="fileUrl"
                  controls preload="metadata" @loadedmetadata="onAudioMetadata"
                  data-testid="file-viewer-audio"/>
              </div>
      <section v-if="preview?.type==='photo'&&fileUrl"
        class="file-viewer-photo-editor workspace" data-testid="file-viewer-photo-editor">
        <div class="stage">
          <div v-show="!cropResult&&!showBefore"
          class="photo-frame" :class="photoFrameClass" data-testid="file-viewer-photo-live-region">
          <canvas ref="livePreviewCanvas" v-show="livePreviewReady"
            data-testid="file-viewer-photo-live-preview"
            role="img" :aria-label="t('Предпросмотр фото с текущими настройками и слоями')"
            style="display:block;width:auto;height:auto;max-width:100%"/>
          <p v-if="livePreviewError" role="alert"
            data-testid="file-viewer-photo-live-error">{{ t(livePreviewError) }}</p>
        </div>
        <template v-if="cropResult&&cropUrl">
          <div class="photo-frame file-viewer-photo-composition-wrap" :class="photoFrameClass">
            <div ref="photoComposition" class="file-viewer-photo-composition"
              data-testid="file-viewer-photo-composition"
              @pointerdown.self="beginShapeGesture" @pointermove="updateShapeGesture"
              @pointerup="finishShapeGesture" @pointercancel="finishShapeGesture">
              <img :src="showBefore?fileUrl:(composedPhotoUrl||cropUrl)"
                :alt="showBefore?(preview?.name??'Исходное фото'):croppedFileName"
                data-testid="file-viewer-crop-preview" draggable="false"
                :class="{
                  'file-viewer-photo-text-target':photoTool==='text'&&!showBefore,
                  'shape-surface':photoTool==='shape'&&!showBefore,
                }"
                class="photo-base"
                @pointerdown="beginShapeGesture"
                @click="beginInlinePhotoTextAt" :tabindex="photoTool==='text'&&!showBefore?0:undefined"
                :role="photoTool==='text'&&!showBefore?'button':undefined"
                @keydown.enter.prevent="beginCenteredPhotoText" @keydown.space.prevent="beginCenteredPhotoText">
              <template v-if="!showBefore&&!composedPhotoUrl">
                <svg v-for="shape in displayedShapes" :key="shape.id"
                  class="file-viewer-photo-shape-layer"
                  :class="{
                    selected:photoTool==='shape'&&selectedShapeId===shape.id,
                    'inactive-shape':photoTool!=='shape'||draftShape?.id===shape.id,
                  }"
                  :tabindex="photoTool==='shape'&&draftShape?.id!==shape.id?0:undefined"
                  role="img" :aria-label="t(shapeTypes.find(item=>item.kind===shape.kind)?.label??'')"
                  @keydown.delete.prevent="deletePhotoShape(shape.id)"
                  :data-testid="'file-viewer-shape-layer-'+shape.id"
                  :style="{left:shape.x+'%',top:shape.y+'%',
                    width:shape.width+'%',height:shape.height+'%'}"
                  viewBox="0 0 100 100"
                  :preserveAspectRatio="shape.kind==='circle'||shape.kind==='square'
                    ?'xMinYMin meet':'none'"
                  :stroke="shape.stroke"
                  :stroke-width="shape.strokeWidth*10000/(900*shape.width)"
                  stroke-linejoin="round" stroke-linecap="round"
                  :fill="shape.filled&&shape.kind!=='arrow'?shape.fill:'none'"
                  @click="selectPhotoShape(shape.id)"
                  @pointerdown="startShapeDrag($event,shape.id)"
                  @pointermove="moveShapeDrag"
                  @pointerup="endShapeDrag" @pointercancel="endShapeDrag">
                  <rect x="0" y="0" width="100" height="100"
                    fill="transparent" stroke="none"/>
                  <path v-if="shape.kind==='arrow'"
                    d="M5 95 L95 5 M60 5 H95 V40"/>
                  <circle v-else-if="shape.kind==='circle'"
                    cx="50" cy="50" r="48"/>
                  <rect v-else-if="shape.kind==='square'"
                    x="2" y="2" width="96" height="96"/>
                  <path v-else-if="shape.kind==='triangle'"
                    d="M50 2 L98 98 L2 98 Z"/>
                  <path v-else d="M50 2 L63 34 L97 37
                    L72 59 L80 95 L50 78 L20 95 L28 59 L3 37 L37 34 Z"/>
                </svg>
                <canvas ref="paintCanvas"
                  class="file-viewer-photo-paint-layer"
                  :class="{drawing:!!activePaintTool}"
                  :aria-label="activePaintTool?t('Рисование на фотографии'):t('Слой рисунка')"
                  data-testid="file-viewer-photo-paint-canvas"
                  @pointerdown="beginPaintStroke"
                  @pointermove="updatePaintStroke"
                  @pointerup="finishPaintStroke"
                  @pointercancel="finishPaintStroke($event,true)"/>
                <button v-for="mark in textMarks" :key="mark.id"
                  v-show="inlinePhotoText?.id!==mark.id"
                  type="button" class="file-viewer-photo-text-layer photo-text"
                  :class="{selected:photoTool==='text'&&selectedTextId===mark.id}"
                  :data-testid="'file-viewer-text-layer-'+mark.id"
                  :disabled="cropBusy||photoTool!=='text'" :style="{
                    left:mark.x+'%',top:mark.y+'%',
                    maxWidth:(100-mark.x)+'%',
                    fontSize:photoTextFont(mark),color:mark.color,
                  }"
                  @click.stop="editInlinePhotoText(mark.id)">
                  {{ mark.text }}
                </button>
                <button v-for="mask in photoBlackouts" :key="mask.id"
                  type="button" class="file-viewer-photo-blackout-layer"
                  :class="{selected:selectedBlackoutId===mask.id}"
                  :data-testid="'file-viewer-blackout-layer-'+mask.id"
                  :disabled="cropBusy||!!activePaintTool"
                  :style="{left:mask.x+'%',top:mask.y+'%',
                    width:mask.width+'%',height:mask.height+'%'}"
                  :aria-label="t('Закрытая область ')+mask.x+' '+mask.y"
                  @click="selectPhotoBlackout(mask.id)"
                  @pointerdown="beginBlackoutDrag($event,mask.id)"
                  @pointermove="moveBlackoutDrag"
                  @pointerup="endBlackoutDrag"
                  @pointercancel="endBlackoutDrag">
                </button>
              </template>
              <textarea v-if="inlinePhotoText&&!showBefore" ref="inlineTextInput"
                class="on-photo-input" :value="inlinePhotoText.text" maxlength="220" rows="1"
                :style="{left:Math.min(79,inlinePhotoText.x)+'%',top:Math.min(81,inlinePhotoText.y)+'%',
                  color:inlinePhotoText.color,fontSize:photoTextFont(inlinePhotoText)}"
                :aria-label="t('Текст надписи на фотографии')" :placeholder="t('Текст…')"
                data-testid="file-viewer-inline-text-input"
                @input="updateInlinePhotoText"
                @keydown.enter.ctrl.stop.prevent="commitInlinePhotoText"
                @keydown.enter.meta.stop.prevent="commitInlinePhotoText"
                @keydown.esc.stop.prevent="cancelInlinePhotoText"
                @blur="commitInlinePhotoText"></textarea>
            </div>
          </div>
        </template>
        <img v-if="showBefore&&!cropResult" :src="fileUrl" :alt="preview.name"
          class="photo-frame photo-original" draggable="false">
        </div>
        <div class="photo-actions" data-testid="file-viewer-photo-history-bar">
          <div v-if="!nativePhotoWorkspace" class="left">
            <button type="button" data-testid="file-viewer-photo-undo" :aria-label="t('Назад')" :title="t('Назад')"
              :disabled="showBefore||!canUndoPhoto||cropBusy" @click="travelPhotoEdit(-1)"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-2"/></svg></button>
            <button type="button" data-testid="file-viewer-photo-redo" :aria-label="t('Вперёд')" :title="t('Вперёд')"
              :disabled="showBefore||!canRedoPhoto||cropBusy" @click="travelPhotoEdit(1)"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m15 14 5-5 5 5M20 9H10a6 6 0 0 0 0 12h2"/></svg></button>
            <button type="button" data-testid="file-viewer-photo-reset" :disabled="cropBusy||!editorMediaUnsaved"
              @click="resetPhotoDraft">{{ t('Отменить изменения') }}</button>
          </div>
          <button v-if="nativePhotoWorkspace" type="button" data-testid="file-viewer-photo-reset" :disabled="cropBusy||!editorMediaUnsaved" @click="resetPhotoDraft">{{ t('Отменить изменения') }}</button>
          <button type="button" class="compare" data-testid="file-viewer-photo-compare"
            :disabled="!editorMediaUnsaved||cropBusy" :class="{active:showBefore}" :aria-pressed="showBefore"
            @click="toggleBeforeAfter"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/></svg>{{ t('До / После') }}</button>
        </div>
        <nav v-if="!nativePhotoWorkspace" class="tooltabs" :aria-label="t('Инструменты фото')">
          <button v-for="tool in photoTools.filter(item=>item.id!=='mask')" :key="tool.id" type="button"
            :class="{active:photoTool===tool.id}" :aria-pressed="photoTool===tool.id"
            :disabled="cropBusy" @click="selectPhotoTool(tool.id)">{{ t(tool.label) }}</button>
        </nav>
        <div class="toolbody">
          <div v-if="nativePhotoWorkspace&&(photoTool==='draw'||photoTool==='shape')" class="choices native-draw-switch">
            <button type="button" :class="{active:photoTool==='draw'}" @click="selectPhotoTool('draw')">{{ t('Рисовать') }}</button>
            <button type="button" :class="{active:photoTool==='shape'}" @click="selectPhotoTool('shape')">{{ t('Фигуры') }}</button>
          </div>
          <div class="toolpane" v-show="photoTool==='frame'">
            <div class="field" data-testid="file-viewer-crop-aspects"><span>{{ t('Пропорции') }}</span><div class="choices">
          <button type="button" data-testid="file-viewer-aspect-original"
            :disabled="cropBusy" :class="{active:cropAspectPreset==='original'}" :aria-pressed="cropAspectPreset==='original'"
            @click="applyPhotoAspect('original')">{{ t('Исходные') }}</button>
          <button type="button" data-testid="file-viewer-aspect-square"
            :disabled="cropBusy" :class="{active:cropAspectPreset==='1:1'}" :aria-pressed="cropAspectPreset==='1:1'"
            @click="applyPhotoAspect('1:1')">1:1</button>
          <button type="button" data-testid="file-viewer-aspect-four-three"
            :disabled="cropBusy" :class="{active:cropAspectPreset==='4:3'}" :aria-pressed="cropAspectPreset==='4:3'"
            @click="applyPhotoAspect('4:3')">4:3</button>
          <button type="button" data-testid="file-viewer-aspect-sixteen-nine"
            :disabled="cropBusy" :class="{active:cropAspectPreset==='16:9'}" :aria-pressed="cropAspectPreset==='16:9'"
            @click="applyPhotoAspect('16:9')">16:9</button>
            </div></div>
            <div class="field"><span>{{ t('Поворот') }}</span><div class="choices">
              <button type="button" data-testid="file-viewer-rotate-left" :disabled="cropBusy" @click="turnPhoto(-1)">↶ −90°</button>
              <strong class="rotation">{{cropTurns*90}}°</strong>
              <button type="button" data-testid="file-viewer-rotate-right" :disabled="cropBusy" @click="turnPhoto(1)">+90° ↷</button>
            </div></div>
          </div>
          <div class="toolpane" v-show="photoTool==='color'">
          <label class="slider"><span>{{ t('Яркость') }} <strong>{{ photoBrightness }}%</strong></span>
            <input v-model.number="photoBrightness" :style="{'--fill':photoBrightness/2+'%'}" type="range" min="0" max="200"
              step="1" data-testid="file-viewer-photo-brightness" @change="commitPhotoEdit">
          </label>
          <label class="slider"><span>{{ t('Контраст') }} <strong>{{ photoContrast }}%</strong></span>
            <input v-model.number="photoContrast" :style="{'--fill':photoContrast/2+'%'}" type="range" min="0" max="200"
              step="1" data-testid="file-viewer-photo-contrast" @change="commitPhotoEdit">
          </label>
          <label class="slider"><span>{{ t('Насыщенность') }} <strong>{{ photoSaturation }}%</strong></span>
            <input v-model.number="photoSaturation" :style="{'--fill':photoSaturation/2+'%'}" type="range" min="0" max="200"
              step="1" data-testid="file-viewer-photo-saturation" @change="commitPhotoEdit">
          </label>
          </div>
        <template v-if="cropResult&&cropUrl">
          <div v-if="!showBefore" class="toolpane" v-show="photoTool==='draw'"
            data-testid="file-viewer-photo-draw-editor">

            <div class="icon-tools three" role="group"
              :aria-label="t('Инструменты рисования')"
              data-testid="file-viewer-photo-draw-tools">
              <button type="button" data-testid="file-viewer-tool-brush"
                :class="{active:activePaintTool==='brush'}"
                :aria-pressed="activePaintTool==='brush'"
                :disabled="cropBusy" @click="choosePhotoTool('brush')">
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 5 5 5-8 8-5-5zM13 6l3-3 5 5-3 3M5 16c-3 0-3 4-3 5 3 0 7 0 7-4"/></svg>
                <span>{{ t('Кисть') }}</span>
              </button>
              <button type="button" data-testid="file-viewer-tool-pencil"
                :class="{active:activePaintTool==='pencil'}"
                :aria-pressed="activePaintTool==='pencil'"
                :disabled="cropBusy" @click="choosePhotoTool('pencil')">
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m3 21 4-1 13-13-3-3L4 17zM15 6l3 3M3 21l1-4"/></svg>
                <span>{{ t('Карандаш') }}</span>
              </button>
              <button type="button" data-testid="file-viewer-tool-eraser"
                :class="{active:activePaintTool==='eraser'}"
                :aria-pressed="activePaintTool==='eraser'"
                :disabled="cropBusy" @click="choosePhotoTool('eraser')">
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 4 12 12-5 5H9L2 14zM5 17l9-9M9 21h12"/></svg>
                <span>{{ t('Ластик') }}</span>
              </button>
            </div>
            <div class="settings-row"
              data-testid="file-viewer-photo-paint-settings">
              <label class="color-field">Цвет
                <input type="color" :value="paintColor"
                  :disabled="cropBusy" data-testid="file-viewer-paint-color"
                  @input="setPaintColor">
              </label>
              <label class="slider">Толщина
                <input type="range" min="2" max="36" step="1"
                  :value="paintWidth" :style="{'--fill':(paintWidth-2)/34*100+'%'}" :disabled="cropBusy"
                  data-testid="file-viewer-paint-width"
                  @input="setPaintWidth">
              </label>
            </div>

          </div>
          <div v-show="photoTool==='text'" class="toolpane" data-testid="file-viewer-photo-text-editor">
            <div class="text-head"><strong>{{ t('Надписи') }}</strong><small>{{textMarks.length}}</small></div>
            <div class="text-list">
              <div v-for="(mark,index) in textMarks" :key="mark.id" class="text-row"
                :class="{selected:selectedTextId===mark.id}">
                <button type="button" class="text-edit" :disabled="cropBusy||showBefore"
                  :data-testid="'file-viewer-select-text-'+index" @click="editInlinePhotoText(mark.id)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M12 5v14M8 19h8"/></svg>
                  <span>{{mark.text}}</span>
                </button>
                <button type="button" class="text-remove" :disabled="cropBusy||showBefore"
                  :data-testid="'file-viewer-delete-text-'+index"
                  :aria-label="t('Удалить надпись ')+(index+1)" @click="deletePhotoText(mark.id)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/></svg>
                </button>
              </div>
            </div>
            <div v-if="!textMarks.length" class="text-empty">{{ t('Нажми на фотографию, чтобы добавить текст.') }}</div>
            <p v-if="inlineTextError" role="alert" class="error-text"
              data-testid="file-viewer-inline-text-error">{{ t(inlineTextError) }}</p>
            <div class="settings-row" data-testid="file-viewer-text-color-size">
              <label class="color-field">Цвет
                <input type="color" :value="inlinePhotoText?.color??selectedText?.color??textDefaults.color"
                  :disabled="cropBusy||showBefore" data-testid="file-viewer-text-color" @input="setTextColor">
              </label>
              <label class="slider">Размер
                <input type="range" min="2" max="12" step="1"
                  :style="{'--fill':((inlinePhotoText?.size??selectedText?.size??textDefaults.size)-2)*10+'%'}"
                  :value="inlinePhotoText?.size??selectedText?.size??textDefaults.size"
                  :disabled="cropBusy||showBefore" data-testid="file-viewer-text-size" @input="setTextSize">
              </label>
            </div>
          </div>
          <div v-show="photoTool==='shape'" class="toolpane" data-testid="file-viewer-photo-shape-editor">
            <div class="icon-tools five" role="group"
              :aria-label="t('Фигуры')" data-testid="file-viewer-shape-choices">
              <button v-for="kind in shapeTypes" :key="kind.kind"
                type="button" :class="{active:shapeKind===kind.kind}"
                :data-testid="'file-viewer-shape-type-'+kind.kind"
                :aria-label="t(kind.label)"
                :title="t(kind.label)"
                :aria-pressed="shapeKind===kind.kind"
                :disabled="cropBusy||showBefore"
                @click="choosePhotoShapeKind(kind.kind)">
                <svg v-if="kind.kind==='arrow'" aria-hidden="true" viewBox="0 0 24 24"><path d="M4 20 20 4M11 4h9v9"/></svg>
                <svg v-if="kind.kind==='circle'" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>
                <svg v-if="kind.kind==='square'" aria-hidden="true" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16"/></svg>
                <svg v-if="kind.kind==='triangle'" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3 22 21H2z"/></svg>
                <svg v-if="kind.kind==='star'" aria-hidden="true" viewBox="0 0 24 24"><path d="m12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1z"/></svg>
                <span class="file-viewer-shape-label">{{ t(kind.label) }}</span>
              </button>
            </div>
            <div class="settings-row" data-testid="file-viewer-shape-stroke-row">
              <label class="color-field">Цвет рамки
                <input type="color" :value="selectedShape?.stroke??shapeStyle.stroke"
                  :disabled="cropBusy||showBefore" data-testid="file-viewer-shape-stroke"
                  @input="setShapeColor('stroke',$event)">
              </label>
              <label class="slider">Толщина рамки
                <input type="range" min="1" max="28" step="1"
                  :style="{'--fill':((selectedShape?.strokeWidth??shapeStyle.strokeWidth)-1)/27*100+'%'}"
                  :value="selectedShape?.strokeWidth??shapeStyle.strokeWidth"
                  :disabled="cropBusy||showBefore" data-testid="file-viewer-shape-stroke-width"
                  @input="setShapeStrokeWidth">
              </label>
            </div>
            <div class="settings-row" data-testid="file-viewer-shape-fill-row">
              <label class="color-field">Цвет заливки
                <input type="color" :value="selectedShape?.fill??shapeStyle.fill"
                  :disabled="cropBusy||showBefore" data-testid="file-viewer-shape-fill"
                  @input="setShapeColor('fill',$event)">
              </label>
              <label class="fill-flag">
                <input type="checkbox" :checked="selectedShape?.filled??shapeStyle.filled"
                  :disabled="cropBusy||showBefore" data-testid="file-viewer-shape-filled"
                  @change="setShapeFilled">
                Залить фигуру
              </label>
            </div>
          </div>
          <details v-if="!showBefore&&safeSourceEligible" :open="nativePhotoWorkspace&&photoTool==='mask'?true:undefined" v-show="nativePhotoWorkspace?photoTool==='mask':photoTool==='shape'">
            <summary>{{ t('Safe-передача') }}</summary>
          <div class="file-viewer-photo-text-editor" data-testid="file-viewer-photo-blackout-editor">
            <div class="file-viewer-photo-text-head">
              <strong>{{ t('Закрыть области (') }}{{ photoBlackouts.length }}/{{ MAX_PHOTO_BLACKOUTS }})</strong>
              <button type="button" data-testid="file-viewer-add-blackout"
                :disabled="cropBusy||photoBlackouts.length>=MAX_PHOTO_BLACKOUTS"
                @click="addPhotoBlackout">{{ t('Закрыть область') }}</button>
            </div>
            <p class="muted">Полностью непрозрачный чёрный прямоугольник.
              Его пиксели записываются поверх готового изображения
              в новой личной JPEG-копии. Исходный файл остаётся доступным
              в рамках собственных разрешений.</p>
            <div v-for="(mask,index) in photoBlackouts" :key="mask.id"
              class="file-viewer-photo-text-row"
              :class="{selected:selectedBlackoutId===mask.id}">
              <button type="button" :disabled="cropBusy"
                :data-testid="'file-viewer-select-blackout-'+index"
                @click="selectPhotoBlackout(mask.id)">
                Область {{ index+1 }} · {{ mask.width }}×{{ mask.height }}%
              </button>
              <button type="button" :disabled="cropBusy"
                :data-testid="'file-viewer-delete-blackout-'+index"
                @click="deletePhotoBlackout(mask.id)">{{ t('Удалить') }}</button>
            </div>
            <div v-if="selectedBlackout" class="file-viewer-photo-text-settings">
              <label>Слева (%)
                <input type="number" min="0" :max="100-selectedBlackout.width"
                  step="1" :value="selectedBlackout.x" :disabled="cropBusy"
                  data-testid="file-viewer-blackout-x"
                  @input="editPhotoBlackout('x',$event)">
              </label>
              <label>Сверху (%)
                <input type="number" min="0" :max="100-selectedBlackout.height"
                  step="1" :value="selectedBlackout.y" :disabled="cropBusy"
                  data-testid="file-viewer-blackout-y"
                  @input="editPhotoBlackout('y',$event)">
              </label>
              <label>Ширина (%)
                <input type="number" min="5" :max="100-selectedBlackout.x"
                  step="1" :value="selectedBlackout.width" :disabled="cropBusy"
                  data-testid="file-viewer-blackout-width"
                  @input="editPhotoBlackout('width',$event)">
              </label>
              <label>Высота (%)
                <input type="number" min="5" :max="100-selectedBlackout.y"
                  step="1" :value="selectedBlackout.height" :disabled="cropBusy"
                  data-testid="file-viewer-blackout-height"
                  @input="editPhotoBlackout('height',$event)">
              </label>
            </div>
            <p class="muted">Это не публикация Safe Media и не отзыв
              доступа к оригиналу. Безопасность публичной версии требует
              отдельной проверки прав доступа и метаданных.</p>
          </div>
          <div v-if="!showBefore&&photoBlackouts.length&&safeSourceEligible
            &&!cropSavedId" v-show="nativePhotoWorkspace?photoTool==='mask':photoTool==='shape'" class="file-viewer-photo-text-editor"
            data-testid="file-viewer-safe-intent">
            <label class="file-viewer-shape-filled">
              <input v-model="safeCandidateIntent" type="checkbox"
                :disabled="cropBusy" data-testid="file-viewer-mark-safe-candidate">
              Отметить новую копию кандидатом для адресной Safe-передачи
            </label>
            <p class="muted">Отмечается только результат этого редактора.
              После сохранения и подтверждения облачной синхронизации
              передать адресату можно будет только отдельный зашифрованный
              JPEG. Оригинал останется доступен по своим независимым правам.
              Это не публичная карточка и не автоматическая проверка
              того, что все чувствительные участки закрыты.</p>
          </div>
          </details>
        </template>
        <p v-if="nativePhotoWorkspace&&photoTool==='mask'&&!safeSourceEligible" class="muted">{{ t('Защитные маски недоступны для этого файла.') }}</p>
        </div>
        <nav v-if="nativePhotoWorkspace" class="tooltabs native-photo-tools" :aria-label="t('Инструменты фото')">
          <button v-for="tool in nativeTools" :key="tool.id" type="button"
            :class="{active:photoTool===tool.id||(tool.id==='draw'&&photoTool==='shape')}"
            :aria-pressed="photoTool===tool.id||(tool.id==='draw'&&photoTool==='shape')" :disabled="cropBusy" @click="selectPhotoTool(tool.id)">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="tool.id==='frame'" d="M6 3v15h15M3 6h15v15"/>
              <template v-else-if="tool.id==='color'"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></template>
              <path v-else-if="tool.id==='draw'" d="m14 5 5 5M4 20l4-1 12-12a2 2 0 0 0-3-3L5 16z"/>
              <path v-else-if="tool.id==='text'" d="M4 6V4h16v2M12 4v16m-4 0h8"/>
              <template v-else><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m4 9 5-5m-5 11L15 4M5 20 20 5m-9 15 10-10"/></template>
            </svg><span>{{ t(tool.label) }}</span>
          </button>
        </nav>
        <p v-if="cropNotice" role="status" data-testid="file-viewer-crop-status">
          {{ t(cropNotice) }}</p>
        <p v-if="cropError" role="alert" data-testid="file-viewer-crop-error">
          {{ t(cropError) }}</p>
      </section>
      <section v-if="preview?.type==='audio'&&fileUrl"
        class="file-viewer-audio-editor" data-testid="file-viewer-audio-editor">
        <div class="file-viewer-still-heading">
          <div>
            <h2>{{ t('Обрезка аудио') }}</h2>
            <p class="muted">{{ t('Выберите диапазон, затем создайте отдельный WAV.') }}</p>
          </div>
        </div>
        <template v-if="audioDuration>0">
          <label>{{ t('Начало ·') }} {{ trimStart.toFixed(1) }} с
            <input v-model.number="trimStart" type="range" min="0"
              :max="audioDuration" step="0.1"
              data-testid="file-viewer-audio-start">
          </label>
          <label>{{ t('Конец ·') }} {{ trimEnd.toFixed(1) }} с
            <input v-model.number="trimEnd" type="range" min="0"
              :max="audioDuration" step="0.1"
              data-testid="file-viewer-audio-end">
          </label>
          <button type="button" data-testid="file-viewer-make-wav"
            :disabled="busy||audioClipBusy||trimEnd-trimStart<0.05"
            @click="makeAudioFragment">
            {{ audioClipBusy?t('Обработка…'):t('Создать WAV-фрагмент') }}
          </button>
        </template>
        <p v-else class="muted">{{ t('Длительность аудиозаписи пока не определена.') }}</p>
        <div v-if="audioClip&&audioClipUrl" class="file-viewer-still-preview">
          <audio :src="audioClipUrl" controls
            data-testid="file-viewer-wav-preview"/>
          <p class="muted">{{ audioClipFileName }}
            · {{ ((audioClip.endMs-audioClip.startMs)/1000).toFixed(1) }} с
            · {{ audioClip.channels }} кан. · {{ audioClip.sampleRate }} Гц</p>
          <div class="file-viewer-still-actions">
            <button type="button" data-testid="file-viewer-save-wav"
              :disabled="audioClipBusy||!!audioClipSavedId"
              @click="saveAudioFragment">
              {{ audioClipSavedId?t('Сохранено в Browser'):t('Сохранить зашифрованно в Browser') }}
            </button>
            <button type="button" data-testid="file-viewer-download-wav"
              :disabled="audioClipBusy" @click="downloadAudioFragment">
              Скачать WAV на устройство
            </button>
            <RouterLink v-if="audioClipSavedId"
              :to="{name:'browser-viewer',params:{protocol:'media',id:audioClipSavedId}}">
              Открыть сохранённый WAV
            </RouterLink>
          </div>
        </div>
        <p class="muted">Оригинал не изменяется. Фрагмент — отдельный личный файл:
          права доступа, GPS, задание и срок исходной записи не наследуются.
          Редактирование ограничено файлами, доступными для локального
          декодирования (до 32 МиБ входных данных).</p>
        <p v-if="audioClipNotice" role="status" data-testid="file-viewer-wav-status">
          {{ t(audioClipNotice) }}</p>
        <p v-if="audioClipError" role="alert" data-testid="file-viewer-wav-error">
          {{ t(audioClipError) }}</p>
      </section>
      <section v-if="editorMode&&preview?.type==='video'&&fileUrl"
        class="file-editor-video-trim" data-testid="file-editor-video-trim">
        <h2>{{ t('Обрезка видео') }}</h2>
        <p class="muted">Выберите начало и конец, затем просмотрите диапазон.
          Границы в черновике сами не создают видео. По кнопке ниже браузер кодирует отдельный MP4 или WebM, затем шифрует его в локальном Browser.</p>
        <template v-if="videoDuration>0">
          <div class="file-editor-video-trim-controls">
            <label>{{ t('Начало ·') }} {{ videoTrimStart.toFixed(1) }} с
              <input v-model.number="videoTrimStart" type="range"
                min="0" :max="videoDuration" step="0.05"
                data-testid="file-editor-video-start">
            </label>
            <label>{{ t('Конец ·') }} {{ videoTrimEnd.toFixed(1) }} с
              <input v-model.number="videoTrimEnd" type="range"
                min="0" :max="videoDuration" step="0.05"
                data-testid="file-editor-video-end">
            </label>
          </div>
          <p class="muted" data-testid="file-editor-video-selected">
            Выбрано: {{ videoSelectedLength.toFixed(1) }} с из
            {{ videoDuration.toFixed(1) }} с
          </p>
          <div class="file-editor-video-trim-actions">
            <button type="button" data-testid="file-editor-video-preview"
              :disabled="!videoRangeValid||videoPreviewActive"
              @click="previewVideoSelection">{{ t('Просмотреть фрагмент') }}</button>
            <button type="button" data-testid="file-editor-video-apply"
              :disabled="!videoRangeValid||videoClipBusy"
              @click="applyVideoSelection">{{ t('Применить обрезку') }}</button>
            <button type="button" data-testid="file-editor-video-save-clip"
              :disabled="!videoRangeValid||videoClipBusy||videoPreviewActive||!activeSession"
              @click="saveVideoClipToBrowser">
              {{ videoClipBusy?t('Кодируем и шифруем клип…'):t('Сохранить новый E2EE-клип в Browser') }}
            </button>
            <button type="button" data-testid="file-editor-video-undo"
              :disabled="videoHistoryIndex===0"
              @click="travelVideoSelection(-1)">Undo</button>
            <button type="button" data-testid="file-editor-video-redo"
              :disabled="videoHistoryIndex>=videoTrimHistory.length-1"
              @click="travelVideoSelection(1)">Redo</button>
            <button type="button" data-testid="file-editor-video-reset"
              @click="resetVideoSelection">{{ t('Отменить изменения') }}</button>
          </div>
          <p v-if="videoApplied" class="muted"
            data-testid="file-editor-video-applied">
            Применён локальный диапазон
            {{ videoApplied.start.toFixed(1) }}–{{ videoApplied.end.toFixed(1) }} с.
            Исходный файл не изменён.
          </p>
        </template>
        <p v-else class="muted" data-testid="file-editor-video-no-duration">
          Длительность исходного видео не определена браузером.
          Обрезка недоступна до получения корректных медиаметаданных.
        </p>
        <p v-if="videoTrimNotice" role="status"
          data-testid="file-editor-video-status">{{ t(videoTrimNotice) }}</p>
        <p v-if="videoClipNotice" role="status"
          data-testid="file-editor-video-clip-status">{{ t(videoClipNotice) }}</p>
        <p v-if="videoClipError" role="alert"
          data-testid="file-editor-video-clip-error">{{ t(videoClipError) }}</p>
      </section>
      <section v-if="preview?.type==='video'&&fileUrl"
        class="file-viewer-still" data-testid="file-viewer-still">
        <div class="file-viewer-still-heading">
          <div>
            <h2>{{ t('Стоп-кадр') }}</h2>
            <p class="muted">{{ t('Выберите момент на видеоплеере и создайте JPEG-копию кадра.') }}</p>
          </div>
          <button type="button" data-testid="file-viewer-create-still"
            :disabled="busy||stillBusy" @click="createStill">
            {{ stillBusy?t('Обработка…'):t('Создать стоп-кадр') }}
          </button>
        </div>
        <div v-if="still&&stillUrl" class="file-viewer-still-preview">
          <img :src="stillUrl" :alt="stillFileName"
            data-testid="file-viewer-still-image">
          <p class="muted">{{ still.width }} × {{ still.height }} ·
            {{ (still.timeMs/1000).toFixed(2) }} сек. · {{ stillFileName }}</p>
          <div class="file-viewer-still-actions">
            <button type="button" :disabled="stillBusy||!!stillSavedId"
              data-testid="file-viewer-save-still"
              @click="saveStillToBrowser">
              {{ stillSavedId?t('Сохранено в Browser'):t('Сохранить зашифрованно в Browser') }}
            </button>
            <button type="button" :disabled="stillBusy"
              data-testid="file-viewer-download-still"
              @click="downloadStill">{{ t('Скачать JPEG на устройство') }}</button>
            <RouterLink v-if="stillSavedId"
              :to="{name:'browser-viewer',params:{protocol:'media',id:stillSavedId}}">
              Открыть сохранённый файл
            </RouterLink>
          </div>
        </div>
        <p class="muted">Стоп-кадр — отдельный личный файл: права доступа,
          задание, GPS и срок исходного видео не наследуются.
          Исходное видео не изменяется.</p>
        <p v-if="stillNotice" role="status" data-testid="file-viewer-still-status">
          {{ t(stillNotice) }}</p>
        <p v-if="stillError" role="alert" data-testid="file-viewer-still-error">
          {{ t(stillError) }}</p>
      </section>
            </div>
            <div v-show="panel==='info'||(editorMode&&editorTab==='info')" :class="{page:editorMode}">
      <section v-if="editorMode&&preview"
        class="file-editor-private-copy" data-testid="file-editor-private-copy">
        <div class="panel">
          <label class="field">Название
            <input id="personal-copy-name" v-model="privateCopyDraft.name"
              type="text" :maxlength="Math.max(120,preview.name.length)" autocomplete="off"
              :readonly="!photoDetailsEditable||privateCopyBusy" data-testid="private-copy-name">
          </label>
          <label class="field">Описание
            <textarea id="personal-copy-description" v-model="privateCopyDraft.description"
              rows="3" maxlength="4000" :readonly="!photoDetailsEditable||privateCopyBusy"
              data-testid="private-copy-description"></textarea>
          </label>
          <div v-if="preview.type==='photo'" class="field">
            <label for="personal-copy-gps">{{ t('GPS координаты') }}</label>
            <div class="gpsrow">
              <input id="personal-copy-gps" v-model="privateCopyDraft.coordinates"
                type="text" inputmode="text" autocapitalize="off" autocomplete="off" :spellcheck="false"
                maxlength="80" placeholder="41.64781, 41.63692"
                :aria-invalid="coordinateError?'true':undefined" aria-describedby="photo-coordinates-hint"
                :readonly="!photoDetailsEditable||privateCopyBusy" data-testid="private-copy-gps">
              <button type="button" disabled :aria-label="t('Указать на карте')">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15"/></svg>
              </button>
            </div>
            <small id="photo-coordinates-hint" v-if="coordinateError" class="error-text" role="alert">{{ t(coordinateError) }}</small>
            <small id="photo-coordinates-hint" v-else>{{ t('Широта, долгота — через запятую') }}</small>
          </div>
        </div>
        <div class="panel">
          <strong class="panel-title">{{ t('Категория и теги') }}</strong>
          <label class="field">Категория
            <select id="personal-copy-category" v-model="privateCopyDraft.category"
              :disabled="!photoDetailsEditable||privateCopyBusy" data-testid="private-copy-category">
              <option value="">—</option>
              <option v-for="category in editorCategories" :key="category">{{category}}</option>
            </select>
          </label>
          <div class="field">
            <span>{{ t('Теги') }}</span>
            <div class="chips" data-testid="private-copy-tags">
              <span v-for="(tag,index) in privateCopyDraft.tags" :key="tag" class="chip">
                <button type="button" :disabled="!photoDetailsEditable||privateCopyBusy"
                  :aria-label="t('Изменить тег ')+tag" @click="openPrivateTagEditor(index)">{{tag}}</button>
                <button type="button" :disabled="!photoDetailsEditable||privateCopyBusy"
                  :aria-label="t('Удалить тег ')+tag" @click="removePrivateTag(index)">×</button>
              </span>
            </div>
            <small>{{ t('Нажми на тег для изменения, × — удалить') }}</small>
          </div>
          <button type="button" :disabled="!photoDetailsEditable||privateCopyBusy" class="picker"
            data-testid="private-copy-add-tag" @click="openPrivateTagEditor(null)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 12 9-9h8l1 1v8l-9 9z"/><circle cx="16" cy="8" r="1"/></svg>
            Добавить / выбрать тег
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>
          </button>
        </div>
        <template v-if="preview.type==='photo'">
          <div class="panel">
            <strong class="panel-title">{{ t('Хранение и задание') }}</strong>
            <label class="field">Дата удаления
              <input type="date" :value="fileExpiresAt?localDatetime(fileExpiresAt).slice(0,10):''" readonly>
            </label>
            <label class="renew">
              <input type="checkbox" disabled>
              <span><strong>{{ t('Автоматически продлевать срок хранения фотографии') }}</strong><small>{{ t('До окончания действия тарифного плана') }}</small></span>
            </label>
            <label class="field">Задание
              <select disabled><option>{{preview.assignmentId?(detailAssignmentTitle||t('Задание')):personalCopyEligible?t('Без задания (личное фото)'):'—'}}</option></select>
            </label>
          </div>
          <div class="panel">
            <strong class="panel-title">{{ t('Публичная карточка') }}</strong>
            <label class="toggle">
              <span><strong>{{ t('Разрешить просмотр') }}</strong><small>Public Card</small></span>
              <input v-if="editorPublicDraft" id="public-enabled" type="checkbox"
                :checked="editorPublicDraft.enabled&&editorPublicSource?.ceilingEnabled"
                :disabled="!editorPublicEditable"
                @change="editorPublicDraft.enabled=($event.target as HTMLInputElement).checked">
              <input v-else id="public-enabled" type="checkbox" disabled>
            </label>
            <div class="public-fields" :class="{off:!editorPublicDraft?.enabled||!editorPublicSource?.ceilingEnabled}">
              <label v-for="{field,label,name} in editorPublicFields" :key="field" class="toggle">
                <span>{{ t(label) }}</span><input type="checkbox" :data-public="name"
                  :checked="!!(editorPublicSource?.ceilingFields[field]&&editorPublicDraft?.fields[field])"
                  :disabled="!editorPublicEditable||!editorPublicDraft?.enabled||!editorPublicSource?.ceilingFields[field]"
                  @change="updatePhotoPublicField(field,$event)">
              </label>
            </div>
            <p class="hint">{{ t('Настройки не могут раскрыть данные, запрещённые правилами задания.') }}</p>
            <p v-if="editorPublicSource&&!editorPublicSource.assignmentReady" class="hint">{{ t('Сохраните Public Card во вкладке «Правила» задания.') }}</p>
            <p v-if="editorPublicPending" class="hint" role="status">{{ t('Настройки Public Card ожидают синхронизации.') }}</p>
            <p v-if="editorPublicError" class="error-text" role="alert">{{ t(editorPublicError) }}</p>
          </div>
        </template>
        <template v-if="photoDetailsEditable">
          <p v-if="privateCopyChanged&&!privateCopyValidation"
            class="error-text" data-testid="private-copy-invalid">
            Проверьте название, описание, категорию и теги.
            Расширение файла менять нельзя; до 12 уникальных тегов.
          </p>
          <p v-if="privateCopyChanged&&editorMediaUnsaved&&preview.type!=='photo'"
            class="error-text" data-testid="private-copy-mixed-warning">
            Есть также несохранённые правки медиа. Нельзя сохранить лишь
            часть изменений: завершите или отмените одну операцию, затем другую.
          </p>
          <p v-if="personalCopyEligible&&privateCopyChanged&&!editorMediaUnsaved
              &&!!privateCopyValidation" class="muted"
            data-testid="private-copy-save-hint">
            Нажмите «Сохранить» в шапке для создания новой E2EE-копии.
            Действие потребует подтверждения.
          </p>
        </template>
        <p v-else class="muted" data-testid="private-copy-unavailable">
          Для изменения информации нужны права владельца файла и задания.
        </p>
        <p v-if="privateCopyBusy" role="status">{{assignmentDetailsEditable?t('Шифруем правки…'):t('Шифруем отдельную копию…')}}</p>
        <p v-if="privateCopyError" class="error-text" role="alert"
          data-testid="private-copy-error">{{ t(privateCopyError) }}</p>
      </section>
      <div v-if="preview&&!editorMode" class="file-viewer-information" data-testid="file-viewer-info">
        <div class="description-card"><strong>{{ t('Полное описание') }}</strong><p>{{preview.description||t('Описание отсутствует')}}</p></div>
        <dl>
          <div><dt>NAME-ID</dt><dd>{{current.id}}</dd></div>
          <div><dt>{{ t('Название') }}</dt><dd>{{numberedPreviewName}}</dd></div>
          <div><dt>{{ t('Тип') }}</dt><dd>{{preview.type==='photo'?t('Фото'):preview.type==='video'?t('Видео'):t('Аудио')}}</dd></div>
          <div><dt>{{ t('Формат') }}</dt><dd>{{preview.mime}}</dd></div>
          <div v-if="preview.type==='photo'&&photoDimensions"><dt>{{ t('Разрешение') }}</dt><dd>{{photoDimensions}}</dd></div>
          <div v-if="preview.capturedAt"><dt>{{ t('Создано') }}</dt><dd>{{new Date(preview.capturedAt).toLocaleString(displayedLanguage)}}</dd></div>
          <div v-if="fileExpiresAt"><dt>{{ t('Удаление') }}</dt><dd>{{new Date(fileExpiresAt).toLocaleDateString(displayedLanguage,{day:'numeric',month:'short',year:'numeric'})}}</dd></div>
          <div v-if="preview.category"><dt>{{ t('Категория') }}</dt><dd>{{preview.category}}</dd></div>
          <div v-if="preview.tags.length"><dt>{{ t('Теги') }}</dt><dd>{{preview.tags.join(', ')}}</dd></div>
          <div v-if="preview.coordinates"><dt>GPS</dt><dd>{{formatCoordinatePair(preview.coordinates)}} · вручную</dd></div>
          <div v-else-if="preview.gps"><dt>GPS</dt><dd>{{formatGPS(preview.gps)}}</dd></div>
          <div><dt>{{ t('Источник') }}</dt><dd>{{preview.origin==='local'?t('Расшифровано локально'):t('Получено из облака и расшифровано локально')}}</dd></div>
        </dl>
      </div>
            </div>
            <section v-if="editorMode" v-show="editorTab==='review'" class="page" data-testid="file-editor-review">
              <div class="panel">
                <strong class="panel-title">{{ t('Проверка куратором') }}</strong>
                <div class="review-status"><span>{{ t('Текущий статус') }}</span><strong class="review-state">{{ t('Недоступен') }}</strong></div>
                <div class="field"><span>{{ t('Решение') }}</span>
                  <div class="decisions">
                    <button disabled type="button"><i class="dot green"></i>{{ t('Принять') }}</button>
                    <button disabled type="button"><i class="dot"></i>{{ t('Исправить') }}</button>
                    <button disabled type="button"><i class="dot blue"></i>{{ t('Переснять') }}</button>
                    <button disabled type="button"><i class="dot red"></i>{{ t('Отклонить') }}</button>
                  </div>
                </div>
                <label class="field">Комментарий
                  <textarea rows="4" :placeholder="t('Комментарий к решению')" disabled></textarea>
                </label>
                <p class="hint">{{ t('Для исправления, пересъёмки и отклонения комментарий обязателен.') }}</p>
              </div>
              <div class="panel">
                <strong class="panel-title">{{ t('История проверки') }}</strong>
                <div class="review-history"><div><strong>{{ t('Недоступна') }}</strong></div></div>
              </div>
            </section>
          </div>
        </section>
      </div>
      <dialog v-if="editorMode&&editorDialogKind" ref="editorDialog"
        class="approved-editor editor-modal" aria-labelledby="photo-editor-sheet-title"
        @click.self="closeEditorDialog()" @cancel.prevent="closeEditorDialog()">
        <section class="sheet">
          <div class="handle" aria-hidden="true"></div>
          <div class="sheethead">
            <strong id="photo-editor-sheet-title">{{editorDialogKind==='save'
              ?t('Сохранить изменения?'):editorDialogKind==='cancel'?t('Отменить изменения?')
              :privateTagEditIndex===null?t('Добавить / выбрать тег'):t('Изменить тег')}}</strong>
            <button type="button" :aria-label="t('Закрыть')" @click="closeEditorDialog()">✕</button>
          </div>
          <form v-if="editorDialogKind==='tags'" class="sheetbody"
            data-testid="private-copy-tag-editor" @submit.prevent="commitPrivateTag">
            <div v-if="privateTagEditIndex===null&&existingEditorTags.length" class="tag-options">
              <button v-for="tag in existingEditorTags" :key="tag" type="button"
                :class="{selected:privateCopyDraft.tags.includes(tag)}"
                :aria-pressed="privateCopyDraft.tags.includes(tag)" @click="togglePrivateTag(tag)">
                {{privateCopyDraft.tags.includes(tag)?'✓ ':'+ '}}{{tag}}
              </button>
            </div>
            <label class="sheet-label" for="personal-copy-tag-text">{{privateTagEditIndex===null?t('Новый тег'):t('Изменить тег')}}</label>
            <input id="personal-copy-tag-text" v-model="privateTagText" class="sheetinput" maxlength="48"
              autocomplete="off" :placeholder="t('Название тега')" data-testid="private-copy-tag-text">
            <p v-if="editorTagError" role="alert" class="error-text">{{ t(editorTagError) }}</p>
            <button type="submit" class="sheetbutton primary">{{privateTagEditIndex===null?t('Добавить'):t('Сохранить')}}</button>
            <button v-if="privateTagEditIndex!==null" type="button" class="sheetbutton"
              @click="removePrivateTag(privateTagEditIndex);closeEditorDialog()">{{ t('Удалить') }}</button>
          </form>
          <div v-else class="sheetbody">
            <div class="note">{{editorDialogKind==='save'
              ?t('Будет создана отдельная личная зашифрованная копия с собственным сроком хранения. Ручные координаты сохранятся в копии. Данные измерения GPS, права и срок оригинала не наследуются.')
              :t('Несохранённые изменения будут отброшены.')}}</div>
            <button type="button" class="sheetbutton primary" @click="closeEditorDialog(true)">{{editorDialogKind==='save'
              ?t('Сохранить'):t('Отменить изменения')}}</button>
            <button type="button" class="sheetbutton" @click="closeEditorDialog()">{{editorDialogKind==='save'?t('Отмена'):t('Продолжить')}}</button>
          </div>
        </section>
      </dialog>
      <div v-if="photoFullscreen&&activeSession" ref="photoFullscreenDialog" class="fullscreen-layer enter"
        data-testid="photo-fullscreen" role="dialog" aria-modal="true" :aria-label="t('Полный экран фото')"
        @keydown.tab="fullscreenTab">
        <button type="button" class="fullscreen-close" :aria-label="t('Закрыть полный экран')" @click="closePhotoFullscreen">✕</button>
        <div class="fullscreen-media" @touchstart.passive="onTouchStart" @touchmove.passive="onTouchMove"
        @touchcancel.passive="onTouchCancel" @touchend="onTouchEnd">
          <div class="full-content">
            <img v-if="fileUrl&&preview?.type==='photo'" :src="fileUrl" :alt="preview.name" draggable="false" data-testid="photo-fullscreen-image">
            <p v-else role="status">{{error||t('Открываем защищённый файл…')}}</p>
          </div>
        </div>
        <div class="fullscreen-pager">
          <button type="button" :aria-label="t('Предыдущий файл')" :disabled="!adjacent.previous||busy" @click="navigate(adjacent.previous)">‹</button>
          <span class="fullscreen-count">{{adjacent.position?adjacent.position+' / '+adjacent.total:t('Вне загруженного списка')}}</span>
          <button type="button" :aria-label="t('Следующий файл')" :disabled="!adjacent.next||busy" @click="navigate(adjacent.next)">›</button>
        </div>
      </div>
      <div class="file-viewer-feedback" aria-live="polite">
      <p v-if="indexIncomplete" class="muted"
        data-testid="file-viewer-index-incomplete">
        Проверено до 500 облачных записей соответствующего типа.
        Каталог может содержать ещё файлы; список навигации неполный.
      </p>
      <button v-if="photoCursor||mediaCursor" type="button"
        data-testid="file-viewer-load-more"
        :disabled="indexBusy" @click="loadMore">{{ t('Загрузить ещё файлы для навигации') }}</button>
      <p v-if="indexBusy" class="muted">{{ t('Обновляется список доступных файлов…') }}</p>
      <p v-if="notice" role="status" class="muted">
        {{ t(notice) }}
        <RouterLink v-if="!editorMode&&privateCopySavedId"
          :to="{name:'browser-viewer',params:{protocol:'media',id:privateCopySavedId}}">{{ t('Открыть копию') }}</RouterLink>
      </p>
      <p v-if="error" role="alert" class="error-text">{{ t(error) }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped src="../features/browser/ui/ViewerFieldwork.css"></style>

<style scoped src="../ui/approved/photo-editor.css"></style>
