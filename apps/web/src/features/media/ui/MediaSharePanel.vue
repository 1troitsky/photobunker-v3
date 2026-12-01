<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {t} from '../../../ui/fieldwork/ui-language'
import {signedViewMode,signedShareAllowed,type AssignmentViewMode} from '../../assignments/domain/assignment-file-access'
import {assignmentEditScopes} from '../../assignments/application/assignment-edit-guard'
import {activeSession,reauthenticate} from '../../identity/application/session'
import {
  confirmPeer,ensureOwnExchangeKey,inspectPeer,
} from '../../sharing/key-directory'
import {
  attachMediaGrantLifecycle,flushMediaGrants,
  listOutgoingMediaGrants,listReceivedMediaGrants,
  queueMediaRecipientGrant,queueMediaSafeRecipientGrant,queueAssignmentPhotoPreview,queueAssignmentMemberMediaGrant,queueCloudMediaRecipientGrant,queueContributorCuratorGrant,
  readReceivedMediaGrant,revokeMediaGrant,parseMediaGrantContract,readOutgoingMediaReview,type MediaReviewDecision,
} from '../application/media-grants'
import type {
  ReceivedMediaGrant,OutgoingMediaGrant,
} from '../application/media-grants'
import {readCloudMediaGrantSource,type StoredMedia,type CloudMediaGrantSource} from '../application/media-outbox'
import {listSafeDerivativeCandidates} from '../application/safe-derivatives'
import type {SafeDerivativeCandidate} from '../application/safe-derivatives'
import {prepareContributorReviewSource} from '../application/public-card-contributor-source'
import type {ContributorReviewSource} from '../application/public-card-contributor-source'
import PublicCardConsentReview from './PublicCardConsentReview.vue'
import {
  emptyPreviewFields,loadFilePreviewDraft,queueFilePreviewDraft,
  flushFilePreviewDrafts,filePreviewDraftStatus,PREVIEW_FIELD_KEYS,
} from '../application/media-file-preview-policy'
import type {PreviewFields,PreviewField} from '../application/media-file-preview-policy'
import {
  queueEditorialLink,queueEditorialDetach,readEditorialLink,
  flushEditorialLinks,editorialLinkState,
} from '../application/safe-assignment-editorial'
import type {EditorialBinding} from '../application/safe-assignment-editorial'
import {
  listServerAssignments,verifySignedAssignmentPolicy,
} from '../../assignments/application/assignment-outbox'
import type {AssignmentListing} from '../../assignments/application/assignment-outbox'
import type {MediaMetadata} from '../domain/media-crypto'

const props=withDefaults(defineProps<{
  localMedia:StoredMedia[]
  selectedMediaId?:string|null
}>(),{selectedMediaId:null})
const emit=defineEmits<{
  openMedia:[blob:Blob,metadata:MediaMetadata]
}>()
const recipientId=ref('')
const recipientPeer=ref<{
  id:string;fingerprint:string;confirmed:boolean
}|null>(null)
const ownerPeer=ref<{
  id:string;fingerprint:string;confirmed:boolean
}|null>(null)
const acknowledgedRecipient=ref(false)
const acknowledgedOwner=ref(false)
const outgoing=ref<OutgoingMediaGrant[]>([])
const incoming=ref<ReceivedMediaGrant[]>([])
const memberModes=ref<Record<string,AssignmentViewMode>>({})
const cloudSource=ref<CloudMediaGrantSource|null>(null)
const cloudReportMode=ref<AssignmentViewMode>('none')
const cloudReportId=computed(()=>cloudSource.value?.ownerAssignmentId===null&&cloudSource.value.assignmentIds.length===1?cloudSource.value.assignmentIds[0]??null:null)
const cloudAllowed=computed(()=>!!cloudSource.value&&(
  cloudSource.value.assignmentIds.length===0||
  cloudSource.value.assignmentIds.length===1&&cloudSource.value.ownerAssignmentId!==null
    &&cloudSource.value.assignmentIds[0]===cloudSource.value.ownerAssignmentId
    &&memberModes.value[cloudSource.value.ownerAssignmentId]==='full'))
const cloudPreviewAllowed=computed(()=>!!cloudSource.value&&['photo','video','audio'].includes(cloudSource.value.mediaType)
  &&cloudSource.value.assignmentIds.length===1&&cloudSource.value.ownerAssignmentId!==null
  &&cloudSource.value.assignmentIds[0]===cloudSource.value.ownerAssignmentId
  &&['full','preview'].includes(memberModes.value[cloudSource.value.ownerAssignmentId]??'none'))
const selectedCloudOnly=computed(()=>!!props.selectedMediaId&&!scopedLocalMedia.value.some(x=>x.state==='synced'))
const safeCandidates=ref<SafeDerivativeCandidate[]>([])
const scopedLocalMedia=computed(()=>props.selectedMediaId
  ?props.localMedia.filter(media=>media.mediaId===props.selectedMediaId)
  :props.localMedia)
const scopedSafeCandidates=computed(()=>props.selectedMediaId
  ?safeCandidates.value.filter(candidate=>
    candidate.sourceMediaId===props.selectedMediaId
    ||candidate.safeMediaId===props.selectedMediaId)
  :safeCandidates.value)
const scopedOutgoing=computed(()=>props.selectedMediaId
  ?outgoing.value.filter(grant=>{
    if(grant.mediaId===props.selectedMediaId)return true
    try{
      return parseMediaGrantContract(JSON.parse(grant.contract)).sourceMediaId
        ===props.selectedMediaId
    }catch{return false}
  })
  :outgoing.value)
const previewCandidate=ref<SafeDerivativeCandidate|null>(null)
const contributorReview=ref<ContributorReviewSource|null>(null)
let contributorReviewSerial=0
const previewFields=ref<PreviewFields>(emptyPreviewFields())
const previewRevision=ref(0)
const previewStatus=ref('none')
const editorialCandidate=ref<SafeDerivativeCandidate|null>(null)
const editorialAssignments=ref<AssignmentListing[]>([])
const editorialSelection=ref('')
const editorialBinding=ref<EditorialBinding|null>(null)
const editorialState=ref('none')
const previewLabels:Record<PreviewField,string>={
  description:'Описание',capturedAt:'Дата съёмки',
  updatedAt:'Дата изменения',tags:'Теги',
  authorTeam:'Автор / команда',gps:'Геолокация',
  metadata:'Технические метаданные',
}
const reviews=ref<Record<string,MediaReviewDecision|'none'>>({})
const busy=ref(false)
const error=ref('')
const status=ref('')
let detach:()=>void=()=>{}
let identityEpoch=0,hydrationEpoch=0
function currentIdentity(session:typeof activeSession.value,epoch:number):boolean{
  return epoch===identityEpoch&&sameIdentity(session,activeSession.value)
}
async function action(callback:()=>Promise<void>):Promise<void>{
  if(busy.value)return
  const session=activeSession.value,epoch=identityEpoch
  busy.value=true;error.value='';status.value=''
  try{await callback()}
  catch(e){
    if(currentIdentity(session,epoch))
      error.value=e instanceof Error?e.message:'media_grant.failed'
  }finally{
    if(currentIdentity(session,epoch))busy.value=false
  }
}
async function hydrate():Promise<void>{
  const session=activeSession.value,epoch=identityEpoch
  const run=++hydrationEpoch
  if(!session){outgoing.value=[];incoming.value=[];safeCandidates.value=[];return}
  const latest=()=>run===hydrationEpoch&&currentIdentity(session,epoch)
  try{
    if(session.online){
      await ensureOwnExchangeKey()
      if(!latest())return
      await flushMediaGrants()
      if(!latest())return
      await flushFilePreviewDrafts()
      if(!latest())return
      await flushEditorialLinks()
      if(!latest())return
    }
    const [next,localSafe]=await Promise.all([
      listOutgoingMediaGrants(),listSafeDerivativeCandidates(),
    ])
    if(!latest())return
    const received=session.online?await listReceivedMediaGrants():[]
    if(!latest())return
    outgoing.value=next
    safeCandidates.value=localSafe
    incoming.value=received
    const modes:Record<string,AssignmentViewMode>={}
    cloudSource.value=null;cloudReportMode.value='none'
    if(session.online){
      const a=await import('../../assignments/application/assignment-outbox')
      const ids=[...new Set(props.localMedia.map(ownedAssignmentId).filter((x):x is string=>!!x))]
      if(selectedCloudOnly.value&&props.selectedMediaId){
        const source=await readCloudMediaGrantSource(props.selectedMediaId)
        if(!latest())return
        cloudSource.value=source
        if(source.ownerAssignmentId===null&&source.assignmentIds.length===1){
          try{
            const id=source.assignmentIds[0]!
            const item=(await a.listAllServerAssignments()).find(x=>x.assignmentId===id)
            const invite=(await a.listAssignmentInvites()).find(x=>x.assignmentId===id&&x.state==='accepted')
            if(item&&invite){await a.verifyAssignmentInvite(invite);if(latest()&&JSON.parse(invite.contract).role==='contributor'&&signedShareAllowed(item))cloudReportMode.value=signedViewMode(item)}
          }catch{/* no signed contributor scope */}
        }
        if(source.ownerAssignmentId&&!ids.includes(source.ownerAssignmentId))ids.push(source.ownerAssignmentId)
      }
      for(const id of ids){
        try{const item=await a.getServerAssignmentForEdit(id);modes[id]=signedShareAllowed(item)?signedViewMode(item):'none'}
        catch{modes[id]='none'}
      }
    }
    if(latest())memberModes.value=modes
  }catch(e){
    if(latest())error.value=e instanceof Error?e.message:'media_grant.load_failed'
  }
}
function checkRecipient():void{
  void action(async()=>{
    const id=recipientId.value.trim().toLowerCase()
    if(!/^[0-9a-f-]{36}$/.test(id))
      throw Error('media_grant.invalid_recipient')
    if(!activeSession.value?.online)await reauthenticate()
    const session=activeSession.value,epoch=identityEpoch
    const {directory,confirmed}=await inspectPeer(id)
    if(!currentIdentity(session,epoch))return
    recipientPeer.value={
      id,fingerprint:directory.safetyFingerprint,confirmed,
    }
    acknowledgedRecipient.value=false
  })
}
function acceptRecipient():void{
  void action(async()=>{
    const candidate=recipientPeer.value
    if(!candidate||!acknowledgedRecipient.value)
      throw Error('media_grant.fingerprint_not_confirmed')
    const session=activeSession.value,epoch=identityEpoch
    await confirmPeer(candidate.id,candidate.fingerprint)
    if(!currentIdentity(session,epoch))return
    recipientPeer.value={...candidate,confirmed:true}
    status.value='Получатель подтверждён по независимому отпечатку'
  })
}
function send(mediaId:string):void{
  void action(async()=>{
    const peer=recipientPeer.value
    if(!peer?.confirmed)throw Error('media_grant.peer_not_confirmed')
    if(props.selectedMediaId&&mediaId!==props.selectedMediaId)
      throw Error('media_grant.context_mismatch')
    if(safeCandidates.value.some(row=>row.sourceMediaId===mediaId)
      &&!window.confirm('Выбран ПОЛНЫЙ исходный файл, а не закрытая копия. Получатель сможет расшифровать его без масок. Для адресной Safe-передачи используйте специальную кнопку ниже. Всё равно передать оригинал?'))
      return
    const session=activeSession.value,epoch=identityEpoch
    const row=props.localMedia.find(x=>x.mediaId===mediaId)
    const id=row?ownedAssignmentId(row):null
    const grantId=selectedCloudOnly.value&&mediaId===cloudSource.value?.mediaId
      ?await queueCloudMediaRecipientGrant(mediaId,peer.id)
      :id?await queueAssignmentMemberMediaGrant(id,mediaId,peer.id)
        :await queueMediaRecipientGrant(mediaId,peer.id)
    if(!currentIdentity(session,epoch))return
    const pending=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=pending
    await flushMediaGrants()
    if(!currentIdentity(session,epoch))return
    const settled=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=settled
    if(settled.find(x=>x.id===grantId)?.state==='conflict')throw Error('assignment.view_restricted')
    status.value='Разрешение сохранено: '+grantId.slice(0,8)
  })
}
function ownedAssignmentId(media:StoredMedia):string|null{
  if(media.state!=='synced')return null
  const session=activeSession.value
  if(!session||media.accountId!==session.accountId)return null
  const scopes=assignmentEditScopes(media)
  if(scopes.length!==1||scopes[0]==='invalid')return null
  // An owner-owned receipt is only a routing hint; the actual send fetches
  // the authenticated assignment and accepted roster before creating keys.
  const proof=media.assignmentEdit??media.assignmentImport??media.capture
  try{
    if(proof&&JSON.parse(proof.contract).ownerAccountId!==session.accountId)return null
  }catch{return null}
  return scopes[0]!
}
function previewAssignmentId(media:StoredMedia):string|null{
  return ['photo','video','audio'].includes(media.mediaType)?ownedAssignmentId(media):null
}
function fullAllowed(media:StoredMedia):boolean{
  const id=ownedAssignmentId(media)
  return id===null||memberModes.value[id]==='full'
}
function previewAllowed(media:StoredMedia):boolean{
  const id=previewAssignmentId(media)
  return id!==null&&['full','preview'].includes(memberModes.value[id]??'none')
}
function sendCloudReport(previewOnly:boolean):void{
  void action(async()=>{
    const peer=recipientPeer.value,source=cloudSource.value,id=cloudReportId.value
    if(!peer?.confirmed||!source||!id||source.mediaId!==props.selectedMediaId
      ||(previewOnly?cloudReportMode.value==='none':cloudReportMode.value!=='full'))throw Error('assignment.view_restricted')
    if(!window.confirm(t(previewOnly?'Передать куратору только превью 80×80 без оригинала?':'Передать куратору оригинал отчёта, включая приватные метаданные?')))return
    const session=activeSession.value,epoch=identityEpoch
    const grant=await queueContributorCuratorGrant(id,source.mediaId,peer.id,previewOnly)
    await flushMediaGrants()
    if(!currentIdentity(session,epoch))return
    const rows=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=rows
    const state=rows.find(x=>x.id===grant)?.state
    if(state==='conflict')throw Error('assignment.curator_grant_denied')
    status.value=t(state==='sent'?'Доступ к отчёту подтверждён сервером.':'Разрешение ожидает подтверждения сервера.')
  })
}
function sendAssignmentPreview(media:StoredMedia|CloudMediaGrantSource):void{
  void action(async()=>{
    const peer=recipientPeer.value,id='ownerAssignmentId' in media
      ?(cloudPreviewAllowed.value?media.ownerAssignmentId:null):previewAssignmentId(media)
    if(!peer?.confirmed||!id||props.selectedMediaId&&props.selectedMediaId!==media.mediaId)
      throw Error('assignment.preview_source_invalid')
    if(!window.confirm(t('Передать участнику только отдельное превью 80×80? Оригинал и его ключ не передаются.')))return
    const session=activeSession.value,epoch=identityEpoch
    const result=await queueAssignmentPhotoPreview(id,media.mediaId,peer.id)
    if(!currentIdentity(session,epoch))return
    await flushMediaGrants()
    if(!currentIdentity(session,epoch))return
    const rows=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=rows
    const state=rows.find(x=>x.id===result.grantId)?.state
    if(state==='conflict')throw Error('assignment.preview_rejected')
    status.value=state==='sent'?t('Доступ к превью подтверждён сервером.'):t('Превью ожидает подтверждения сервера.')
  })
}
function sendSafe(candidate:SafeDerivativeCandidate):void{
  void action(async()=>{
    const peer=recipientPeer.value
    if(!peer?.confirmed)throw Error('media_grant.peer_not_confirmed')
    if(props.selectedMediaId
      &&candidate.sourceMediaId!==props.selectedMediaId
      &&candidate.safeMediaId!==props.selectedMediaId)
      throw Error('media_grant.context_mismatch')
    if(!window.confirm('Разрешить адресату читать ТОЛЬКО отдельную закрытую JPEG-копию? Оригинал останется под собственными независимыми разрешениями. Убедитесь, что чувствительные области закрыты. Это не публичная ссылка.'))
      return
    const session=activeSession.value,epoch=identityEpoch
    const grantId=await queueMediaSafeRecipientGrant(
      candidate.sourceMediaId,candidate.safeMediaId,peer.id)
    if(!currentIdentity(session,epoch))return
    const pending=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=pending
    await flushMediaGrants()
    if(!currentIdentity(session,epoch))return
    const settled=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=settled
    if(settled.find(x=>x.id===grantId)?.state==='conflict')throw Error('assignment.share_disabled')
    status.value='Адресный Safe-грант записан: '+grantId.slice(0,8)
  })
}
function openContributorReview(candidate:SafeDerivativeCandidate):void{
  const serial=++contributorReviewSerial
  contributorReview.value=null
  void action(async()=>{
    const session=activeSession.value
    if(!session)throw Error('public_card.source_logged_out')
    const review=await prepareContributorReviewSource(candidate)
    // No asynchronous result from a previous image/account can become
    // visible when a newer user selection or identity has superseded it.
    if(serial!==contributorReviewSerial||activeSession.value!==session)return
    if(review.published!==false||review.publicAuthorized!==false)
      throw Error('public_card.source_unexpected_public_capability')
    contributorReview.value=review
    status.value='Открыта локальная проверка безопасного JPEG. Публикация выключена.'
  })
}
function openPreviewDraft(candidate:SafeDerivativeCandidate):void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    const data=await loadFilePreviewDraft(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    previewCandidate.value=candidate
    previewFields.value=data.contract
      ?{...data.contract.fields}:emptyPreviewFields()
    previewRevision.value=data.contract?.toRevision??0
    previewStatus.value=data.state
    status.value='Это только закрытые настройки будущей карточки: публичный доступ и скачивание запрещены.'
  })
}
function savePreviewDraft():void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    const candidate=previewCandidate.value
    if(!candidate)throw Error('file_preview.no_candidate')
    const rev=await queueFilePreviewDraft(
      candidate.sourceMediaId,candidate.safeMediaId,previewFields.value)
    if(!currentIdentity(session,epoch))return
    await flushFilePreviewDrafts()
    if(!currentIdentity(session,epoch))return
    const nextStatus=await filePreviewDraftStatus(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    previewRevision.value=rev
    previewStatus.value=nextStatus
    status.value=nextStatus==='sent'
      ?'Подписанный черновик сохранён. Публикация выключена.'
      :'Подписанный черновик в локальной очереди. Публикация выключена.'
  })
}
function togglePreviewField(field:PreviewField,event:Event):void{
  previewFields.value={
    ...previewFields.value,
    [field]:(event.target as HTMLInputElement).checked,
  }
}
function openEditorial(candidate:SafeDerivativeCandidate):void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    if(!session?.online)await reauthenticate()
    if(!currentIdentity(session,epoch))return
    editorialCandidate.value=candidate
    editorialBinding.value=null
    editorialAssignments.value=[]
    editorialSelection.value=''
    const verified:AssignmentListing[]=[]
    let cursor:string|undefined
    do{
      const page=await listServerAssignments(cursor)
      if(!currentIdentity(session,epoch))return
      for(const row of page.items){
        if(row.ownerAccountId!==session!.accountId)continue
        await verifySignedAssignmentPolicy(row,false)
        if(!currentIdentity(session,epoch))return
        verified.push(row)
      }
      cursor=page.nextCursor??undefined
    }while(cursor&&verified.length<60)
    const nextState=await editorialLinkState(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    const nextBinding=await readEditorialLink(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    editorialAssignments.value=verified
    editorialState.value=nextState
    editorialBinding.value=nextBinding
    if(nextBinding)editorialSelection.value=nextBinding.assignmentId
    status.value=nextBinding
      ?'Редакционная привязка подписана и подтверждена сервером. Публичный доступ выключен.'
      :'Выберите своё задание для явной редакционной привязки. Это не отчёт исполнителя и не публикация.'
  })
}
function refreshEditorial():void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    const candidate=editorialCandidate.value
    if(!candidate)throw Error('safe_editorial.missing_candidate')
    if(!session?.online)await reauthenticate()
    if(!currentIdentity(session,epoch))return
    await flushEditorialLinks()
    if(!currentIdentity(session,epoch))return
    const nextState=await editorialLinkState(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    if(nextState==='conflict')throw Error('safe_editorial.conflict_requires_reconciliation')
    if(nextState!=='sent'){
      editorialState.value=nextState
      status.value='Подписанная операция остаётся в очереди до подтверждения сервера.'
      return
    }
    let nextBinding:EditorialBinding|null
    try{
      nextBinding=await readEditorialLink(candidate.safeMediaId)
    }catch(e){
      if(!currentIdentity(session,epoch))return
      if(e instanceof Error&&e.message==='api.http_410'){
        editorialBinding.value=null
        editorialState.value='detached'
        status.value='Подписанная привязка отозвана. Повторное связывание этой копии запрещено.'
        return
      }
      throw e
    }
    if(!currentIdentity(session,epoch))return
    editorialState.value=nextState
    editorialBinding.value=nextBinding
    status.value=nextBinding
      ?'Подпись редакционной привязки проверена, все публичные права выключены.'
      :'Подписанной редакционной привязки ещё нет.'
  })
}
function bindEditorial():void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    const candidate=editorialCandidate.value
    const assignment=editorialAssignments.value.find(
      a=>a.assignmentId===editorialSelection.value)
    if(!candidate||!assignment)
      throw Error('safe_editorial.choose_owned_assignment')
    if(!window.confirm('Связать вашу собственную закрытую копию с ВАШИМ заданием? Это только редакционная привязка, не доказательство выполнения другим участником и не публичная ссылка.'))
      return
    await queueEditorialLink(candidate,assignment)
    if(!currentIdentity(session,epoch))return
    await flushEditorialLinks()
    if(!currentIdentity(session,epoch))return
    const nextState=await editorialLinkState(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    if(nextState==='conflict')throw Error('safe_editorial.server_rejected_binding')
    if(nextState!=='sent'){
      editorialState.value=nextState
      status.value='Привязка подписана локально и ожидает подтверждения сервера. Публичный доступ выключен.'
      return
    }
    const nextBinding=await readEditorialLink(candidate.safeMediaId)
    if(!currentIdentity(session,epoch))return
    if(!nextBinding)throw Error('safe_editorial.missing_server_receipt')
    editorialState.value=nextState
    editorialBinding.value=nextBinding
    status.value='Подписанная редакционная привязка подтверждена. Публичные поля все закрыты.'
  })
}
function detachEditorial():void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    const prior=editorialBinding.value
    if(!prior)return
    if(!window.confirm('Отвязать закрытую копию от задания? Подписанная история сохраняется; повторная привязка этой копии пока запрещена. Сам файл и E2EE-разрешения не удаляются.'))
      return
    await queueEditorialDetach(prior)
    if(!currentIdentity(session,epoch))return
    await flushEditorialLinks()
    if(!currentIdentity(session,epoch))return
    const nextState=await editorialLinkState(prior.safeMediaId)
    if(!currentIdentity(session,epoch))return
    if(nextState==='conflict')throw Error('safe_editorial.server_rejected_detach')
    editorialState.value=nextState
    if(nextState!=='sent'){
      status.value='Подписанный отзыв ожидает сервера. Прежняя привязка может оставаться действующей.'
      return
    }
    editorialBinding.value=null
    status.value='Редакционная привязка отозвана. Файлы и ключи не затронуты.'
  })
}
function grantScopeLabel(row:OutgoingMediaGrant):string{
  try{
    const scope=parseMediaGrantContract(JSON.parse(row.contract)).scope
    return scope==='preview_read'?t('Только превью 80×80'):scope==='safe_read'
      ?'Только Safe-копия':'Полный файл (read)'
  }catch{return 'Неизвестное разрешение'}
}
function checkOwner(id:string):void{
  void action(async()=>{
    if(!activeSession.value?.online)await reauthenticate()
    const session=activeSession.value,epoch=identityEpoch
    const {directory,confirmed}=await inspectPeer(id)
    if(!currentIdentity(session,epoch))return
    ownerPeer.value={
      id,fingerprint:directory.safetyFingerprint,confirmed,
    }
    acknowledgedOwner.value=false
  })
}
function acceptOwner():void{
  void action(async()=>{
    const candidate=ownerPeer.value
    if(!candidate||!acknowledgedOwner.value)
      throw Error('media_grant.fingerprint_not_confirmed')
    const session=activeSession.value,epoch=identityEpoch
    await confirmPeer(candidate.id,candidate.fingerprint)
    if(!currentIdentity(session,epoch))return
    ownerPeer.value={...candidate,confirmed:true}
    status.value='Подпись отправителя будет проверена перед чтением'
  })
}
function openReceived(grant:ReceivedMediaGrant):void{
  void action(async()=>{
    if(ownerPeer.value?.id!==grant.ownerAccountId
      ||!ownerPeer.value?.confirmed)
      throw Error('media_grant.verify_owner_first')
    const session=activeSession.value,epoch=identityEpoch
    const result=await readReceivedMediaGrant(grant.grantId)
    if(!currentIdentity(session,epoch))return
    emit('openMedia',result.blob,result.metadata)
    status.value='Медиа расшифровано на устройстве'
  })
}
function checkReview(grant:OutgoingMediaGrant):void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    const result=await readOutgoingMediaReview(grant)
    if(currentIdentity(session,epoch))reviews.value={...reviews.value,[grant.id]:result??'none'}
  })
}
function supportsReview(grant:OutgoingMediaGrant):boolean{
  try{return [4,5,6,7].includes(parseMediaGrantContract(JSON.parse(grant.contract)).version)}catch{return false}
}
function revoke(grantId:string):void{
  void action(async()=>{
    const session=activeSession.value,epoch=identityEpoch
    await revokeMediaGrant(grantId)
    if(!currentIdentity(session,epoch))return
    const next=await listOutgoingMediaGrants()
    if(!currentIdentity(session,epoch))return
    outgoing.value=next
    status.value='Серверный доступ отозван'
  })
}
function refresh():void{
  void action(async()=>{
    if(!activeSession.value?.online)await reauthenticate()
    await hydrate()
  })
}
function sameIdentity(
  a:typeof activeSession.value,b:typeof activeSession.value,
):boolean{
  return !!a&&!!b&&a.accountId===b.accountId
    &&a.deviceId===b.deviceId
    &&a.pkg.accountSpki===b.pkg.accountSpki
    &&a.pkg.revision===b.pkg.revision
}
watch(activeSession,(next,previous)=>{
  ++contributorReviewSerial
  contributorReview.value=null
  // Background proof/online refresh may replace the Session object while
  // a user is editing a private preview or signing an editorial link.
  // Never destroy that work unless the cryptographic identity changed.
  if(sameIdentity(next,previous)){
    if(next?.online&&!previous?.online)void hydrate()
    return
  }
  ++identityEpoch
  ++hydrationEpoch
  recipientId.value=''
  acknowledgedRecipient.value=false
  acknowledgedOwner.value=false
  recipientPeer.value=null;ownerPeer.value=null
  outgoing.value=[];incoming.value=[];safeCandidates.value=[];memberModes.value={};cloudSource.value=null;cloudReportMode.value='none';reviews.value={}
  busy.value=false
  error.value=''
  status.value=''
  previewCandidate.value=null
  previewFields.value=emptyPreviewFields()
  previewRevision.value=0
  previewStatus.value='none'
  editorialCandidate.value=null
  editorialBinding.value=null
  editorialAssignments.value=[]
  editorialSelection.value=''
  editorialState.value='none'
  void hydrate()
})
const refreshPreviewOutbox=()=>{
  void flushFilePreviewDrafts()
  void flushEditorialLinks()
}
onMounted(()=>{
  detach=attachMediaGrantLifecycle()
  window.addEventListener('online',refreshPreviewOutbox)
  document.addEventListener('visibilitychange',refreshPreviewOutbox)
  void hydrate()
})
onUnmounted(()=>{
  ++identityEpoch;++hydrationEpoch
  ++contributorReviewSerial
  contributorReview.value=null
  detach()
  window.removeEventListener('online',refreshPreviewOutbox)
  document.removeEventListener('visibilitychange',refreshPreviewOutbox)
})
</script>

<template>
  <section class="media-share-panel" data-testid="media-share-panel">
    <h3>Защищённая передача файлов</h3>
    <p class="muted">
      Только подтверждённый получатель. Сверьте отпечаток вне приложения.
      Разрешение «Чтение» передаёт ключ всего файла и его метаданных;
      оно не создаёт публичную ссылку, не передаёт доступ к другому аккаунту
      и не включает автоматический экспорт в галерею.
    </p>
    <label for="media-share-peer-id">ID аккаунта получателя</label>
    <input id="media-share-peer-id" v-model="recipientId" type="text"
      autocomplete="off" spellcheck="false" placeholder="UUID аккаунта">
    <button type="button" :disabled="busy||!recipientId"
      @click="checkRecipient">Проверить получателя медиа</button>
    <div v-if="recipientPeer" class="fingerprint-panel">
      <strong>Отпечаток получателя медиа</strong>
      <code data-testid="media-recipient-fingerprint">{{ recipientPeer.fingerprint }}</code>
      <template v-if="!recipientPeer.confirmed">
        <p class="muted">Сверьте с человеком по независимому каналу. Доверие к серверному каталогу недостаточно.</p>
        <label><input v-model="acknowledgedRecipient" type="checkbox">
          Я сверил отпечаток получателя медиа</label>
        <button type="button" :disabled="busy||!acknowledgedRecipient"
          @click="acceptRecipient">Подтвердить получателя медиа</button>
      </template>
      <span v-else class="status-text">Ключ получателя подтверждён</span>
    </div>
    <template v-if="recipientPeer?.confirmed">
      <h4>{{t('Подтверждённые файлы')}}</h4>
      <p class="muted">Кнопка «Передать медиа» выдаёт полный DEK выбранного
        файла. Если это оригинал, получатель увидит его БЕЗ масок.
        Для закрытой копии используйте отдельное действие Safe ниже.</p>
      <div v-for="media in scopedLocalMedia.filter(x=>x.state==='synced')"
        :key="media.key" class="photo-row">
        <code>{{ media.mediaType }} · {{ media.mediaId.slice(0,8) }}</code>
        <button type="button" :disabled="busy||!fullAllowed(media)"
          @click="send(media.mediaId)">Передать медиа</button>
        <button v-if="previewAssignmentId(media)" type="button"
          :disabled="busy||!activeSession?.online||!previewAllowed(media)" data-testid="media-send-assignment-preview"
          @click="sendAssignmentPreview(media)">{{ t('Передать только превью 80×80') }}</button>
      </div>
      <div v-if="selectedCloudOnly&&cloudSource" class="photo-row" data-testid="media-cloud-share-source">
        <code>{{cloudSource.mediaType}} · {{cloudSource.mediaId.slice(0,8)}} · {{t('Облако')}}</code>
        <button type="button" :disabled="busy||!cloudAllowed||!activeSession?.online"
          @click="send(cloudSource.mediaId)">Передать медиа</button>
        <button v-if="cloudSource.ownerAssignmentId&&['photo','video','audio'].includes(cloudSource.mediaType)" type="button"
          :disabled="busy||!activeSession?.online||!cloudPreviewAllowed" data-testid="media-send-assignment-preview"
          @click="sendAssignmentPreview(cloudSource)">{{t('Передать только превью 80×80')}}</button>
        <template v-if="cloudReportId">
          <button type="button" :disabled="busy||!activeSession?.online||cloudReportMode!=='full'" data-testid="media-cloud-report-full" @click="sendCloudReport(false)">{{t('Передать отчёт куратору')}}</button>
          <button type="button" :disabled="busy||!activeSession?.online||cloudReportMode==='none'" data-testid="media-cloud-report-preview" @click="sendCloudReport(true)">{{t('Передать превью куратору')}}</button>
        </template>
        <p v-if="!cloudAllowed&&!cloudPreviewAllowed&&cloudReportMode==='none'" class="muted">{{t('Передача запрещена правилами задания.')}}</p>
      </div>
    </template>
    <template v-if="scopedSafeCandidates.length||recipientPeer?.confirmed">
      <h4>Кандидаты Safe — только отдельные JPEG-копии</h4>
      <p class="muted">Этот раздел доступен только для лично подготовленных
        закрытых копий после подтверждения синхронизации обоих файлов.
        Safe-грант связан с оригиналом, но никогда не выдаёт его DEK.
        Проверьте содержание копии самостоятельно перед отправкой.
        Существующие разрешения на оригинал не отзываются.</p>
      <p v-if="!scopedSafeCandidates.length" class="muted"
        data-testid="media-safe-empty">Подтверждённых Safe-кандидатов пока нет.</p>
      <div v-for="candidate in scopedSafeCandidates" :key="candidate.key"
        class="photo-row" data-testid="media-safe-candidate">
        <div>
          <small>Личная обработанная копия {{ candidate.safeMediaId.slice(0,8) }}</small>
          <small>Источник {{ candidate.sourceMediaId.slice(0,8) }}</small>
        </div>
        <button type="button" :disabled="busy||!recipientPeer?.confirmed"
          data-testid="media-send-safe-derivative"
          @click="sendSafe(candidate)">Передать только Safe-копию</button>
        <button type="button" :disabled="busy"
          data-testid="media-open-preview-draft"
          @click="openPreviewDraft(candidate)">Настроить будущую карточку</button>
        <button type="button" :disabled="busy"
          data-testid="media-open-editorial-binding"
          @click="openEditorial(candidate)">Связать с моим заданием</button>
        <button type="button" :disabled="busy"
          data-testid="media-open-public-card-consent-review"
          @click="openContributorReview(candidate)">
          Проверить Safe-копию для локального согласия
        </button>
      </div>
    </template>
    <PublicCardConsentReview
      v-if="contributorReview"
      :prepared="contributorReview.prepared"
      :binding="contributorReview.binding"
      data-testid="media-contributor-public-card-review"/>
    <section v-if="previewCandidate" class="file-preview-settings"
      data-testid="media-file-preview-settings">
      <strong>Черновик Public Card · публикация выключена</strong>
      <p class="muted">Настройки видимости — только верхний предел
        для возможной будущей публикации, не права доступа.
        Привязаны к зашифрованной Safe-копии
        {{ previewCandidate.safeMediaId.slice(0,8) }},
        а не к оригиналу. Никакого публичного URL, DEK или скачивания
        этот раздел не создаёт. Настройки задания и получателя
        должны дополнительно ограничивать видимость.</p>
      <p class="muted">Подписанная ревизия: {{ previewRevision }} ·
        {{ previewStatus }}</p>
      <div class="file-preview-field-list">
        <label v-for="field in PREVIEW_FIELD_KEYS" :key="field">
          <input type="checkbox" :checked="previewFields[field]"
            :disabled="busy" :data-testid="'media-preview-field-'+field"
            @change="togglePreviewField(field,$event)">
          {{ previewLabels[field] }}
        </label>
      </div>
      <p class="muted">Просмотр, копирование, скачивание и публикация:
        <strong>запрещены</strong>. Включение полей не делает их доступными
        другим аккаунтам и не отправляет приватные метаданные.</p>
      <button type="button" :disabled="busy||previewStatus==='queued'
        ||previewStatus==='retry'||previewStatus==='conflict'"
        data-testid="media-save-preview-draft"
        @click="savePreviewDraft">Сохранить подписанный черновик</button>
      <button type="button" :disabled="busy"
        @click="previewCandidate=null">Закрыть настройки</button>
    </section>
    <section v-if="editorialCandidate" class="file-preview-settings"
      data-testid="media-editorial-assignment">
      <strong>Редакционная привязка к вашему заданию</strong>
      <p class="muted">Это только ваше собственное фото и его отдельная Safe-копия.
        Привязка подписывается ключом вашего аккаунта и проверяется сервером.
        Она НЕ подтверждает выполнение задания другим участником,
        НЕ создаёт Public Card и НЕ передаёт оригинал или ключи.</p>
      <label for="safe-editorial-assignment">Моё задание</label>
      <select id="safe-editorial-assignment" v-model="editorialSelection"
        data-testid="media-editorial-select"
        :disabled="busy||!!editorialBinding||editorialState==='queued'
          ||editorialState==='retry'||editorialState==='conflict'">
        <option value="">Выберите своё задание</option>
        <option v-for="item in editorialAssignments"
          :key="item.assignmentId" :value="item.assignmentId">
          {{ item.assignmentId.slice(0,8) }}
        </option>
      </select>
      <button type="button" :disabled="busy" data-testid="media-editorial-refresh"
        @click="refreshEditorial">Проверить подтверждение</button>
      <p class="muted">Состояние: {{ editorialState }} ·
        публичный просмотр/копирование/скачивание/передача выключены</p>
      <template v-if="editorialBinding">
        <p data-testid="media-editorial-linked">Сервер подтвердил подпись:
          {{ editorialBinding.linkId.slice(0,8) }} ·
          задание {{ editorialBinding.assignmentId.slice(0,8) }}</p>
        <p class="muted">Математическое пересечение закрытых черновиков:
          {{ Object.entries(editorialBinding.candidateFields)
            .filter(([,enabled])=>enabled).map(([name])=>name).join(', ')||'нет полей' }}.
          Все эффективные публичные права по-прежнему выключены.</p>
        <button type="button" :disabled="busy" data-testid="media-editorial-detach"
          @click="detachEditorial">Отвязать (подписанный отзыв)</button>
      </template>
      <button v-else type="button" :disabled="busy||!editorialSelection
        ||editorialState==='queued'||editorialState==='retry'
        ||editorialState==='conflict'||editorialState==='detached'"
        data-testid="media-editorial-bind" @click="bindEditorial">
        Подписать редакционную привязку</button>
      <button type="button" :disabled="busy"
        @click="editorialCandidate=null">Закрыть</button>
    </section>
    <h4>Исходящие разрешения медиа</h4>
    <div v-for="grant in scopedOutgoing" :key="grant.id" class="photo-row">
      <div>
        <code>{{ grant.id.slice(0,8) }} · {{ grant.state }}</code>
        <small>{{ grantScopeLabel(grant) }}</small>
        <small>{{ grant.recipientAccountId.slice(0,8) }}</small>
        <small v-if="reviews[grant.id]">{{t(reviews[grant.id]==='approved'?'Принято куратором':reviews[grant.id]==='changes_requested'?'На доработку':'Решения пока нет')}}</small>
      </div>
      <button v-if="supportsReview(grant)" type="button" :disabled="busy" @click="checkReview(grant)">{{t('Решение куратора')}}</button>
      <button v-if="grant.state==='sent'" type="button"
        :disabled="busy" @click="revoke(grant.id)">Отозвать медиа</button>
    </div>
    <h4 v-if="!props.selectedMediaId">Полученные файлы</h4>
    <template v-if="!props.selectedMediaId">
      <button type="button" :disabled="busy"
        @click="refresh">Обновить медиа-разрешения</button>
      <p v-if="!incoming.length" class="muted">Нет доступных файлов.</p>
      <div v-for="grant in incoming" :key="grant.grantId" class="photo-row">
      <div>
        <code>{{ grant.mediaType }} · {{ grant.mediaId.slice(0,8) }}</code>
        <small v-if="grant.scope==='preview_read'">{{ t('Только превью 80×80. Оригинал не передан.') }}</small>
        <small v-else-if="grant.scope==='safe_read'">
          Адресная закрытая JPEG-копия; оригинал не передан
        </small>
        <small>От: {{ grant.ownerAccountId.slice(0,8) }} · до
          {{ new Date(grant.expiresAt).toLocaleString('ru-RU') }}</small>
      </div>
      <button type="button" :disabled="busy"
        @click="checkOwner(grant.ownerAccountId)">Проверить отправителя медиа</button>
      <button type="button" :disabled="busy||ownerPeer?.id!==grant.ownerAccountId||!ownerPeer.confirmed"
        @click="openReceived(grant)">Открыть полученное медиа</button>
    </div>
    <div v-if="ownerPeer" class="fingerprint-panel">
      <strong>Отпечаток отправителя медиа</strong>
      <code data-testid="media-owner-fingerprint">{{ ownerPeer.fingerprint }}</code>
      <template v-if="!ownerPeer.confirmed">
        <p class="muted">Сверьте отпечаток отправителя через независимый канал.</p>
        <label><input v-model="acknowledgedOwner" type="checkbox">
          Я сверил отпечаток отправителя медиа</label>
        <button type="button" :disabled="busy||!acknowledgedOwner"
          @click="acceptOwner">Подтвердить отправителя медиа</button>
      </template>
    </div>
    </template>
    <p v-if="status" role="status" class="status-text">{{ status }}</p>
    <p v-if="error" role="alert" class="error-text">{{ error }}</p>
    <p class="muted">После отзыва сервер блокирует новые выдачи блоков. Уже скачанную получателем копию отозвать невозможно.</p>
  </section>
</template>

<style scoped>
.media-share-panel{margin-top:16px}
.media-share-panel input[type='text']{display:block;max-width:100%;margin:6px 0}
.file-preview-settings{padding:12px;border:1px solid var(--line,#555);
  border-radius:10px;margin:12px 0}
.file-preview-field-list{display:grid;grid-template-columns:
  repeat(auto-fit,minmax(180px,1fr));gap:8px;margin:12px 0}
.file-preview-field-list label{display:flex;gap:8px;align-items:center}
.file-preview-field-list input{width:18px;height:18px}
.file-preview-settings select{max-width:100%;min-height:36px}
.file-preview-settings button{margin:4px}
</style>
