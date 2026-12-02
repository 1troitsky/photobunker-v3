<script setup lang="ts">
import {displayedLanguage} from '../ui/fieldwork/visual-preferences'
import {t} from '../ui/fieldwork/ui-language'
import {computed,nextTick,onActivated,onDeactivated,onMounted,onBeforeUnmount,ref,watch} from 'vue'
import {onBeforeRouteLeave,RouterLink,useRoute,useRouter} from 'vue-router'
import {dockTabMemory,dockScrollTop,beginDockScrollRestore} from '../ui/fieldwork/dock-tab-memory'
import BrowserCatalogRows,{type BrowserCatalogRow} from '../features/browser/ui/BrowserCatalogRows.vue'
import {browserShellActions,clearBrowserShellActions}
  from '../features/browser/application/browser-shell-actions'
import {makeBrowserFolderThumbnail}
  from '../features/browser/application/browser-folder-thumbnail'
import {listBrowserAssignmentFolders,type BrowserAssignmentFolder}
  from '../features/browser/application/assignment-folders'
import {mayCopyPersonalMediaSource}
  from '../features/browser/application/personal-media-copy'
import {
  readBrowserOpeningSection,saveBrowserOpeningSection,
  readBrowserFoldersFirst,saveBrowserFoldersFirst,
  readBrowserDefaultView,readBrowserSort,saveBrowserSort,
} from '../features/browser/application/browser-display-preferences'
import type {BrowserOpeningSection}
  from '../features/browser/application/browser-display-preferences'
import {
  browserRetentionLabel,readBrowserDaysLeft,saveBrowserDaysLeft,
} from '../features/browser/application/browser-days-left'
import {
  captureBrowserReturnContext,takeBrowserReturn,
} from '../features/browser/application/browser-return-context'
import SharePanel from '../features/sharing/SharePanel.vue'
import {sameSessionDevice} from '../features/identity/application/session-device'
import {assignmentFileName} from '../features/assignments/domain/assignment-file-number'
import MediaImportPanel from '../features/media/ui/MediaImportPanel.vue'
import MediaSharePanel from '../features/media/ui/MediaSharePanel.vue'
import BrowserReceivedFiles from '../features/browser/ui/BrowserReceivedFiles.vue'
import {activeSession,reauthenticate} from '../features/identity/application/session'
import {
  flushOutbox,listLocalPhotos,listCloudPhotos,
  readLocalPhoto,readCloudPhoto,readLocalPhotoMetadata,readCloudPhotoMetadata,
} from '../features/photo-sync/application/p1-photo'
import type {StoredPhoto,CloudPhoto} from '../features/photo-sync/application/p1-photo'
import {
  listLocalMedia,listCloudMedia,readLocalMedia,readCloudMedia,synchronizeMedia,
  readLocalMediaMetadata,readCloudMediaMetadata,
} from '../features/media/application/media-outbox'
import type {StoredMedia,CloudMedia} from '../features/media/application/media-outbox'
import {buildCatalog,compareCatalogEntries,filterCatalog,scopeCatalogFolders}
  from '../features/browser/application/catalog'
import {normalizePrivateSearch,searchPrivateMetadata,searchPrivateMetadataBatches}
  from '../features/browser/application/private-search'
import {loadBoundedCatalogIndex}
  from '../features/browser/application/bounded-catalog-expansion'
import {appendAuthenticatedCatalogPage}
  from '../features/browser/application/authenticated-catalog-page'
import type {PrivateSearchResult}
  from '../features/browser/application/private-search'
import type {CatalogFilter,CatalogSort,CatalogView,CatalogItem} from '../features/browser/application/catalog'
import {
  emptyWorkspace,folderChildren,folderPath,folderTree,removeFolderTree,
} from '../features/browser/domain/folders'
import type {FolderTree,FolderWorkspace} from '../features/browser/domain/folders'
import {
  loadFolderWorkspace,changeFolderWorkspace,
} from '../features/browser/application/folder-workspace'
import {synchronizeFolderWorkspace} from '../features/browser/application/folder-cloud-sync'
import {
  getFolderLocalSync,listFolderConflictBackups,restoreFolderConflictBackup,
} from '../features/browser/application/folder-workspace'
import type {FolderConflictBackup} from '../features/browser/application/folder-workspace'
import {
  prepareFolderConflict,previewFolderConflict,applyFolderConflictPlan,
} from '../features/browser/application/folder-conflict-resolution'
import type {FolderConflictPlan} from '../features/browser/application/folder-conflict-resolution'
import type {ConflictSide} from '../features/browser/domain/folder-merge'
import {
  listArchivePage,signedArchiveAction,retryPendingArchiveAction,
  getPendingArchiveAction,inspectPendingArchiveAction,
  discardObsoleteArchiveAction,readArchiveTarget,retryArchiveCleanup,
} from '../features/browser/application/browser-archive'
import type {ArchivePendingInspection,ArchiveTarget} from '../features/browser/application/browser-archive'
import {planArchiveBatch,executeArchiveBatch}
  from '../features/browser/application/archive-batch'
import {
  localArchivePreferences,effectiveArchivePreferenceValues,
  editArchivePreferences,synchronizeArchivePreferences,
  discardArchivePreferenceDraft,
} from '../features/browser/application/archive-preferences'
import type {
  ArchivePreferenceValues,
} from '../features/browser/application/archive-preferences'
import type {ArchivePending} from '../features/browser/application/archive-outbox'
import type {ArchiveEntry,ArchiveAction} from '../features/browser/application/browser-archive'

defineOptions({name:'PhotoBrowserView'})
const route=useRoute(),router=useRouter()
const tabMemoryLease=dockTabMemory.lease()
const browserTabActive=ref(true)
let activationEpoch=0
const isBrowserActive=()=>browserTabActive.value&&route.path==='/browser'
// A display filter over already authorized files, never a file access grant.
function readAssignmentScope(value:unknown):string|null{
  if(value===undefined)return null
  return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)?value:''
}
const assignmentScope=ref(readAssignmentScope(route.query.assignmentId))
const assignmentFolders=ref<BrowserAssignmentFolder[]>([])
const assignmentFoldersLoading=ref(false)
const assignmentFoldersError=ref(false)
const currentAssignmentFolder=computed(()=>assignmentFolders.value.find(folder=>folder.id===assignmentScope.value))
const namedAssignmentIds=computed(()=>new Set(assignmentFolders.value.map(folder=>folder.id)))
let assignmentFolderLoad=0
async function loadAssignmentFolders():Promise<void>{
  if(!isBrowserActive())return
  const session=activeSession.value,token=++assignmentFolderLoad
  const current=()=>isBrowserActive()&&activeSession.value===session&&token===assignmentFolderLoad
  assignmentFoldersError.value=false
  assignmentFoldersLoading.value=!!session
  if(!session){assignmentFolders.value=[];return}
  try{
    const cached=await listBrowserAssignmentFolders()
    if(!current())return
    assignmentFolders.value=cached
    if(session.online&&navigator.onLine){
      const fresh=await listBrowserAssignmentFolders(true)
      if(current())assignmentFolders.value=fresh
    }
  }catch{
    if(current())assignmentFoldersError.value=true
  }finally{
    if(current())assignmentFoldersLoading.value=false
  }
}
watch(()=>route.query.assignmentId,value=>{
  if(!isBrowserActive())return
  assignmentScope.value=readAssignmentScope(value)
  if(assignmentScope.value!==null){
    primarySection.value='assignments'
    archiveTab.value='all'
    selectedFolder.value=null
  }
  void refresh()
})
const catalogMetadata=ref<Record<string,{name?:string;category?:string;tags?:string[];mime?:string}>>({})
let metadataEpoch=0
async function warmCatalogMetadata():Promise<void>{
  if(!isBrowserActive())return
  const owner=activeSession.value,epoch=++metadataEpoch
  if(!owner){catalogMetadata.value={};return}
  for(const item of visible.value.slice(0,60)){
    if(epoch!==metadataEpoch||activeSession.value!==owner)return
    if(catalogMetadata.value[item.key])continue
    try{
      const metadata=item.source==='photo'
        ?(item.local?await readLocalPhotoMetadata(item.id,true):await readCloudPhotoMetadata(item.id))
        :(item.local?await readLocalMediaMetadata(item.id):await readCloudMediaMetadata(item.id))
      if(epoch!==metadataEpoch||activeSession.value!==owner)return
      catalogMetadata.value={...catalogMetadata.value,[item.key]:{
        ...('fileName' in metadata?{name:metadata.fileName as string}:{}),
        category:metadata.category,tags:metadata.tags,mime:'mime' in metadata&&typeof metadata.mime==='string'?metadata.mime:'image/jpeg',
      }}
    }catch{ /* Failed/unauthorized metadata never becomes a fabricated label. */ }
  }
}
watch(()=>activeSession.value?.accountId,()=>{metadataEpoch++;catalogMetadata.value={}})

const localPhotos=ref<StoredPhoto[]>([])
const cloudPhotos=ref<CloudPhoto[]>([])
const localMedia=ref<StoredMedia[]>([])
const cloudMedia=ref<CloudMedia[]>([])
const catalogDisplayMetadata=computed(()=>{
  const names={...catalogMetadata.value}
  const cloudKeys=new Set([...cloudPhotos.value.map(x=>'photo:'+x.photoId),...cloudMedia.value.map(x=>'media:'+x.mediaId)])
  for(const row of [...localPhotos.value,...localMedia.value]){
    const key='photoId' in row?'photo:'+row.photoId:'media:'+row.mediaId
    const binding=row.assignmentCatalogBinding
    if(!binding||cloudKeys.has(key)||!assignmentFolders.value.some(x=>x.id===binding.assignmentId&&x.numberFiles&&x.filesOpen))continue
    const name=assignmentFileName(binding.assignmentId,binding.fileNumber,names[key]?.name,names[key]?.mime)
    if(name)names[key]={...names[key],name}
  }
  for(const [prefix,rows] of [['photo:',cloudPhotos.value],['media:',cloudMedia.value]] as const){
    for(const row of rows){
      const key=prefix+('photoId' in row?row.photoId:row.mediaId)
      const name=assignmentFileName(row.assignmentId,row.assignmentFileNumber,names[key]?.name,names[key]?.mime)
      if(name)names[key]={...names[key],name}
    }
  }
  return names
})
const photoCursor=ref<string|null>(null)
const mediaCursor=ref<string|null>(null)
const filter=ref<CatalogFilter>('all')
const sort=ref<CatalogSort>(readBrowserSort())
const view=ref<CatalogView>(readBrowserDefaultView())
const treeExpanded=ref<string[]>([])
const search=ref('')
// Ephemeral search UI preference, never persisted or sent to the server.
type SearchFolderScope='current'|'selected'|'all'
const searchFolderScope=ref<SearchFolderScope>('current')
const searchSelectedFolder=ref<string|null>(null)
// Search terms and decrypted match membership are VOLATILE: never persisted,
// synced or placed in a server query parameter.
const privateSearchResult=ref<PrivateSearchResult|null>(null)
const privateSearchBusy=ref(false)
const privateSearchError=ref('')
const privateSearchExpanded=ref(false)
const privateExpansionBusy=ref(false)
let privateExpansionEpoch=0
let privateSearchEpoch=0
let privateSearchTimer:ReturnType<typeof setTimeout>|null=null
const busy=ref(false)
const status=ref('')
const syncFeedback=ref('')
const error=ref('')
const selectedUrl=ref('')
const quickPreview=ref<CatalogItem|null>(null)
const quickPreviewDialog=ref<HTMLElement|null>(null)
const quickPreviewError=ref(false)
let quickPreviewTrigger:HTMLElement|null=null
let quickPreviewEpoch=0
let generation=0
let folderEpoch=0
let folderSyncEpoch=0
const folderWorkspace=ref<FolderWorkspace>(emptyWorkspace())
const folderReady=ref(false)
const folderError=ref('')
const folderNotice=ref('')
const folderBusy=ref(false)
const canWritePersonalFolders=computed(()=>!!activeSession.value&&folderReady.value
  &&!folderError.value&&!folderBusy.value&&primarySection.value!=='assignments'
  &&archiveTab.value==='all')
const canImportAssignment=computed(()=>!!activeSession.value&&archiveTab.value==='all'
  &&currentAssignmentFolder.value?.canImport===true)
const canUpload=computed(()=>canWritePersonalFolders.value||canImportAssignment.value)
const folderSyncBusy=ref(false)
const folderSyncStatus=ref('')
const mergePlan=ref<FolderConflictPlan|null>(null)
const mergeChoices=ref<Record<string,ConflictSide>>({})
const mergePreview=computed(()=>mergePlan.value
  ?previewFolderConflict(mergePlan.value,mergeChoices.value):null)
const mergeBackups=ref<Omit<FolderConflictBackup,'row'>[]>([])
const selectedFolder=ref<string|null>(null)
let requestedFolderReturn:string|null|undefined
let scrollReturnKey:string|null=null
const createFolderOpen=ref(false)
const createFolderParent=ref('')
const uploadSheetOpen=ref(false)
watch(uploadSheetOpen,(open,_previous,onCleanup)=>{
  if(!open)return
  function closeOnEscape(event:KeyboardEvent):void{
    if(event.key!=='Escape')return
    event.preventDefault()
    closeUploadPanel()
  }
  document.addEventListener('keydown',closeOnEscape)
  onCleanup(()=>document.removeEventListener('keydown',closeOnEscape))
})
const importMounted=ref(false)
const importPanel=ref<{hasPendingOperation:()=>boolean}|null>(null)
const explicitSyncBusy=ref(false)
const archivePreferenceMutation=ref(false)
const maintenanceOpen=computed(()=>isBrowserActive()&&route.query.panel==='sync')
watch([maintenanceOpen,activeSession],([open,session])=>{
  if(open&&session&&isBrowserActive()){
    importMounted.value=true
    void nextTick(()=>{if(maintenanceOpen.value)document.querySelector<HTMLButtonElement>('[data-testid="browser-maintenance-close"]')?.focus()})
  }
},{immediate:true})
function closeMaintenance():void{
  const query={...route.query}
  delete query.panel
  void router.replace({path:'/browser',query})
  void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="browser-header-more"]')?.focus())
}
const sharePhotoId=ref<string|null>(null)
const shareMediaId=ref<string|null>(null)
const shareFileKey=ref<string|null>(null)
let shareFocusReturnKey:string|null=null
const browserSettingsOpen=ref(false)
const settingsApplying=ref(false)
const settingsError=ref('')
const searchOpen=ref(false)
const showRemainingDays=ref(readBrowserDaysLeft())
const browserOpenFirst=ref<BrowserOpeningSection>(readBrowserOpeningSection())
const foldersFirst=ref(readBrowserFoldersFirst())
function updateBrowserOpenFirst(next:BrowserOpeningSection):void{
  browserOpenFirst.value=next
  saveBrowserOpeningSection(next)
}
function updateBrowserFoldersFirst(value:boolean):void{
  foldersFirst.value=value
  saveBrowserFoldersFirst(value)
}
const retentionClock=ref(Date.now())
let retentionTimer:ReturnType<typeof setInterval>|null=null
function updateRemainingDays(enabled:boolean):void{
  showRemainingDays.value=enabled
  saveBrowserDaysLeft(enabled)
}
function retentionLabel(expiresAt:number):string{
  return browserRetentionLabel(
    expiresAt,retentionClock.value,showRemainingDays.value,
  )
}
const newFolderName=ref('')
const editingFolderId=ref<string|null>(null)
const editFolderName=ref('')
const selectedKeys=ref<string[]>([])
const selectionMode=ref(false)
const bulkActionsOpen=ref(false)
function cancelSelectionMode():void{
  selectionMode.value=false
  selectedKeys.value=[]
  bulkActionsOpen.value=false
  closeFileMenu()
}
function closeBulkActions():void{
  bulkActionsOpen.value=false
  void nextTick(()=>document.querySelector<HTMLButtonElement>(
    '[data-testid="browser-selection-actions"]')?.focus())
}
const fileMenuKey=ref<string|null>(null)
const folderMenuId=ref<string|null>(null)
const moveTarget=ref<{folderId:string}|{fileKey:string}|null>(null)
const moveDestination=ref('')
const moveOptions=computed(()=>{
  const target=moveTarget.value
  if(!target||!('folderId' in target))return importFolderOptions.value
  const allowed=new Set(validFolderMoveTargets(target.folderId).map(folder=>folder.id))
  return importFolderOptions.value.filter(option=>allowed.has(option.id))
})
function openMove(target:{folderId:string}|{fileKey:string}):void{
  closeFileMenu()
  moveTarget.value=target
  moveDestination.value=('folderId' in target
    ?folderWorkspace.value.folders[target.folderId]?.parentId
    :folderWorkspace.value.placements[target.fileKey])??''
  void nextTick(()=>document.getElementById('browser-move-destination')?.focus())
}
function closeMove():void{
  const target=moveTarget.value
  moveTarget.value=null
  if(target&&'folderId' in target)
    void nextTick(()=>document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-folder-menu-'+target.folderId+'"] .browser-folder-menu-toggle',
    )?.focus())
  else if(target)fileMenuEscape(target.fileKey)
}
async function confirmMove():Promise<void>{
  const target=moveTarget.value
  if(!target)return
  const destination=moveDestination.value||null
  const ok=await changeFolders('folderId' in target
    ?{kind:'move-folder',id:target.folderId,parentId:destination}
    :{kind:'move-file',key:target.fileKey,folderId:destination})
  if(ok&&moveTarget.value===target){
    closeMove()
    choosePrimarySection(!destination&&'fileKey' in target?'personal':'all')
    selectedFolder.value=destination
  }
}
const pendingFolderDelete=ref<string|null>(null)
let folderDeleteIntent:{id:string;session:NonNullable<typeof activeSession.value>;tree:FolderTree;archive:boolean}|null=null
const pendingFolder=computed(()=>pendingFolderDelete.value
  ?folderWorkspace.value.folders[pendingFolderDelete.value]:undefined)
function cancelFolderDelete():void{
  if(folderBusy.value||archiveBusy.value)return
  const id=pendingFolderDelete.value
  pendingFolderDelete.value=null;folderDeleteIntent=null
  folderNotice.value=''
  void nextTick(()=>{
    const target=document.querySelector<HTMLButtonElement>('[data-testid="browser-folder-menu-'+id+'"] [data-testid="browser-folder-menu-toggle"]')
      ??document.querySelector<HTMLButtonElement>('[data-testid="browser-header-add"]')
    target?.focus()
  })
}
async function confirmFolderDelete():Promise<void>{
  const intent=folderDeleteIntent
  if(!intent||archiveBusy.value||folderBusy.value)return
  const current=()=>folderDeleteIntent===intent&&sameSessionDevice(intent.session,activeSession.value)
  if(!current())return
  const files=intent.tree.fileKeys
  const action=intent.archive?'archive':'delete'
  if(files.length&&(!activeSession.value?.online||!archiveWriteEnabled.value||!archivePrefsConfirmed.value)){
    folderNotice.value='Для удаления папки с файлами нужно подключение и подтверждённые настройки архива.'
    return
  }
  archiveBusy.value=true
  folderNotice.value=''
  let processed=0,removed=false
  try{
    removeFolderTree(await loadFolderWorkspace(),intent.id,intent.tree)
    const targets:ArchiveTarget[]=[]
    for(const key of files){
      if(!current())return
      targets.push(await readArchiveTarget(key))
    }
    for(const target of targets){
      if(!current())return
      if(intent.archive!==archivePrefsShown.value.useArchive)
        throw Error('browser.archive_preferences_changed')
      if(target.state==='deleting'&&target.entryId){
        if(!await retryArchiveCleanup({...target,entryId:target.entryId}))
          throw Error('browser.archive_cleanup_pending')
      }else if(target.state!=='archived'){
        const result=await signedArchiveAction(target,action)
        if(action==='delete'&&result.physicalStatus!=='verified_absent')
          throw Error('browser.archive_cleanup_pending')
      }
      processed++
    }
    if(!current())return
    removed=await changeFolders({kind:'remove-folder',id:intent.id,tree:intent.tree})
    if(removed&&selectedFolder.value&&intent.tree.folderIds.includes(selectedFolder.value))
      selectedFolder.value=intent.tree.parentId
  }catch(e){
    if(!current())return
    const code=reason(e)
    const description=code==='api.http_404'?'Часть файлов ещё не синхронизирована или недоступна.'
      :code==='api.http_409'?'Часть файлов защищена заданием или общим доступом.'
      :code==='browser.archive_cleanup_pending'?'Хранилище не завершило удаление. Повторите попытку.'
      :code==='browser.folder_contents_changed'?'Содержимое папки изменилось. Откройте меню папки заново.'
      :code==='browser.archive_preferences_changed'?'Настройки архива изменились. Подтвердите удаление заново.'
      :'Не удалось завершить удаление папки. '+code
    folderNotice.value=(processed>0?'Обработано файлов: '+processed+' из '+files.length+'. ':'')+description
  }finally{
    if(current()){
      archiveBusy.value=false
      if(removed){
        cancelFolderDelete()
        folderNotice.value=files.length&&intent.archive?'Папка удалена. Файлы в архиве.':'Папка удалена.'
      }
      if(files.length){void refreshArchivePending();void refresh()}
    }
  }
}
function itemMenuTab(event:KeyboardEvent):void{
  const root=event.currentTarget as HTMLElement
  const elements=[...root.querySelectorAll<HTMLElement>(
    'button:not(:disabled),a[href],select:not(:disabled),input:not(:disabled),textarea:not(:disabled),summary',
  )].filter(el=>el.getClientRects().length)
  const first=elements[0],last=elements.at(-1)
  if(event.shiftKey&&(document.activeElement===first||document.activeElement===root)){event.preventDefault();last?.focus()}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
}
function closeFileMenu():void{
  fileMenuKey.value=null
  folderMenuId.value=null
}
function fileMenuEscape(key:string):void{
  closeFileMenu()
  void nextTick(()=>{
    const toggle=document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-file-menu-'+key+'"] button.browser-file-menu-toggle',
    )
    toggle?.focus()
  })
}
function toggleFolderMenu(id:string):void{
  if(!folderCards.value.some(folder=>folder.id===id)
    &&!(selectedFolder.value===id&&Object.hasOwn(folderWorkspace.value.folders,id)))return
  folderMenuId.value=folderMenuId.value===id?null:id
  fileMenuKey.value=null
  if(folderMenuId.value)void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="browser-folder-menu-panel"] button')?.focus())
}
function folderMenuEscape():void{
  const id=folderMenuId.value
  closeFileMenu()
  if(id)void nextTick(()=>{
    folderMenuTrigger(id)?.focus()
  })
}
function folderMenuTrigger(id:string):HTMLButtonElement|null{
  return document.querySelector<HTMLButtonElement>(
    '[data-testid="browser-folder-menu-'+id+'"] button.browser-folder-menu-toggle',
  )??(selectedFolder.value===id
    ?document.querySelector<HTMLButtonElement>('[data-testid="browser-current-folder"]'):null)
}
function toggleFileMenu(key:string):void{
  if(!visible.value.some(item=>item.key===key))return
  fileMenuKey.value=fileMenuKey.value===key?null:key
  folderMenuId.value=null
  if(fileMenuKey.value)void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="browser-file-menu-panel"] button')?.focus())
}
const bulkDestination=ref('')
const archiveTab=ref<'all'|'archive'>('all')
type PrimarySection='all'|'personal'|'assignments'
const primarySection=ref<PrimarySection>('all')
function choosePrimarySection(next:PrimarySection|'archive'):void{
  if(assignmentScope.value!==null){
    assignmentScope.value=null
    const query={...route.query};delete query.assignmentId
    void router.replace({path:'/browser',query})
  }
  if(next==='archive'){
    if(!archivePrefsShown.value.useArchive)return
    archiveTab.value='archive'
    primarySection.value='all'
  }else{
    archiveTab.value='all'
    primarySection.value=next
  }
  selectedFolder.value=null
  resetFolderNavigation()
}
function openAssignmentFolder(id:string):void{
  selectedFolder.value=null
  resetFolderNavigation()
  void router.push({path:'/browser',query:{assignmentId:id}})
}
function resetFolderNavigation():void{
  cancelSelectionMode()
  searchOpen.value=false
  selectSearchFolder('current')
  search.value=''
  filter.value='all'
  document.getElementById('browser-content')?.scrollTo(0,0)
}
const archiveEntries=ref<ArchiveEntry[]>([])
const archiveCursor=ref<string|null>(null)
const archiveBusy=ref(false)
const archiveNotice=ref('')
const archiveBatchNotice=ref('')
const archiveBatchProgress=ref(0)
const archiveConfirmation=ref<{
  action:ArchiveAction;description:string;confirm:()=>void;focus:HTMLElement|null
}|null>(null)
const archivePending=ref<ArchivePending|null>(null)
const archivePendingError=ref('')
const archiveInspection=ref<ArchivePendingInspection|null>(null)
type ArchiveLocalPrefs=Awaited<ReturnType<typeof localArchivePreferences>>
const archivePrefs=ref<ArchiveLocalPrefs|null>(null)
let archivePrefsEpoch=0
const archivePrefsBusy=ref(false)
const archivePrefsNotice=ref('')
const archivePrefsConflict=ref(false)
const archivePrefsShown=computed<ArchivePreferenceValues>(()=>
  archivePrefs.value?effectiveArchivePreferenceValues(archivePrefs.value)
    :{useArchive:true,autoDeleteAfter7Days:true})
watch(()=>archivePrefsShown.value.useArchive,enabled=>{
  // The accepted Browser v3 hides the Archive tab when the user disables
  // it. Hiding is ONLY presentation, never authorization to erase or extend
  // an archived asset's signed TTL.
  if(isBrowserActive()&&!enabled&&archiveTab.value==='archive')choosePrimarySection('personal')
})
const archivePrefsConfirmed=computed(()=>
  !!archivePrefs.value?.confirmed&&!archivePrefs.value?.draft
    &&!archivePrefs.value?.pending&&!settingsApplying.value&&!archivePrefsBusy.value)
async function loadArchivePrefState():Promise<void>{
  const identity=activeSession.value,activation=activationEpoch
  const current=()=>isBrowserActive()&&activation===activationEpoch&&identity===activeSession.value
  if(!identity||!current())return
  try{
    const local=await localArchivePreferences()
    if(!current())return
    archivePrefs.value=local
    if(identity.online&&navigator.onLine!==false)
      await syncArchivePrefState()
  }catch(e){
    if(current())
      archivePrefsNotice.value='Не удалось загрузить настройки архива: '+reason(e)
  }
}
async function syncArchivePrefState():Promise<void>{
  if(!isBrowserActive()||archivePrefsBusy.value||!activeSession.value?.online)return
  const identity=activeSession.value,epoch=++archivePrefsEpoch
  const current=()=>isBrowserActive()&&identity===activeSession.value&&epoch===archivePrefsEpoch
  archivePrefsBusy.value=true
  try{
    const result=await synchronizeArchivePreferences()
    if(!current())return
    archivePrefs.value=result.data
    archivePrefsConflict.value=result.state==='conflict'
    archivePrefsNotice.value=result.state==='conflict'
      ?'Настройки на другом устройстве изменились. Локальный вариант сохранён, перезапись запрещена.'
      :result.state==='uploaded'?'Настройки архива подтверждены сервером.'
        :'Настройки архива получены с сервера.'
  }catch(e){
    if(current()){
      archivePrefsNotice.value='Изменения сохранены локально, но не подтверждены сервером: '+reason(e)
      // A failed response can leave an exact signed pending command in the
      // encrypted outbox. Re-read it before enabling another edit.
      try{
        const local=await localArchivePreferences()
        if(current())archivePrefs.value=local
      }catch{if(current())archivePrefs.value=null}
    }
  }finally{
    if(epoch===archivePrefsEpoch)archivePrefsBusy.value=false
  }
}
async function setArchivePref(key:keyof ArchivePreferenceValues,value:boolean):Promise<void>{
  const identity=activeSession.value,activation=activationEpoch
  if(!identity||!archivePrefs.value||settingsApplying.value||archivePrefsBusy.value||archivePrefs.value.pending)return
  settingsApplying.value=true
  settingsError.value=''
  try{
    const updated=await editArchivePreferences({[key]:value})
    if(!isBrowserActive()||activation!==activationEpoch||!sameSessionDevice(identity,activeSession.value))return
    archivePrefs.value=updated
    archivePrefsNotice.value='Настройки архива ожидают подтверждения сервера.'
    archivePrefsConflict.value=false
    if(!archivePrefsShown.value.useArchive&&browserOpenFirst.value==='archive')updateBrowserOpenFirst('personal')
    if(activeSession.value?.online&&navigator.onLine)void syncArchivePrefState()
  }catch(e){
    if(activation===activationEpoch&&sameSessionDevice(identity,activeSession.value))
      settingsError.value='Не удалось применить настройки: '+reason(e)
  }finally{
    if(activation===activationEpoch)settingsApplying.value=false
  }
}
function updateBrowserSort(next:CatalogSort):void{
  sort.value=next
  saveBrowserSort(next)
}
async function acceptServerArchivePrefs():Promise<void>{
  if(archivePrefsBusy.value||!activeSession.value?.online
    ||!window.confirm('Заменить неподтверждённый локальный вариант настройками с сервера? Файлы и архивные записи не удаляются.'))return
  const identity=activeSession.value,activation=activationEpoch
  archivePreferenceMutation.value=true
  archivePrefsBusy.value=true
  try{
    const current=await discardArchivePreferenceDraft()
    if(!isBrowserActive()||activation!==activationEpoch||identity!==activeSession.value)return
    archivePrefs.value=current
    archivePrefsConflict.value=false
    archivePrefsNotice.value='Загружены подтверждённые серверные настройки.'
  }catch(e){
    if(isBrowserActive()&&activation===activationEpoch&&identity===activeSession.value)
      archivePrefsNotice.value='Не удалось принять серверные настройки: '+reason(e)
  }finally{
    if(activation===activationEpoch)archivePreferenceMutation.value=false
    if(isBrowserActive()&&activation===activationEpoch&&identity===activeSession.value)archivePrefsBusy.value=false
  }
}
async function refreshArchivePending():Promise<void>{
  const identity=activeSession.value,epoch=activationEpoch
  const current=()=>isBrowserActive()&&identity===activeSession.value&&epoch===activationEpoch
  if(!identity||!current())return
  try{
    const item=await getPendingArchiveAction()
    if(current()){
      archivePending.value=item
      if(!item)archiveInspection.value=null
      archivePendingError.value=''
    }
  }catch(e){
    if(current())
      archivePendingError.value='Не удалось прочитать зашифрованную очередь: '+reason(e)
  }
}
const archiveWriteEnabled=ref(false)
const archiveCleanupEnabled=ref(false)
const archivedByKey=computed(()=>new Map(
  archiveEntries.value.map(entry=>[entry.kind+':'+entry.assetId,entry] as const)
))
const pendingPhysicalDeletes=computed(()=>archivePrefsShown.value.useArchive?[]
  :archiveEntries.value.filter(entry=>entry.state==='deleting'&&entry.physicalStatus==='pending_gc'))
const folders=computed(()=>folderChildren(folderWorkspace.value,selectedFolder.value))
const breadcrumb=computed(()=>folderPath(folderWorkspace.value,selectedFolder.value))
function upOneFolder():void{
  if(selectedFolder.value===null)return
  const path=breadcrumb.value
  selectedFolder.value=path.length>1?path[path.length-2]!.id:null
  resetFolderNavigation()
}
const allFolders=computed(()=>Object.values(folderWorkspace.value.folders)
  .sort((a,b)=>a.name.localeCompare(b.name,'ru')))
/**
 * Browser v3: the move dropdown must never OFFER moving a folder into
 * itself or any descendant. The domain's cycle validation remains the
 * authoritative guard for manipulated events and concurrent edits.
 */
function validFolderMoveTargets(id:string){
  const workspace=folderWorkspace.value
  return allFolders.value.filter(candidate=>{
    let cursor:string|null=candidate.id,steps=0
    while(cursor!==null&&steps++<300){
      if(cursor===id)return false
      cursor=workspace.folders[cursor]?.parentId??null
    }
    return cursor===null
  })
}
function folderLoadedRows(folderId:string):CatalogItem[]{
  return folderCoverIndex.value.get(folderId)?.items??[]
}
function folderLoadedCount(folderId:string):number{
  return folderCoverIndex.value.get(folderId)?.total??0
}
function canEditViaPrivateCopy(item:CatalogItem):boolean{
  if(item.source!=='media'||!item.local||item.expiresAt<=Date.now())
    return false
  const row=localMedia.value.find(media=>media.mediaId===item.id)
  // Only personal local media. A signed assignment capture MUST NOT
  // be copied as if it were an independently editable owner file.
  return mayCopyPersonalMediaSource(row)
}
const treeNodes=computed(()=>{
  const workspace=folderWorkspace.value
  const results:{id:string;name:string;depth:number;children:number}[]=[]
  const walk=(parentId:string|null,depth:number):void=>{
    for(const node of folderChildren(workspace,parentId)){
      const children=folderChildren(workspace,node.id).length+folderLoadedCount(node.id)
      results.push({id:node.id,name:node.name,depth,children})
      if(treeExpanded.value.includes(node.id)&&depth<300)walk(node.id,depth+1)
    }
  }
  walk(selectedFolder.value,0)
  return results
})
type SystemSection='personal'|'assignments'|'archive'
type FolderCard={id:string;name:string;parentId:string|null;depth:number;children:number;
  createdAt?:number;assignmentId?:string;section?:SystemSection}
const assignmentFolderCards=computed<FolderCard[]>(()=>assignmentFolders.value.map(item=>({
  id:'assignment:'+item.id,name:item.name,parentId:null,depth:0,children:0,assignmentId:item.id,
})))
const assignmentTreeRootOpen=computed(()=>view.value==='tree'
  &&primarySection.value==='all'&&selectedFolder.value===null
  &&archiveTab.value==='all'&&assignmentScope.value===null
  &&treeExpanded.value.includes('section:assignments'))
function sectionTreeOpen(section:SystemSection):boolean{
  return view.value==='tree'&&primarySection.value==='all'&&selectedFolder.value===null
    &&archiveTab.value==='all'&&assignmentScope.value===null
    &&(section!=='archive'||archivePrefsShown.value.useArchive)
    &&treeExpanded.value.includes('section:'+section)
}
const rootSectionCards=computed<FolderCard[]>(()=>{
  const sections:ReadonlyArray<{section:SystemSection;name:string}>=[
    {section:'personal',name:t('Мои фото')},{section:'assignments',name:t('Задания')},{section:'archive',name:t('Архив')},
  ]
  return sections.filter(item=>item.section!=='archive'||archivePrefsShown.value.useArchive)
    .map(item=>({...item,id:'section:'+item.section,parentId:null,depth:0,children:0}))
})
const folderCards=computed<FolderCard[]>(()=>{
  if(archiveTab.value!=='all'||assignmentScope.value!==null)return []
  const assignmentCards=(depth:number)=>assignmentFolderCards.value.map(folder=>({
    ...folder,depth,parentId:depth===0?null:'section:assignments',children:folderLoadedCount(folder.id),
  }))
  if(primarySection.value==='assignments')return assignmentCards(0)
  if(primarySection.value==='personal'&&selectedFolder.value===null)return []
  const rows=view.value==='tree'
    ?treeNodes.value.map(node=>({...folderWorkspace.value.folders[node.id]!,depth:node.depth,children:node.children}))
    :folders.value.map(folder=>({...folder,depth:0,children:0}))
  if(primarySection.value==='all'&&selectedFolder.value===null){
    const sections=rootSectionCards.value.flatMap(folder=>{
      if(folder.section!=='assignments')
        return [{...folder,children:folderLoadedCount(folder.id)}]
      const section={...folder,children:assignmentFolderCards.value.length}
      return assignmentTreeRootOpen.value?[section,...assignmentCards(1)]:[section]
    })
    return [...sections,...rows]
  }
  return rows
})
const menuFolder=computed(()=>{
  const id=folderMenuId.value
  if(!id)return undefined
  return folderCards.value.find(folder=>folder.id===id)??(selectedFolder.value===id
    &&folderWorkspace.value.folders[id]
    ?{...folderWorkspace.value.folders[id],depth:0,children:0} as FolderCard:undefined)
})
function openFolderCard(folder:FolderCard):void{
  if(folder.section)choosePrimarySection(folder.section)
  else if(folder.assignmentId)openAssignmentFolder(folder.assignmentId)
  else{
    selectedFolder.value=folder.id
    resetFolderNavigation()
  }
}
function toggleTreeFolder(id:string):void{
  if(!folderWorkspace.value.folders[id]&&!folderCards.value.some(folder=>folder.id===id&&folder.children))return
  if(treeExpanded.value.includes(id))
    treeExpanded.value=treeExpanded.value.filter(x=>x!==id)
  else treeExpanded.value=[...treeExpanded.value,id]
}
const importFolderOptions=computed(()=>allFolders.value.map(folder=>({
  id:folder.id,
  label:folderPath(folderWorkspace.value,folder.id)
    .map(part=>part.name).join(' / '),
})))
const searchFolderOptions=computed(()=>[
  ...rootSectionCards.value.map(folder=>({id:folder.id,label:folder.name})),
  ...assignmentFolderCards.value.map(folder=>({id:folder.id,label:t('Задания')+' / '+folder.name})),
  ...importFolderOptions.value,
])
const currentFolderName=computed(()=>currentAssignmentFolder.value?.name
  ??breadcrumb.value.at(-1)?.name
  ??(archiveTab.value==='archive'?t('Архив'):primarySection.value==='assignments'?t('Задания')
    :primarySection.value==='personal'?t('Мои фото'):t('Все')))
function selectSearchFolder(value:string):void{
  if(value==='all'||value==='current'){
    searchFolderScope.value=value
    searchSelectedFolder.value=null
  }else if(searchFolderOptions.value.some(folder=>folder.id===value)){
    searchFolderScope.value='selected'
    searchSelectedFolder.value=value
  }
}
watch([searchFolderOptions,folderReady,assignmentFoldersLoading],([folders,ready,loading])=>{
  if(isBrowserActive()&&ready&&!loading&&searchSelectedFolder.value&&!folders.some(folder=>folder.id===searchSelectedFolder.value))
    selectSearchFolder('current')
})

const items=computed(()=>buildCatalog(
  localPhotos.value,[
    ...cloudPhotos.value,
    ...archiveEntries.value.filter(x=>x.kind==='photo'&&x.state!=='restored').map(x=>({
      photoId:x.assetId,expiresAt:x.expiresAt,metadataAssetId:null,
    })),
  ],localMedia.value,[
    ...cloudMedia.value,
    ...archiveEntries.value.filter(x=>x.kind==='media'&&x.mediaType!==null
      &&x.state!=='restored').map(x=>({
      mediaId:x.assetId,mediaType:x.mediaType!,// Nullable archive byte counts must not be displayed/sorted as zero.
       plainBytes:x.plainBytes??Number.NaN,
      expiresAt:x.expiresAt,
    })),
  ],
).filter(item=>archivedByKey.value.get(item.key)?.physicalStatus!=='verified_absent'))
// Build the 2×2 covers ONCE per authenticated catalog/folder revision.
// The previous per-folder function scanned every file 4+ times during render.
// Rows are bounded to four; the count includes known nested descendants only.
const folderCoverIndex=computed(()=>{
  const workspace=folderWorkspace.value
  const result=new Map<string,{items:CatalogItem[];total:number;hasOtherMedia:boolean;expiresAt:number}>()
  const emptyCover=()=>({items:[],total:0,hasOtherMedia:false,expiresAt:Infinity})
  for(const id of Object.keys(workspace.folders)){
    result.set(id,emptyCover())
  }
  for(const folder of [...assignmentFolderCards.value,...rootSectionCards.value]){
    result.set(folder.id,emptyCover())
  }
  const add=(folderId:string,item:CatalogItem)=>{
    const summary=result.get(folderId)
    if(!summary)return
    summary.total++
    if(item.type!=='photo')summary.hasOtherMedia=true
    if(Number.isSafeInteger(item.expiresAt)&&item.expiresAt>0)
      summary.expiresAt=Math.min(summary.expiresAt,item.expiresAt)
    if(summary.items.length<4)summary.items.push(item)
  }
  for(const item of items.value){
    const archived=archivedByKey.value.get(item.key)?.state
    if(archived==='archived'||archived==='deleting'){
      add('section:archive',item)
      continue
    }
    const id=catalogAssignmentIds.value.get(item.key)
    if(id&&namedAssignmentIds.value.has(id)){
      add('section:assignments',item)
      add('assignment:'+id,item)
    }else if(isPersonalRootFile(item))add('section:personal',item)
    let parent:string|null=workspace.placements[item.key]??null
    let hops=0
    while(parent!==null&&hops++<300){
      add(parent,item)
      parent=workspace.folders[parent]?.parentId??null
    }
  }
  return result
})
// P2 has no independent cloud thumbnail. Decode its local copy only; a
// recovered owner can share the wrapped DEK without fetching original chunks.
const folderThumbnailUrls=ref<Record<string,string>>({})
let folderThumbnailEpoch=0
let folderThumbnailOwner:typeof activeSession.value=null
function revokeFolderThumbnails():void{
  ++folderThumbnailEpoch
  for(const url of Object.values(folderThumbnailUrls.value))
    URL.revokeObjectURL(url)
  folderThumbnailUrls.value={}
  folderThumbnailOwner=null
}
const folderThumbnailCandidateKeys=computed(()=>{
  const keys:string[]=[]
  const add=(row:CatalogItem):void=>{
    if(row.type==='photo'&&(row.local||row.source==='photo'&&row.cloud&&activeSession.value?.online)
      &&!keys.includes(row.key))
      keys.push(row.key)
  }
  // At most 8 folder cards × 4 cells, capped to 12 decoded images.
  for(const folder of folderCards.value.slice(0,8)){
    for(const row of folderLoadedRows(folder.id)){
      add(row)
      if(keys.length>=12)return keys
    }
  }
  // The same small in-memory preview serves actual list/grid file rows.
  for(const row of visible.value.slice(0,12)){
    add(row)
    if(keys.length>=16)break
  }
  return keys
})
async function warmFolderThumbnails():Promise<void>{
  if(!isBrowserActive())return
  const owner=activeSession.value
  if(folderThumbnailOwner!==owner){
    revokeFolderThumbnails()
    folderThumbnailOwner=owner
  }
  const token=++folderThumbnailEpoch
  const selected=new Set(folderThumbnailCandidateKeys.value)
  const existing={...folderThumbnailUrls.value}
  for(const [key,url] of Object.entries(existing)){
    if(selected.has(key))continue
    URL.revokeObjectURL(url)
    delete existing[key]
  }
  folderThumbnailUrls.value=existing
  if(!owner)return
  // Sequential crypto/decoding bounds peak decoded memory to one image.
  for(const key of selected){
    if(token!==folderThumbnailEpoch||owner!==activeSession.value)return
    if(folderThumbnailUrls.value[key])continue
    const row=items.value.find(item=>item.key===key
      &&item.type==='photo')
    if(!row)continue
    try{
      const blob=row.source==='photo'
        // P1's authenticated master contract is JPEG; decryptAsset returns
        // an untyped Blob. Supply the codec hint, then really decode/re-encode.
        ?new Blob([row.local?await readLocalPhoto(row.id):await readCloudPhoto(row.id)],{type:'image/jpeg'})
        :(await readLocalMedia(row.id)).blob
      if(token!==folderThumbnailEpoch||owner!==activeSession.value)return
      const jpeg=await makeBrowserFolderThumbnail(blob)
      if(token!==folderThumbnailEpoch||owner!==activeSession.value)return
      const url=URL.createObjectURL(jpeg)
      if(token!==folderThumbnailEpoch||owner!==activeSession.value){
        URL.revokeObjectURL(url)
        return
      }
      folderThumbnailUrls.value={...folderThumbnailUrls.value,[key]:url}
    }catch{
      // Decryption, MIME, codec and memory failures produce the neutral icon.
      // Never display raw bytes or treat failed decryption as successful.
    }
  }
}
// Classification is a VISUAL scope only. The assignment page owns server
// roster/ACL enforcement. Cloud-only index rows have no signed capture
// provenance and cannot be falsely categorized as assigned media here.
const catalogAssignmentIds=computed(()=>{
  const scoped=new Map<string,string>()
  for(const photo of cloudPhotos.value){
    const id=readAssignmentScope(photo.assignmentId)
    if(id)scoped.set('photo:'+photo.photoId,id)
  }
  for(const photo of localPhotos.value){
    const cached=photo.assignmentCatalogBinding
    if(cached&&!cloudPhotos.value.some(x=>x.photoId===photo.photoId)&&assignmentFolders.value.some(x=>x.id===cached.assignmentId&&x.filesOpen))scoped.set('photo:'+photo.photoId,cached.assignmentId)
    if(photo.capture)scoped.set('photo:'+photo.photoId,photo.capture.assignmentId)
  }
  for(const media of cloudMedia.value){
    const id=readAssignmentScope(media.assignmentId)
    if(id)scoped.set('media:'+media.mediaId,id)
  }
  for(const media of localMedia.value){
    const cached=media.assignmentCatalogBinding
    if(cached&&!cloudMedia.value.some(x=>x.mediaId===media.mediaId)&&assignmentFolders.value.some(x=>x.id===cached.assignmentId&&x.filesOpen))scoped.set('media:'+media.mediaId,cached.assignmentId)
    const proof=media.assignmentEdit??media.assignmentImport??media.capture
    if(!proof||media.ownerAssignmentState==='conflict'||scoped.has('media:'+media.mediaId))continue
    try{
      // Display classification only; the file reader still verifies its proof.
      const capture=JSON.parse(proof.contract) as {assignmentId?:unknown}
      const id=readAssignmentScope(capture.assignmentId)
      if(id)scoped.set('media:'+media.mediaId,id)
    }catch{ /* Malformed capture data cannot broaden a scoped list. */ }
  }
  return scoped
})
// The encrypted workspace stores a real folder ID or no placement. Existing
// top-level user folders belong to «Все», while unassigned and unplaced
// media have a single implicit parent «Мои фото».
function isPersonalRootFile(item:CatalogItem):boolean{
  return !catalogAssignmentIds.value.has(item.key)
    &&!Object.hasOwn(folderWorkspace.value.placements,item.key)
}
const searchScope=computed(()=>{
  const authenticatedRows=filterCatalog(items.value,{
    type:filter.value,query:'',sort:sort.value,
  })
  const assignmentId=(item:CatalogItem)=>catalogAssignmentIds.value.get(item.key)
  const isArchived=(item:CatalogItem)=>{
    const state=archivedByKey.value.get(item.key)?.state
    return state==='archived'||state==='deleting'
  }
  if(searchOpen.value){
    const target=searchFolderScope.value==='selected'?searchSelectedFolder.value
      :searchFolderScope.value==='all'?null
      :archiveTab.value==='archive'?'section:archive'
      :assignmentScope.value!==null?'assignment:'+assignmentScope.value
      :selectedFolder.value??(primarySection.value==='all'?null:'section:'+primarySection.value)
    if(searchFolderScope.value==='selected'&&target===null)return []
    return authenticatedRows.filter(item=>{
      if(isArchived(item))return archivePrefsShown.value.useArchive&&(target===null||target==='section:archive')
      if(target===null)return true
      if(target==='section:archive')return false
      if(target==='section:personal')return isPersonalRootFile(item)
      if(target==='section:assignments')return namedAssignmentIds.value.has(assignmentId(item)??'')
      if(target.startsWith('assignment:'))return target==='assignment:'+assignmentId(item)
      const parent=folderWorkspace.value.placements[item.key]
      return !!parent&&folderPath(folderWorkspace.value,parent).some(folder=>folder.id===target)
    })
  }
  const archiveExpanded=sectionTreeOpen('archive')
  const rows=authenticatedRows.filter(item=>isArchived(item)
    ?archiveTab.value==='archive'||archiveExpanded:archiveTab.value==='all')
  const scopedRows=assignmentScope.value!==null
    ?rows.filter(item=>assignmentId(item)===assignmentScope.value)
    :archiveTab.value==='archive'||selectedFolder.value!==null
      ?rows
      :primarySection.value==='assignments'
        ?rows.filter(item=>{
          const id=assignmentId(item)
          return !!id&&namedAssignmentIds.value.has(id)
            &&view.value==='tree'&&treeExpanded.value.includes('assignment:'+id)
        })
        :rows.filter(item=>{
          if(isArchived(item))return archiveExpanded
          if(isPersonalRootFile(item))
            return primarySection.value==='personal'||sectionTreeOpen('personal')
          if(primarySection.value!=='all')return false
          const id=assignmentId(item)
          if(!id)return true // A file placed in a user folder has an explicit parent.
          // The account may still own files after the assignment record expires.
          return assignmentTreeRootOpen.value&&treeExpanded.value.includes('assignment:'+id)
            ||!assignmentFoldersLoading.value&&!namedAssignmentIds.value.has(id)
        })
  // Folders are encrypted virtual client metadata. An all-folder query
  // sees ONLY rows already loaded from authenticated catalog endpoints.
  // Archive already has its own scope, independent of the active folder.
  if(archiveTab.value==='archive'||!folderReady.value)return scopedRows
  if(assignmentScope.value!==null||primarySection.value==='assignments')return scopedRows
  if(view.value==='tree')return scopedRows.filter(item=>
    !!treeFilePlacement(item)||(folderWorkspace.value.placements[item.key]??null)===selectedFolder.value)
  return scopeCatalogFolders(scopedRows,folderWorkspace.value.placements,selectedFolder.value,false)
})
const visible=computed(()=>filterCatalog(searchScope.value,{
  type:'all',query:search.value,sort:sort.value,names:catalogDisplayMetadata.value,
  privateMatches:privateSearchResult.value?.query===normalizePrivateSearch(search.value)
    ?privateSearchResult.value.matches:undefined,
}))
const headingSummary=computed(()=>{
  if(assignmentScope.value!==null)return folderCoverIndex.value.get('assignment:'+assignmentScope.value)
  if(archiveTab.value==='archive')return folderCoverIndex.value.get('section:archive')
  if(selectedFolder.value!==null)return folderCoverIndex.value.get(selectedFolder.value)
  if(primarySection.value!=='all')return folderCoverIndex.value.get('section:'+primarySection.value)
  const archive=archivePrefsShown.value.useArchive?null:archivedByKey.value
  const rows=archive?items.value.filter(item=>{
    const state=archive.get(item.key)?.state
    return state!=='archived'&&state!=='deleting'
  }):items.value
  return {total:rows.length,hasOtherMedia:rows.some(item=>item.type!=='photo')}
})
const folderPluralRules=new Intl.PluralRules('ru')
function catalogDate(date:number):string{
  return new Date(date).toLocaleDateString(displayedLanguage.value,{day:'numeric',month:'short'})
}
const headingFolderCount=computed(()=>folderCards.value.filter(folder=>folder.depth===0).length)
const headingFolderLabel=computed(()=>{
  if(displayedLanguage.value==='en')return headingFolderCount.value===1?'folder':'folders'
  const form=folderPluralRules.select(headingFolderCount.value)
  return form==='one'?'папка':form==='few'?'папки':'папок'
})
const treeFolderDepths=computed(()=>new Map(treeNodes.value.map(folder=>[folder.id,folder.depth])))
function treeFilePlacement(item:CatalogItem):{groupId:string;depth:number}|null{
  if(view.value!=='tree'||assignmentScope.value!==null||searchOpen.value)return null
  const archived=archivedByKey.value.get(item.key)?.state
  if(archived==='archived'||archived==='deleting')
    return sectionTreeOpen('archive')?{groupId:'browser-section-archive',depth:1}:null
  const id=catalogAssignmentIds.value.get(item.key)
  if((primarySection.value==='assignments'||assignmentTreeRootOpen.value)
    &&id&&namedAssignmentIds.value.has(id)&&treeExpanded.value.includes('assignment:'+id))
    return {groupId:'browser-assignment-items-'+id,depth:assignmentTreeRootOpen.value?2:1}
  const parent=folderWorkspace.value.placements[item.key]
  if(parent&&primarySection.value!=='assignments'&&archiveTab.value==='all'
    &&treeExpanded.value.includes(parent)){
    const depth=treeFolderDepths.value.get(parent)
    if(depth!==undefined)return {groupId:'browser-child-files-'+parent,depth:depth+1}
  }
  if(isPersonalRootFile(item)&&sectionTreeOpen('personal'))return {groupId:'browser-section-personal',depth:1}
  return null
}
function catalogGroupId(folder:FolderCard):string{
  if(folder.assignmentId)return 'browser-assignment-items-'+folder.assignmentId
  if(folder.section)return 'browser-section-'+folder.section
  return 'browser-child-files-'+folder.id
}
type CatalogRow=BrowserCatalogRow<FolderCard,CatalogItem>
const catalogRows=computed(()=>{
  const root:CatalogRow[]=[]
  const groups=new Map<string,CatalogRow[]>()
  const foldersById=new Map(folderCards.value.map(folder=>[folder.id,folder]))
  if(!searchOpen.value){
    for(const folder of folderCards.value){
      const groupId=catalogGroupId(folder),children:CatalogRow[]=[]
      const parent=folder.depth>0&&folder.parentId?foldersById.get(folder.parentId):undefined
      const siblings=parent?groups.get(catalogGroupId(parent))??root:root
      siblings.push({key:folder.id,folder,groupId,children})
      groups.set(groupId,children)
    }
  }
  for(const file of visible.value){
    const placement=treeFilePlacement(file)
    const siblings=placement?groups.get(placement.groupId)??root:root
    siblings.push({key:file.key,file,depth:placement?.depth??0})
  }
  const sortFields=(row:CatalogRow)=>'file' in row?row.file:{
    id:row.folder.id,key:row.key,name:row.folder.name,createdAt:row.folder.createdAt??null,
    bytes:null,expiresAt:folderCoverIndex.value.get(row.key)?.expiresAt??Infinity,
  }
  const order=(rows:CatalogRow[])=>rows.sort((a,b)=>{
    if(foldersFirst.value){
      const folderRank=Number('file' in a)-Number('file' in b)
      if(folderRank)return folderRank
    }
    return compareCatalogEntries(sortFields(a),sortFields(b),sort.value,catalogDisplayMetadata.value)
  })
  for(const siblings of groups.values())order(siblings)
  return order(root)
})
watch([activeSession,folderThumbnailCandidateKeys],
  ()=>{void warmFolderThumbnails()},{immediate:true})

function catalogFolderNames(item:CatalogItem):string[]{
  const archived=archivedByKey.value.get(item.key)?.state
  if(archived==='archived'||archived==='deleting')return ['Архив']
  const id=catalogAssignmentIds.value.get(item.key)
  const assignment=assignmentFolders.value.find(folder=>folder.id===id)
  if(assignment)return ['Задания',assignment.name]
  const placement=folderWorkspace.value.placements[item.key]??null
  if(!placement)return isPersonalRootFile(item)?['Мои фото']:[]
  return folderPath(folderWorkspace.value,placement).map(folder=>folder.name)
}
function catalogFolderLabel(item:CatalogItem):string{
  return catalogFolderNames(item).join(' / ')||'Все'
}
function schedulePrivateSearch():void{
  const epoch=++privateSearchEpoch
  if(privateSearchTimer!==null){
    clearTimeout(privateSearchTimer)
    privateSearchTimer=null
  }
  privateSearchResult.value=null
  privateSearchError.value=''
  privateSearchBusy.value=false
  const query=normalizePrivateSearch(search.value)
  const identity=activeSession.value
  if(!isBrowserActive()||!identity||!searchOpen.value||query.length<2||query.length>160)return
  const rows=searchScope.value
  privateSearchBusy.value=true
  privateSearchTimer=setTimeout(()=>{
    privateSearchTimer=null
    const valid=()=>epoch===privateSearchEpoch&&activeSession.value===identity
    if(valid()&&!privateSearchExpanded.value&&(photoCursor.value||mediaCursor.value))
      void expandPrivateSearch()
    const task=rows.length>200
      ?searchPrivateMetadataBatches(query,rows.slice(0,1000),valid)
      :searchPrivateMetadata(query,rows.slice(0,200),valid)
    void task.then(result=>{
        if(epoch===privateSearchEpoch&&activeSession.value===identity)
          privateSearchResult.value=result
      })
      .catch(e=>{
        if(epoch===privateSearchEpoch&&activeSession.value===identity)
          privateSearchError.value='Поиск не завершён: '+reason(e)
      })
      .finally(()=>{
        if(epoch===privateSearchEpoch)
          privateSearchBusy.value=false
      })
  },250)
}
/**
 * Bounded wider search: download only authenticated, opaque
 * photo/media index pages (max 500 per protocol) and never send the user
 * query, metadata plaintext, tags or folder labels over HTTP.
 *
 * All validation happens BEFORE publishing any newly loaded rows. A changed
 * query, account, route refresh or offline transition cancels the scan.
 */
async function expandPrivateSearch():Promise<void>{
  const identity=activeSession.value
  const query=normalizePrivateSearch(search.value)
  if(!isBrowserActive()||!identity?.online||typeof navigator!=='undefined'&&navigator.onLine===false
    ||privateExpansionBusy.value||busy.value||archiveTab.value!=='all'
    ||query.length<2||query.length>160)return
  const token=++privateExpansionEpoch
  const catGeneration=generation
  const assignmentAtStart=assignmentScope.value
  const scopeAtStart=searchFolderScope.value
  const folderAtStart=searchSelectedFolder.value
  const requestedAssignment=scopeAtStart==='current'?assignmentAtStart
    :scopeAtStart==='selected'&&folderAtStart?.startsWith('assignment:')
      ?folderAtStart.slice('assignment:'.length):null
  const valid=()=>token===privateExpansionEpoch
    &&identity===activeSession.value&&generation===catGeneration
    &&normalizePrivateSearch(search.value)===query
    &&searchFolderScope.value===scopeAtStart
    &&searchSelectedFolder.value===folderAtStart
    &&archiveTab.value==='all'
    &&(typeof navigator==='undefined'||navigator.onLine!==false)
  privateExpansionBusy.value=true
  privateSearchExpanded.value=true
  try{
    const [photos,media]=await Promise.all([
      loadBoundedCatalogIndex(
        after=>listCloudPhotos(after,requestedAssignment||undefined),row=>row.photoId,valid,
      ),
      loadBoundedCatalogIndex(listCloudMedia,row=>row.mediaId,valid),
    ])
    if(!valid())return
    // Local-first state is never discarded. Do not replace a previously
    // manually loaded larger index with a 500-row bounded first-page scan.
    if(requestedAssignment===assignmentAtStart&&cloudPhotos.value.length<=photos.items.length){
      cloudPhotos.value=photos.items
      photoCursor.value=photos.nextCursor
    }else{
      const known=new Map(cloudPhotos.value.map(x=>[x.photoId,x] as const))
      for(const item of photos.items)known.set(item.photoId,item)
      cloudPhotos.value=[...known.values()]
    }
    if(cloudMedia.value.length<=media.items.length){
      cloudMedia.value=media.items
      mediaCursor.value=media.nextCursor
    }else{
      const known=new Map(cloudMedia.value.map(x=>[x.mediaId,x] as const))
      for(const item of media.items)known.set(item.mediaId,item)
      cloudMedia.value=[...known.values()]
    }
    // Expanded authenticated index pages may include many folders, but a
    // wider network fetch must never change the explicit local search scope.
  }catch{
    // If the wider index is unavailable, the authenticated rows already
    // loaded remain searchable.
  }finally{
    if(token===privateExpansionEpoch)privateExpansionBusy.value=false
  }
}

async function loadArchiveMore():Promise<void>{
  const s=activeSession.value
  if(!s?.online||archiveBusy.value||!archiveCursor.value)return
  archiveBusy.value=true
  const cursor=archiveCursor.value
  try{
    const page=await listArchivePage(cursor)
    if(s!==activeSession.value)return
    const ids=new Set(archiveEntries.value.map(x=>x.entryId))
    archiveEntries.value=[...archiveEntries.value,
      ...page.items.filter(x=>!ids.has(x.entryId))]
    archiveCursor.value=page.nextCursor
    archiveWriteEnabled.value=page.writeEnabled
    archiveCleanupEnabled.value=page.autoCleanupEnabled
  }catch(e){
    if(s===activeSession.value)archiveNotice.value='Архив: '+reason(e)
  }finally{
    if(s===activeSession.value)archiveBusy.value=false
  }
}
async function inspectArchivePending():Promise<void>{
  if(archiveBusy.value||!archivePending.value||!activeSession.value?.online)
    return
  const session=activeSession.value
  archiveBusy.value=true
  archiveNotice.value=''
  try{
    const result=await inspectPendingArchiveAction()
    if(session!==activeSession.value)return
    archiveInspection.value=result
    archiveNotice.value=result?.status==='committed'
      ?'Сервер подтвердил ранее принятую подписанную операцию.'
      :result?.status==='obsolete'
        ?'Сервер подтвердил конфликт: исходная ревизия больше не действительна. Запрос не выполнен и не может быть принят позднее.'
        :'Исходная операция ещё может быть выполнена сервером. Снимать её с очереди небезопасно.'
    await refreshArchivePending()
    if(result?.status==='committed'){
      const page=await listArchivePage()
      if(session!==activeSession.value)return
      archiveEntries.value=page.items
      archiveCursor.value=page.nextCursor
      void refresh()
    }
  }catch(e){
    if(session===activeSession.value)
      archiveNotice.value='Не удалось подтвердить состояние запроса: '+reason(e)
  }finally{
    if(session===activeSession.value)archiveBusy.value=false
  }
}
async function discardArchiveObsolete():Promise<void>{
  if(archiveBusy.value||archiveInspection.value?.status!=='obsolete'
    ||!activeSession.value?.online
    ||!window.confirm('Снять запрос, который сервер подтвердил как устаревший? Это не выполняет удаление файла. Состояние архива будет загружено заново.'))return
  const session=activeSession.value
  archiveBusy.value=true
  try{
    await discardObsoleteArchiveAction()
    if(session!==activeSession.value)return
    archiveInspection.value=null
    archiveNotice.value='Устаревший запрос безопасно снят после повторной серверной проверки.'
    await refreshArchivePending()
    const page=await listArchivePage()
    if(session!==activeSession.value)return
    archiveEntries.value=page.items
    archiveCursor.value=page.nextCursor
    void refresh()
  }catch(e){
    if(session===activeSession.value)
      archiveNotice.value='Не удалось снять неподтверждённый запрос: '+reason(e)
  }finally{
    if(session===activeSession.value){
      archiveBusy.value=false
      await refreshArchivePending()
    }
  }
}
async function retryArchivePending():Promise<void>{
  if(archiveBusy.value||!activeSession.value?.online||!archiveWriteEnabled.value)
    return
  const identity=activeSession.value
  archiveBusy.value=true
  archiveNotice.value=''
  try{
    const result=await retryPendingArchiveAction()
    if(identity!==activeSession.value)return
    archiveNotice.value=result
      ?result.state==='deleting'?deleteStatus(result.physicalStatus):'Операция подтверждена.'
      :'Неподтверждённых операций архива нет.'
    const page=await listArchivePage()
    if(identity!==activeSession.value)return
    archiveEntries.value=page.items
    archiveCursor.value=page.nextCursor
    archiveWriteEnabled.value=page.writeEnabled
    archiveCleanupEnabled.value=page.autoCleanupEnabled
    void refresh()
  }catch(e){
    if(identity===activeSession.value)
      archiveNotice.value='Операция ещё не подтверждена, подписанный запрос сохранён: '+reason(e)
  }finally{
    if(identity===activeSession.value){
      archiveBusy.value=false
      await refreshArchivePending()
    }
  }
}
function deleteStatus(physicalStatus:string):string{
  return physicalStatus==='verified_absent'
    ?'Файл удалён.'
    :'Хранилище не завершило удаление. Повторите попытку.'
}
async function retryFileCleanup(key:string):Promise<void>{
  const entry=archivedByKey.value.get(key)
  const identity=activeSession.value
  if(entry?.state!=='deleting'||archiveBusy.value||!identity?.online)return
  closeFileMenu()
  archiveBusy.value=true
  try{
    const removed=await retryArchiveCleanup(entry)
    if(identity!==activeSession.value)return
    archiveNotice.value=deleteStatus(removed?'verified_absent':'pending_gc')
    void refresh()
  }catch(e){
    if(identity===activeSession.value)archiveNotice.value='Не удалось завершить удаление: '+reason(e)
  }finally{
    if(identity===activeSession.value)archiveBusy.value=false
  }
}
function requestArchiveConfirmation(action:ArchiveAction,description:string,confirm:()=>void):void{
  const identity=activeSession.value
  archiveConfirmation.value={
    action,description,focus:document.activeElement instanceof HTMLElement?document.activeElement:null,
    confirm:()=>{if(identity===activeSession.value)confirm()},
  }
  void nextTick(()=>document.querySelector<HTMLElement>('[data-testid="browser-archive-confirmation"]')?.focus())
}
function closeArchiveConfirmation():void{
  const focus=archiveConfirmation.value?.focus
  archiveConfirmation.value=null
  if(focus)void nextTick(()=>{
    if(focus.isConnected)focus.focus()
    else document.querySelector<HTMLElement>('[data-testid="browser-header-more"]')?.focus()
  })
}
function confirmArchiveOperation():void{
  const confirm=archiveConfirmation.value?.confirm
  closeArchiveConfirmation()
  confirm?.()
}
async function archiveAction(item:CatalogItem,action:ArchiveAction,confirmed=false):Promise<void>{
  if(archiveBusy.value||busy.value||!activeSession.value?.online
    ||!archiveWriteEnabled.value)return
  const entry=archivedByKey.value.get(item.key)
  if(action==='restore'&&!entry)return
  if(action==='archive'&&!archivePrefsConfirmed.value
    ||action==='delete'&&archiveTab.value==='all'
      &&(!archivePrefsConfirmed.value||archivePrefsShown.value.useArchive))
    return
  if(!confirmed&&action!=='restore'){
    const name=catalogDisplayMetadata.value[item.key]?.name??item.id.slice(0,8)
    requestArchiveConfirmation(action,action==='delete'
      ?'Удалить «'+name+'»? Восстановление невозможно.'
      :'Переместить «'+name+'» в архив? Срок хранения сохранится.',
    ()=>{void archiveAction(item,action,true)})
    return
  }
  const identity=activeSession.value
  archiveBusy.value=true
  archiveNotice.value=''
  try{
    const result=await signedArchiveAction(entry??item,action)
    if(identity!==activeSession.value)return
    archiveNotice.value=result.state==='archived'
      ?'Файл помещён в архив на сервере.'
      :result.state==='restored'
        ?'Файл восстановлен из архива. Срок хранения не изменился.'
        :deleteStatus(result.physicalStatus)
    const page=await listArchivePage()
    if(identity!==activeSession.value)return
    archiveEntries.value=page.items
    archiveCursor.value=page.nextCursor
    archiveWriteEnabled.value=page.writeEnabled
    archiveCleanupEnabled.value=page.autoCleanupEnabled
    void refresh()
  }catch(e){
    if(identity===activeSession.value){
      const code=reason(e)
      archiveNotice.value=code==='api.http_409'
        ?'Операция отклонена. Проверьте, не отправлен ли файл в задание, не выдавался ли к нему доступ и не изменился ли его статус.'
        :'Операция архива не подтверждена: '+code
    }
  }finally{
    if(identity===activeSession.value){
      archiveBusy.value=false
      await refreshArchivePending()
    }
  }
}
async function runArchiveBatch(action:ArchiveAction,confirmedKeys?:readonly string[]):Promise<void>{
  if(archiveBusy.value||folderBusy.value||busy.value
    ||archivePending.value||!archiveWriteEnabled.value
    ||!archivePrefsConfirmed.value||!activeSession.value?.online)return
  let plan
  try{
    plan=planArchiveBatch({
      selectedKeys:selectedKeys.value,
      visible:visible.value,archived:archivedByKey.value,
      tab:archiveTab.value,useArchive:archivePrefsShown.value.useArchive,
      action,
    })
  }catch(e){
    archiveBatchNotice.value='Массовая операция отклонена до отправки: '+reason(e)
    return
  }
  const irreversible=action==='delete'
  const prompt=irreversible
    ?'Окончательно удалить '+plan.rows.length+' файлов? Восстановление невозможно.'
    :action==='archive'
      ?'Переместить '+plan.rows.length+' файлов в архив? Каждый запрос будет подтверждён отдельно сервером.'
      :'Восстановить '+plan.rows.length+' файлов из архива без продления TTL?'
  if(!confirmedKeys){
    const keys=selectedKeys.value.slice()
    closeBulkActions()
    requestArchiveConfirmation(action,prompt,()=>{void runArchiveBatch(action,keys)})
    return
  }
  if(confirmedKeys.length!==selectedKeys.value.length
    ||!confirmedKeys.every(key=>selectedKeys.value.includes(key)))return
  const identity=activeSession.value
  archiveBusy.value=true
  archiveBatchNotice.value=''
  archiveBatchProgress.value=0
  let pendingCleanup=0
  try{
    const result=await executeArchiveBatch(
      plan,async(target,operation)=>{
        const receipt=await signedArchiveAction(target,operation)
        if(operation==='delete'&&receipt.physicalStatus!=='verified_absent')pendingCleanup++
        return receipt
      },
      ()=>activeSession.value===identity,
      key=>{
        selectedKeys.value=selectedKeys.value.filter(x=>x!==key)
        archiveBatchProgress.value++
      },
    )
    if(identity!==activeSession.value)return
    archiveBatchNotice.value=result.failedKey
      ?'Подтверждено '+result.completed.length+' из '+plan.rows.length+
        '. Остановлено на следующем файле: '+reason(result.failure)+
        '. Неподтверждённая подписанная операция сохранена; остальные файлы не затронуты.'
      :irreversible?(pendingCleanup
        ?'Удалено: '+(result.completed.length-pendingCleanup)+'. Нужно повторить удаление: '+pendingCleanup+'.'
        :'Удалено файлов: '+result.completed.length+'.')
        :'Обработано файлов: '+result.completed.length+'.'
    // Refresh authoritative list after partial success too; a failed
    // signed request must remain visible in the existing durable outbox.
    try{
      const page=await listArchivePage()
      if(identity!==activeSession.value)return
      archiveEntries.value=page.items
      archiveCursor.value=page.nextCursor
      archiveWriteEnabled.value=page.writeEnabled
      archiveCleanupEnabled.value=page.autoCleanupEnabled
    }catch(e){
      archiveBatchNotice.value+=' Архивный список пока не обновлён: '+reason(e)
    }
    void refresh()
  }finally{
    if(identity===activeSession.value){
      archiveBusy.value=false
      await refreshArchivePending()
    }
  }
}
async function loadMergeBackups():Promise<void>{
  const session=activeSession.value,epoch=activationEpoch
  const current=()=>isBrowserActive()&&session===activeSession.value&&epoch===activationEpoch
  if(!session||!current())return
  try{
    const items=await listFolderConflictBackups()
    if(current())mergeBackups.value=items
  }catch(e){
    if(current())
      folderNotice.value='Не удалось проверить локальные копии: '+reason(e)
  }
}
async function compareFolderConflict():Promise<void>{
  if(folderBusy.value||folderSyncBusy.value||!folderReady.value
    ||folderError.value||!activeSession.value?.online)return
  const session=activeSession.value,epoch=++folderSyncEpoch
  folderSyncBusy.value=true
  mergePlan.value=null
  mergeChoices.value={}
  try{
    const plan=await prepareFolderConflict()
    if(session!==activeSession.value||epoch!==folderSyncEpoch)return
    mergePlan.value=plan
    folderSyncStatus.value='Сравнение выполнено локально: проверьте изменения перед объединением.'
  }catch(e){
    if(session===activeSession.value&&epoch===folderSyncEpoch)
      folderSyncStatus.value='Сравнение не выполнено: '+reason(e)
  }finally{
    if(epoch===folderSyncEpoch)folderSyncBusy.value=false
  }
}
async function applyFolderMerge():Promise<void>{
  const plan=mergePlan.value
  if(!plan||!mergePreview.value?.workspace||folderBusy.value
    ||folderSyncBusy.value||!activeSession.value?.online)return
  const hasExplicitChoices=mergePreview.value.conflicts.length>0
  if(hasExplicitChoices&&!window.confirm(
    'Применить выбранные версии конфликтующих элементов? Исходная локальная структура сохранится в зашифрованной копии.'))return
  const session=activeSession.value,epoch=++folderSyncEpoch
  folderSyncBusy.value=true
  try{
    const result=await applyFolderConflictPlan(plan,{...mergeChoices.value})
    if(session!==activeSession.value||epoch!==folderSyncEpoch)return
    const current=await loadFolderWorkspace()
    if(session!==activeSession.value||epoch!==folderSyncEpoch)return
    folderWorkspace.value=current
    if(selectedFolder.value&&!Object.hasOwn(current.folders,selectedFolder.value))
      selectedFolder.value=null
    mergePlan.value=null
    mergeChoices.value={}
    folderSyncStatus.value=result.state==='uploaded'
      ?'Версии папок объединены и подтверждены сервером. Локальная копия сохранена.'
      :'Объединение сохранено на устройстве. Облако изменилось повторно: выполните сравнение ещё раз.'
    await loadMergeBackups()
  }catch(e){
    if(session===activeSession.value&&epoch===folderSyncEpoch){
      mergePlan.value=null
      folderSyncStatus.value='Не удалось применить объединение: '+reason(e)
    }
  }finally{
    if(epoch===folderSyncEpoch)folderSyncBusy.value=false
  }
}
async function restoreFolderBackup(id:string):Promise<void>{
  if(folderBusy.value||folderSyncBusy.value||!folderReady.value
    ||!window.confirm('Восстановить старую локальную структуру папок? Текущее состояние будет сохранено в отдельной зашифрованной копии. Облако не изменится.'))return
  const session=activeSession.value,epoch=++folderSyncEpoch
  folderSyncBusy.value=true
  try{
    const workspace=await restoreFolderConflictBackup(id)
    if(session!==activeSession.value||epoch!==folderSyncEpoch)return
    folderWorkspace.value=workspace
    mergePlan.value=null
    mergeChoices.value={}
    selectedFolder.value=null
    folderSyncStatus.value='Локальная копия восстановлена. Для обновления облака нужна новая синхронизация.'
    await loadMergeBackups()
  }catch(e){
    if(session===activeSession.value&&epoch===folderSyncEpoch)
      folderSyncStatus.value='Не удалось восстановить копию: '+reason(e)
  }finally{
    if(epoch===folderSyncEpoch)folderSyncBusy.value=false
  }
}
async function syncFoldersCloud():Promise<void>{
  if(folderSyncBusy.value||folderBusy.value||!folderReady.value||folderError.value
    ||!activeSession.value?.online)return
  const session=activeSession.value,epoch=++folderSyncEpoch
  folderSyncBusy.value=true
  folderSyncStatus.value=''
  mergePlan.value=null
  mergeChoices.value={}
  try{
    const result=await synchronizeFolderWorkspace()
    if(session!==activeSession.value)return
    if(result.state==='downloaded'){
      const fresh=await loadFolderWorkspace()
      if(session!==activeSession.value)return
      folderWorkspace.value=fresh
      if(selectedFolder.value&&!Object.hasOwn(fresh.folders,selectedFolder.value))
        selectedFolder.value=null
    }
    const state=({
      uploaded:'Облачный снимок папок подтверждён сервером.',
      downloaded:'Зашифрованные папки получены и проверены на этом устройстве.',
      'up-to-date':'Локальная структура соответствует подтверждённой облачной версии.',
      empty:'Сохранять в облако пока нечего.',
      conflict:'Конфликт версий: локальные изменения сохранены. Нельзя автоматически перезаписывать облако или локальные папки.',
    } as const)[result.state]
    const local=await getFolderLocalSync()
    if(session!==activeSession.value||epoch!==folderSyncEpoch)return
    folderSyncStatus.value=local.localRevision!==local.marker.confirmedLocalRevision
      &&result.state!=='conflict'
      ? state+' Есть более новые локальные изменения, ещё не переданные в облако.'
      : state
  }catch(e){
    if(session===activeSession.value&&epoch===folderSyncEpoch)
      folderSyncStatus.value='Синхронизация не подтверждена: '+reason(e)
  }finally{
    if(epoch===folderSyncEpoch)folderSyncBusy.value=false
  }
}
async function loadFolders():Promise<void>{
  if(!isBrowserActive())return
  const session=activeSession.value,epoch=++folderEpoch
  folderWorkspace.value=emptyWorkspace()
  folderReady.value=false
  folderError.value=''
  folderSyncStatus.value=''
  mergePlan.value=null
  mergeChoices.value={}
  selectedFolder.value=null
  if(!session)return
  try{
    const next=await loadFolderWorkspace()
    if(session!==activeSession.value||epoch!==folderEpoch)return
    folderWorkspace.value=next
    // An imported return context is only a location hint. The encrypted
    // workspace is authoritative: deleted/foreign folders resolve to root.
    if(requestedFolderReturn!==undefined){
      const requested=requestedFolderReturn
      requestedFolderReturn=undefined
      selectedFolder.value=requested!==null&&Object.hasOwn(next.folders,requested)
        ?requested:null
    }
  }catch(e){
    if(session===activeSession.value&&epoch===folderEpoch)
      folderError.value='Не удалось расшифровать локальные папки: '+reason(e)
  }finally{
    if(session===activeSession.value&&epoch===folderEpoch)folderReady.value=true
  }
}
async function changeFolders(change:Parameters<typeof changeFolderWorkspace>[0]):Promise<boolean>{
  if(!folderReady.value||folderError.value||folderBusy.value)return false
  const session=activeSession.value,epoch=folderEpoch
  folderBusy.value=true;folderNotice.value=''
  mergePlan.value=null
  mergeChoices.value={}
  try{
    const next=await changeFolderWorkspace(change)
    if(session!==activeSession.value||epoch!==folderEpoch)return false
    folderWorkspace.value=next
    folderNotice.value='Локальные изменения сохранены. Для передачи на другое устройство синхронизируйте папки.'
    folderSyncStatus.value='Есть новые локальные изменения.'
    return true
  }catch(e){
    if(session===activeSession.value&&epoch===folderEpoch){
      const code=reason(e)
      folderNotice.value=code==='browser.folder_duplicate_name'
        ?'В папке назначения уже есть папка с таким названием.'
        :code==='browser.folder_invalid_name'
          ?'Введите название папки без косой черты.'
          :code==='browser.folder_contents_changed'
            ?'Содержимое папки изменилось. Откройте её меню заново.'
            :'Не удалось сохранить изменения папок. '+code
    }
    return false
  }finally{
    if(session===activeSession.value&&epoch===folderEpoch)folderBusy.value=false
  }
}
async function createFolder():Promise<void>{
  if(!canWritePersonalFolders.value)return
  const parent=createFolderParent.value||null
  const ok=await changeFolders({kind:'add',id:crypto.randomUUID(),
    parentId:parent,name:newFolderName.value,at:Date.now()})
  if(ok){
    closeCreateFolder()
    choosePrimarySection('all')
    selectedFolder.value=parent
  }
}
function openRename(id:string,name:string):void{
  folderNotice.value=''
  editingFolderId.value=id;editFolderName.value=name
  void nextTick(()=>document.querySelector<HTMLInputElement>('[data-testid="browser-rename-folder"]')?.focus())
}
function cancelRename():void{
  if(folderBusy.value)return
  const id=editingFolderId.value
  editingFolderId.value=null;editFolderName.value=''
  folderNotice.value=''
  if(id)void nextTick(()=>folderMenuTrigger(id)?.focus())
}
async function renameCurrentFolder():Promise<void>{
  if(!editingFolderId.value)return
  const ok=await changeFolders({kind:'rename',id:editingFolderId.value,
    name:editFolderName.value})
  if(ok)cancelRename()
}
function toggleItem(key:string,checked:boolean):void{
  const item=visible.value.find(row=>row.key===key)
  if(!selectionMode.value||!item||!canSelectCatalogItem(item))return
  if(checked){
    if(selectedKeys.value.includes(key))return
    if(selectedKeys.value.length>=200){
      folderNotice.value='Для группового переноса выберите не более 200 файлов.'
      return
    }
    selectedKeys.value=[...selectedKeys.value,key]
  }else selectedKeys.value=selectedKeys.value.filter(x=>x!==key)
}
function selectVisible():void{
  const selectable=visible.value.filter(canSelectCatalogItem)
  if(selectable.length>200){
    folderNotice.value='Для группового переноса выберите не более 200 файлов.'
    return
  }
  selectedKeys.value=selectable.map(x=>x.key)
  closeBulkActions()
}
async function placeImportedMedia(data:{
  mediaIds:string[];folderId:string|null;complete:boolean;assignmentId?:string
}):Promise<void>{
  const identity=activeSession.value
  if(!identity)return
  if(data.mediaIds.length<1||data.mediaIds.length>20
    ||new Set(data.mediaIds).size!==data.mediaIds.length)return
  if(data.assignmentId){
    if(data.assignmentId===assignmentScope.value&&uploadSheetOpen.value&&data.complete){
      closeUploadPanel()
      folderNotice.value='Файлы сохранены. Принятие в задание подтверждается отдельно.'
    }
    void refresh()
    return
  }
  if(data.folderId!==null){
    const keys=data.mediaIds.map(id=>'media:'+id)
    const moved=await changeFolders({kind:'move-files',
      keys,folderId:data.folderId})
    if(identity!==activeSession.value)return
    if(!moved){
      // Never roll back or destroy already AES-GCM-encrypted outbox files.
      // Unplaced files remain in «Мои фото» and can be moved manually.
      const error=folderNotice.value
      folderNotice.value='Файлы зашифрованы и сохранены, но папка назначения '
        +'не подтверждена. Файлы доступны в разделе «Мои фото». '+error
      void refresh()
      return
    }
  }
  if(identity!==activeSession.value)return
  if(uploadSheetOpen.value&&data.complete){
    closeUploadPanel()
    choosePrimarySection(data.folderId===null?'personal':'all')
    selectedFolder.value=data.folderId
    folderNotice.value=data.mediaIds.length===1
      ?'Файл зашифрован и сохранён на устройстве.'
      :'Файлы зашифрованы и сохранены на устройстве.'
  }
  void refresh()
}
async function moveSelected():Promise<void>{
  const ids=selectedKeys.value.slice()
  if(ids.length===0||ids.some(id=>catalogAssignmentIds.value.has(id)))return
  const ok=await changeFolders({kind:'move-files',
    keys:ids,folderId:bulkDestination.value||null})
  if(ok)cancelSelectionMode()
}
function canSelectCatalogItem(item:CatalogItem):boolean{
  const state=archivedByKey.value.get(item.key)?.state
  return archiveTab.value==='archive'?state==='archived':state!=='archived'&&state!=='deleting'
}
function onCatalogItemClick(item:CatalogItem,event:MouseEvent):void{
  if(archivedByKey.value.get(item.key)?.state==='deleting'){
    event.preventDefault()
    toggleFileMenu(item.key)
    return
  }
  if(selectionMode.value&&canSelectCatalogItem(item)){
    event.preventDefault()
    toggleItem(item.key,!selectedKeys.value.includes(item.key))
    return
  }
  if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return
  event.preventDefault()
  void openQuickPreview(item,event.currentTarget as HTMLElement)
}
async function openQuickPreview(item:CatalogItem,trigger:HTMLElement):Promise<void>{
  const session=activeSession.value
  if(!session)return
  revokePreview()
  const epoch=quickPreviewEpoch
  quickPreviewTrigger=trigger
  quickPreview.value=item
  void nextTick(()=>quickPreviewDialog.value?.focus())
  if(item.type!=='photo')return
  try{
    const blob=item.source==='photo'
      ?new Blob([item.local?await readLocalPhoto(item.id):await readCloudPhoto(item.id)],{type:'image/jpeg'})
      :(item.local?await readLocalMedia(item.id):await readCloudMedia(item.id)).blob
    if(epoch===quickPreviewEpoch&&session===activeSession.value)
      selectedUrl.value=URL.createObjectURL(blob)
  }catch{
    if(epoch===quickPreviewEpoch&&session===activeSession.value)quickPreviewError.value=true
  }
}
function closeQuickPreview():void{
  const trigger=quickPreviewTrigger
  revokePreview()
  void nextTick(()=>trigger?.isConnected&&trigger.focus())
}
function requestFolderDelete(id:string):void{
  const session=activeSession.value
  if(!session||folderBusy.value||!folderWorkspace.value.folders[id])return
  folderDeleteIntent={id,session,tree:folderTree(folderWorkspace.value,id),archive:archivePrefsShown.value.useArchive}
  pendingFolderDelete.value=id;folderNotice.value=''
  void nextTick(()=>document.querySelector<HTMLButtonElement>('[data-testid="browser-delete-folder-close"]')?.focus())
}
function revokePreview():void{
  ++quickPreviewEpoch
  if(selectedUrl.value)URL.revokeObjectURL(selectedUrl.value)
  selectedUrl.value=''
  quickPreview.value=null
  quickPreviewError.value=false
  quickPreviewTrigger=null
}
watch(retentionClock,now=>{
  if(quickPreview.value&&quickPreview.value.expiresAt>0
    &&quickPreview.value.expiresAt<=now)closeQuickPreview()
})
function clearCatalog(keepLocal=false):void{
  ++privateExpansionEpoch
  privateExpansionBusy.value=false
  privateSearchExpanded.value=false
  if(!keepLocal){localPhotos.value=[];localMedia.value=[]}
  cloudPhotos.value=[];cloudMedia.value=[]
  photoCursor.value=null;mediaCursor.value=null
}
function reason(e:unknown):string{
  return e instanceof Error?e.message:'browser.unavailable'
}

async function refresh(retryOutbox=true):Promise<void>{
  if(!isBrowserActive())return
  const identity=activeSession.value,token=++generation
  // Existing durable local rows stay usable while this same identity is
  // refreshed. Remote ACL/index data is always invalidated independently.
  clearCatalog(!!identity);error.value='';status.value=''
  if(!identity)return
  busy.value=true
  try{
    const [photos,media]=await Promise.all([listLocalPhotos(),listLocalMedia()])
    if(identity!==activeSession.value||token!==generation)return
    localPhotos.value=photos;localMedia.value=media
    if(!identity.online||(typeof navigator!=='undefined'&&navigator.onLine===false)){
      status.value='Офлайн: показаны только зашифрованные файлы этого устройства.'
      return
    }
    // Independent server endpoints: failure of one catalog cannot erase the
    // other. A cloud row is visible only after an authenticated server read.
    const [cloudP,cloudM,archive]=await Promise.allSettled([
      listCloudPhotos(undefined,assignmentScope.value||undefined),listCloudMedia(),listArchivePage(),
    ])
    if(identity!==activeSession.value||token!==generation)return
    let invalidIndex=false
    if(cloudP.status==='fulfilled'){
      try{
        const page=appendAuthenticatedCatalogPage(
          [],cloudP.value,null,row=>row.photoId)
        cloudPhotos.value=page.items
        photoCursor.value=page.nextCursor
      }catch{invalidIndex=true}
    }
    if(cloudM.status==='fulfilled'){
      try{
        const page=appendAuthenticatedCatalogPage(
          [],cloudM.value,null,row=>row.mediaId)
        // The first cloud media page reconciles positive signed replacement
        // receipts. Re-read local rows rather than retaining a stale snapshot.
        const refreshedLocal=await listLocalMedia()
        if(identity!==activeSession.value||token!==generation)return
        localMedia.value=refreshedLocal
        cloudMedia.value=page.items
        mediaCursor.value=page.nextCursor
      }catch{invalidIndex=true}
    }
    if(archive.status==='fulfilled'){
      archiveEntries.value=archive.value.items
      archiveCursor.value=archive.value.nextCursor
      archiveWriteEnabled.value=archive.value.writeEnabled
      archiveCleanupEnabled.value=archive.value.autoCleanupEnabled
    }else{
      archiveNotice.value='Статус архива не проверен: '+reason(archive.reason)
    }
    if(cloudP.status==='rejected'||cloudM.status==='rejected'||invalidIndex)
      status.value='Не все облачные списки доступны или их курсоры повреждены. Локальные файлы сохранены; непроверенные страницы не добавлены.'
    const pending=(row:StoredPhoto|StoredMedia)=>row.state==='queued'||row.state==='retry'
    if(retryOutbox&&(photos.some(pending)||media.some(pending))){
      void Promise.allSettled([flushOutbox(),synchronizeMedia()]).then(()=>{
        if(identity===activeSession.value&&token===generation)void refresh(false)
      })
    }
  }catch(e){
    if(identity===activeSession.value&&token===generation)error.value=reason(e)
  }finally{
    if(token===generation)busy.value=false
  }
}
async function more():Promise<void>{
  const identity=activeSession.value
  if(!identity?.online||busy.value||(!photoCursor.value&&!mediaCursor.value))return
  const token=generation
  const previousPhotos=photoCursor.value,previousMedia=mediaCursor.value
  busy.value=true;error.value=''
  const [photos,media]=await Promise.allSettled([
    previousPhotos?listCloudPhotos(previousPhotos,assignmentScope.value||undefined):Promise.resolve(null),
    previousMedia?listCloudMedia(previousMedia):Promise.resolve(null),
  ])
  if(identity===activeSession.value&&token===generation){
    let invalidIndex=false
    if(photos.status==='fulfilled'&&photos.value){
      try{
        const next=appendAuthenticatedCatalogPage(
          cloudPhotos.value,photos.value,previousPhotos,
          row=>row.photoId)
        cloudPhotos.value=next.items
        photoCursor.value=next.nextCursor
      }catch{invalidIndex=true}
    }
    if(media.status==='fulfilled'&&media.value){
      try{
        const next=appendAuthenticatedCatalogPage(
          cloudMedia.value,media.value,previousMedia,
          row=>row.mediaId)
        cloudMedia.value=next.items
        mediaCursor.value=next.nextCursor
      }catch{invalidIndex=true}
    }
    if(photos.status==='rejected'||media.status==='rejected'||invalidIndex)
      error.value='Не удалось проверить следующую страницу облачного каталога. Ранее загруженные файлы сохранены; курсор не изменён.'
    busy.value=false
  }
}
async function sync():Promise<void>{
  if(!isBrowserActive()||busy.value||explicitSyncBusy.value)return
  const identity=activeSession.value,activation=activationEpoch
  explicitSyncBusy.value=true
  busy.value=true;error.value='';syncFeedback.value=''
  try{
    if(!activeSession.value?.online)await reauthenticate()
    if(!isBrowserActive()||activation!==activationEpoch||!sameSessionDevice(identity,activeSession.value))return
    await Promise.all([flushOutbox(),synchronizeMedia()])
    if(!isBrowserActive()||activation!==activationEpoch||!sameSessionDevice(identity,activeSession.value))return
    await Promise.all([refresh(),loadAssignmentFolders()])
    if(isBrowserActive()&&activation===activationEpoch&&sameSessionDevice(identity,activeSession.value))syncFeedback.value='Статусы файлов обновлены.'
  }catch(e){if(activation===activationEpoch)error.value=reason(e)}
  finally{if(activation===activationEpoch){explicitSyncBusy.value=false;busy.value=false}}
}
function preserveViewerOrigin(item:CatalogItem,event:MouseEvent):void{
  // A new tab has no shared JS memory; never capture a stale return context
  // for Cmd/Ctrl/Shift/Alt-click or auxiliary-button navigation.
  if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return
  const identity=activeSession.value
  if(!identity)return
  const fileKeys:string[]=[]
  function collectFiles(rows:CatalogRow[]):void{
    for(const row of rows){
      if('file' in row)fileKeys.push(row.key)
      else collectFiles(row.children)
    }
  }
  collectFiles(catalogRows.value)
  captureBrowserReturnContext({
    accountId:identity.accountId,deviceId:identity.deviceId,
    fileKey:item.key,folderId:selectedFolder.value,
    folderNames:catalogFolderNames(item).map(name=>name.replace(/[\u0000-\u001f\u007f]/g,' ')),
    filter:filter.value,sort:sort.value,view:view.value,treeExpanded:treeExpanded.value,
    search:search.value,searchOpen:searchOpen.value,searchFolderScope:searchFolderScope.value,
    searchSelectedFolder:searchSelectedFolder.value,
    archiveTab:archiveTab.value,primarySection:primarySection.value,
    ...(assignmentScope.value!==null?{assignmentId:assignmentScope.value}:{}),
    fileKeys,
  })
}
function showReceived(blob:Blob):void{
  if(!isBrowserActive())return
  const key=shareFileKey.value
  const trigger=key?document.querySelector<HTMLElement>(
    '[data-testid="browser-row-'+key+'"] [data-testid="browser-file-menu-toggle"]',
  ):null
  closePhotoShare()
  revokePreview()
  quickPreviewTrigger=trigger
  selectedUrl.value=URL.createObjectURL(blob)
  void nextTick(()=>quickPreviewDialog.value?.focus())
}
watch(activeSession,(next,previous)=>{
  if(!isBrowserActive())return
  ++generation
  ++folderSyncEpoch
  ++archivePrefsEpoch
  folderSyncBusy.value=false
  archivePrefsBusy.value=false
  // Same-device session reauthentication changes the Session reference, not
  // the user's workspace. Retain typed folder forms and breadcrumb location.
  // A real account/device change must clear all formerly decrypted UI state.
  revokePreview()
  if(next?.accountId!==previous?.accountId
    ||next?.deviceId!==previous?.deviceId
    ||next?.pkg.accountSpki!==previous?.pkg.accountSpki
    ||next?.pkg.akek!==previous?.pkg.akek
    ||next?.pkg.revision!==previous?.pkg.revision){
    clearCatalog()
    shareFocusReturnKey=null
    requestedFolderReturn=undefined
    scrollReturnKey=null
    editingFolderId.value=null
    pendingFolderDelete.value=null;folderDeleteIntent=null
    createFolderOpen.value=false
    createFolderParent.value=''
    uploadSheetOpen.value=false
    moveTarget.value=null
    archiveConfirmation.value=null
    sharePhotoId.value=null
    shareMediaId.value=null
    shareFileKey.value=null
    browserSettingsOpen.value=false
    newFolderName.value=''
    editFolderName.value=''
    selectedKeys.value=[]
    selectionMode.value=false
    bulkActionsOpen.value=false
    closeFileMenu()
    treeExpanded.value=[]
    bulkDestination.value=''
    folderNotice.value=''
    syncFeedback.value=''
    folderSyncStatus.value=''
    mergePlan.value=null
    mergeChoices.value={}
    mergeBackups.value=[]
    archiveTab.value='all'
    primarySection.value='all'
    assignmentFolders.value=[]
    if(next&&assignmentScope.value===null)choosePrimarySection(browserOpenFirst.value)
    else if(assignmentScope.value!==null)primarySection.value='assignments'
    archiveEntries.value=[]
    archiveCursor.value=null
    archiveNotice.value=''
    archiveWriteEnabled.value=false
    archiveCleanupEnabled.value=false
    archivePending.value=null
    archivePendingError.value=''
    archiveInspection.value=null
    archiveBatchNotice.value=''
    archiveBatchProgress.value=0
    archiveBusy.value=false
    archivePrefs.value=null
    archivePrefsNotice.value=''
    archivePrefsConflict.value=false
    search.value=''
    searchFolderScope.value='current'
    searchSelectedFolder.value=null
    privateSearchResult.value=null
    void refreshArchivePending()
    void loadFolders()
    void loadMergeBackups()
  }else{
    clearCatalog(true)
    if(next&&!folderReady.value){
      // A first load could have been fenced out while bootstrap upgraded the
      // same device to an online Session; retry without losing a typed form.
      void loadFolders()
    }
  }
  // Reauthentication creates a new Session object for the SAME device.
  // Retry authoritative preference loading after the upgrade, without
  // clearing the encrypted local draft or changing its signed revision.
  if(next)void loadArchivePrefState()
  void loadAssignmentFolders()
  void refresh()
})
watch([selectedFolder,filter,search,searchFolderScope,archiveTab,primarySection],
  ()=>{selectedKeys.value=[];bulkActionsOpen.value=false;closeFileMenu()})
watch(visible,items=>{
  if(!isBrowserActive())return
  // The embedded grant panel can renew an equivalent online Session. If
  // its catalog refresh temporarily removes the opener, restore focus when
  // that same authenticated row returns, without stealing subsequent input.
  if(shareFocusReturnKey&&items.some(item=>item.key===shareFocusReturnKey))
    void nextTick(restoreShareFocus)
  if(fileMenuKey.value&&!items.some(item=>item.key===fileMenuKey.value))
    closeFileMenu()
  if(quickPreview.value&&!items.some(item=>item.key===quickPreview.value?.key
      &&archivedByKey.value.get(item.key)?.state!=='deleting'))
    closeQuickPreview()
  if(selectedKeys.value.length){
    const valid=new Set(items.filter(canSelectCatalogItem).map(item=>item.key))
    const kept=selectedKeys.value.filter(key=>valid.has(key))
    if(kept.length!==selectedKeys.value.length)selectedKeys.value=kept
  }
})
watch([search,searchScope,activeSession,privateSearchExpanded],schedulePrivateSearch)
watch([visible,folderReady],async()=>{
  const key=scrollReturnKey
  if(!isBrowserActive()||!key||!folderReady.value||!visible.value.some(item=>item.key===key))return
  await nextTick()
  if(!isBrowserActive()||scrollReturnKey!==key)return
  const item=document.querySelector<HTMLElement>(
    `[data-testid="browser-row-${key}"]`)
  if(item){item.scrollIntoView({block:'center'});scrollReturnKey=null}
})
watch([search,archiveTab,searchFolderScope,searchSelectedFolder],()=>{
  // Changing the query or scope invalidates the bounded index scan.
  ++privateExpansionEpoch
  privateExpansionBusy.value=false
  privateSearchExpanded.value=false
})
const browserHeaderOwner={}
function openCreateFolder():void{
  if(!canWritePersonalFolders.value)return
  uploadSheetOpen.value=false
  browserSettingsOpen.value=false
  folderNotice.value=''
  createFolderParent.value=selectedFolder.value??''
  createFolderOpen.value=true
  void nextTick(()=>{
    document.querySelector<HTMLInputElement>(
      '[data-testid="browser-folder-name"]')?.focus()
  })
}
function closeCreateFolder():void{
  if(folderBusy.value)return
  createFolderOpen.value=false
  createFolderParent.value=''
  newFolderName.value=''
  void nextTick(()=>{
    document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-header-add"]')?.focus()
  })
}
function newFolderSheetKeydown(event:KeyboardEvent):void{
  if(!createFolderOpen.value)return
  if(event.key==='Escape'){
    event.preventDefault();closeCreateFolder();return
  }
  if(event.key!=='Tab')return
  const root=document.querySelector<HTMLElement>(
    '[data-testid="browser-new-folder-sheet"]')
  const elements=Array.from(root?.querySelectorAll<HTMLElement>(
    'button:not(:disabled),input:not(:disabled),select:not(:disabled)'
  )??[])
  if(!elements.length)return
  const first=elements[0]!,last=elements[elements.length-1]!
  if(event.shiftKey&&document.activeElement===first){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&document.activeElement===last){
    event.preventDefault();first.focus()
  }
}
/** The accepted Browser file menu opens the EXISTING audited E2EE grant
 * pipeline for the selected local photo, never an unrestricted share link.
 * Received grants remain accessible through the legacy panel until the
 * incoming-materials UX has an independently accepted destination. */
function openPhotoShare(item:CatalogItem):void{
  if(!activeSession.value||item.source!=='photo'||!item.local)return
  sharePhotoId.value=item.id
  shareFocusReturnKey=null
  shareMediaId.value=null
  shareFileKey.value=item.key
  uploadSheetOpen.value=false
  createFolderOpen.value=false
  browserSettingsOpen.value=false
  closeFileMenu()
  void nextTick(()=>{
    document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-photo-share-close"]')?.focus()
  })
}
function openMediaShare(item:CatalogItem):void{
  if(!activeSession.value||item.source!=='media'||(!item.local&&!item.cloud))return
  sharePhotoId.value=null
  shareFocusReturnKey=null
  shareMediaId.value=item.id
  shareFileKey.value=item.key
  uploadSheetOpen.value=false
  createFolderOpen.value=false
  browserSettingsOpen.value=false
  closeFileMenu()
  void nextTick(()=>{
    document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-media-share-close"]')?.focus()
  })
}
function restoreShareFocus():void{
  const key=shareFocusReturnKey
  if(!key||sharePhotoId.value||shareMediaId.value)return
  const focused=document.activeElement
  if(focused!==document.body&&focused!==document.documentElement){
    shareFocusReturnKey=null
    return
  }
  const opener=document.querySelector<HTMLButtonElement>(
    '[data-testid="browser-row-'+key+'"] [data-testid="browser-file-menu-toggle"]')
  if(opener){opener.focus();shareFocusReturnKey=null}
}
function closePhotoShare():void{
  const key=shareFileKey.value
  sharePhotoId.value=null
  shareMediaId.value=null
  shareFileKey.value=null
  shareFocusReturnKey=key
  void nextTick(restoreShareFocus)
}
function fileShareKeydown(event:KeyboardEvent):void{
  if(!sharePhotoId.value&&!shareMediaId.value)return
  if(event.key==='Escape'){
    event.preventDefault();closePhotoShare();return
  }
  if(event.key!=='Tab')return
  const root=document.querySelector<HTMLElement>(
    '[data-testid="browser-photo-share-sheet"],[data-testid="browser-media-share-sheet"]')
  const enabled=Array.from(root?.querySelectorAll<HTMLElement>(
    'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]'
  )??[])
  if(!enabled.length)return
  const first=enabled[0]!,last=enabled[enabled.length-1]!
  if(event.shiftKey&&document.activeElement===first){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&document.activeElement===last){
    event.preventDefault();first.focus()
  }
}
function openUploadPanel():void{
  if(!canUpload.value)return
  createFolderOpen.value=false
  browserSettingsOpen.value=false
  importMounted.value=true
  uploadSheetOpen.value=true
  // Keep the importer mounted while local encryption finishes, even if the sheet closes.
  void nextTick(()=>{
    if(uploadSheetOpen.value)
      document.querySelector<HTMLButtonElement>(
        '[data-testid="browser-import-sheet-close"]')?.focus()
  })
}
function closeUploadPanel():void{
  uploadSheetOpen.value=false
  void nextTick(()=>{
    document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-header-add"]')?.focus()
  })
}
function focusPrivateSearch():void{
  if(!activeSession.value)return
  searchOpen.value=!searchOpen.value
  selectSearchFolder('current')
  if(searchOpen.value)void nextTick(()=>document.querySelector<HTMLInputElement>(
    '[data-testid="browser-search"]',
  )?.focus())
  else{search.value=''}
}
function openBrowserSettings():void{
  if(!activeSession.value)return
  createFolderOpen.value=false
  uploadSheetOpen.value=false
  settingsError.value=''
  browserSettingsOpen.value=true
  void nextTick(()=>{
    document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-settings-close"]')?.focus()
  })
}
function openBrowserMaintenance():void{
  if(!activeSession.value||settingsApplying.value)return
  browserSettingsOpen.value=false
  const query={...route.query,panel:'sync'}
  void router.replace({path:'/browser',query})
}
function closeBrowserSettings():void{
  if(settingsApplying.value)return
  browserSettingsOpen.value=false
  void nextTick(()=>{
    document.querySelector<HTMLButtonElement>(
      '[data-testid="browser-header-more"]')?.focus()
  })
}
function browserSettingsKeydown(event:KeyboardEvent):void{
  if(!browserSettingsOpen.value)return
  if(event.key==='Escape'){
    event.preventDefault();closeBrowserSettings();return
  }
  if(event.key==='Tab')itemMenuTab(event)
}
function openBulkActions():void{
  bulkActionsOpen.value=true
  void nextTick(()=>document.querySelector<HTMLButtonElement>(
    '[data-testid="browser-selection-menu"] button')?.focus())
}
function toggleBatchSelection():void{
  if(!activeSession.value||!folderReady.value||!!folderError.value||folderBusy.value)return
  if(selectionMode.value)cancelSelectionMode()
  else{
    selectionMode.value=true
    selectedKeys.value=[]
    bulkActionsOpen.value=false
    closeFileMenu()
  }
}
watch([browserTabActive,activeSession,folderReady,folderError,folderBusy,visible,selectedKeys,selectionMode,primarySection,archiveTab,canUpload],()=>{
  if(!isBrowserActive()){clearBrowserShellActions(browserHeaderOwner);return}
  browserShellActions.value={
    owner:browserHeaderOwner,
    canCreateFolder:canWritePersonalFolders.value,
    canUpload:canUpload.value,
    canSelect:!!activeSession.value&&folderReady.value
      &&!folderError.value&&!folderBusy.value
      &&(selectionMode.value||visible.value.some(canSelectCatalogItem)),
    selecting:selectionMode.value,
    selectedCount:selectedKeys.value.length,
    createFolder:openCreateFolder,openUpload:openUploadPanel,
    toggleSelection:toggleBatchSelection,focusSearch:focusPrivateSearch,
    openSettings:openBrowserSettings,
  }
},{immediate:true})
let browserTabMounted=false
let tabScrollRestore:ReturnType<typeof beginDockScrollRestore>|undefined
onBeforeRouteLeave((_to,from)=>{
  if(dockTabMemory.valid(tabMemoryLease)&&(folderBusy.value||folderSyncBusy.value||archiveBusy.value||settingsApplying.value||archivePreferenceMutation.value||explicitSyncBusy.value||importPanel.value?.hasPendingOperation())){
    status.value='Дождитесь завершения текущей операции с файлами.'
    return false
  }
  dockTabMemory.save(tabMemoryLease,'browser',{
    route:from.fullPath,filter:filter.value,sort:sort.value,view:view.value,
    treeExpanded:[...treeExpanded.value],search:search.value,searchOpen:searchOpen.value,
    searchFolderScope:searchFolderScope.value,searchSelectedFolder:searchSelectedFolder.value,
    folderId:requestedFolderReturn!==undefined?requestedFolderReturn:selectedFolder.value,
    archiveTab:archiveTab.value,primarySection:primarySection.value,scrollTop:dockScrollTop(),
  })
})
function resumeBrowser():void{
  browserTabActive.value=true
  browserTabMounted=true
  const activation=activationEpoch
  assignmentScope.value=readAssignmentScope(route.query.assignmentId)
  retentionClock.value=Date.now()
  retentionTimer=setInterval(()=>{retentionClock.value=Date.now()},60000)
  const identity=activeSession.value
  const restored=identity?takeBrowserReturn(identity.accountId,identity.deviceId):null
  const saved=dockTabMemory.read(tabMemoryLease,'browser')
  const tabState=!restored&&saved?.route===route.fullPath?saved:undefined
  if(restored){
    filter.value=restored.filter;sort.value=restored.sort;view.value=restored.view
    treeExpanded.value=[...restored.treeExpanded??[]]
    search.value=restored.search
    searchOpen.value=restored.searchOpen??(!!restored.search||restored.filter!=='all')
    searchFolderScope.value=restored.searchFolderScope
    searchSelectedFolder.value=restored.searchSelectedFolder??null
    archiveTab.value=restored.archiveTab
    primarySection.value=restored.primarySection??'all'
    if(restored.assignmentId!==undefined){
      assignmentScope.value=readAssignmentScope(restored.assignmentId)
      void router.replace({path:'/browser',query:{...route.query,assignmentId:restored.assignmentId}})
    }
    requestedFolderReturn=restored.folderId
    scrollReturnKey=restored.fileKey
  }else if(tabState){
    filter.value=tabState.filter;sort.value=tabState.sort;view.value=tabState.view
    treeExpanded.value=[...tabState.treeExpanded];search.value=tabState.search
    searchOpen.value=tabState.searchOpen;searchFolderScope.value=tabState.searchFolderScope
    searchSelectedFolder.value=tabState.searchSelectedFolder
    archiveTab.value=tabState.archiveTab;primarySection.value=tabState.primarySection
    requestedFolderReturn=tabState.folderId
  }else if(assignmentScope.value!==null){
    primarySection.value='assignments'
  }else if(identity){
    choosePrimarySection(browserOpenFirst.value)
  }
  if(tabState)tabScrollRestore=beginDockScrollRestore(tabState.scrollTop,()=>browserTabMounted&&dockTabMemory.valid(tabMemoryLease)&&sameSessionDevice(identity,activeSession.value)&&route.fullPath===tabState.route)
  schedulePrivateSearch()
  const foldersLoaded=loadFolders();void loadMergeBackups();void loadArchivePrefState()
  const assignmentFoldersLoaded=identity?loadAssignmentFolders():Promise.resolve()
  void refreshArchivePending();const catalogLoaded=refresh()
  if(tabState)void Promise.allSettled([foldersLoaded,assignmentFoldersLoaded,catalogLoaded]).then(async()=>{
    await nextTick()
    if(activation===activationEpoch&&dockTabMemory.valid(tabMemoryLease)&&browserTabMounted&&sameSessionDevice(identity,activeSession.value)&&route.fullPath===tabState.route)
      tabScrollRestore?.finish()
  })
}
function suspendBrowser():void{
  if(!browserTabActive.value)return
  browserTabActive.value=false;activationEpoch++
  browserTabMounted=false;tabScrollRestore?.cancel();tabScrollRestore=undefined
  folderDeleteIntent=null
  ++assignmentFolderLoad
  shareFocusReturnKey=null
  closeFileMenu()
  sharePhotoId.value=null
  shareMediaId.value=null
  shareFileKey.value=null
  revokeFolderThumbnails()
  if(retentionTimer!==null){clearInterval(retentionTimer);retentionTimer=null}
  clearBrowserShellActions(browserHeaderOwner)
  ++generation;++folderEpoch;++folderSyncEpoch;++archivePrefsEpoch
  ++privateSearchEpoch;++privateExpansionEpoch
  if(privateSearchTimer!==null)clearTimeout(privateSearchTimer)
  privateSearchTimer=null
  privateSearchResult.value=null
  privateExpansionBusy.value=false
  privateSearchExpanded.value=false
  search.value=''
  searchFolderScope.value='current'
  searchSelectedFolder.value=null
  scrollReturnKey=null
  requestedFolderReturn=undefined
  archivePrefsBusy.value=false
  mergePlan.value=null;mergeChoices.value={};mergeBackups.value=[]
  archivePending.value=null
  archiveInspection.value=null
  archivePrefs.value=null
  revokePreview()
  // Never retain decrypted catalog/folder data, media URLs or teleported
  // dialogs in the suspended instance. The small navigation snapshot is
  // restored through existing Local-First readers on activation.
  metadataEpoch++;catalogMetadata.value={}
  clearCatalog();folderWorkspace.value=emptyWorkspace();folderReady.value=false
  selectedFolder.value=null;assignmentFolders.value=[];assignmentFoldersLoading.value=false
  archiveEntries.value=[];archiveCursor.value=null;archiveWriteEnabled.value=false;archiveCleanupEnabled.value=false
  createFolderOpen.value=false;createFolderParent.value='';newFolderName.value=''
  editingFolderId.value=null;editFolderName.value='';pendingFolderDelete.value=null
  uploadSheetOpen.value=false;importMounted.value=false;browserSettingsOpen.value=false
  moveTarget.value=null;moveDestination.value='';archiveConfirmation.value=null
  selectedKeys.value=[];selectionMode.value=false;bulkActionsOpen.value=false;bulkDestination.value=''
  treeExpanded.value=[];searchOpen.value=false;assignmentScope.value=null
  busy.value=false;folderBusy.value=false;folderSyncBusy.value=false;settingsApplying.value=false;archiveBusy.value=false;privateSearchBusy.value=false
  explicitSyncBusy.value=false;archivePreferenceMutation.value=false
  folderError.value='';folderNotice.value='';folderSyncStatus.value='';archiveNotice.value='';archivePrefsNotice.value='';archivePrefsConflict.value=false
  status.value='';error.value='';syncFeedback.value='';settingsError.value='';privateSearchError.value='';archivePendingError.value='';archiveBatchNotice.value='';archiveBatchProgress.value=0
}
function browserReconnected():void{
  if(isBrowserActive())void loadArchivePrefState()
}
onMounted(()=>{
  resumeBrowser()
  window.addEventListener('online',browserReconnected)
})
onActivated(()=>{if(!browserTabActive.value)resumeBrowser()})
onDeactivated(suspendBrowser)
onBeforeUnmount(()=>{
  window.removeEventListener('online',browserReconnected)
  suspendBrowser()
})
watch([activeSession,()=>visible.value],()=>{void warmCatalogMetadata()})
</script>

<template>
  <section class="approved-browser content-inner" data-testid="browser-v3">
    <svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs>
      <symbol id="browser-glyph-folder" viewBox="0 0 24 24"><path d="M3 7V5a2 2 0 0 1 2-2h5l3 3h8v13H3z"/></symbol>
      <symbol id="browser-glyph-video" viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-3v10l-4-3"/></symbol>
      <symbol id="browser-glyph-audio" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="18" cy="16" rx="3" ry="2"/></symbol>
      <symbol id="browser-glyph-photo" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 5"/></symbol>
    </defs></svg>
    <div class="browser-heading">
      <div class="browser-heading-copy">
        
        <small id="browser-count">{{ headingSummary?.total??0 }} {{ headingSummary?.hasOtherMedia?t('файлов'):t('фото') }} · {{ headingFolderCount }} {{ headingFolderLabel }}</small>
      </div>
      <div v-if="activeSession" class="view-switch"
        :aria-label="t('Режим просмотра')" data-testid="browser-view-switch">
        <button type="button" :aria-pressed="view==='grid'"
          data-testid="browser-view-grid" :class="{selected:view==='grid'}" :aria-label="t('Сетка')" :title="t('Сетка')" @click="view='grid'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></button>
        <button type="button" :aria-pressed="view==='list'"
          data-testid="browser-view-list" :class="{selected:view==='list'}" :aria-label="t('Список')" :title="t('Список')" @click="view='list'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 6h12M9 12h12M9 18h12M3 6h2M3 12h2M3 18h2"/></svg></button>
        <button type="button" :aria-pressed="view==='tree'"
          data-testid="browser-view-tree" :class="{selected:view==='tree'}" :aria-label="t('Дерево')" :title="t('Дерево')" @click="view='tree'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 4v16M4 8h5m-5 8h5M11 8h10M11 16h10"/></svg></button>
      </div>
    </div>
    <div v-if="!activeSession" class="foundation-card">
      <p>{{ t('Список файлов доступен после входа.') }}</p>
      <RouterLink to="/settings">{{ t('Открыть доступ') }}</RouterLink>
    </div>
    <template v-else>
      <nav class="browser-sections" :class="{'without-archive':!archivePrefsShown.useArchive}"
        role="tablist" :aria-label="t('Разделы Browser')" data-testid="browser-primary-sections">
        <button type="button" role="tab" data-section="all" data-testid="browser-tab-active" :class="{selected:archiveTab==='all'&&primarySection==='all'}"
          :aria-selected="archiveTab==='all'&&primarySection==='all'"
          @click="choosePrimarySection('all')">{{ t('Все') }}</button>
        <button type="button" role="tab" data-section="personal" data-testid="browser-tab-personal" :class="{selected:archiveTab==='all'&&primarySection==='personal'}"
          :aria-selected="archiveTab==='all'&&primarySection==='personal'"
          @click="choosePrimarySection('personal')">{{ t('Мои фото') }}</button>
        <button type="button" role="tab" data-section="assignments" data-testid="browser-tab-assignments" :class="{selected:archiveTab==='all'&&primarySection==='assignments'}"
          :aria-selected="archiveTab==='all'&&primarySection==='assignments'"
          @click="choosePrimarySection('assignments')">{{ t('Задания') }}</button>
        <button v-if="archivePrefsShown.useArchive" type="button"
          role="tab" data-section="archive" data-testid="browser-tab-archive" :class="{selected:archiveTab==='archive'}"
          :aria-selected="archiveTab==='archive'"
          @click="choosePrimarySection('archive')">{{ t('Архив') }}</button>
      </nav>
      <nav class="browser-path" :aria-label="t('Текущая папка')" data-testid="browser-folder-controls">
            <button type="button" class="path-back" :aria-label="t('На уровень выше')"
              data-testid="browser-folder-up" :disabled="selectedFolder===null&&primarySection==='all'&&archiveTab==='all'"
              @click="assignmentScope!==null?choosePrimarySection('assignments'):selectedFolder===null?choosePrimarySection('all'):upOneFolder()">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.8" aria-hidden="true">
                <path d="m14 5-7 7 7 7M8 12h12"/>
              </svg>
            </button>
            <div class="path-breadcrumbs">
            <button type="button" :data-testid="view==='tree'?'browser-tree-root':undefined" :class="{current:selectedFolder===null&&primarySection==='all'&&archiveTab==='all'}" :aria-current="selectedFolder===null&&primarySection==='all'&&archiveTab==='all'?'location':undefined"
              @click="choosePrimarySection('all')">{{ t('Все') }}</button>
            <template v-if="primarySection!=='all'||archiveTab==='archive'">
                <span aria-hidden="true">›</span><button type="button" :class="{current:selectedFolder===null&&assignmentScope===null}" :aria-current="selectedFolder===null&&assignmentScope===null?'location':undefined" @click="choosePrimarySection(archiveTab==='archive'?'archive':primarySection)">{{archiveTab==='archive'?t('Архив'):primarySection==='personal'?t('Мои фото'):t('Задания')}}</button>
            </template>
            <template v-if="assignmentScope!==null">
              <span aria-hidden="true">›</span>
              <button type="button" class="current" aria-current="location" data-testid="browser-assignment-scope"
                @click="openAssignmentFolder(assignmentScope)">
                {{currentAssignmentFolder?.name||(assignmentScope?t('Задание #')+assignmentScope.slice(0,8):t('Папка недоступна'))}}
              </button>
            </template>
            <template v-for="part in breadcrumb" :key="part.id">
              <span aria-hidden="true">›</span>
              <button type="button"
                :class="{current:selectedFolder===part.id}" :aria-current="selectedFolder===part.id?'location':undefined"
                :data-testid="selectedFolder===part.id?'browser-current-folder':undefined"
                :title="selectedFolder===part.id?t('Действия с папкой'):undefined"
                :aria-haspopup="selectedFolder===part.id?'dialog':undefined"
                :aria-expanded="selectedFolder===part.id?folderMenuId===part.id:undefined"
                @click="selectedFolder===part.id?toggleFolderMenu(part.id):(selectedFolder=part.id,resetFolderNavigation())">{{ part.name }}</button>
            </template>
            </div>
      </nav>
        <div v-if="folderSyncStatus.includes('Конфликт версий')&&!mergePlan"
          class="browser-merge-entry">
          <button type="button" data-testid="browser-merge-open"
            :disabled="folderSyncBusy||folderBusy||!activeSession.online"
            @click="compareFolderConflict">{{ t('Сравнить изменения папок') }}</button>
        </div>
        <section v-if="mergePlan" data-testid="browser-merge-review"
          class="browser-merge-review">
          <h3>{{ t('Согласование папок') }}</h3>
          <p class="muted">{{ t('Облачная версия') }} {{ mergePlan.remoteRevision }},
            исходная версия {{ mergePlan.baseRevision }}. Сравнение выполняется только
            на этом устройстве. Сначала проверяются независимые правки,
            затем выбираются версии спорных элементов.</p>
          <p v-if="mergePreview&&mergePreview.conflicts.length===0">
            Противоречивых изменений нет. Независимые изменения объединятся.</p>
          <div v-for="conflict in mergePreview?.conflicts??[]" :key="conflict.key"
            class="browser-merge-conflict" :data-testid="'browser-merge-'+conflict.key">
            <strong>{{ conflict.kind==='folder'?t('Папка'):t('Расположение файла') }}</strong>
            <div class="browser-merge-choices">
              <label><input type="radio" :name="conflict.key" value="local"
                :checked="mergeChoices[conflict.key]==='local'"
                @change="mergeChoices[conflict.key]='local'">
                {{ t('На устройстве:') }} {{ conflict.local }}</label>
              <label><input type="radio" :name="conflict.key" value="cloud"
                :checked="mergeChoices[conflict.key]==='cloud'"
                @change="mergeChoices[conflict.key]='cloud'">
                {{ t('В облаке:') }} {{ conflict.cloud }}</label>
            </div>
          </div>
          <p v-if="mergePreview?.structuralError" role="alert">
            {{ t('Объединение небезопасно:') }} {{ mergePreview.structuralError }}.
            Отмените сравнение и исправьте локальную структуру.</p>
          <p class="muted">Перед объединением будет сохранена зашифрованная
            резервная копия текущих локальных папок. Обновление облака
            подтверждается отдельно сервером.</p>
          <div class="browser-merge-actions">
            <button type="button" data-testid="browser-merge-apply"
              :disabled="!mergePreview?.workspace||folderSyncBusy||folderBusy"
              @click="applyFolderMerge">{{ t('Применить и синхронизировать') }}</button>
            <button type="button" @click="mergePlan=null;mergeChoices={}">
              {{ t('Отмена') }}</button>
          </div>
        </section>
        <div v-if="mergeBackups.length" class="browser-merge-backups"
          data-testid="browser-merge-backups">
          <strong>{{ t('Зашифрованные локальные копии (') }}{{ mergeBackups.length }})</strong>
          <div v-for="backup in mergeBackups" :key="backup.id"
            class="browser-merge-backup">
            <span>{{ t('Копия от') }} {{ new Date(backup.createdAt).toLocaleString(displayedLanguage) }}
              · {{ t('версия') }} {{ backup.fromBaseRevision }}</span>
            <button type="button" :disabled="folderBusy||folderSyncBusy"
              :data-testid="'browser-restore-'+backup.id"
              @click="restoreFolderBackup(backup.id)">{{ t('Восстановить локально') }}</button>
          </div>
        </div>

        <Teleport v-if="browserTabActive" to="body"><div v-if="createFolderOpen" class="approved-browser dialog-overlay" @click.self="closeCreateFolder"><form v-if="createFolderOpen"
          class="dialog-sheet"
          data-testid="browser-new-folder-sheet"
          role="dialog" aria-modal="true" :aria-label="t('Новая папка')"
          @keydown="newFolderSheetKeydown" @submit.prevent="createFolder">
          <header class="dialog-heading">
            <strong>{{ t('Новая папка') }}</strong>
            <button type="button" data-testid="browser-new-folder-close"
              :disabled="folderBusy" :aria-label="t('Закрыть')" @click="closeCreateFolder">✕</button>
          </header>
          <div class="dialog-content"><label>{{ t('Название') }}
            <input v-model="newFolderName" maxlength="80" autocomplete="off" :placeholder="t('Новая папка')"
              data-testid="browser-folder-name" required>
          </label>
          <label for="browser-new-folder-parent">{{ t('Расположение') }}
            <select id="browser-new-folder-parent" v-model="createFolderParent"
              data-testid="browser-new-folder-parent" :disabled="folderBusy">
              <option value="">{{ t('Все (корень)') }}</option>
              <option v-for="folder in importFolderOptions"
                :key="folder.id" :value="folder.id">{{folder.label}}</option>
            </select>
          </label>
          <button class="primary-action" type="submit" :disabled="folderBusy">{{ t('Создать папку') }}</button>
          <p v-if="folderNotice" role="alert">{{ t(folderNotice) }}</p>
          </div>
        </form></div></Teleport>

        <Teleport v-if="browserTabActive" to="body">
          <div v-if="moveTarget" class="approved-browser dialog-overlay" @click.self="closeMove">
            <form class="dialog-sheet" role="dialog" aria-modal="true" :aria-label="t('Переместить')"
              @submit.prevent="confirmMove" @keydown.esc.stop.prevent="closeMove" @keydown.tab="itemMenuTab">
              <header class="dialog-heading"><strong>{{ t('Переместить') }}</strong><button type="button" :aria-label="t('Закрыть')" @click="closeMove">✕</button></header>
              <div class="dialog-content">
                <label>{{ t('Папка назначения') }}
                  <select id="browser-move-destination" v-model="moveDestination" :disabled="folderBusy">
                    <option value="">{{moveTarget && 'folderId' in moveTarget?t('Все (корень)'):t('Мои фото')}}</option>
                    <option v-for="folder in moveOptions" :key="folder.id" :value="folder.id">{{folder.label}}</option>
                  </select>
                </label>
                <button type="submit" class="primary-action" :disabled="folderBusy">{{ t('Переместить') }}</button>
                <p v-if="folderNotice" role="status">{{ t(folderNotice) }}</p>
              </div>
            </form>
          </div>
        </Teleport>

        <Teleport v-if="browserTabActive" to="body"><div v-if="editingFolderId" class="approved-browser dialog-overlay" @click.self="cancelRename"><form class="dialog-sheet" role="dialog" aria-modal="true" :aria-label="t('Переименовать')"
          @keydown.esc.stop.prevent="cancelRename" @keydown.tab="itemMenuTab" @submit.prevent="renameCurrentFolder">
          <header class="dialog-heading"><strong>{{ t('Переименовать') }}</strong><button type="button" :aria-label="t('Закрыть переименование')" :disabled="folderBusy" @click="cancelRename">✕</button></header>
          <div class="dialog-content"><label>{{ t('Название') }}
            <input v-model="editFolderName" maxlength="80" required data-testid="browser-rename-folder">
          </label>
          <button class="primary-action" type="submit" :disabled="folderBusy">{{ t('Сохранить') }}</button>
          <p v-if="folderNotice" role="alert">{{ t(folderNotice) }}</p></div>
        </form></div></Teleport>

        <Teleport v-if="browserTabActive" to="body"><div v-if="pendingFolder" class="approved-browser dialog-overlay" @click.self="cancelFolderDelete"><section class="dialog-sheet" role="dialog" aria-modal="true" :aria-label="t('Удалить папку')" data-testid="browser-delete-folder" @keydown.esc.stop.prevent="cancelFolderDelete" @keydown.tab="itemMenuTab">
          <header class="dialog-heading"><strong>{{ t('Удалить папку') }}</strong><button type="button" :disabled="folderBusy||archiveBusy" data-testid="browser-delete-folder-close" :aria-label="t('Отмена удаления')" @click="cancelFolderDelete">✕</button></header>
          <div class="dialog-content"><div class="info">{{ t('Удалить «') }}{{pendingFolder.name}}{{ t('» вместе с файлами и подпапками?') }}
            {{folderDeleteIntent?.tree.fileKeys.length?(folderDeleteIntent.archive?t('Файлы будут перенесены в архив.'):t('Файлы будут удалены окончательно.')):''}}
          </div>
          <p v-if="folderNotice" role="alert">{{ t(folderNotice) }}</p>
          <button class="danger" type="button" :disabled="folderBusy||archiveBusy" data-testid="browser-delete-folder-confirm" @click="confirmFolderDelete">{{archiveBusy?t('Удаляем…'):t('Удалить')}}</button></div>
        </section></div></Teleport>
        <p v-if="!folderReady" role="status" class="muted">{{ t('Загружаются зашифрованные папки…') }}</p>
        <p v-if="folderError" role="alert" class="error-text">{{ t(folderError) }}</p>
        <p v-if="folderNotice&&!createFolderOpen&&!editingFolderId&&!pendingFolder&&!moveTarget" role="status" :class="folderNotice.startsWith('Локальные изменения сохранены.')?'browser-announcement':'muted'">{{ t(folderNotice) }}</p>

      <Teleport v-if="browserTabActive" to="body"><div v-show="browserSettingsOpen" class="approved-browser dialog-overlay" @click.self="closeBrowserSettings"><section class="dialog-sheet"
        :class="{'is-browser-settings-sheet':browserSettingsOpen}"
        data-testid="browser-archive-preferences"
        :role="browserSettingsOpen?'dialog':undefined"
        :aria-modal="browserSettingsOpen?'true':undefined"
        :aria-label="browserSettingsOpen?t('Настройки Browser'):undefined"
        @keydown="browserSettingsKeydown">
        <header v-if="browserSettingsOpen" class="dialog-heading">
          <strong>{{ t('Настройки Browser') }}</strong>
          <button type="button" data-testid="browser-settings-close"
            :aria-label="t('Закрыть настройки Browser')" @click="closeBrowserSettings">✕</button>
        </header>
        <div class="dialog-content">
        <label for="browser-pref-open-first">{{ t('Открывать первым') }}
          <select id="browser-pref-open-first" :value="browserOpenFirst" @change="updateBrowserOpenFirst(($event.target as HTMLSelectElement).value as BrowserOpeningSection)"
            data-testid="browser-pref-open-first">
            <option value="all">{{ t('Все') }}</option>
            <option value="personal">{{ t('Мои фото') }}</option>
            <option value="assignments">{{ t('Задания') }}</option>
              <option value="archive" :disabled="!archivePrefsShown.useArchive">{{ t('Архив') }}</option>
          </select>
        </label>
        <label>
          <span>{{ t('Сортировка') }}</span>
          <select :value="sort" @change="updateBrowserSort(($event.target as HTMLSelectElement).value as CatalogSort)" data-testid="browser-sort">
            <option value="newest">{{ t('Сначала новые') }}</option>
            <option value="oldest">{{ t('Сначала старые') }}</option>
            <option value="name">{{ t('По названию') }}</option>
            <option value="expiry">{{ t('По дате удаления — ближайшие') }}</option>
            <option value="modified">{{ t('По дате изменения — новые') }}</option>
          </select>
        </label>
        <label class="settings-row"><span><strong>{{ t('Папки всегда сверху') }}</strong><small>{{ t('Независимо от сортировки') }}</small></span><input class="setting-toggle" type="checkbox" data-testid="browser-pref-folders-first"
            :checked="foldersFirst" @change="updateBrowserFoldersFirst(($event.target as HTMLInputElement).checked)"></label>
        <label class="settings-row"><span><strong>{{ t('Показывать оставшиеся дни') }}</strong><small>{{ t('Вместо даты удаления') }}</small></span><input class="setting-toggle" type="checkbox" data-testid="browser-pref-days-left"
            :checked="showRemainingDays" @change="updateRemainingDays(($event.target as HTMLInputElement).checked)"></label>
        <label class="settings-row"><span><strong>{{ t('Использовать архив') }}</strong><small>{{ t('При выключении файлы удаляются сразу') }}</small></span><input class="setting-toggle" type="checkbox" data-testid="browser-pref-use-archive"
            :checked="archivePrefsShown.useArchive"
            :disabled="!archivePrefs||settingsApplying||archivePrefsBusy||!!archivePrefs?.pending"
            @change="setArchivePref('useArchive',($event.target as HTMLInputElement).checked)"></label>
        <label class="settings-row"><span><strong>{{ t('Автоудаление из архива через 7 дней') }}</strong><small>{{ t('После перемещения в архив') }}</small></span><input class="setting-toggle" type="checkbox" data-testid="browser-pref-auto-delete"
            :checked="archivePrefsShown.autoDeleteAfter7Days"
            :disabled="!archivePrefs||!archivePrefsShown.useArchive||settingsApplying||archivePrefsBusy||!!archivePrefs?.pending"
            @change="setArchivePref('autoDeleteAfter7Days',($event.target as HTMLInputElement).checked)"></label>
        <p v-if="!archivePrefsConfirmed" class="muted">{{ t('Настройки архива ожидают подтверждения сервера.') }}</p>
        <p v-if="archivePrefsNotice" role="status">{{ t(archivePrefsNotice) }}</p>
        <button v-if="archivePrefsConflict" type="button" :disabled="archivePrefsBusy||!activeSession.online"
          @click="acceptServerArchivePrefs">{{ t('Принять настройки сервера') }}</button>
        <button type="button" class="primary-action" data-testid="browser-settings-maintenance"
          @click="openBrowserMaintenance">{{ t('Синхронизация') }}</button>
        <p v-if="settingsError" role="alert">{{ t(settingsError) }}</p>
        </div>
      </section></div></Teleport>
      <Teleport v-if="browserTabActive" to="body">
        <div v-show="maintenanceOpen" class="approved-browser dialog-overlay" @click.self="closeMaintenance">
          <section class="dialog-sheet" role="dialog" aria-modal="true" :aria-label="t('Синхронизация')"
            data-testid="browser-maintenance" @keydown.esc.stop.prevent="closeMaintenance" @keydown.tab="itemMenuTab">
            <header class="dialog-heading"><strong>{{ t('Синхронизация') }}</strong>
              <button type="button" data-testid="browser-maintenance-close" :aria-label="t('Закрыть синхронизацию')" @click="closeMaintenance">✕</button>
            </header>
            <div class="dialog-content">
        <p v-if="archiveTab==='archive'&&!archiveCleanupEnabled" class="muted">{{ t('Автоудаление из архива отключено на сервере.') }}</p>
        <p v-if="!archivePrefsConfirmed" data-testid="browser-pref-unconfirmed" class="muted">{{ t('Настройки архива ожидают подтверждения сервера.') }}</p>
        <p v-if="archivePrefsNotice" data-testid="browser-pref-status" role="status">
          {{ t(archivePrefsNotice) }}</p>
        <div class="browser-archive-pref-actions">
          <button type="button" data-testid="browser-pref-sync"
            :disabled="archivePrefsBusy||!activeSession.online"
            @click="syncArchivePrefState">{{ t('Подтвердить настройки на сервере') }}</button>
          <button v-if="archivePrefsConflict" type="button"
            data-testid="browser-pref-use-server"
            :disabled="archivePrefsBusy||!activeSession.online"
            @click="acceptServerArchivePrefs">{{ t('Принять настройки сервера') }}</button>
        </div>
        <div class="browser-folder-cloud">
          <button type="button" data-testid="browser-folder-sync"
            :disabled="folderSyncBusy||folderBusy||!folderReady||!!folderError||!activeSession.online"
            @click="syncFoldersCloud">
            {{ folderSyncBusy?t('Передаём папки…'):t('Обновить папки в облаке') }}
          </button>
          <span v-if="folderSyncStatus" data-testid="browser-folder-sync-status"
            role="status" class="muted">{{ t(folderSyncStatus) }}</span>
        </div>
      <p v-if="syncFeedback" role="status">{{syncFeedback}}</p>
      <div class="action-row">
        <button type="button" :disabled="busy" @click="sync">{{ t('Синхронизировать') }}</button>
        <button type="button" :disabled="busy" @click="refresh()">{{ t('Обновить') }}</button>
      </div>
        <div id="browser-import-settings"></div>
        <SharePanel v-if="maintenanceOpen&&sharePhotoId===null"
          :local-photos="localPhotos" @open-photo="showReceived"/>
            </div>
          </section>
        </div>
      </Teleport>
      <div v-if="archivePending" data-testid="browser-archive-pending"
        class="browser-archive-pending">
        <p role="status">Есть неподтверждённая подписанная операция архива:
          {{ archivePending.action==='archive'?t('Архивирование')
            :archivePending.action==='restore'?t('Восстановление'):t('Окончательное удаление') }}
          файла {{ archivePending.assetId.slice(0,8) }}.
          Не создавайте новую операцию, пока сервер не ответит.</p>
        <button type="button" data-testid="browser-archive-retry"
          :disabled="archiveBusy||!archiveWriteEnabled||!activeSession.online"
          @click="retryArchivePending">{{ t('Повторить исходный запрос') }}</button>
        <button type="button" data-testid="browser-archive-inspect"
          :disabled="archiveBusy||!activeSession.online"
          @click="inspectArchivePending">{{ t('Проверить результат на сервере') }}</button>
        <div v-if="archiveInspection?.status==='obsolete'"
          data-testid="browser-archive-obsolete">
          <p>{{ t('Серверная ревизия') }} {{ archiveInspection.currentRevision }}
            уже новее исходной команды. После повторной проверки можно
            снять только эту устаревшую команду; она не может изменить файл.</p>
          <button type="button" data-testid="browser-archive-discard"
            :disabled="archiveBusy||!activeSession.online"
            @click="discardArchiveObsolete">{{ t('Снять устаревший запрос') }}</button>
        </div>
        <p v-if="archiveInspection?.status==='unresolved'" role="status">
          Сервер пока не доказал, что операция отменена или выполнена.
          Оставляем подписанный запрос в зашифрованной очереди.</p>
      </div>
      <p v-if="archivePendingError" role="alert">{{ t(archivePendingError) }}</p>
      <p v-if="archiveNotice" role="status" data-testid="browser-archive-status">
        {{ t(archiveNotice) }}</p>
      <div v-if="pendingPhysicalDeletes.length" class="action-row">
        <button v-for="entry in pendingPhysicalDeletes" :key="entry.entryId" type="button"
          :disabled="archiveBusy||!activeSession.online"
          @click="retryFileCleanup(entry.kind+':'+entry.assetId)">{{ t('Повторить удаление') }} {{entry.assetId.slice(0,8)}}</button>
      </div>
      <Teleport v-if="browserTabActive" to="body">
        <div v-if="archiveConfirmation" class="approved-browser dialog-overlay" @click.self="closeArchiveConfirmation">
          <section class="dialog-sheet" role="dialog" aria-modal="true" aria-labelledby="browser-archive-dialog-title"
            tabindex="-1" data-testid="browser-archive-confirmation"
            @keydown.esc.stop.prevent="closeArchiveConfirmation" @keydown.tab="itemMenuTab">
            <header class="dialog-heading">
              <strong id="browser-archive-dialog-title">{{archiveConfirmation.action==='delete'?t('Удалить'):archiveConfirmation.action==='archive'?t('Переместить в архив'):t('Восстановить')}}</strong>
              <button type="button" :aria-label="t('Закрыть')" @click="closeArchiveConfirmation">✕</button>
            </header>
            <div class="dialog-content">
              <div class="info">{{archiveConfirmation.description}}</div>
              <button type="button" :class="archiveConfirmation.action==='delete'?'danger':'primary-action'"
                @click="confirmArchiveOperation">{{archiveConfirmation.action==='delete'?t('Удалить'):archiveConfirmation.action==='archive'?t('В архив'):t('Восстановить')}}</button>
            </div>
          </section>
        </div>
      </Teleport>

      <div class="browser-search" v-show="searchOpen" data-testid="browser-search-panel">
        <label class="search-line">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/></svg>
          <input id="browser-query" v-model="search" type="search" autocomplete="off"
            maxlength="160" spellcheck="false" :aria-label="t('Поиск файлов и папок')"
            :placeholder="t('Название или ID файла')"
            data-testid="browser-search">
        </label>
      <div class="search-controls">
        <label class="search-scope-label">
          <span>{{ t('Искать в папке') }}</span>
          <select id="search-folder" :value="searchFolderScope==='selected'?searchSelectedFolder:searchFolderScope"
            :aria-label="t('Область поиска')" data-testid="browser-search-folder-scope"
            @change="selectSearchFolder(($event.target as HTMLSelectElement).value)">
            <option value="all">{{ t('Во всех папках') }}</option>
            <option value="current">{{ t('Текущая папка:') }} {{currentFolderName}}</option>
            <option v-for="folder in searchFolderOptions" :key="folder.id"
              :value="folder.id">{{ folder.label }}</option>
          </select>
        </label>
      </div>
      <p v-if="privateSearchBusy||privateExpansionBusy" class="browser-sr-only" role="status">{{ t('Поиск…') }}</p>
      <p v-if="privateSearchError" role="alert">{{ t(privateSearchError) }}</p>
      </div>
      <div class="search-controls">
        <div class="type-filters" role="group" :aria-label="t('Типы файлов')">
          <button v-for="tab in (['all','photo','video','audio'] as const)" :key="tab"
            type="button" :data-type="tab" :aria-pressed="filter===tab"
            :class="{selected:filter===tab}" :data-testid="'browser-filter-'+tab"
            @click="filter=tab">
            {{ tab==='all'?t('Все файлы'):tab==='photo'?t('Фото'):tab==='video'?t('Видео'):t('Аудио') }}
          </button>
        </div>
      </div>
      <div class="selection-bar"
        v-if="selectionMode&&folderReady&&!folderError"
        data-testid="browser-selection-toolbar">
        <strong data-testid="browser-selection-count">{{ t('Выбрано:') }} {{selectedKeys.length}}</strong>
        <button type="button" data-testid="browser-selection-cancel"
          @click="cancelSelectionMode">{{ t('Отмена') }}</button>
          <button type="button" data-testid="browser-selection-actions"
            :aria-expanded="bulkActionsOpen" aria-haspopup="dialog"
            @click="openBulkActions">{{ t('Действия') }}</button>
          <Teleport v-if="browserTabActive" to="body"><div v-if="bulkActionsOpen" class="approved-browser dialog-overlay" @click.self="closeBulkActions">
          <div class="dialog-sheet" data-testid="browser-selection-menu" role="dialog"
            :aria-label="t('Действия')" aria-modal="true"
            @keydown.esc.stop.prevent="closeBulkActions" @keydown.tab="itemMenuTab">
            <header class="dialog-heading"><strong>{{ t('Действия') }}</strong><button type="button" :aria-label="t('Закрыть')" @click="closeBulkActions">✕</button></header>
            <div class="dialog-content">
            <button type="button" :disabled="folderBusy||!visible.length"
              @click="selectVisible">{{ t('Выбрать всё') }}</button>
            <div v-if="selectedKeys.length" class="bulk-summary">{{ t('Выбрано:') }} {{selectedKeys.length}}</div>
        <label v-if="selectedKeys.length&&archiveTab==='all'&&!selectedKeys.some(key=>catalogAssignmentIds.has(key))">
          {{ t('Папка назначения') }}
          <select v-model="bulkDestination" :disabled="folderBusy"
            data-testid="browser-bulk-destination">
            <option value="">{{ t('Мои фото') }}</option>
            <option v-for="folder in importFolderOptions" :key="folder.id"
              :value="folder.id">{{ folder.label }}</option>
          </select>
        </label>
        <button v-if="selectedKeys.length&&archiveTab==='all'&&!selectedKeys.some(key=>catalogAssignmentIds.has(key))" type="button"
          :disabled="folderBusy" @click="moveSelected">Переместить выбранные
          ({{ selectedKeys.length }})</button>
        <button v-if="selectedKeys.length&&archiveTab==='all'" type="button"
          data-testid="browser-bulk-archive"
          :disabled="archiveBusy||busy||!activeSession.online||!archiveWriteEnabled||!archivePrefsConfirmed||!!archivePending"
          @click="runArchiveBatch(archivePrefsShown.useArchive?'archive':'delete')">
          {{ archivePrefsShown.useArchive?t('В архив выбранные'):t('Удалить окончательно выбранные') }}
          ({{ selectedKeys.length }})</button>
        <template v-if="selectedKeys.length&&archiveTab==='archive'">
          <button type="button" data-testid="browser-bulk-restore"
            :disabled="archiveBusy||busy||!activeSession.online||!archiveWriteEnabled||!!archivePending"
            @click="runArchiveBatch('restore')">Восстановить выбранные
            ({{ selectedKeys.length }})</button>
          <button type="button" data-testid="browser-bulk-delete"
            :disabled="archiveBusy||busy||!activeSession.online||!archiveWriteEnabled||!!archivePending"
            @click="runArchiveBatch('delete')">Удалить окончательно выбранные
            ({{ selectedKeys.length }})</button>
        </template>
            </div>
          </div></div></Teleport>
      </div>
      <p v-if="archiveBatchNotice" data-testid="browser-bulk-status"
        role="status">{{ t(archiveBatchNotice) }}</p>
      <p v-if="archiveBusy&&archiveBatchProgress" class="muted"
        data-testid="browser-bulk-progress">
        {{ t('Подтверждено') }} {{ archiveBatchProgress }} {{ t('операций.') }}
      </p>
      <div data-testid="browser-folders">
      <div id="browser-items" :class="['browser-items',view]"
        data-testid="browser-catalog" aria-live="polite">
        <div style="display:contents" :data-testid="view==='tree'&&!searchOpen?'browser-tree-navigation':undefined">
          <BrowserCatalogRows :rows="catalogRows">
            <template #file="{item,depth}">
              <article :style="{'--depth':depth}"
                :class="['browser-entry',{selected:selectedKeys.includes(item.key)}]" :data-sync-state="item.state" :data-plain-bytes="item.bytes" :data-location="item.local?(item.cloud?'local-and-cloud':'local'):'cloud'"
                :data-testid="'browser-row-'+item.key">
                <button v-if="view==='tree'&&!searchOpen" type="button" class="tree-expand" disabled aria-hidden="true" tabindex="-1"></button>
                <input v-if="selectionMode&&folderReady&&!folderError&&canSelectCatalogItem(item)"
                  class="entry-check" type="checkbox" :checked="selectedKeys.includes(item.key)"
                    :aria-label="t('Выбрать ')+(catalogDisplayMetadata[item.key]?.name||item.id.slice(0,8))"
                    @change="toggleItem(item.key,($event.target as HTMLInputElement).checked)">
                <RouterLink class="entry-open" :to="'/browser/file/'+item.source+'/'+item.id"
                  @click.capture="onCatalogItemClick(item,$event)">
                <span class="entry-preview" aria-hidden="true">
                  <img v-if="item.type==='photo'&&folderThumbnailUrls[item.key]" class="imported-thumb"
                    :src="folderThumbnailUrls[item.key]" alt="" decoding="async"
                    data-testid="browser-file-thumb">
                  <span v-else class="file-mark" :class="item.type"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><use :href="'#browser-glyph-'+item.type"/></svg></span>
                </span>
                <span class="entry-copy">
                  <strong>{{catalogDisplayMetadata[item.key]?.name||item.id.slice(0,8)}}</strong>
                  <small>
                    <template v-if="item.createdAt">{{ catalogDate(item.createdAt) }} · </template>
                    <template v-if="item.type!=='photo'">{{item.type==='video'?t('Видео'):t('Аудио')}} · </template>
                    <span data-testid="browser-item-retention">{{ retentionLabel(item.expiresAt) }}</span>
                  </small>
                  <small v-if="catalogMetadata[item.key]?.tags?.length" class="tags">{{catalogMetadata[item.key]?.tags?.map(tag=>'#'+tag).join(' ')}}</small>
                  <small v-if="catalogMetadata[item.key]?.category" class="entry-category">{{ t('Категория:') }} {{catalogMetadata[item.key]?.category}}</small>
                  <small v-if="item.assignmentSync==='conflict'" role="status">{{t('Файл сохранён, но не принят в задание')}}</small><small v-else-if="item.assignmentSync==='queued'||item.assignmentSync==='retry'" role="status">{{t('Файл ожидает подтверждения задания')}}</small><small v-if="item.state==='queued'||item.state==='retry'||item.state==='conflict'" role="status">{{item.state==='conflict'?t('Нужна проверка'):item.state==='retry'?t('Не отправлено · повторим'):t('Сохранено на устройстве')}}</small>
                  <small v-if="searchOpen
                    &&(searchFolderScope==='all'||searchFolderScope==='selected')"
                    class="entry-location" data-testid="browser-search-result-folder">
                    {{ catalogFolderLabel(item) }}
                  </small>
                </span>
                </RouterLink>
                  <div class="browser-file-menu-root" :data-testid="'browser-file-menu-'+item.key">
                  <button type="button" class="entry-more browser-file-menu-toggle"
                    data-testid="browser-file-menu-toggle" :title="t('Действия')"
                    :aria-label="t('Действия: ')+(catalogDisplayMetadata[item.key]?.name||item.id.slice(0,8))"
                    :aria-expanded="fileMenuKey===item.key"
                    aria-haspopup="dialog" @click.stop="toggleFileMenu(item.key)">
                    <span aria-hidden="true">•••</span>
                  </button>
                  <Teleport v-if="browserTabActive" to="body"><div v-if="fileMenuKey===item.key" class="approved-browser dialog-overlay" @click.self="fileMenuEscape(item.key)"><div
                    class="dialog-sheet" aria-modal="true"
                    :aria-label="t('Действия с файлом ')+item.id"
                    role="dialog" data-testid="browser-file-menu-panel"
                    @keydown.esc.stop.prevent="fileMenuEscape(item.key)" @keydown.tab="itemMenuTab">
                    <header class="dialog-heading"><strong>{{catalogDisplayMetadata[item.key]?.name||item.id.slice(0,8)}}</strong><button type="button" :aria-label="t('Закрыть меню файла')" @click="fileMenuEscape(item.key)">✕</button></header><div class="dialog-content">
                  <RouterLink v-if="archivedByKey.get(item.key)?.state!=='deleting'"
                    :to="{name:'browser-viewer',params:{protocol:item.source,id:item.id}}"
                    :aria-label="t('Полный просмотр файла ')+item.id"
                    @click="preserveViewerOrigin(item,$event)">{{ t('Открыть файл') }}</RouterLink>
                  <template v-if="archiveTab==='all'&&canSelectCatalogItem(item)">
                    <button v-if="item.source==='photo'" type="button" :disabled="!item.local"
                      :aria-label="t('Поделиться файлом ')+item.id" data-testid="browser-photo-share-action"
                      @click="openPhotoShare(item)">{{ t('Поделиться') }}</button>
                    <button v-else type="button" :disabled="!item.local&&!item.cloud"
                      :aria-label="t('Поделиться файлом ')+item.id" data-testid="browser-media-share-action"
                      @click="openMediaShare(item)">{{ t('Поделиться') }}</button>
                    <RouterLink v-if="canEditViaPrivateCopy(item)"
                      :to="{name:'browser-editor',params:{protocol:'media',id:item.id},query:{tab:'info'}}"
                      :aria-label="t('Редактировать личные метаданные файла ')+item.id+t(' (новая копия)')"
                      @click="preserveViewerOrigin(item,$event)">
                      Изменить имя, теги и категорию
                    </RouterLink>
            </template>
            <button v-if="archiveTab==='all'&&canSelectCatalogItem(item)&&item.cloud&&archivePrefsShown.useArchive"
              type="button"
              :disabled="archiveBusy||busy||!activeSession.online||!archiveWriteEnabled||!archivePrefsConfirmed"
              :aria-label="t('Архивировать файл ')+item.id"
              @click="archiveAction(item,'archive');closeFileMenu()">{{ t('В архив') }}</button>
            <button v-if="archiveTab==='all'&&canSelectCatalogItem(item)&&folderReady&&!folderError&&!catalogAssignmentIds.has(item.key)"
              type="button" :disabled="folderBusy||busy" @click="openMove({fileKey:item.key})">{{ t('Переместить') }}</button>
            <button v-if="archiveTab==='all'&&canSelectCatalogItem(item)&&item.cloud"
              type="button" class="danger"
              :disabled="archiveBusy||busy||!activeSession.online||!archiveWriteEnabled||!archivePrefsConfirmed"
              :aria-label="t('Удалить файл ')+item.id"
              @click="archiveAction(item,archivePrefsShown.useArchive?'archive':'delete');closeFileMenu()">{{ t('Удалить') }}</button>
            <template v-if="archiveTab==='all'&&canSelectCatalogItem(item)">
              <p v-if="!activeSession.online" class="info">{{ t('Для удаления файла нужен доступ к серверу.') }}</p>
              <p v-else-if="!archiveWriteEnabled" class="info">{{ t('Операции архива и удаления отключены в этом экземпляре.') }}</p>
              <template v-else-if="!item.cloud">
                <p class="info">{{ t('Чтобы удалить файл, сначала дождитесь подтверждения синхронизации.') }}</p>
                <button type="button" :disabled="busy" @click="closeFileMenu();sync()">{{ t('Синхронизировать') }}</button>
              </template>
              <p v-else-if="!archivePrefsConfirmed" class="info">{{ t('Настройки архива ожидают подтверждения.') }}</p>
            </template>
            <template v-if="archiveTab==='archive'&&archivedByKey.get(item.key)?.state==='archived'">
              <button type="button" :disabled="archiveBusy||!activeSession.online||!archiveWriteEnabled"
                :aria-label="t('Восстановить файл ')+item.id"
                @click="archiveAction(item,'restore');closeFileMenu()">{{ t('Восстановить из архива') }}</button>
              <button type="button" class="danger" :disabled="archiveBusy||!activeSession.online||!archiveWriteEnabled"
                :aria-label="t('Запросить удаление файла ')+item.id"
                @click="archiveAction(item,'delete');closeFileMenu()">{{ t('Удалить') }}</button>
            </template>
            <button v-if="archivedByKey.get(item.key)?.state==='deleting'" type="button"
              :disabled="archiveBusy||!activeSession.online" @click="retryFileCleanup(item.key)">{{ t('Повторить удаление') }}</button>
            </div></div></div></Teleport>
          </div>
        </article>
            </template>
            <template #folder="{folder}">
              <article class="browser-entry"
                :data-testid="view==='tree'?'browser-tree-folder-'+folder.id:'browser-folder-'+folder.id" :style="{'--depth':folder.depth}">
                <button v-if="view==='tree'" type="button" class="browser-tree-expand tree-expand"
                  :disabled="folder.children===0" :aria-label="t('Раскрыть ')+folder.name" :aria-expanded="folder.children?treeExpanded.includes(folder.id):undefined"
                  @click="toggleTreeFolder(folder.id)">{{treeExpanded.includes(folder.id)?'⌄':'›'}}</button>
                <button type="button" class="entry-open" :class="{'browser-tree-select':view==='tree'}"
                  :aria-label="folder.name" :aria-current="view==='tree'&&selectedFolder===folder.id?'location':undefined" @click="openFolderCard(folder)">
                  <span class="entry-preview"
                    :class="{'is-empty':folderLoadedRows(folder.id).length===0,'empty-folder':folderLoadedRows(folder.id).length===0,collage:folderLoadedRows(folder.id).length>0}"
                    aria-hidden="true">
                    <template v-if="folderLoadedRows(folder.id).length">
                      <span v-for="index in 4" :key="index" class="browser-folder-cover-cell"
                        :class="{'empty-mini':!folderLoadedRows(folder.id)[index-1]}">
                        <img v-if="folderLoadedRows(folder.id)[index-1]
                            &&folderThumbnailUrls[folderLoadedRows(folder.id)[index-1]!.key]"
                          :src="folderThumbnailUrls[folderLoadedRows(folder.id)[index-1]!.key]"
                          class="imported-thumb" alt="" decoding="async" data-testid="browser-folder-thumb">
                        <span v-else-if="folderLoadedRows(folder.id)[index-1]" class="file-mark" :class="folderLoadedRows(folder.id)[index-1]!.type"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><use :href="'#browser-glyph-'+folderLoadedRows(folder.id)[index-1]!.type"/></svg></span>
                      </span>
                    </template>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      stroke-width="1.6"><use href="#browser-glyph-folder"/></svg>
                    <span class="browser-folder-badge entry-folder-badge">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        stroke-width="1.8"><use href="#browser-glyph-folder"/></svg>
                    </span>
                  </span>
                  <span class="browser-folder-copy entry-copy">
                    <strong>{{ folder.name }}</strong>
                    <small :title="t('Количество файлов в загруженном каталоге')">
                      {{folderLoadedCount(folder.id)}} {{folderCoverIndex.get(folder.id)?.hasOtherMedia?t('файлов'):t('фото')}}
                      <template v-if="folder.createdAt"> · {{catalogDate(folder.createdAt)}}</template>
                    </small>
                  </span>
                </button>
                <div class="browser-folder-menu-root"
                  :data-testid="'browser-folder-menu-'+folder.id">
                  <button type="button" class="browser-folder-menu-toggle entry-more"
                    data-testid="browser-folder-menu-toggle" :title="t('Действия')"
                    :aria-label="t('Действия: ')+folder.name"
                    :aria-expanded="folderMenuId===folder.id"
                    aria-haspopup="dialog" @click.stop="toggleFolderMenu(folder.id)">
                    <span aria-hidden="true">•••</span>
                  </button>
                </div>
              </article>
            </template>
          </BrowserCatalogRows>
        </div>
        <div v-if="!busy&&!assignmentFoldersLoading&&!assignmentFoldersError&&folderReady
            &&!catalogRows.length" class="browser-empty">{{ t('Файлы не найдены') }}</div>
      </div>
      </div>
      <BrowserReceivedFiles v-if="browserTabActive&&route.path==='/browser'&&archiveTab==='all'&&selectedFolder===null
        &&(assignmentScope!==null||primarySection==='all')&&!selectionMode"
        :key="assignmentScope??'all'" :assignment-id="assignmentScope" :filter="filter" :query="search" :view="view"/>
      <Teleport v-if="browserTabActive" to="body">
        <div v-if="menuFolder" class="approved-browser dialog-overlay" @click.self="folderMenuEscape">
          <section class="dialog-sheet" role="dialog" aria-modal="true"
            data-testid="browser-folder-menu-panel" :aria-label="t('Действия с папкой ')+menuFolder.name"
            @keydown.esc.stop.prevent="folderMenuEscape" @keydown.tab="itemMenuTab">
            <header class="dialog-heading">
              <strong>{{menuFolder.name}}</strong>
              <button type="button" :aria-label="t('Закрыть меню папки')" @click="folderMenuEscape">✕</button>
            </header>
            <div class="dialog-content">
              <button type="button" @click="openFolderCard(menuFolder);closeFileMenu()">{{ t('Открыть папку') }}</button>
              <template v-if="!menuFolder.assignmentId&&!menuFolder.section">
                <button type="button" :disabled="folderBusy" :aria-label="t('Переименовать ')+menuFolder.name"
                  @click="openRename(menuFolder.id,menuFolder.name);closeFileMenu()">{{ t('Переименовать') }}</button>
                <button type="button" :disabled="folderBusy" @click="openMove({folderId:menuFolder.id})">{{ t('Переместить') }}</button>
                <button type="button" class="danger" :disabled="folderBusy" :aria-label="t('Удалить папку ')+menuFolder.name"
                  @click="requestFolderDelete(menuFolder.id);closeFileMenu()">{{ t('Удалить') }}</button>
              </template>
            </div>
          </section>
        </div>
      </Teleport>
      <p v-if="assignmentFoldersLoading&&primarySection==='assignments'&&!folderCards.length&&!visible.length" role="status" class="muted">{{ t('Загрузка папок заданий…') }}</p>
      <p v-else-if="assignmentFoldersError&&primarySection==='assignments'&&!currentAssignmentFolder" class="muted" role="status">{{ t('Не удалось обновить папки заданий.') }} <button type="button" @click="loadAssignmentFolders">{{ t('Повторить') }}</button></p>
      <button v-if="archiveTab==='archive'&&archiveCursor" type="button"
        :disabled="archiveBusy||busy" @click="loadArchiveMore">
        Ещё записи архива</button>
      <button v-if="photoCursor||mediaCursor" type="button"
        :disabled="busy" @click="more">{{ t('Загрузить ещё') }}</button>
      <Teleport v-if="browserTabActive" to="body">
        <div v-if="quickPreview||selectedUrl" class="approved-browser dialog-overlay" @click.self="closeQuickPreview">
          <section ref="quickPreviewDialog" class="dialog-sheet" role="dialog" aria-modal="true"
            aria-labelledby="browser-preview-title" tabindex="-1" data-testid="browser-preview"
            @keydown.esc.prevent.stop="closeQuickPreview" @keydown.tab="itemMenuTab">
            <header class="dialog-heading">
              <strong id="browser-preview-title">{{quickPreview
                ?catalogDisplayMetadata[quickPreview.key]?.name||quickPreview.id.slice(0,8)
                :t('Полученный снимок')}}</strong>
              <button type="button" :aria-label="t('Закрыть')" @click="closeQuickPreview">✕</button>
            </header>
            <div class="dialog-content">
              <div v-if="selectedUrl" class="photo-large"><img :src="selectedUrl" alt=""></div>
              <div v-if="quickPreviewError" class="info" role="alert">{{ t('Не удалось открыть фото.') }}</div>
              <div v-else-if="quickPreview?.type==='photo'&&!selectedUrl" class="info" role="status">{{ t('Открываем защищённое фото…') }}</div>
              <div v-else-if="quickPreview" class="info">
                <template v-if="quickPreview.type==='photo'">
                  <template v-if="quickPreview.createdAt">{{ t('Снято:') }} {{catalogDate(quickPreview.createdAt)}} · </template>{{retentionLabel(quickPreview.expiresAt)}}
                </template>
                <template v-else>{{quickPreview.type==='video'?t('Видео'):t('Аудио')}}</template>
              </div>
              <RouterLink v-if="quickPreview"
                :to="{name:'browser-viewer',params:{protocol:quickPreview.source,id:quickPreview.id}}"
                @click="preserveViewerOrigin(quickPreview,$event)">{{ t('Открыть файл') }}</RouterLink>
            </div>
          </section>
        </div>
      </Teleport>
      <div data-testid="browser-import-panel">
        <Teleport v-if="browserTabActive" to="body"><div v-show="uploadSheetOpen" class="approved-browser dialog-overlay" data-testid="browser-import-backdrop" @click.self="closeUploadPanel"><div class="dialog-sheet"
          data-testid="browser-import-sheet"
          :role="uploadSheetOpen?'dialog':undefined"
          :aria-modal="uploadSheetOpen?'true':undefined"
          :aria-labelledby="uploadSheetOpen?'browser-import-title':undefined"
          @keydown.tab="itemMenuTab">
          <div v-if="uploadSheetOpen" class="dialog-heading">
            <strong id="browser-import-title">{{ t('Загрузить файлы') }}</strong>
            <button type="button" data-testid="browser-import-sheet-close"
              :aria-label="t('Закрыть загрузчик')" @click="closeUploadPanel">✕</button>
          </div>
          <MediaImportPanel v-if="importMounted" ref="importPanel"
            :open="uploadSheetOpen"
            root-label="Мои фото"
            :destination-folders="importFolderOptions"
            :default-folder-id="selectedFolder"
            :assignment-id="assignmentScope||undefined"
            :assignment-name="currentAssignmentFolder?.name"
            :share-embedded="shareMediaId===null"
            @media-imported="placeImportedMedia"
            @catalog-change="refresh"/>
        </div></div></Teleport>
      </div>

      <Teleport v-if="browserTabActive" to="body"><div v-if="sharePhotoId" class="approved-browser dialog-overlay" @click.self="closePhotoShare"><section v-if="sharePhotoId" class="dialog-sheet"
        data-testid="browser-photo-share-sheet" role="dialog"
        aria-modal="true" :aria-label="t('Поделиться фотографией')"
        @keydown="fileShareKeydown">
        <header class="dialog-heading">
          <strong>{{ t('Поделиться') }}</strong>
          <button type="button" data-testid="browser-photo-share-close"
            :aria-label="t('Закрыть обмен')" @click="closePhotoShare">✕</button>
        </header>
        <p class="muted">
          Передача доступна только после подтверждения облака и сверки ключа получателя.
        </p>
        <SharePanel
          :local-photos="localPhotos.filter(photo=>photo.photoId===sharePhotoId)"
          :selected-photo-id="sharePhotoId"
          @open-photo="showReceived"/>
      </section></div></Teleport>

      <Teleport v-if="browserTabActive" to="body"><div v-if="shareMediaId" class="approved-browser dialog-overlay" @click.self="closePhotoShare"><section v-if="shareMediaId" class="dialog-sheet"
        data-testid="browser-media-share-sheet" role="dialog"
        aria-modal="true" :aria-label="t('Поделиться файлом')"
        @keydown="fileShareKeydown">
        <header class="dialog-heading">
          <strong>{{ t('Поделиться') }}</strong>
          <button type="button" data-testid="browser-media-share-close"
            :aria-label="t('Закрыть обмен')" @click="closePhotoShare">✕</button>
        </header>
        <p class="muted" data-testid="browser-media-share-selected">
          {{ t('Выбран файл') }} {{ shareMediaId.slice(0,8) }}.
          Передача возможна после подтверждения облака и независимой сверки ключа.
          Полный доступ к оригиналу и Safe-копия — разные разрешения.
        </p>
        <MediaSharePanel
          :local-media="localMedia.filter(media=>media.mediaId===shareMediaId)"
          :selected-media-id="shareMediaId"/>
      </section></div></Teleport>
    </template>
    <p v-if="status" role="status" class="status-text">{{ t(status) }}</p>
    <p v-if="error" role="alert" class="error-text">{{ t(error) }}</p>
  </section>
</template>

<style scoped src="../ui/approved/browser.css"></style>
