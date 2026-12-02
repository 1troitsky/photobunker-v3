<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import { formatGPS } from '../ui/fieldwork/format-gps'
import { computed, nextTick, onActivated, onDeactivated, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import {useDialogFocus} from '../ui/fieldwork/dialog-focus'
import { assignmentMonthlyPlanLabel } from '../features/assignments/application/monthly-usage'
import type {MixedCreationIntent,MixedCreationStage} from '../features/assignments/domain/mixed-creation'
import { onBeforeRouteLeave,RouterLink,useRoute,useRouter } from 'vue-router'
import {dockTabMemory,dockScrollTop,beginDockScrollRestore} from '../ui/fieldwork/dock-tab-memory'
import {sameSessionDevice} from '../features/identity/application/session-device'
import {assignmentShellActions} from '../features/assignments/application/assignment-shell-actions'
import { activeSession, reauthenticate } from '../features/identity/application/session'
import {listLocalTeams} from '../features/people/application/team-book'
import {
  listLocalAssignmentDrafts, listPendingMixedCreations,
  assignmentCreationStatusVersion,
  listServerAssignmentUsage,ownerPhotoReplacementAvailable,
  listAllServerAssignments, listCachedAssignmentSnapshots, listAssignmentInvites,
  listAssignmentRemovalNotices, listLocallyRevokedAssignmentIds,
  listCachedVerifiedAssignmentRemovals,
  listCachedAssignmentInvites,
  cachePrivateAssignment, readCachedPrivateAssignment, listAssignmentOperations,
  queueAssignmentInvitation, queueAssignmentAcceptance,
  queueAssignmentSubmission, listAssignmentSubmissionsPage, flushAssignmentOutbox,
  queueAssignmentMediaSubmission, listAssignmentMediaSubmissions,
  signedAllowedAssignmentMedia,
  queueAssignmentStateTransition,queueAssignmentPolicyChange,queueAssignmentCreation,
  signedPolicyRequirements,signedPolicyGoals,signedMediaRequirements,
  signedAdvancedRequirements,verifyAssignmentInvite,
  effectiveAssignmentEnvelope,assignmentPrivateCacheScope,
  assignmentOpenAt,assignmentFilesOpenAt,
  signedAssignmentSchedule,
} from '../features/assignments/application/assignment-outbox'
import type {
  ReceivedAssignmentInvite, AssignmentOperation, AssignmentListing,
  CaptureRequirements, AssignmentMonthlyUsage, AllowedAssignmentMedia,
  AssignmentMediaSubmission, AssignmentPhotoSubmission,
} from '../features/assignments/application/assignment-outbox'
import { preflightAssignmentPhotoGrant } from '../features/assignments/application/submission-preflight'
import { preflightAssignmentMediaGrant } from '../features/assignments/application/media-submission-preflight'
import { verifyMediaSubmissionReceiptPage } from '../features/assignments/application/verify-media-submission'
import { verifyPhotoSubmissionReceiptPage } from '../features/assignments/application/verify-photo-submission'
import { appendOwnerMediaReceiptPage } from '../features/assignments/application/owner-media-receipt-pagination'
import { parseRulesCsv, EMPTY_ADVANCED_RULES } from '../features/assignments/domain/advanced-rules'
import type { AdvancedRules } from '../features/assignments/domain/advanced-rules'
import type {
  CheckedAssignmentRemovalNotice, CheckedCachedAssignmentRemovalProof,
} from '../features/assignments/application/verify-removal-notice'
import {
  openOwnerAssignment, openRecipientAssignment,
} from '../features/assignments/infrastructure/assignment-crypto'
import type { PrivateAssignment } from '../features/assignments/infrastructure/assignment-crypto'
import {
  ensureOwnExchangeKey, inspectPeer, confirmPeer,
} from '../features/sharing/key-directory'
import { queueRecipientGrant, flushRecipientGrants, readReceivedPhoto,
  readReceivedPhotoMetadata } from '../features/sharing/grant-flow'
import type { GPSFix } from '../features/photo-sync/domain/capture-metadata'
import { listLocalPhotos } from '../features/photo-sync/application/p1-photo'
import type { StoredPhoto } from '../features/photo-sync/application/p1-photo'
import {listLocalMedia} from '../features/media/application/media-outbox'
import type {StoredMedia} from '../features/media/application/media-outbox'
import {queueMediaRecipientGrant,flushMediaGrants,readReceivedMediaGrant,queueContributorCuratorGrant,listOutgoingMediaGrants,listOwnerReportReviews,type OwnerReportReview} from '../features/media/application/media-grants'

import {signedEditAllowed,signedReplaceOriginal,signedViewMode,signedShareAllowed,type AssignmentViewMode} from '../features/assignments/domain/assignment-file-access'
import {signedNumberFiles,assignmentFileName} from '../features/assignments/domain/assignment-file-number'
import {signedImportAllowed} from '../features/assignments/domain/assignment-import-policy'

type VisibleAssignment={
  id:string;ownerAccountId:string;data:PrivateAssignment|null
  state:string;revision:number;policyRevision:number;privateRevision:number
  requirements:CaptureRequirements;allowedMedia:AllowedAssignmentMedia;allowImport:boolean;numberFiles:boolean;allowEdit:boolean;replaceOriginal:boolean;viewMode:AssignmentViewMode;allowShare:boolean
  videoRequirements:CaptureRequirements;audioRequirements:CaptureRequirements
  photoAdvanced:AdvancedRules;videoAdvanced:AdvancedRules;audioAdvanced:AdvancedRules
  localState?:string;goal:number|null;videoGoal:number|null;audioGoal:number|null
  confirmedPhotos:number|null // null = no authenticated server receipt count yet
  confirmedVideos:number|null;confirmedAudio:number|null
  createdAt:number;isOwner:boolean;memberRole?:'contributor'|'viewer'|'curator';startsAt:number;endsAt:number|null
  filesAccessUntil?:number|null;assignmentAccessUntil?:number|null
  blockBeforeStart:boolean;blockAfterEnd:boolean
}
type SafetyCheck={accountId:string;fingerprint:string;confirmed:boolean}
type Submission=AssignmentPhotoSubmission

const route=useRoute(),router=useRouter()
defineOptions({name:'AssignmentsView'})
const tabMemoryLease=dockTabMemory.lease()
let assignmentTabActive=true
let activationEpoch=0
const assignments=ref<VisibleAssignment[]>([])
const invites=ref<ReceivedAssignmentInvite[]>([])
const removalNotices=ref<CheckedAssignmentRemovalNotice[]>([])
const cachedRemovalNotices=ref<CheckedCachedAssignmentRemovalProof[]>([])
const removalNoticesError=ref('')
const operations=ref<AssignmentOperation[]>([])
const monthlyUsage=ref<AssignmentMonthlyUsage|null>(null)
const photos=ref<StoredPhoto[]>([])
const mediaFiles=ref<StoredMedia[]>([])
const mediaSubmissions=ref<AssignmentMediaSubmission[]>([])
const ownerReportReviews=ref<Record<string,OwnerReportReview[]>>({})
const mediaNextCursor=ref<string|null>(null)
const loadingMoreMedia=ref(false)
const verifiedMediaReceipts=ref<Record<string,boolean>>({})
const submissions=ref<Submission[]>([])
const verifiedPhotoReceipts=ref<Record<string,boolean>>({})
const photoNextCursor=ref<string|null>(null)
const loadingMorePhotos=ref(false)
const selectedId=ref('')
const teamNames=ref<Record<string,string>>({})
function assignmentTeamName(row:VisibleAssignment):string{
  return (row.data?.version===3||row.data?.version===4)&&row.data.teamId?teamNames.value[row.data.teamId]??'':''
}
watch(()=>[route.query.assignmentId??route.query.created,assignments.value] as const,([id])=>{
  if(!assignmentTabActive||route.path!=='/assignments')return
  const row=typeof id==='string'?assignments.value.find(item=>item.id===id):undefined
  if(row){
    if(row.state==='finished')filters.value='all'
    choose(row.id)
    void router.replace({path:'/assignments'})
  }
})
const pendingMixed=ref<Record<string,{stage:MixedCreationStage;intent:MixedCreationIntent;error?:string}>>({})
const editedGoal=ref<string|number>('')
const editedVideoGoal=ref<string|number>('')
const editedAudioGoal=ref<string|number>('')
const editedRequiredCategory=ref(false)
const editedDescriptionMin=ref<string|number>(0)
const editedRequiredGps=ref(false)
const editedAllowPhoto=ref(true)
const editedAllowVideo=ref(false)
const editedAllowAudio=ref(false)
const editedVideoReqCategory=ref(false)
const editedVideoReqDescription=ref<string|number>(0)
const editedVideoReqGps=ref(false)
const editedAudioReqCategory=ref(false)
const editedAudioReqDescription=ref<string|number>(0)
const editedAudioReqGps=ref(false)
const editedPhotoAllowed=ref('')
const editedPhotoTags=ref('')
const editedVideoAllowed=ref('')
const editedVideoTags=ref('')
const editedAudioAllowed=ref('')
const editedAudioTags=ref('')
// Legacy owner form: rebase only untouched fields when the authenticated
// server policy arrives after a fast click on a cached/offline card.
const ownerFormPolicyRevision=ref<number|null>(null)
const ownerFormTouched=ref(false)
const recipientId=ref('')
const ownerCheck=ref<SafetyCheck|null>(null)
const contributorCheck=ref<SafetyCheck|null>(null)
const checkAgreed=ref(false)
const incomingAgreed=ref(false)
const busy=ref(false)
const syncing=ref(false)
const showingOfflineSnapshot=ref(false)
const error=ref('')
const notice=ref('')
const search=ref('')
const showSearch=ref(false),settingsOpen=ref(false),workOpen=ref(false),menuOpen=ref(false)
const headerOwner={}
function attachAssignmentHeader():void{
  assignmentShellActions.value={owner:headerOwner,search:()=>{if(!assignmentTabActive)return;showSearch.value=!showSearch.value;if(!showSearch.value)search.value='';else void nextTick(()=>document.getElementById('task-search')?.focus())},settings:openSettings}
}
function detachAssignmentHeader():void{if(assignmentShellActions.value?.owner===headerOwner)assignmentShellActions.value=null}
const previewUrl=ref('')
const previewMime=ref('image/jpeg')
const previewPrivate=ref<{category?:string;description?:string;tags?:string[];gps?:GPSFix}|null>(null)
const filters=ref<'all'|'active'|'finished'>('active')
type SortOrder='created'|'files'|'deadline'
function initialSorting():SortOrder{
  try{const value=localStorage.getItem('pb3.assignment-sort');return value==='files'||value==='deadline'?value:'created'}catch{return 'created'}
}
const sorting=ref<SortOrder>(initialSorting())
watch(sorting,value=>{try{localStorage.setItem('pb3.assignment-sort',value)}catch{/* device preference unavailable */}})
type AssignmentListMode='compact'|'expanded'
// Device-local visual preference only. Never persist names, searches or assignments.
function initialListMode():AssignmentListMode{
  try{return localStorage.getItem('pb3.assignment-list-mode')==='compact'?'compact':'expanded'}
  catch{return 'expanded'}
}
const listMode=ref<AssignmentListMode>(initialListMode())
watch(listMode,value=>{try{localStorage.setItem('pb3.assignment-list-mode',value)}catch{/* unavailable device storage */}})
function openSettings():void{
  if(!assignmentTabActive||activeSheet.value)return
  rememberOpener(document.querySelector('[data-testid="assignment-header-more"]'))
  settingsOpen.value=true
}
const selected=computed(()=>assignments.value.find(a=>a.id===selectedId.value)??null)
const assignmentPage=ref<HTMLElement|null>(null)
const activeSheet=computed(()=>!activeSession.value||!assignmentTabActive?null:settingsOpen.value?'settings':selected.value?menuOpen.value?'menu':workOpen.value?'work':'detail':null)
const {rememberOpener,onDialogKeydown}=useDialogFocus(activeSheet,assignmentPage)
const localAssignmentPhotos=computed(()=>{
  const byAssignment=new Map<string,number>()
  const add=(id:unknown)=>{
    if(typeof id==='string')byAssignment.set(id,(byAssignment.get(id)??0)+1)
  }
  const now=Date.now()
  for(const photo of photos.value){
    if(photo.expiresAt>now)add(photo.capture?.assignmentId)
  }
  for(const file of mediaFiles.value){
    if(file.mediaType!=='photo'||file.expiresAt<=now||!file.capture)continue
    try{add((JSON.parse(file.capture.contract) as {assignmentId?:unknown}).assignmentId)}
    catch{/* An unreadable capture contract has no assignment scope. */}
  }
  return byAssignment
})
const verifiedFileCount=(assignment:VisibleAssignment):number|null=>{
  const counts=[
    assignment.allowedMedia.includes('photo')?assignment.confirmedPhotos:null,
    assignment.allowedMedia.includes('video')?assignment.confirmedVideos:null,
    assignment.allowedMedia.includes('audio')?assignment.confirmedAudio:null,
  ]
  if(counts.some((v,i)=>assignment.allowedMedia.includes((['photo','video','audio'] as const)[i]!)&&v===null))
    return null
  return counts.reduce<number>((sum,n)=>sum+(n??0),0)
}
function effectiveEnd(assignment:VisibleAssignment):number|null{
  // Fieldwork 5.0: an explicit signed end is authoritative for display.
  // Access/retention ceilings are displayed separately, never conflated.
  if(assignment.endsAt!==null&&Number.isFinite(assignment.endsAt))
    return assignment.endsAt
  const bounds=[assignment.filesAccessUntil,assignment.assignmentAccessUntil]
    .filter((ms):ms is number=>typeof ms==='number'&&Number.isFinite(ms)&&ms>0)
  return bounds.length?Math.min(...bounds):null
}
/** A navigation convenience, not an authorization decision: Camera validates
 * the current signed policy, peer role, time limits and media permissions. */
function canOpenCamera(assignment:VisibleAssignment):boolean{
  if(!assignment.isOwner&&assignment.memberRole!=='contributor')return false
  if(assignment.state!=='active'
    ||['queued','retry','conflict'].includes(assignment.localState??'')
    ||assignment.allowedMedia.length===0)return false
  const now=Date.now()
  if(assignment.blockBeforeStart&&now<assignment.startsAt)return false
  if(assignment.blockAfterEnd&&assignment.endsAt!==null&&now>=assignment.endsAt)return false
  if((assignment.filesAccessUntil??Infinity)<=now
    ||(assignment.assignmentAccessUntil??Infinity)<=now)return false
  return true
}
const dateFormatter=computed(()=>new Intl.DateTimeFormat(displayedLanguage.value,{day:'numeric',month:'short'}))
function dateText(value:number|null|undefined):string{
  return typeof value==='number'?dateFormatter.value.format(value):t('Без срока')
}
function calendarDay(value:number):number{
  const date=new Date(value)
  return Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())
}
function duration(assignment:VisibleAssignment):string{
  const finish=effectiveEnd(assignment)
  if(finish===null)return t('Без срока')
  const days=(calendarDay(finish)-calendarDay(assignment.startsAt))/86400000
  if(days<0)return '—'
  return displayedLanguage.value==='ru'?(days>=14&&days%7===0?days/7+' нед.':days+' дн.')
    :new Intl.NumberFormat('en',{style:'unit',unit:days>=14&&days%7===0?'week':'day',unitDisplay:'short'}).format(days>=14&&days%7===0?days/7:days)
}
function canOpenBrowser(assignment:VisibleAssignment):boolean{
  const now=Date.now()
  return (assignment.filesAccessUntil??Infinity)>now
    &&(assignment.assignmentAccessUntil??Infinity)>now
    &&(assignment.isOwner||assignment.memberRole!==undefined&&assignment.viewMode!=='none'||((verifiedFileCount(assignment)??0)>0
      ||localAssignmentPhotos.value.has(assignment.id)
      ||mediaFiles.value.some(file=>{
        const proof=file.assignmentEdit??file.assignmentImport??file.capture
        if(!proof||file.expiresAt<=now||file.ownerAssignmentState==='conflict')return false
        try{return (JSON.parse(proof.contract) as {assignmentId?:unknown}).assignmentId===assignment.id}
        catch{return false}
      })))
}
async function duplicateAssignment():Promise<void>{
  const assignment=selected.value
  if(!assignment?.isOwner||!assignment.data)return
  const data=assignment.data
  const suffix=' — копия'
  const title=data.title.slice(0,80-suffix.length).trimEnd()+suffix
  await operate(async()=>{
    if(assignment.replaceOriginal&&activeSession.value?.online&&navigator.onLine&&!await ownerPhotoReplacementAvailable())
      throw Error('assignment.replacement_disabled')
    await queueAssignmentCreation({
      title,instructions:data.instructions,photoGoal:assignment.goal,
      photoInstructions:data.version===1?'':data.photoInstructions,
      videoInstructions:data.version===1?'':data.videoInstructions,
      audioInstructions:data.version===1?'':data.audioInstructions,
      teamId:data.version===3||data.version===4?data.teamId??undefined:undefined,
      cameraPreset:data.version===4?data.cameraPreset:null,
      initialPolicy:{
        ...assignment.requirements,allowedMedia:assignment.allowedMedia,allowImport:assignment.allowImport,numberFiles:assignment.numberFiles,allowEdit:assignment.allowEdit,replaceOriginal:assignment.replaceOriginal,viewMode:assignment.viewMode,allowShare:assignment.allowShare,
        videoGoal:assignment.videoGoal,audioGoal:assignment.audioGoal,
        photoAdvanced:assignment.photoAdvanced,
        videoRequirements:assignment.videoRequirements,audioRequirements:assignment.audioRequirements,
        videoAdvanced:assignment.videoAdvanced,audioAdvanced:assignment.audioAdvanced,
      },
    })
    filters.value='active'
    choose('')
    await refresh()
    notice.value='Копия задания сохранена на устройстве.'
  })
}
type MediaProgressRow={kind:'photo'|'video'|'audio';label:string;count:number|null;goal:number|null}
function visibleMedia(assignment:VisibleAssignment):MediaProgressRow[]{
  return [
    {kind:'photo' as const,label:'Фото',count:assignment.confirmedPhotos,goal:assignment.goal},
    {kind:'video' as const,label:'Видео',count:assignment.confirmedVideos,goal:assignment.videoGoal},
    {kind:'audio' as const,label:'Аудио',count:assignment.confirmedAudio,goal:assignment.audioGoal},
  ].filter(x=>assignment.allowedMedia.includes(x.kind))
}
const visible=computed(()=>{
  const needle=search.value.trim().toLocaleLowerCase()
  return assignments.value
    .filter(a=>filters.value==='all'
      ||filters.value==='active'&&(a.state==='active'||['queued','retry','conflict'].includes(a.localState??''))
      ||filters.value==='finished'&&a.state==='finished')
    .filter(a=>!needle||[
      a.data?.title,a.data?.instructions,a.id,assignmentTeamName(a),
      ...a.allowedMedia.flatMap(kind=>[kind,({photo:'фото',video:'видео',audio:'аудио'})[kind]]),
    ].some(value=>(value??'').toLocaleLowerCase().includes(needle)))
    .sort((a,b)=>{
      if(sorting.value==='files'){
        const ac=verifiedFileCount(a),bc=verifiedFileCount(b)
        if(ac===null||bc===null)return ac===bc?b.createdAt-a.createdAt:ac===null?1:-1
        return bc-ac||b.createdAt-a.createdAt
      }
      if(sorting.value==='deadline'){
        return (effectiveEnd(a)??Number.POSITIVE_INFINITY)
          -(effectiveEnd(b)??Number.POSITIVE_INFINITY)||b.createdAt-a.createdAt
      }
      return b.createdAt-a.createdAt
    })
})
const count=computed(()=>assignments.value.length)
const activeCount=computed(()=>assignments.value.filter(a=>a.state==='active').length)
const finishedCount=computed(()=>assignments.value.filter(a=>a.state==='finished').length)
const selectedOperations=computed(()=>operations.value.filter(op=>
  op.contract.includes(selectedId.value)&&!!selectedId.value))
const pendingStateChange=computed(()=>selectedOperations.value.some(op=>
  (op.kind==='state'||op.kind==='policy')
    &&(op.state==='queued'||op.state==='retry')))
const pendingPolicyChange=computed(()=>selectedOperations.value.some(op=>
  op.kind==='policy'&&(op.state==='queued'||op.state==='retry')))
const eligibleMedia=computed(()=>mediaFiles.value.filter(x=>{
  if(x.state!=='synced'||x.expiresAt<=Date.now()
    ||!['photo','video','audio'].includes(x.mediaType)
    ||!selected.value?.allowedMedia.includes(x.mediaType))return false
  // Imported P2 JPEG (v3) has no camera claim. A P2 camera JPEG (v4)
  // must be scoped to THIS assignment and independently signed later.
  // Never silently widen legacy P1 camera photo_records permissions.
  if(!x.capture)return selected.value?.allowImport===true // personal media requires distinct confirmation
  try{
    const proof=JSON.parse(x.capture.contract) as {assignmentId?:string}
    return proof.assignmentId===selectedId.value
  }catch{return false}
}))
const eligiblePhotos=computed(()=>photos.value
  .filter(p=>p.state==='synced'
    &&(p.capture?p.capture.assignmentId===selectedId.value:selected.value?.allowImport===true)
    &&selected.value?.allowedMedia.includes('photo'))
  .sort((a,b)=>Number(!!b.capture)-Number(!!a.capture)))
function progressPercentage(assignment:VisibleAssignment):number|null{
  const targeted=visibleMedia(assignment).filter(row=>row.goal!==null)
  // Only live, server-confirmed E2EE receipts count. No goals => no percent.
  // Offline counts are unknown: never invent progress from pending captures.
  if(!targeted.length||targeted.some(x=>x.count===null))return null
  const total=targeted.reduce((sum,x)=>sum+x.goal!,0)
  const done=targeted.reduce((sum,x)=>sum+Math.min(x.goal!,x.count!),0)
  return Math.min(100,Math.round(100*done/total))
}
function pendingReceiptCount(assignmentId:string):number{
  const queuedCaptures=photos.value.filter(p=>p.capture?.assignmentId===assignmentId
    &&(p.state==='queued'||p.state==='retry')).length
  const queuedSubmissions=operations.value.filter(op=>{
    if(!['submit','media-submit'].includes(op.kind)
      ||(op.state!=='queued'&&op.state!=='retry'))return false
    try{
      const body=JSON.parse(op.contract) as {assignmentId?:string}
      return body.assignmentId===assignmentId
    }catch{return false}
  }).length
  return queuedCaptures+queuedSubmissions
}

function cleanPreview():void{
  if(previewUrl.value){URL.revokeObjectURL(previewUrl.value);previewUrl.value=''}
  previewPrivate.value=null
}
let receiptProofEpoch=0
function resetSensitive():void {
  receiptProofEpoch++
  assignments.value=[];invites.value=[];removalNotices.value=[]
  teamNames.value={}
  cachedRemovalNotices.value=[]
  removalNoticesError.value='';operations.value=[];photos.value=[]
  mediaFiles.value=[];mediaSubmissions.value=[];verifiedMediaReceipts.value={};ownerReportReviews.value={}
  mediaNextCursor.value=null
  monthlyUsage.value=null;pendingMixed.value={}
  submissions.value=[];photoNextCursor.value=null;verifiedPhotoReceipts.value={}
  selectedId.value='';settingsOpen.value=false;menuOpen.value=false;workOpen.value=false;ownerCheck.value=null
  contributorCheck.value=null;showingOfflineSnapshot.value=false;cleanPreview()
}
function explain(e:unknown):string{
  return e instanceof Error?e.message:'assignment.operation_failed'
}
async function operate(fn:()=>Promise<void>):Promise<void>{
  if(busy.value)return
  busy.value=true;error.value='';notice.value=''
  try{await fn()}catch(e){error.value=explain(e)}
  finally{busy.value=false}
}
async function hydrate():Promise<void>{
  if(!assignmentTabActive)return
  const identity=activeSession.value,epoch=activationEpoch
  const stillActive=()=>assignmentTabActive&&epoch===activationEpoch&&activeSession.value===identity
  if(!identity){resetSensitive();return}
  // Render durable local drafts and signed queued operations BEFORE any HTTP.
  const [local,ops,localPhotos,localMedia,mixed]=await Promise.all([
    listLocalAssignmentDrafts(),listAssignmentOperations(),listLocalPhotos(),
    listLocalMedia(),listPendingMixedCreations(),
  ])
  if(!stillActive())return
  void listLocalTeams().then(teams=>{
    if(stillActive())
      teamNames.value=Object.fromEntries(teams.map(team=>[team.teamId,team.name]))
  }).catch(()=>{})
  operations.value=ops;photos.value=localPhotos;mediaFiles.value=localMedia
  pendingMixed.value=Object.fromEntries(mixed.map(x=>[x.assignmentId,{
    stage:x.stage,intent:x.intent,...(x.error?{error:x.error}:{})
  }]))
  // Once a create is ACKed, its signed, independently verified snapshot
  // (not a stale local plaintext summary) is the ONLY render authority.
  const localRows:VisibleAssignment[]=await Promise.all(
    local.filter(item=>item.state!=='sent').map(async item=>{
    let data:PrivateAssignment|null=null
    try{data=await openOwnerAssignment(identity.pkg,item.id,item.privateEnvelope)}
    catch { /* a corrupted local envelope must never reveal plaintext */ }
    return {
      id:item.id,ownerAccountId:item.ownerAccountId,data,
      state:'active',revision:1,policyRevision:1,privateRevision:1,
      requirements:{requiredCategory:false,descriptionMinLength:0,requiredGps:false},
      videoRequirements:{requiredCategory:false,descriptionMinLength:0,requiredGps:false},
      audioRequirements:{requiredCategory:false,descriptionMinLength:0,requiredGps:false},
      photoAdvanced:EMPTY_ADVANCED_RULES,videoAdvanced:EMPTY_ADVANCED_RULES,
      audioAdvanced:EMPTY_ADVANCED_RULES,
      allowedMedia:['photo'],allowImport:true,numberFiles:false,allowEdit:true,replaceOriginal:false,viewMode:'full',allowShare:true,
      localState:item.state,goal:item.photoGoal,videoGoal:null,audioGoal:null,
      confirmedPhotos:null,confirmedVideos:null,confirmedAudio:null,
      createdAt:item.createdAt,isOwner:true,startsAt:item.startsAt,endsAt:item.endsAt,
      filesAccessUntil:null,assignmentAccessUntil:null,
      blockBeforeStart:true,blockAfterEnd:item.endsAt!==null,
    }
  }))
  if(!stillActive())return
  assignments.value=localRows
  let offline=!identity.online||!navigator.onLine
  showingOfflineSnapshot.value=offline
  if(offline)monthlyUsage.value=null
  else if(settingsOpen.value)void refreshUsage()
  let snapshots:AssignmentListing[]
  let received:ReceivedAssignmentInvite[]
  if(offline){
    // A warm offline route can read only previously authenticated, signed
    // cached assignments. This is NOT proof of current server membership.
    ;[snapshots,received]=await Promise.all([
      listCachedAssignmentSnapshots(),listCachedAssignmentInvites(),
    ])
  }else{
    try{
      // Rejoin verification may clear an old local membership denial.
      // Fetch signed snapshots only after the authenticated inbox.
      const invitesFromServer=await listAssignmentInvites()
      const server=await listAllServerAssignments()
      snapshots=server
      received=invitesFromServer
    }catch(e){
      // navigator.onLine may remain true during API/S3 outages or captive
      // portals. Fall back to the previously verified encrypted cache, NEVER
      // claim fresh grants/receipts, and surface the failed verification.
      if(!stillActive())return
      offline=true
      showingOfflineSnapshot.value=true
      error.value=explain(e)
      ;[snapshots,received]=await Promise.all([
        listCachedAssignmentSnapshots(),listCachedAssignmentInvites(),
      ])
    }
  }
  if(!stillActive())return
  // Receipt history is always read separately from live membership; it
  // cannot make a removed assignment visible again.
  removalNotices.value=[]
  cachedRemovalNotices.value=[]
  removalNoticesError.value=''
  if(!offline){
    try{
      const notices=await listAssignmentRemovalNotices()
      if(!stillActive())return
      removalNotices.value=notices
      const verified=notices.filter(x=>x.verified).map(x=>x.notice)
      const verifiedIds=new Set(verified.map(x=>x.inviteId))
      const verifiedAssignments=await listLocallyRevokedAssignmentIds()
      received=received.filter(item=>!verifiedIds.has(item.inviteId)
        &&(!verifiedAssignments.has(item.assignmentId)||item.state==='pending'&&!!item.reinviteChain?.length))
      // Even if an old server read or stale local snapshot slips through,
      // an independently authenticated owner removal cannot be shown as a
      // live recipient assignment. Owner-authored tasks are unaffected.
      snapshots=snapshots.filter(item=>item.ownerAccountId===identity.accountId
        ||!verifiedAssignments.has(item.assignmentId))
    }catch(e){
      if(!stillActive())return
      removalNoticesError.value=explain(e)
    }
  }
  // Offline history is NOT a fresh server authorization. Reverify the
  // persisted owner's signature against the independently pinned LOCAL
  // key without network access; do not resurrect deleted invitations.
  try{
    const cached=await listCachedVerifiedAssignmentRemovals()
    if(!stillActive())return
    const current=new Set(removalNotices.value.map(row=>row.notice.inviteId))
    cachedRemovalNotices.value=cached.filter(row=>!current.has(row.proof.inviteId))
  }catch(e){
    if(!stillActive())return
    if(!removalNoticesError.value)removalNoticesError.value=explain(e)
  }
  invites.value=received
  const rows=[...localRows]
  for(const item of snapshots){
    if(!stillActive())return
    if(!assignmentOpenAt(item,Date.now()))continue
    const previous=rows.find(a=>a.id===item.assignmentId)
    // A fresh signed private revision must invalidate prior root/plaintext
    // previews. Never show an outdated title from a locally queued draft.
    let memberRole:VisibleAssignment['memberRole']
    const accepted=received.find(i=>i.assignmentId===item.assignmentId&&i.state==='accepted')
    if(accepted){try{await verifyAssignmentInvite(accepted,offline);memberRole=JSON.parse(accepted.contract).role}catch{/* unverified role */}}
    let data=(previous?.privateRevision??1)===(item.privateRevision??1)
      ?previous?.data??null:null
    if(!data){
      try{
        if(item.ownerAccountId===identity.accountId){
          data=await openOwnerAssignment(identity.pkg,item.assignmentId,
            item.privateEnvelope,effectiveAssignmentEnvelope(item))
        }else{
          const invite=received.find(i=>i.assignmentId===item.assignmentId&&i.state==='accepted')
          if(invite){
            await verifyAssignmentInvite(invite,offline) // local pin for stale snapshot; fresh check online
            if(offline){
              // No network key-directory access is attempted offline. Only
              // an existing AEAD-encrypted account-scoped summary is opened.
              data=await readCachedPrivateAssignment(item.assignmentId,
                assignmentPrivateCacheScope(item))
            }else{
              const contract=JSON.parse(invite.contract)
              const own=await ensureOwnExchangeKey()
              data=await openRecipientAssignment(own.privateKey,{
                assignmentId:item.assignmentId,inviteId:invite.inviteId,
                ownerAccountId:item.ownerAccountId,
                recipientAccountId:identity.accountId,
                role:contract.role,expiresAt:invite.expiresAt,
              },contract.envelope,effectiveAssignmentEnvelope(item))
              await cachePrivateAssignment(item.assignmentId,
                assignmentPrivateCacheScope(item),data)
            }
          }
        }
      }catch{/* unconfirmed peer or invalid ciphertext remains opaque */}
    }
    const effectiveTime=signedAssignmentSchedule(item)
    const row:VisibleAssignment={
      id:item.assignmentId,ownerAccountId:item.ownerAccountId,data,
      state:item.state,revision:item.revision,policyRevision:item.policyRevision,
      privateRevision:item.privateRevision??1,
      requirements:signedPolicyRequirements(item),
      videoRequirements:signedMediaRequirements(item,'video'),
      audioRequirements:signedMediaRequirements(item,'audio'),
      photoAdvanced:signedAdvancedRequirements(item,'photo'),
      videoAdvanced:signedAdvancedRequirements(item,'video'),
      audioAdvanced:signedAdvancedRequirements(item,'audio'),
      localState:previous?.localState,
      goal:item.photoGoal,videoGoal:signedPolicyGoals(item).videoGoal,
      audioGoal:signedPolicyGoals(item).audioGoal,
      confirmedPhotos:offline?null:assignmentFilesOpenAt(item,Date.now())
        ?item.confirmedPhotoCount:0,
      confirmedVideos:offline?null:assignmentFilesOpenAt(item,Date.now())
        ?(item.confirmedVideoCount??null):0,
      confirmedAudio:offline?null:assignmentFilesOpenAt(item,Date.now())
        ?(item.confirmedAudioCount??null):0,
      allowedMedia:signedAllowedAssignmentMedia(item),allowImport:signedImportAllowed(item),numberFiles:signedNumberFiles(item),allowEdit:signedEditAllowed(item),replaceOriginal:signedReplaceOriginal(item),viewMode:signedViewMode(item),allowShare:signedShareAllowed(item),
      createdAt:previous?.createdAt??item.startsAt,
      filesAccessUntil:item.filesAccessUntil??null,
      assignmentAccessUntil:item.assignmentAccessUntil??null,
      isOwner:item.ownerAccountId===identity.accountId,memberRole,
      startsAt:effectiveTime.startsAt,endsAt:effectiveTime.endsAt,
      blockBeforeStart:effectiveTime.blockBeforeStart,
      blockAfterEnd:effectiveTime.blockAfterEnd,
    }
    if(previous)rows[rows.indexOf(previous)]=row
    else rows.push(row)
  }
  // A signed removal may have committed in another tab while this route
  // decrypted a previously received private envelope. Check just before
  // publishing reactive rows; never show revoked recipient titles again.
  const denied=await listLocallyRevokedAssignmentIds()
  if(!stillActive())return
  assignments.value=rows.filter(row=>row.isOwner||!denied.has(row.id))
}
// Coalesce overlapping initial offline hydration, subsequent online proof and
// explicit refresh. Dropping a refresh while the old session is still being
// hydrated can hide freshly accepted invitations until another navigation.
let currentRefresh:Promise<void>|null=null
let refreshRequested=false
function refresh():Promise<void>{
  if(!assignmentTabActive)return Promise.resolve()
  if(currentRefresh){
    refreshRequested=true
    return currentRefresh
  }
  const epoch=activationEpoch
  const current=()=>assignmentTabActive&&activationEpoch===epoch
  currentRefresh=(async()=>{
    syncing.value=true
    try{
      do{
        refreshRequested=false
        try{await hydrate()}catch(e){if(current())error.value=explain(e)}
      }while(current()&&refreshRequested)
    }finally{if(current())syncing.value=false}
  })().finally(()=>{if(current())currentRefresh=null})
  return currentRefresh
}
// The global outbox lifecycle owns transport retries. The active list also
// refreshes on reconnection, visibility and a bounded foreground interval.
let assignmentRefreshTimer:ReturnType<typeof setInterval>|undefined
let automaticRefreshRunning=false
function refreshVisibleAssignments():void{
  const session=activeSession.value
  if(!assignmentTabActive||!session||!navigator.onLine||document.hidden||busy.value||syncing.value||automaticRefreshRunning)return
  const epoch=activationEpoch
  automaticRefreshRunning=true
  void (async()=>{
    try{
      if(session.online)await flushAssignmentOutbox()
      if(assignmentTabActive&&activationEpoch===epoch&&sameSessionDevice(session,activeSession.value))await refresh()
    }catch(e){
      if(assignmentTabActive&&activationEpoch===epoch&&sameSessionDevice(session,activeSession.value))error.value=explain(e)
    }finally{automaticRefreshRunning=false}
  })()
}
function startAssignmentRefresh():void{
  if(assignmentRefreshTimer!==undefined)return
  window.addEventListener('online',refreshVisibleAssignments)
  document.addEventListener('visibilitychange',refreshVisibleAssignments)
  assignmentRefreshTimer=setInterval(refreshVisibleAssignments,15000)
}
function stopAssignmentRefresh():void{
  if(assignmentRefreshTimer!==undefined)clearInterval(assignmentRefreshTimer)
  assignmentRefreshTimer=undefined
  window.removeEventListener('online',refreshVisibleAssignments)
  document.removeEventListener('visibilitychange',refreshVisibleAssignments)
}
function openAssignmentMenu(id:string,opener?:EventTarget|null):void{
  if(busy.value)return
  if(opener)rememberOpener(opener)
  choose(id)
  menuOpen.value=true
}
function onAssignmentCardClick(event:MouseEvent,id:string):void{
  if(!(event.target instanceof Element)||event.target.closest('button,a,input,select,textarea'))return
  const card=event.currentTarget
  openAssignmentMenu(id,card instanceof Element?card.querySelector('.task-title'):null)
}
function assignmentFilesAvailable(assignment:VisibleAssignment):boolean{
  const now=Date.now()
  return !['queued','retry','conflict'].includes(assignment.localState??'')
    &&(assignment.filesAccessUntil??Infinity)>now
    &&(assignment.assignmentAccessUntil??Infinity)>now
}
function canChangeSelectedState():boolean{
  const a=selected.value
  return !!a?.isOwner&&!busy.value&&!pendingStateChange.value
    &&!['queued','retry','conflict'].includes(a.localState??'')
    &&(a.assignmentAccessUntil??Infinity)>Date.now()
    &&(a.state==='active'||a.state==='finished'&&!(a.blockAfterEnd&&a.endsAt!==null&&a.endsAt<=Date.now()))
}
async function archiveFromMenu():Promise<void>{
  if(!canChangeSelectedState()||!selected.value)return
  const action=selected.value.state==='finished'?'resume':'finish'
  await changeState(action)
  if(!error.value)choose('')
}
function populateOwnerPolicyForm(chosen:VisibleAssignment|undefined):void{
  editedGoal.value=chosen?.goal??''
  editedVideoGoal.value=chosen?.videoGoal??''
  editedAudioGoal.value=chosen?.audioGoal??''
  editedRequiredCategory.value=chosen?.requirements.requiredCategory??false
  editedDescriptionMin.value=chosen?.requirements.descriptionMinLength??0
  editedRequiredGps.value=chosen?.requirements.requiredGps??false
  editedAllowPhoto.value=chosen?.allowedMedia.includes('photo')??true
  editedAllowVideo.value=chosen?.allowedMedia.includes('video')??false
  editedAllowAudio.value=chosen?.allowedMedia.includes('audio')??false
  editedVideoReqCategory.value=chosen?.videoRequirements.requiredCategory??false
  editedVideoReqDescription.value=chosen?.videoRequirements.descriptionMinLength??0
  editedVideoReqGps.value=chosen?.videoRequirements.requiredGps??false
  editedAudioReqCategory.value=chosen?.audioRequirements.requiredCategory??false
  editedAudioReqDescription.value=chosen?.audioRequirements.descriptionMinLength??0
  editedAudioReqGps.value=chosen?.audioRequirements.requiredGps??false
  editedPhotoAllowed.value=chosen?.photoAdvanced.allowedCategories.join(', ')??''
  editedPhotoTags.value=chosen?.photoAdvanced.requiredTags.join(', ')??''
  editedVideoAllowed.value=chosen?.videoAdvanced.allowedCategories.join(', ')??''
  editedVideoTags.value=chosen?.videoAdvanced.requiredTags.join(', ')??''
  editedAudioAllowed.value=chosen?.audioAdvanced.allowedCategories.join(', ')??''
  editedAudioTags.value=chosen?.audioAdvanced.requiredTags.join(', ')??''
  ownerFormPolicyRevision.value=chosen?.policyRevision??null
  ownerFormTouched.value=false
}
function choose(assignmentId:string):void{
  menuOpen.value=false;workOpen.value=false
  receiptProofEpoch++
  selectedId.value=assignmentId
  const chosen=assignments.value.find(a=>a.id===assignmentId)
  populateOwnerPolicyForm(chosen)
  ownerCheck.value=null
  contributorCheck.value=null;recipientId.value=''
  submissions.value=[];photoNextCursor.value=null;verifiedPhotoReceipts.value={}
  mediaSubmissions.value=[];verifiedMediaReceipts.value={};ownerReportReviews.value={}
  mediaNextCursor.value=null
  cleanPreview()
}
async function refreshUsage():Promise<void>{
  if(!assignmentTabActive)return
  const identity=activeSession.value,epoch=activationEpoch
  if(!identity?.online||!navigator.onLine)return
  try{
    const data=await listServerAssignmentUsage()
    if(assignmentTabActive&&activationEpoch===epoch&&activeSession.value===identity&&!showingOfflineSnapshot.value)monthlyUsage.value=data
  }catch{
    if(assignmentTabActive&&activationEpoch===epoch&&activeSession.value===identity)monthlyUsage.value=null
  }
}
async function loadSubmissions():Promise<void>{
  const id=selectedId.value
  const owner=selected.value
  const identity=activeSession.value
  if(!owner?.isOwner||!identity?.online)return
  const epoch=++receiptProofEpoch
  try{
    const [result,mediaResult]=await Promise.all([
      listAssignmentSubmissionsPage(id),listAssignmentMediaSubmissions(id),
    ])
    // A server count or an unverified string is NOT a contributor signature.
    // Only the independently fingerprint-pinned contributor root can verify
    // the immutable consent receipt. An unpinned/changed key remains unverified.
    const [checks,photoChecks]=await Promise.all([
      verifyMediaSubmissionReceiptPage(mediaResult.items,id,owner.ownerAccountId),
      verifyPhotoSubmissionReceiptPage(result.items,id),
    ])
    if(selectedId.value===id&&activeSession.value===identity
      &&receiptProofEpoch===epoch){
      const page=appendOwnerMediaReceiptPage([],mediaResult,null)
      const photoPage=appendOwnerMediaReceiptPage([],result,null)
      submissions.value=photoPage.items;photoNextCursor.value=photoPage.nextCursor
      verifiedPhotoReceipts.value=photoChecks
      mediaSubmissions.value=page.items
      mediaNextCursor.value=page.nextCursor
      verifiedMediaReceipts.value=checks
    }
  }catch(e){error.value=explain(e)}
}
/** The legacy P1 photo list is also server-paged; count is not a page size. */
async function loadMorePhotoSubmissions():Promise<void>{
  const id=selectedId.value
  const owner=selected.value
  const identity=activeSession.value
  const after=photoNextCursor.value
  const epoch=receiptProofEpoch
  if(loadingMorePhotos.value||!after||!owner?.isOwner||!identity?.online)return
  loadingMorePhotos.value=true
  error.value=''
  try{
    const page=await listAssignmentSubmissionsPage(id,after)
    const appended=appendOwnerMediaReceiptPage(submissions.value,page,after)
    const photoChecks=await verifyPhotoSubmissionReceiptPage(page.items,id)
    if(selectedId.value!==id||activeSession.value!==identity
      ||receiptProofEpoch!==epoch
      ||photoNextCursor.value!==after)return
    submissions.value=appended.items
    photoNextCursor.value=appended.nextCursor
    verifiedPhotoReceipts.value={...verifiedPhotoReceipts.value,...photoChecks}
  }catch(e){error.value=explain(e)}
  finally{loadingMorePhotos.value=false}
}
/** Explicit bounded pagination; only server-visible submissions are displayed. */
async function loadMoreMediaSubmissions():Promise<void>{
  const id=selectedId.value
  const owner=selected.value
  const identity=activeSession.value
  const after=mediaNextCursor.value
  const epoch=receiptProofEpoch
  if(loadingMoreMedia.value||!after||!owner?.isOwner||!identity?.online)return
  loadingMoreMedia.value=true
  error.value=''
  try{
    const page=await listAssignmentMediaSubmissions(id,after)
    const appended=appendOwnerMediaReceiptPage(mediaSubmissions.value,page,after)
    const checks=await verifyMediaSubmissionReceiptPage(
      page.items,id,owner.ownerAccountId)
    if(selectedId.value!==id||activeSession.value!==identity
      ||receiptProofEpoch!==epoch
      ||mediaNextCursor.value!==after)return
    mediaSubmissions.value=appended.items
    mediaNextCursor.value=appended.nextCursor
    verifiedMediaReceipts.value={...verifiedMediaReceipts.value,...checks}
  }catch(e){error.value=explain(e)}
  finally{loadingMoreMedia.value=false}
}
async function changeState(action:'finish'|'resume'):Promise<void>{
  await operate(async()=>{
    const assignment=selected.value
    if(!assignment?.isOwner||assignment.localState==='queued')
      throw new Error('assignment.owner_required')
    const session=activeSession.value
    const operationId=await queueAssignmentStateTransition(assignment.id,action)
    if(activeSession.value?.online&&navigator.onLine)await flushAssignmentOutbox()
    if(!sameSessionDevice(session,activeSession.value))return
    await refresh()
    if(!sameSessionDevice(session,activeSession.value))return
    const result=(await listAssignmentOperations()).find(op=>op.id===operationId)
    if(result?.state==='conflict')throw Error(result.lastError??'assignment.state_conflict')
    notice.value=result?.state==='sent'
      ?(action==='finish'?'Задание перемещено в архив.':'Задание возобновлено.')
      :t('Изменение состояния ожидает подтверждения сервера.')
  })
}

async function changeGoal():Promise<void>{
  await operate(async()=>{
    const a=selected.value
    if(!a?.isOwner||a.localState==='queued')
      throw new Error('assignment.owner_required')
    if(ownerFormPolicyRevision.value!==a.policyRevision)
      throw Error('assignment.editor_revision_changed')
    const input=String(editedGoal.value).trim()
    const value=input===''?null:Number(input)
    const videoInput=String(editedVideoGoal.value).trim()
    const audioInput=String(editedAudioGoal.value).trim()
    await queueAssignmentPolicyChange(a.id,{
      photoGoal:editedAllowPhoto.value?value:null,
      videoGoal:editedAllowVideo.value&&videoInput!==''?Number(videoInput):null,
      audioGoal:editedAllowAudio.value&&audioInput!==''?Number(audioInput):null,
      videoRequirements:{
        requiredCategory:editedAllowVideo.value&&editedVideoReqCategory.value,
        descriptionMinLength:editedAllowVideo.value?Number(editedVideoReqDescription.value):0,
        requiredGps:editedAllowVideo.value&&editedVideoReqGps.value,
      },
      photoAdvanced:{
        allowedCategories:editedAllowPhoto.value?parseRulesCsv(editedPhotoAllowed.value,16,64):[],
        requiredTags:editedAllowPhoto.value?parseRulesCsv(editedPhotoTags.value,12,48):[],
      },
      videoAdvanced:{
        allowedCategories:editedAllowVideo.value?parseRulesCsv(editedVideoAllowed.value,16,64):[],
        requiredTags:editedAllowVideo.value?parseRulesCsv(editedVideoTags.value,12,48):[],
      },
      audioAdvanced:{
        allowedCategories:editedAllowAudio.value?parseRulesCsv(editedAudioAllowed.value,16,64):[],
        requiredTags:editedAllowAudio.value?parseRulesCsv(editedAudioTags.value,12,48):[],
      },
      audioRequirements:{
        requiredCategory:editedAllowAudio.value&&editedAudioReqCategory.value,
        descriptionMinLength:editedAllowAudio.value?Number(editedAudioReqDescription.value):0,
        requiredGps:editedAllowAudio.value&&editedAudioReqGps.value,
      },
      requiredCategory:editedAllowPhoto.value&&editedRequiredCategory.value,
      descriptionMinLength:editedAllowPhoto.value?Number(editedDescriptionMin.value):0,
      requiredGps:editedAllowPhoto.value&&editedRequiredGps.value,
      allowedMedia:[
        ...(editedAllowPhoto.value?['photo']:[]),...(editedAllowVideo.value?['video']:[]),
        ...(editedAllowAudio.value?['audio']:[]),
      ] as AllowedAssignmentMedia,
    })
    ownerFormTouched.value=false
    if(activeSession.value?.online&&navigator.onLine)await flushAssignmentOutbox()
    await refresh()
    notice.value='Новые правила подписаны и сохранены. До подтверждения сервером действует прежняя версия.'
  })
}

/**
 * A newly fingerprint-confirmed contributor may own receipts on page 5.
 * Reverify only that contributor's already loaded P1/P2 receipts in place:
 * no page rewind, no optimistic signed status, no media or DEK download.
 */
async function reverifyContributorReceipts(accountId:string):Promise<void>{
  const target=selected.value
  const identity=activeSession.value
  if(!target?.isOwner||!identity?.online)return
  const photos=submissions.value.filter(item=>item.contributorAccountId===accountId)
  const media=mediaSubmissions.value.filter(item=>item.contributorAccountId===accountId)
  const epoch=++receiptProofEpoch
  const [photoProofs,mediaProofs]=await Promise.all([
    verifyPhotoSubmissionReceiptPage(photos,target.id),
    verifyMediaSubmissionReceiptPage(media,target.id,target.ownerAccountId),
  ])
  if(activeSession.value!==identity||selectedId.value!==target.id
    ||receiptProofEpoch!==epoch)return
  verifiedPhotoReceipts.value={...verifiedPhotoReceipts.value,...photoProofs}
  verifiedMediaReceipts.value={...verifiedMediaReceipts.value,...mediaProofs}
}
/** Unverified row action starts a real independent fingerprint check. */
async function inspectContributorReceipt(accountId:string):Promise<void>{
  recipientId.value=accountId
  ownerCheck.value=null
  await inspectRecipient()
  // inspectRecipient updates this ref asynchronously inside its operation.
  const check=ownerCheck.value as SafetyCheck|null
  if(check?.accountId===accountId&&check.confirmed){
    try{await reverifyContributorReceipts(accountId)}
    catch(e){error.value=explain(e)}
  }
  await nextTick()
  document.getElementById('assignment-contributor-key-verification')
    ?.scrollIntoView({behavior:'smooth',block:'center'})
}
async function inspectRecipient():Promise<void>{
  await operate(async()=>{
    const id=recipientId.value.trim().toLowerCase()
    const {directory,confirmed}=await inspectPeer(id)
    ownerCheck.value={
      accountId:id,fingerprint:directory.safetyFingerprint,confirmed,
    }
    checkAgreed.value=false
  })
}
async function approveRecipient():Promise<void>{
  await operate(async()=>{
    if(!ownerCheck.value||!checkAgreed.value)
      throw Error('Требуется независимая сверка отпечатка')
    const {accountId,fingerprint}=ownerCheck.value
    await confirmPeer(accountId,fingerprint)
    ownerCheck.value={accountId,fingerprint,confirmed:true}
    await reverifyContributorReceipts(accountId)
    notice.value='Ключ подтверждён на этом устройстве; подписи загруженных материалов перепроверены'
  })
}
async function invite():Promise<void>{
  await operate(async()=>{
    if(!selected.value?.isOwner||!ownerCheck.value?.confirmed)
      throw Error('Получатель не подтверждён')
    const id=await queueAssignmentInvitation(selected.value.id,ownerCheck.value.accountId)
    await hydrate()
    notice.value='Подписанное приглашение сохранено в очереди: '+id.slice(0,8)
  })
}
async function inspectOwner(invite:Pick<ReceivedAssignmentInvite,'ownerAccountId'>):Promise<void>{
  await operate(async()=>{
    const {directory,confirmed}=await inspectPeer(invite.ownerAccountId)
    contributorCheck.value={
      accountId:invite.ownerAccountId,
      fingerprint:directory.safetyFingerprint,confirmed,
    }
    incomingAgreed.value=false
  })
}
async function approveOwner():Promise<void>{
  await operate(async()=>{
    if(!contributorCheck.value||!incomingAgreed.value)
      throw Error('Требуется независимая сверка отпечатка')
    await confirmPeer(contributorCheck.value.accountId,contributorCheck.value.fingerprint)
    contributorCheck.value={...contributorCheck.value,confirmed:true}
    await refresh()
    notice.value='Ключ отправителя подтверждён; подписанные уведомления перепроверены'
  })
}
async function accept(invite:ReceivedAssignmentInvite):Promise<void>{
  await operate(async()=>{
    if(contributorCheck.value?.accountId!==invite.ownerAccountId
      ||!contributorCheck.value.confirmed)
      throw Error('Сначала подтвердите ключ владельца')
    await queueAssignmentAcceptance(invite)
    await flushAssignmentOutbox()
    await hydrate()
    notice.value='Согласие подписано. Если нет сети, оно ожидает отправки.'
  })
}
/**
 * A rapid P1 submission click can land while router bootstrap is still
 * proving this SAME device: /challenges -> /proof rotates the session cookie
 * and activeSession object. Preflight must continue to fail closed on ANY
 * actual account/device/key revision change. Wait for the existing proof
 * before taking a signed policy snapshot, never bypass those checks.
 *
 * Offline Local-First submissions continue through the existing signed
 * cached-policy gate; no login request is manufactured while offline.
 */
async function awaitStableSubmissionSession():Promise<void>{
  const origin=activeSession.value
  if(!origin)throw Error('identity.account_locked')
  if(!navigator.onLine)return
  const verified=await reauthenticate()
  if(activeSession.value!==verified
    ||verified.accountId!==origin.accountId
    ||verified.deviceId!==origin.deviceId
    ||verified.pkg.accountSpki!==origin.pkg.accountSpki
    ||verified.pkg.revision!==origin.pkg.revision)
    throw Error('identity.changed')
  // Pending bootstrap may have invalidated an in-flight hydrated card.
  // Re-evaluate the real owner-signed listing before any E2EE DEK grant.
  await refresh()
  if(activeSession.value!==verified)throw Error('identity.changed')
}
async function submit(photo:StoredPhoto):Promise<void>{
  await operate(async()=>{
    await awaitStableSubmissionSession()
    const target=selected.value
    if(!target||target.isOwner||photo.state!=='synced')
      throw Error('Нужен синхронизированный снимок и принятое задание')
    if(contributorCheck.value?.accountId!==target.ownerAccountId
      ||!contributorCheck.value.confirmed)
      throw Error('Подтвердите отпечаток владельца задания')
    // Verify owner-signed policy, actual photo scope, historical policy and
    // decrypted private requirements BEFORE revealing ANY recipient DEK.
    const checked=await preflightAssignmentPhotoGrant(
      target.id,photo.photoId,target.ownerAccountId)
    if(checked.personalPhoto&&!window.confirm(
      'Это личное фото, снятое вне задания. Дать владельцу задания доступ к фото и его приватным метаданным (включая описание и GPS, если они есть)?'
    ))return
    const grantId=await queueRecipientGrant(photo.photoId,target.ownerAccountId,
      target.id,checked.grantExpiresAtCap)
    await queueAssignmentSubmission(target.id,photo.photoId,grantId,
      checked.policyRevision)
    await flushRecipientGrants()
    await flushAssignmentOutbox()
    operations.value=await listAssignmentOperations()
    notice.value='Зашифрованный grant и отправка задания поставлены в очередь'
  })
}
async function submitMedia(media:StoredMedia):Promise<void>{
  await operate(async()=>{
    await awaitStableSubmissionSession()
    const target=selected.value
    if(!target||target.isOwner||media.state!=='synced'
      ||!['photo','video','audio'].includes(media.mediaType))
      throw Error('assignment.media_not_synced')
    if(contributorCheck.value?.accountId!==target.ownerAccountId
      ||!contributorCheck.value.confirmed)
      throw Error('Подтвердите отпечаток владельца задания')
    // Verify the freshly signed owner policy, local AEAD-decrypted
    // category/description/GPS, and exact recording binding before creating
    // ANY recipient key envelope; offline captures remain Local-First.
    const checked=await preflightAssignmentMediaGrant(
      target.id,media.mediaId,target.ownerAccountId)
    if(!window.confirm(
      (media.capture?'Эта запись была создана для задания. ':'Это личный файл вне задания. ')
      +'Передать владельцу задания E2EE-ключ всего '
      +(media.mediaType==='video'?'видео'
        :media.mediaType==='audio'?'аудио':'фото P2 MediaFile')
      +', включая исходное имя и приватные метаданные? '
      +(media.mediaType==='photo'
        ?(media.capture
          ?'Подпись подтверждает заявление приложения о съёмке, но НЕ аппаратную подлинность камеры, времени или GPS. '
          :'Это подтверждает отправку импортированного файла, но НЕ факт съёмки по заданию. '):'')
      +'Отзыв не удалит уже скачанные копии.'
    ))return
    const grantId=await queueMediaRecipientGrant(media.mediaId,target.ownerAccountId,
      target.id,checked.grantExpiresAtCap)
    await queueAssignmentMediaSubmission(target.id,media.mediaId,grantId)
    await flushMediaGrants()
    await flushAssignmentOutbox()
    operations.value=await listAssignmentOperations()
    notice.value='Подписанный media-grant и отправка сохранены в очереди. Прогресс изменится только после серверного подтверждения.'
  })
}
const curatorAccount=ref('')
function confirmedReport(mediaId:string):boolean{
  return operations.value.some(op=>{
    if(op.kind!=='media-submit'||op.state!=='sent')return false
    try{const p=JSON.parse(op.contract);return p.assignmentId===selectedId.value&&p.mediaId===mediaId}catch{return false}
  })
}
async function shareReportWithCurator(media:StoredMedia,previewOnly=false):Promise<void>{
  await operate(async()=>{
    const target=selected.value,id=curatorAccount.value.trim().toLowerCase()
    if(!target||target.memberRole!=='contributor'||!confirmedReport(media.mediaId))throw Error('assignment.confirmed_report_required')
    const session=activeSession.value
    const peer=await inspectPeer(id)
    if(!peer.confirmed)throw Error('assignment.curator_pin_required')
    if(!window.confirm(t(previewOnly?'Передать куратору только превью 80×80 без оригинала?':'Передать куратору оригинал отчёта, включая приватные метаданные?')))return
    if(session!==activeSession.value||target.id!==selectedId.value)return
    const grant=await queueContributorCuratorGrant(target.id,media.mediaId,id,previewOnly)
    await flushMediaGrants()
    const row=(await listOutgoingMediaGrants()).find(x=>x.id===grant)
    if(session!==activeSession.value||target.id!==selectedId.value)return
    if(row?.state==='sent')notice.value=t('Доступ к отчёту подтверждён сервером.')
    else if(row?.state==='conflict')throw Error(row.lastError??'assignment.curator_grant_denied')
    else notice.value=t('Разрешение ожидает подтверждения сервера.')
  })
}
async function loadReportReviews(entry:AssignmentMediaSubmission):Promise<void>{
  await operate(async()=>{
    const target=selected.value,session=activeSession.value,epoch=activationEpoch
    if(!target?.isOwner||!verifiedMediaReceipts.value[entry.submissionId])throw Error('assignment.receipt_unverified')
    const reviews=await listOwnerReportReviews(target.id,entry)
    if(!assignmentTabActive||activationEpoch!==epoch||activeSession.value!==session||selectedId.value!==target.id)return
    ownerReportReviews.value={...ownerReportReviews.value,[entry.submissionId]:reviews}
  })
}
async function openMediaSubmission(grantId:string):Promise<void>{
  await operate(async()=>{
    // The owner must have independently pinned the contributor fingerprint.
    const epoch=activationEpoch,identity=activeSession.value,id=selectedId.value
    const result=await readReceivedMediaGrant(grantId)
    if(!assignmentTabActive||activationEpoch!==epoch||activeSession.value!==identity||selectedId.value!==id)return
    cleanPreview()
    previewUrl.value=URL.createObjectURL(result.blob)
    previewMime.value=result.metadata.mime
    previewPrivate.value=result.metadata
    notice.value='Фото/видео/аудио и приватные метаданные расшифрованы на устройстве'
  })
}
async function openSubmission(grantId:string):Promise<void>{
  await operate(async()=>{
    const epoch=activationEpoch,identity=activeSession.value,id=selectedId.value
    const [blob,metadata]=await Promise.all([
      readReceivedPhoto(grantId),readReceivedPhotoMetadata(grantId),
    ]) // both assets independently verify pinned owner + DEK + active ACL
    if(!assignmentTabActive||activationEpoch!==epoch||activeSession.value!==identity||selectedId.value!==id)return
    cleanPreview()
    previewUrl.value=URL.createObjectURL(blob)
    previewMime.value='image/jpeg'
    previewPrivate.value=metadata
    notice.value='Фотография расшифрована только на этом устройстве'
  })
}
watch(()=>selected.value?.policyRevision,(version)=>{
  const chosen=selected.value
  if(!chosen?.isOwner||version===undefined
    ||version===ownerFormPolicyRevision.value)return
  if(!ownerFormTouched.value)populateOwnerPolicyForm(chosen)
  else error.value='Новые подписанные правила получены. Сохраните свои заметки отдельно, закройте задание и откройте заново — устаревшие правки не будут подписаны.'
})
watch(activeSession,(next,previous)=>{
  // Online reauthentication refreshes Session by replacing the object, even
  // when account/device keys are unchanged. Only an identity boundary may
  // clear selection, decrypted previews and peer confirmation state.
  const identityChanged=!next||!previous
    ||next.accountId!==previous.accountId
    ||next.deviceId!==previous.deviceId
    ||next.pkg.accountSpki!==previous.pkg.accountSpki
    ||next.pkg.revision!==previous.pkg.revision
  if(identityChanged)resetSensitive()
  if(assignmentTabActive)void refresh()
})
watch(assignmentCreationStatusVersion,()=>{if(assignmentTabActive)void refresh()})
watch(settingsOpen,open=>{if(open)void refreshUsage()})
watch(workOpen,open=>{if(open&&selected.value?.isOwner)void loadSubmissions()})
let assignmentTabMounted=false
let tabScrollRestore:ReturnType<typeof beginDockScrollRestore>|undefined
onBeforeRouteLeave(()=>{
  // Do not suspend a live signing/confirmation operation. The user can
  // switch immediately once it settles; a PIN lock still tears down the host.
  if(busy.value&&dockTabMemory.valid(tabMemoryLease)){notice.value='Дождитесь завершения операции.';return false}
  dockTabMemory.save(tabMemoryLease,'assignments',{filter:filters.value,sorting:sorting.value,search:search.value,
    showSearch:showSearch.value,detailId:activeSheet.value==='detail'?selectedId.value:null,scrollTop:dockScrollTop()})
})
function resumeAssignments():void{
  assignmentTabActive=true
  assignmentTabMounted=true
  attachAssignmentHeader()
  startAssignmentRefresh()
  const epoch=activationEpoch
  const saved=dockTabMemory.read(tabMemoryLease,'assignments'),identity=activeSession.value
  if(saved){filters.value=saved.filter;sorting.value=saved.sorting;search.value=saved.search;showSearch.value=saved.showSearch}
  if(saved)tabScrollRestore=beginDockScrollRestore(saved.scrollTop,()=>assignmentTabMounted&&dockTabMemory.valid(tabMemoryLease)&&sameSessionDevice(identity,activeSession.value))
  void refresh().then(async()=>{
    if(!saved||epoch!==activationEpoch||!dockTabMemory.valid(tabMemoryLease)||!assignmentTabMounted||!sameSessionDevice(identity,activeSession.value))return
    // A fresh explicit assignment link wins over a suspended detail.
    if(!selectedId.value&&!route.query.assignmentId&&!route.query.created&&saved.detailId&&assignments.value.some(row=>row.id===saved.detailId))choose(saved.detailId)
    await nextTick()
    if(epoch===activationEpoch&&dockTabMemory.valid(tabMemoryLease)&&assignmentTabMounted&&sameSessionDevice(identity,activeSession.value))tabScrollRestore?.finish()
  })
}
function suspendAssignments():void{
  if(!assignmentTabActive)return
  assignmentTabActive=false;assignmentTabMounted=false;activationEpoch++
  tabScrollRestore?.cancel();tabScrollRestore=undefined
  detachAssignmentHeader()
  stopAssignmentRefresh()
  currentRefresh=null;refreshRequested=false;syncing.value=false
  // Retain the list component and its controls, not decrypted assignment
  // records, participant receipts, grants, confirmation forms or media URLs.
  resetSensitive();populateOwnerPolicyForm(undefined)
  recipientId.value='';checkAgreed.value=false;incomingAgreed.value=false
  error.value='';notice.value='';loadingMorePhotos.value=false;loadingMoreMedia.value=false
}
onMounted(resumeAssignments)
onActivated(()=>{if(!assignmentTabActive)resumeAssignments()})
onDeactivated(suspendAssignments)
onBeforeUnmount(suspendAssignments)
</script>

<template>
<section ref="assignmentPage" class="approved-assignments content-inner" data-testid="assignments-page">
<div class="page-heading native-counters"><div class="task-counters" :aria-label="t('Статистика заданий')"><div><strong>{{count}}</strong><small>{{ t('Всего') }}</small></div><div><strong>{{activeCount}}</strong><small>{{ t('Активных') }}</small></div><div><strong>{{finishedCount}}</strong><small>{{ t('Готово') }}</small></div></div></div>
<nav class="list-tabs" role="tablist" :aria-label="t('Фильтр заданий')"><button v-for="item in [{id:'active',label:'Активные'},{id:'finished',label:'Архив'},{id:'all',label:'Все'}] as const" :key="item.id" role="tab" :aria-selected="filters===item.id" :class="{selected:filters===item.id}" type="button" @click="filters=item.id">{{ t(item.label) }}</button></nav>
<label v-if="showSearch" class="search-box"><input type="search" id="task-search" v-model="search" :aria-label="t('Поиск заданий')" :placeholder="t('Поиск по заданиям')" autocomplete="off"></label>
<div v-if="!activeSession" class="empty-state"><RouterLink to="/welcome">{{ t('Создать или восстановить аккаунт') }}</RouterLink></div>
<div v-else id="task-list" class="task-list" aria-live="polite">
<article v-for="assignment in visible" :key="assignment.id" class="task-card" @click="onAssignmentCardClick($event,assignment.id)" :class="{'task-compact':listMode==='compact'}" :data-testid="'assignment-card-'+assignment.id">
<div class="task-card-top"><span class="task-avatar"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 7h2M14 7h2M9 11h2M14 11h2M9 15h2M14 15h2M10 21v-4h4v4"/></svg></span><button type="button" class="task-title" aria-haspopup="dialog" @click="openAssignmentMenu(assignment.id,$event.currentTarget)"><strong>{{assignment.data?.title||t('Зашифрованное задание')}}</strong><span class="task-subline"><span class="task-state" :class="{done:assignment.state==='finished',planned:assignment.startsAt>Date.now()}">{{assignment.localState==='conflict'?t('Не принято'):assignment.localState==='retry'?t('Повтор отправки'):assignment.localState==='queued'?t('В очереди'):assignment.state==='finished'?t('Завершено'):assignment.startsAt>Date.now()?t('Запланировано'):t('В работе')}}</span><span class="task-members"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M17 6a3 3 0 0 1 0 6m1 5a5 5 0 0 1 3 4"/></svg>{{assignment.isOwner?t('Владелец'):assignment.memberRole==='curator'?t('Куратор'):assignment.memberRole==='viewer'?t('Наблюдатель'):assignment.memberRole==='contributor'?t('Исполнитель'):t('Роль не подтверждена')}}</span><span v-if="assignmentTeamName(assignment)" class="task-team">{{assignmentTeamName(assignment)}}</span></span></button><button type="button" class="task-more" :aria-label="t('Действия: ')+(assignment.data?.title||assignment.id)" aria-haspopup="dialog" @click="openAssignmentMenu(assignment.id,$event.currentTarget)">•••</button></div>
<p class="task-description">{{assignment.data?.instructions}}</p>
<div class="task-dates">
  <div><small>{{ t('Начало') }}</small><strong>{{dateText(assignment.startsAt)}}</strong></div>
  <div><small>{{assignment.endsAt===null&&effectiveEnd(assignment)!==null?t('По автоудалению'):t('Окончание')}}</small><strong>{{dateText(effectiveEnd(assignment))}}</strong></div>
  <div><small>{{ t('Длительность') }}</small><strong>{{duration(assignment)}}</strong></div>
</div>
<div v-if="assignment.filesAccessUntil||assignment.assignmentAccessUntil" class="task-expiry"><span v-if="assignment.filesAccessUntil" class="expiry-chip"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>{{ t('Файлы:') }} {{dateText(assignment.filesAccessUntil)}}</span><span v-if="assignment.assignmentAccessUntil" class="expiry-chip danger"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg>{{ t('Задание:') }} {{dateText(assignment.assignmentAccessUntil)}}</span></div>
<div class="media-summary"><strong>{{ t('Материалы') }}</strong><b v-if="progressPercentage(assignment)!==null">{{progressPercentage(assignment)}}%</b></div>
<div v-if="listMode==='expanded'" class="media-list" data-testid="assignment-media-summary"><div v-for="media in visibleMedia(assignment)" :key="media.kind" class="media-item" :data-testid="'assignment-media-'+media.kind"><div class="media-head"><svg viewBox="0 0 24 24" aria-hidden="true"><template v-if="media.kind==='photo'"><path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="14" r="4"/></template><template v-else-if="media.kind==='video'"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/></template><template v-else><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/><rect x="9" y="2" width="6" height="13" rx="3"/></template></svg><span class="media-name">{{ t(media.label) }}</span><strong class="media-value">{{media.count??'—'}}<em v-if="media.goal!==null"> / {{media.goal}}</em></strong></div><div v-if="media.goal!==null&&media.count!==null" class="media-mini-track" role="progressbar" :aria-label="t(media.label)" :aria-valuenow="Math.min(media.count,media.goal)" :aria-valuemax="media.goal"><i :style="{width:Math.min(100,media.count/media.goal*100)+'%'}"></i></div></div></div>
<template v-if="progressPercentage(assignment)!==null"><div class="task-total"><span>{{ t('Выполнено по целям') }}</span><strong>{{visibleMedia(assignment).filter(m=>m.goal!==null).reduce((n,m)=>n+Math.min(m.count??0,m.goal!),0)}} <span>/ {{visibleMedia(assignment).reduce((n,m)=>n+(m.goal??0),0)}}</span></strong></div><div class="task-track" role="progressbar" :aria-label="t('Общий прогресс')" :aria-valuenow="progressPercentage(assignment)??undefined" aria-valuemin="0" aria-valuemax="100"><i :style="{width:progressPercentage(assignment)+'%'}"></i></div></template>
<div v-if="canOpenCamera(assignment)||canOpenBrowser(assignment)" class="task-actions">
  <RouterLink v-if="canOpenCamera(assignment)" class="primary" :to="{path:'/camera',query:{assignmentId:assignment.id}}" :data-testid="'assignment-capture-'+assignment.id">
    <template v-if="assignment.allowedMedia.length===1&&assignment.allowedMedia[0]==='audio'">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></svg>{{ t('Записать') }}
    </template>
    <template v-else>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="14" r="4"/></svg>{{ t('Снимать') }}
    </template>
  </RouterLink>
  <RouterLink v-if="canOpenBrowser(assignment)" :to="{path:'/browser',query:{assignmentId:assignment.id}}" :data-testid="'assignment-browser-'+assignment.id">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h5l3 3h8v13H3z"/></svg>Browser
  </RouterLink>
</div>
</article>
<div v-if="!visible.length" class="empty-state">{{ t('Задания не найдены') }}</div>
</div>
<div v-if="settingsOpen" class="dialog-overlay" @keydown.esc.stop="settingsOpen=false" @click.self="settingsOpen=false"><section class="dialog-sheet" data-assignment-sheet="settings" tabindex="-1" role="dialog" aria-modal="true" :aria-label="t('Настройки заданий')" @keydown="onDialogKeydown"><div class="dialog-heading"><strong>{{ t('Настройки заданий') }}</strong><button type="button" :aria-label="t('Закрыть')" @click="settingsOpen=false">✕</button></div><div class="dialog-content"><label class="dialog-select">{{ t('Вид списка') }}<select v-model="listMode" data-testid="assignment-list-mode"><option value="compact">{{ t('Компактный') }}</option><option value="expanded">{{ t('Расширенный') }}</option></select></label><label class="dialog-select">{{ t('Сортировка') }}<select v-model="sorting" id="sort-select"><option value="created">{{ t('Дата создания') }}</option><option value="files">{{ t('Количество материалов') }}</option><option value="deadline">{{ t('Дата завершения') }}</option></select></label><p v-if="monthlyUsage" class="dialog-note">{{ t('Заданий за месяц:') }} {{monthlyUsage.used}} / {{monthlyUsage.limit??t('без ограничений')}} · {{assignmentMonthlyPlanLabel(monthlyUsage.planId)}}</p></div></section></div>
<div v-if="selected&&menuOpen" class="dialog-overlay" @click.self="choose('')" @keydown.esc.stop="choose('')">
  <section class="dialog-sheet" data-assignment-sheet="menu" tabindex="-1" role="dialog" aria-modal="true" :aria-label="selected.data?.title||t('Действия с заданием')" @keydown="onDialogKeydown">
    <div class="dialog-heading"><strong>{{selected.data?.title||t('Задание')}}</strong><button type="button" :aria-label="t('Закрыть')" @click="choose('')">✕</button></div>
    <div class="dialog-content">
      <RouterLink v-if="canOpenCamera(selected)" :to="{path:'/camera',query:{assignmentId:selected.id}}" data-testid="assignment-menu-capture">{{ t('Снимать') }}</RouterLink>
      <button v-else type="button" disabled>{{ t('Снимать') }}</button>
      <RouterLink v-if="assignmentFilesAvailable(selected)" :to="{path:'/browser',query:{assignmentId:selected.id}}" data-testid="assignment-menu-files">{{ t('Смотреть файлы') }}</RouterLink>
      <button v-else type="button" disabled>{{ t('Смотреть файлы') }}</button>
      <RouterLink v-if="selected.isOwner&&selected.state==='active'&&!['queued','retry','conflict'].includes(selected.localState??'')&&!pendingStateChange" :to="{name:'assignment-edit',params:{assignmentId:selected.id}}" data-testid="edit-assignment-from-menu">{{ t('Редактировать') }}</RouterLink>
      <button v-else type="button" disabled>{{ t('Редактировать') }}</button>
      <button type="button" data-testid="assignment-menu-archive" :disabled="!canChangeSelectedState()" @click="archiveFromMenu">{{selected.state==='finished'?t('Возобновить'):t('В архив')}}</button>
      <button class="assignment-menu-details" type="button" @click="menuOpen=false">{{ t('Открыть задание') }}</button>
      <p v-if="pendingStateChange" role="status" class="dialog-note">{{ t('Изменение состояния ожидает подтверждения сервера.') }}</p>
      <p v-if="error" role="alert" class="dialog-note">{{ t(error) }}</p>
    </div>
  </section>
</div>
<div v-if="selected&&!workOpen&&!menuOpen" class="dialog-overlay" @keydown.esc.stop="choose('')" @click.self="choose('')">
  <section class="dialog-sheet" data-assignment-sheet="detail" tabindex="-1" role="dialog" aria-modal="true" :aria-label="selected.data?.title||t('Задание')" @keydown="onDialogKeydown">
    <div class="dialog-heading">
      <strong>{{selected.data?.title||t('Задание')}}</strong>
      <button type="button" :aria-label="t('Закрыть')" @click="choose('')">✕</button>
    </div>
    <div class="dialog-content">
      <div class="dialog-note">
        <strong>{{selected.data?.title}}</strong>
        <p>{{selected.data?.instructions}}</p>
        <div class="dialog-rule">{{ t('Начало:') }} {{dateText(selected.startsAt)}} · {{ t('Завершение:') }} {{dateText(effectiveEnd(selected))}}</div>
        <div v-if="selected.filesAccessUntil" class="dialog-rule">{{ t('Закрытие доступа к файлам:') }} {{dateText(selected.filesAccessUntil)}}</div>
        <div v-if="selected.assignmentAccessUntil" class="dialog-rule">{{ t('Закрытие доступа к заданию:') }} {{dateText(selected.assignmentAccessUntil)}}</div>
        <div v-for="media in visibleMedia(selected)" :key="media.kind" class="dialog-rule">{{ t(media.label) }}: {{media.count??'—'}}{{media.goal===null?'':' / '+media.goal}}</div>
      </div>
      <RouterLink v-if="canOpenBrowser(selected)" :to="{path:'/browser',query:{assignmentId:selected.id}}">{{ t('Открыть Browser') }}</RouterLink>
      <RouterLink v-if="selected.isOwner" :to="{name:'assignment-edit',params:{assignmentId:selected.id}}" data-testid="open-fieldwork-editor">{{ t('Редактировать задание') }}</RouterLink>
      <button type="button" @click="workOpen=true">{{ t('Участники и материалы') }}</button>
      <button v-if="selected.isOwner&&selected.data" type="button" :disabled="busy" @click="duplicateAssignment">{{ t('Дублировать') }}</button>
    </div>
  </section>
</div>
<template v-if="activeSession">
      <div v-if="selected&&workOpen" class="dialog-overlay" @keydown.esc.stop="choose('')"><section class="dialog-sheet" data-assignment-sheet="work" tabindex="-1" role="dialog" aria-modal="true" :aria-label="selected.data?.title||t('Участники и материалы')" @keydown="onDialogKeydown"><div class="dialog-content assignment-detail">
        <div class="assignment-detail-title">
          <h2>{{ selected.data?.title||t('Зашифрованное задание') }}</h2>
          <button type="button" @click="choose('')">{{ t('Закрыть') }}</button>
        </div>
        <p v-if="canOpenCamera(selected)">
          <RouterLink :to="{path:'/camera',query:{assignmentId:selected.id}}">{{ t('Снимать по заданию') }}</RouterLink>
        </p>
        <p v-if="selected.data" class="muted">{{ selected.data.instructions }}</p>
        <div v-if="selected.data&&selected.data.version!==1" class="assignment-private-media-instructions"
          data-testid="assignment-private-media-instructions">
          <p v-if="selected.data.photoInstructions" class="muted">
            <strong>{{ t('Инструкции для фото:') }}</strong> {{ selected.data.photoInstructions }}
          </p>
          <p v-if="selected.allowedMedia.includes('video')&&selected.data.videoInstructions"
            class="muted"><strong>{{ t('Инструкции для видео:') }}</strong> {{ selected.data.videoInstructions }}</p>
          <p v-if="selected.allowedMedia.includes('audio')&&selected.data.audioInstructions"
            class="muted"><strong>{{ t('Инструкции для аудио:') }}</strong> {{ selected.data.audioInstructions }}</p>
        </div>
        <p><code>{{ selected.id }}</code></p>
        <p class="muted">{{ t('Разрешённые типы:') }} {{ selected.allowedMedia.join(', ') }} · {{ selected.goal===null?t('Без цели по фото'):t('Фото: цель ')+selected.goal }} · {{ selected.isOwner?t('Владелец'):selected.memberRole==='curator'?t('Куратор'):selected.memberRole==='viewer'?t('Наблюдатель'):selected.memberRole==='contributor'?t('Исполнитель'):t('Роль не подтверждена') }}</p>
        <p class="muted">{{ t('Цели для прогресса: Видео —') }} {{ selected.videoGoal??t('не задана') }}, {{ t('Аудио —') }} {{ selected.audioGoal??t('не задана') }}. {{ t('Цели не ограничивают отправку файлов.') }}</p>
        <p class="muted">
          Подписанные требования: категория {{ selected.requirements.requiredCategory?t('обязательна'):t('необязательна') }};
          описание минимум {{ selected.requirements.descriptionMinLength }} символов;
          GPS {{ selected.requirements.requiredGps?t('обязателен'):t('необязателен') }}.
        </p>
        <p v-if="selected.allowedMedia.includes('video')" class="muted" data-testid="assignment-video-requirements">
          Видео: категория {{ selected.videoRequirements.requiredCategory?t('обязательна'):t('необязательна') }},
          описание минимум {{ selected.videoRequirements.descriptionMinLength }} символов,
          GPS {{ selected.videoRequirements.requiredGps?t('обязателен'):t('необязателен') }}.
        </p>
        <p v-if="selected.allowedMedia.includes('audio')" class="muted" data-testid="assignment-audio-requirements">
          Аудио: категория {{ selected.audioRequirements.requiredCategory?t('обязательна'):t('необязательна') }},
          описание минимум {{ selected.audioRequirements.descriptionMinLength }} символов,
          GPS {{ selected.audioRequirements.requiredGps?t('обязателен'):t('необязателен') }}.
        </p>
        <p v-for="item in [
          {name:'Фото',allowed:selected.allowedMedia.includes('photo'),rules:selected.photoAdvanced},
          {name:'Видео',allowed:selected.allowedMedia.includes('video'),rules:selected.videoAdvanced},
          {name:'Аудио',allowed:selected.allowedMedia.includes('audio'),rules:selected.audioAdvanced},
        ]" :key="item.name" v-show="item.allowed" class="muted">
          {{ item.name }} — допустимые категории: {{ item.rules.allowedCategories.join(', ')||t('любые') }};
          обязательные теги: {{ item.rules.requiredTags.join(', ')||t('нет') }}.
        </p>
        <p v-if="selected.confirmedPhotos!==null" class="muted">
          Подтверждено сервером: Фото {{ selected.confirmedPhotos }}
          <template v-if="selected.goal!==null"> / {{ selected.goal }}</template>
          <template v-if="progressPercentage(selected)!==null">
            · Общий прогресс {{ progressPercentage(selected) }}%
          </template>
        </p>
        <p v-if="selected.confirmedVideos!==null&&selected.confirmedAudio!==null"
          class="muted" data-testid="assignment-media-counts">
          Видео: {{ selected.confirmedVideos }}{{ selected.videoGoal===null?'':' / '+selected.videoGoal }} · Аудио: {{ selected.confirmedAudio }}{{ selected.audioGoal===null?'':' / '+selected.audioGoal }}
          (только при действующих E2EE-разрешениях)
        </p>
        <p v-if="pendingReceiptCount(selected.id)>0" class="muted">
          Локально ожидают отправки: {{ pendingReceiptCount(selected.id) }} · не включены в прогресс
        </p>

        <template v-if="selected.isOwner">
          <div class="assignment-toolbar">
            <RouterLink :to="{name:'assignment-edit',params:{assignmentId:selected.id}}"
              class="fieldwork-editor-link" data-testid="open-fieldwork-editor">{{ t('Редактировать задание') }}</RouterLink>
            <span class="muted">{{ t('Версия состояния:') }} {{ selected.revision }}</span>
            <span class="muted">{{ t('Версия правил:') }} {{ selected.policyRevision }}</span>
            <button v-if="selected.state==='active'" type="button"
              :disabled="busy||selected.localState==='queued'||pendingStateChange"
              @click="changeState('finish')">{{ t('Завершить задание') }}</button>
            <button v-else-if="selected.state==='finished'" type="button"
              :disabled="busy||pendingStateChange||(selected.blockAfterEnd&&selected.endsAt!==null&&selected.endsAt<=Date.now())"
              @click="changeState('resume')">{{ t('Возобновить задание') }}</button>
          </div>
          <p v-if="pendingStateChange" class="muted" role="status">{{ t('Подписанное изменение состояния или правил ожидает подтверждения сервера.') }}</p>
          <div v-if="selected.state==='active'" class="dialog-note"
            @input="ownerFormTouched=true" @change="ownerFormTouched=true">
            <h3>{{ t('Подписанные правила съёмки') }}</h3>
            <label class="checkline"><input id="assignment-allow-photo" v-model="editedAllowPhoto" type="checkbox">{{ t('Фото') }}</label>
            <template v-if="editedAllowPhoto">
            <label for="assignment-edited-goal">{{ t('Цель по фото (пусто — без цели)') }}</label>
            <input id="assignment-edited-goal" v-model="editedGoal" type="number" min="1" max="9999" :placeholder="t('Без цели')">
            <label class="checkline">
              <input id="assignment-category-required" v-model="editedRequiredCategory" type="checkbox">
              Категория обязательна
            </label>
            <label for="assignment-description-min">{{ t('Описание: минимум символов (0 — необязательно)') }}</label>
            <input id="assignment-description-min" v-model="editedDescriptionMin"
              type="number" min="0" max="4000">
            <label class="checkline">
              <input id="assignment-gps-required" v-model="editedRequiredGps" type="checkbox">
              GPS обязателен
            </label>
            <label for="assignment-photo-allowed">{{ t('Фото · допустимые категории (через запятую; пусто — любые)') }}</label>
            <textarea id="assignment-photo-allowed" v-model="editedPhotoAllowed" rows="2" maxlength="1500"/>
            <label for="assignment-photo-required-tags">{{ t('Фото · обязательные теги (через запятую; пусто — нет)') }}</label>
            <textarea id="assignment-photo-required-tags" v-model="editedPhotoTags" rows="2" maxlength="600"/>
            </template>
            <label class="checkline">
              <input id="assignment-allow-video" v-model="editedAllowVideo" type="checkbox">
              Разрешить видео (E2EE)
            </label>
            <label class="checkline">
              <input id="assignment-allow-audio" v-model="editedAllowAudio" type="checkbox">
              Разрешить аудио (E2EE)
            </label>
            <label v-if="editedAllowVideo" for="assignment-video-goal">{{ t('Цель по видео (1–999, пусто — без цели)') }}</label>
            <input v-if="editedAllowVideo" id="assignment-video-goal" v-model="editedVideoGoal"
              type="number" min="1" max="999" step="1" :placeholder="t('Без цели')">
            <label v-if="editedAllowAudio" for="assignment-audio-goal">{{ t('Цель по аудио (1–999, пусто — без цели)') }}</label>
            <input v-if="editedAllowAudio" id="assignment-audio-goal" v-model="editedAudioGoal"
              type="number" min="1" max="999" step="1" :placeholder="t('Без цели')">
            <div v-if="editedAllowVideo" class="dialog-note">
              <h4>{{ t('Обязательные приватные поля видео') }}</h4>
              <label class="checkline"><input id="assignment-video-required-category"
                v-model="editedVideoReqCategory" type="checkbox">{{ t('Категория обязательна') }}</label>
              <label for="assignment-video-description-min">{{ t('Описание: минимум символов (0 — необязательно)') }}</label>
              <input id="assignment-video-description-min" v-model="editedVideoReqDescription"
                type="number" min="0" max="4000" step="1">
              <label class="checkline"><input id="assignment-video-required-gps"
                v-model="editedVideoReqGps" type="checkbox">{{ t('GPS обязателен') }}</label>
              <label for="assignment-video-allowed">{{ t('Допустимые категории видео (через запятую)') }}</label>
              <textarea id="assignment-video-allowed" v-model="editedVideoAllowed" rows="2" maxlength="1500"/>
              <label for="assignment-video-required-tags">{{ t('Обязательные теги видео (через запятую)') }}</label>
              <textarea id="assignment-video-required-tags" v-model="editedVideoTags" rows="2" maxlength="600"/>
            </div>
            <div v-if="editedAllowAudio" class="dialog-note">
              <h4>{{ t('Обязательные приватные поля аудио') }}</h4>
              <label class="checkline"><input id="assignment-audio-required-category"
                v-model="editedAudioReqCategory" type="checkbox">{{ t('Категория обязательна') }}</label>
              <label for="assignment-audio-description-min">{{ t('Описание: минимум символов (0 — необязательно)') }}</label>
              <input id="assignment-audio-description-min" v-model="editedAudioReqDescription"
                type="number" min="0" max="4000" step="1">
              <label class="checkline"><input id="assignment-audio-required-gps"
                v-model="editedAudioReqGps" type="checkbox">{{ t('GPS обязателен') }}</label>
              <label for="assignment-audio-allowed">{{ t('Допустимые категории аудио (через запятую)') }}</label>
              <textarea id="assignment-audio-allowed" v-model="editedAudioAllowed" rows="2" maxlength="1500"/>
              <label for="assignment-audio-required-tags">{{ t('Обязательные теги аудио (через запятую)') }}</label>
              <textarea id="assignment-audio-required-tags" v-model="editedAudioTags" rows="2" maxlength="600"/>
            </div>
            <p class="muted">{{ t('Цели — только для подсчёта подтверждённого прогресса. При отключении типа его цель и требования сбрасываются в следующей подписанной версии.') }}</p>
            <button type="button"
              :disabled="busy||selected.localState==='queued'||pendingStateChange"
              @click="changeGoal">{{ t('Подписать новые правила') }}</button>
            <p class="muted">{{ t('Допустимые категории и обязательные названия тегов — открытая часть подписанной политики и видны серверу. Фактически выбранная категория, применённые теги, описание и GPS шифруются на устройстве. Это проверка клиента, а не независимое подтверждение происхождения файла или GPS.') }}</p>
          </div>
          <p v-if="pendingPolicyChange" class="muted">{{ t('Новая версия правил находится в локальной очереди. Старые снимки сохраняют исходную подписанную политику.') }}</p>
          <p class="muted">{{ t('Завершение прекращает новые отправки в задание и съёмку после закрытия, но не удаляет личные фотографии участников и выданные ранее разрешения.') }}</p>
          <h3>{{ t('Участники') }}</h3>
          <label for="assignment-recipient-id">{{ t('ID аккаунта исполнителя') }}</label>
          <input id="assignment-recipient-id" v-model="recipientId" autocomplete="off" spellcheck="false" :placeholder="t('UUID аккаунта')">
          <button type="button" :disabled="busy||!recipientId" @click="inspectRecipient">{{ t('Проверить ключ исполнителя') }}</button>
          <div v-if="ownerCheck" id="assignment-contributor-key-verification" class="fingerprint-panel">
            <strong>{{ t('Отпечаток исполнителя') }}</strong>
            <code>{{ ownerCheck.fingerprint }}</code>
            <template v-if="!ownerCheck.confirmed">
              <p class="muted">{{ t('Сверьте отпечаток через независимый канал. Подпись из серверного каталога не заменяет независимую проверку.') }}</p>
              <label class="checkline"><input v-model="checkAgreed" type="checkbox"> {{ t('Я сверил отпечаток исполнителя') }}</label>
              <button type="button" :disabled="busy||!checkAgreed" @click="approveRecipient">{{ t('Подтвердить исполнителя') }}</button>
            </template>
            <p v-else class="toast">{{ t('Ключ подтверждён') }}</p>
          </div>
          <button v-if="ownerCheck?.confirmed" type="button" :disabled="busy||selected.localState==='queued'" @click="invite">{{ t('Пригласить исполнителя') }}</button>
          <h3>{{ t('Подтверждённые материалы') }}</h3>
          <button type="button" :disabled="busy" @click="loadSubmissions">{{ t('Обновить материалы') }}</button>
          <p v-if="!submissions.length&&!mediaSubmissions.length" class="muted">{{ t('Нет подтверждённых отправок или доступа по E2EE grant.') }}</p>
          <div v-for="entry in submissions" :key="entry.submissionId" class="photo-row">
            <div>
              <strong>{{ assignmentFileName(selected.id,entry.assignmentFileNumber,'.jpg')||entry.photoId.slice(0,8) }}</strong>
              <small>{{ verifiedPhotoReceipts[entry.submissionId]?t('Подпись отправки проверена'):t('Подпись отправки не проверена') }}</small>
              <small>{{ t('Автор:') }} {{ entry.contributorAccountId.slice(0,8) }}</small>
            </div>
            <button v-if="!verifiedPhotoReceipts[entry.submissionId]" type="button" :disabled="busy" @click="inspectContributorReceipt(entry.contributorAccountId)">{{ t('Сверить ключ автора') }}</button>
            <button type="button" :disabled="busy" @click="openSubmission(entry.photoGrantId)">{{ t('Просмотр') }}</button>
          </div>
          <button v-if="photoNextCursor" type="button"
            :disabled="busy||loadingMorePhotos" @click="loadMorePhotoSubmissions">
            {{ loadingMorePhotos?t('Загрузка фотографий…'):t('Загрузить ещё фотографии') }}
          </button>
          <div v-for="entry in mediaSubmissions" :key="entry.submissionId" class="photo-row" data-testid="assignment-media-submission">
            <div>
              <strong>{{ entry.mediaType==='video'?t('Видео'):entry.mediaType==='photo'?t('Фото P2'):t('Аудио') }} · {{ assignmentFileName(selected.id,entry.assignmentFileNumber)||entry.mediaId.slice(0,8) }}</strong>
              <small>{{ entry.capturedInAssignment?t('Заявлена запись по заданию (не доказательство камеры)'):t('Личный файл · передан вручную') }}</small>
              <small>{{ verifiedMediaReceipts[entry.submissionId]?t('Подпись согласия исполнителя проверена'):t('Подпись согласия исполнителя не проверена') }}</small>
              <small>{{ t('Автор:') }} {{ entry.contributorAccountId.slice(0,8) }}</small>
              <small v-for="review in ownerReportReviews[entry.submissionId]||[]" :key="review.grantId" data-testid="owner-report-review">{{review.reviewerAccountId.slice(0,8)}} · {{t(review.previewOnly?'Превью 80×80':'Оригинал')}} · {{t(review.decision==='approved'?'Принято куратором':'На доработку')}}</small>
              <small v-if="ownerReportReviews[entry.submissionId]?.length===0">{{t('Нет действующих решений куратора')}}</small>
            </div>
            <button v-if="verifiedMediaReceipts[entry.submissionId]" type="button" :disabled="busy" @click="loadReportReviews(entry)" data-testid="owner-report-reviews">{{t('Решения кураторов')}}</button>
            <button v-if="!verifiedMediaReceipts[entry.submissionId]" type="button" :disabled="busy" @click="inspectContributorReceipt(entry.contributorAccountId)">{{ t('Сверить ключ автора') }}</button>
            <button type="button" :disabled="busy" @click="openMediaSubmission(entry.mediaGrantId)">{{ t('Открыть медиа задания') }}</button>
          </div>
          <button v-if="mediaNextCursor" type="button"
            :disabled="busy||loadingMoreMedia" @click="loadMoreMediaSubmissions">
            {{ loadingMoreMedia?t('Загрузка материалов…'):t('Загрузить ещё материалы') }}
          </button>
        </template>

        <template v-else-if="selected.memberRole==='contributor'">
          <h3>{{ t('Исполнитель') }}</h3>
          <button v-if="invites.find(i=>i.assignmentId===selected?.id&&i.state==='accepted')"
            type="button" :disabled="busy" @click="inspectOwner(invites.find(i=>i.assignmentId===selected?.id&&i.state==='accepted')!)">
            Проверить ключ владельца
          </button>
          <h3>{{ t('Файлы · мои снимки') }}</h3>
          <p class="muted">{{ t('Перед передачей проверяются подпись правил, принадлежность фото заданию и обязательные поля. Подписанный E2EE grant даст владельцу задания возможность расшифровать и фото, и метаданные (включая описание и GPS, если указаны). Сервер их не видит. Для личного снимка потребуется отдельное подтверждение.') }}</p>
          <div v-for="photo in eligiblePhotos" :key="photo.key" class="photo-row">
            <div><strong>{{ photo.photoId.slice(0,8) }}</strong>
              <small>{{ photo.capture?t('Снято для этого задания'):t('Личный снимок · отдельная передача') }}</small>
              <small>{{ photo.state }}</small>
            </div>
            <button type="button" :disabled="busy||!contributorCheck?.confirmed" @click="submit(photo)">{{ t('Отправить в задание') }}</button>
          </div>
          <p v-if="!eligiblePhotos.length" class="muted">{{ t('Для этого задания нет подходящих синхронизированных фотографий.') }}</p>
          <template v-if="selected.allowedMedia.length">
            <h3>{{ t('Файлы P2 · фото, видео и аудио из Browser') }}</h3>
            <p class="muted">{{ t('Понадобится зашифрованный файл разрешённого типа. До E2EE-передачи проверяются подписанные требования задания к категории, описанию, GPS и тегам; фактические приватные значения серверу недоступны. Импортированное фото P2 считается личным файлом, отправленным участником; прямой JPEG из камеры получает отдельную подпись съёмки. Ни одна подпись не доказывает аппаратное происхождение или точность GPS.') }}</p>
            <label v-if="eligibleMedia.some(file=>confirmedReport(file.mediaId))">{{t('ID подтверждённого куратора')}}<input v-model="curatorAccount" autocomplete="off" data-testid="report-curator-account"></label>
            <div v-for="file in eligibleMedia" :key="file.key" class="photo-row">
              <div><strong>{{ file.mediaType==='video'?t('Видео'):file.mediaType==='photo'?t('Фото P2'):t('Аудио') }} · {{ file.mediaId.slice(0,8) }}</strong>
                <small>{{ file.capture?t('Снято по заданию · подписано'):t('Личный медиафайл · требуется согласие') }}</small>
                <small>{{ file.state }} · {{ file.plainBytes.toLocaleString(displayedLanguage) }} {{ t('байт') }}</small>
              </div>
              <button type="button" :disabled="busy||!contributorCheck?.confirmed"
                @click="submitMedia(file)">{{ t('Отправить медиа в задание') }}</button>
              <button v-if="confirmedReport(file.mediaId)" type="button" :disabled="busy||!curatorAccount.trim()||selected.viewMode!=='full'||!selected.allowShare" @click="shareReportWithCurator(file)" :data-testid="'share-report-curator-'+file.mediaId">{{t('Передать отчёт куратору')}}</button>
              <button v-if="confirmedReport(file.mediaId)" type="button" :disabled="busy||!curatorAccount.trim()||selected.viewMode==='none'||!selected.allowShare" @click="shareReportWithCurator(file,true)" :data-testid="'share-report-preview-curator-'+file.mediaId">{{t('Передать превью куратору')}}</button>
            </div>
            <p v-if="!eligibleMedia.length" class="muted">{{ t('Нет синхронизированных файлов разрешённого типа.') }}</p>
            <RouterLink v-if="selected.allowImport" to="/browser">{{ t('Импортировать фото, видео или аудио') }}</RouterLink>
            <p v-else class="muted">{{ t('Импорт запрещён правилами задания.') }}</p>
            <p><RouterLink :to="{path:'/camera',query:{assignmentId:selected.id}}">{{ t('Снять фото P2 или записать видео/аудио по заданию') }}</RouterLink></p>
          </template>
          <RouterLink :to="{path:'/camera',query:{assignmentId:selected.id}}">{{ t('Камера задания') }}</RouterLink>
        </template>
      </div></section></div>

      <div v-if="invites.some(i=>i.state==='pending')" class="dialog-note">
        <h2>{{ t('Приглашения') }}</h2>
        <div v-for="invitation in invites.filter(i=>i.state==='pending')" :key="invitation.inviteId" class="assignment-invite">
          <div><strong>{{ t('Задание') }} {{ invitation.assignmentId.slice(0,8) }}</strong>
            <p class="muted">{{ t('От') }} {{ invitation.ownerAccountId.slice(0,8) }} · {{ t(invitation.role==='curator'?'Куратор':invitation.role==='viewer'?'Наблюдатель':invitation.role==='contributor'?'Исполнитель':'Роль не подтверждена') }} · {{ t('до') }} {{ new Date(invitation.expiresAt).toLocaleString(displayedLanguage) }}</p>
          </div>
          <button type="button" :disabled="busy" @click="inspectOwner(invitation)">{{ t('Ключ владельца') }}</button>
          <button type="button" :disabled="busy||contributorCheck?.accountId!==invitation.ownerAccountId||!contributorCheck.confirmed" @click="accept(invitation)">{{ t('Принять задание') }}</button>
        </div>
      </div>
      <div v-if="removalNotices.length||cachedRemovalNotices.length||removalNoticesError"
        class="dialog-note" data-testid="assignment-removal-notices">
        <h2>{{ t('История участия') }}</h2>
        <p v-if="removalNoticesError" class="error-text" role="alert">
          Не удалось получить подписанные уведомления: {{ removalNoticesError }}
        </p>
        <div v-for="row in removalNotices" :key="row.notice.inviteId"
          class="assignment-invite" :data-testid="'assignment-removal-'+row.notice.inviteId">
          <template v-if="row.verified">
            <div>
              <strong>{{ t('Исключён владельцем') }}</strong>
              <p class="muted">{{ t('Задание') }} {{ row.notice.assignmentId.slice(0,8) }}
                · Подпись владельца проверена на этом устройстве</p>
            </div>
          </template>
          <template v-else>
            <div>
              <strong>{{ t('Непроверенное уведомление об участии') }}</strong>
              <p class="muted">{{ t('Подпись не подтверждена. Нельзя доверять статусу или считать это новым разрешением.') }}</p>
            </div>
            <button type="button" :disabled="busy" @click="inspectOwner(row.notice)">
              Сверить ключ владельца
            </button>
          </template>
        </div>
        <div v-for="row in cachedRemovalNotices" :key="'cached-'+row.proof.inviteId"
          class="assignment-invite"
          :data-testid="'assignment-offline-removal-'+row.proof.inviteId">
          <template v-if="row.verified">
            <div>
              <strong>{{ t('Исключён владельцем') }}</strong>
              <p class="muted">{{ t('Задание') }} {{ row.proof.assignmentId.slice(0,8) }}
                · Подпись исключения повторно проверена по ранее подтверждённому ключу владельца.
                Это сохранённая история, не новое подтверждение от сервера.</p>
            </div>
          </template>
          <template v-else>
            <div>
              <strong>{{ t('Сохранённое уведомление пока не проверено') }}</strong>
              <p class="muted">Нет подтверждённого локального ключа или подпись не совпала.
                Для актуального статуса потребуется защищённое подключение.</p>
            </div>
          </template>
        </div>
        <p class="muted">{{ t('Исключение закрывает будущий доступ по разрешениям задания. Уже расшифрованные офлайн-копии нельзя дистанционно отозвать.') }}</p>
      </div>

      <div v-if="contributorCheck" class="foundation-card fingerprint-panel">
        <strong>{{ t('Отпечаток владельца задания') }}</strong>
        <code>{{ contributorCheck.fingerprint }}</code>
        <template v-if="!contributorCheck.confirmed">
          <p class="muted">{{ t('Сверьте непосредственно с владельцем вне приложения.') }}</p>
          <label class="checkline"><input v-model="incomingAgreed" type="checkbox"> {{ t('Я сверил отпечаток владельца') }}</label>
          <button type="button" :disabled="busy||!incomingAgreed" @click="approveOwner">{{ t('Подтвердить владельца') }}</button>
        </template>
        <p v-else class="toast">{{ t('Владелец подтверждён') }}</p>
      </div>

      <div v-if="selectedOperations.length" class="dialog-note">
        <h2>{{ t('Состояние операций') }}</h2>
        <div v-for="op in selectedOperations" :key="op.id" class="photo-row">
          <div><strong>{{ op.kind }}</strong><small>{{ op.state }} · {{ new Date(op.createdAt).toLocaleString(displayedLanguage) }}</small></div>
          <small v-if="op.lastError" class="error-text">{{ op.lastError }}</small>
        </div>
      </div>

      <div v-if="previewUrl" class="dialog-note">
        <h2>{{ t('Расшифровано на устройстве') }}</h2>
        <img v-if="previewMime.startsWith('image/')" :src="previewUrl" class="decrypted-preview" alt="Полученная зашифрованная фотография">
        <video v-else-if="previewMime.startsWith('video/')" :src="previewUrl" class="decrypted-preview" controls playsinline preload="metadata"/>
        <audio v-else-if="previewMime.startsWith('audio/')" :src="previewUrl" controls preload="metadata"/>
        <div v-if="previewPrivate" class="muted" data-testid="assignment-decrypted-private-metadata">
          <p v-if="previewPrivate.category">{{ t('Категория:') }} {{ previewPrivate.category }}</p>
          <p v-if="previewPrivate.description">{{ t('Описание:') }} {{ previewPrivate.description }}</p>
          <p v-if="previewPrivate.tags?.length">{{ t('Теги:') }} {{ previewPrivate.tags.join(', ') }}</p>
          <p v-if="previewPrivate.gps">GPS: {{ formatGPS(previewPrivate.gps) }}</p>
          <small>{{ t('Приватные поля расшифрованы на устройстве по отдельному E2EE-разрешению.') }}</small>
        </div>
        <button type="button" @click="cleanPreview">{{ t('Закрыть') }}</button>
      </div>

      <p v-if="notice" role="status" class="toast">{{ t(notice) }}</p>
      <p v-if="error" role="alert" class="error-text">{{ t(error) }}</p>
    </template>
  </section>
</template>

<style scoped src="../ui/approved/assignments.css"></style>
