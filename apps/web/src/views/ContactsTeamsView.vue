<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import { computed, nextTick, onMounted, onActivated, onDeactivated, onBeforeUnmount, ref, watch } from 'vue'
import {onBeforeRouteLeave,useRoute,useRouter} from 'vue-router'
import {dockTabMemory,dockScrollTop,beginDockScrollRestore} from '../ui/fieldwork/dock-tab-memory'
import { activeSession, reauthenticate } from '../features/identity/application/session'
import { confirmPeer, inspectPeer } from '../features/sharing/key-directory'
import {
  listConfirmedContacts, saveConfirmedContact, removeConfirmedContact,
} from '../features/people/application/contact-book'
import type { ConfirmedContact } from '../features/people/application/contact-book'
import {
  listLocallyBlockedPeers, locallyBlockPeer, locallyUnblockPeer,
  excludeLocallyBlockedContacts,
} from '../features/people/application/contact-blocklist'
import type { LocallyBlockedPeer } from '../features/people/application/contact-blocklist'
import { listLocalTeams, queueTeam, refreshTeams, saveTeamProfile } from '../features/people/application/team-book'
import {queueTeamInvitation,syncTeamMemberOperations,type TeamRole,type JoinedTeam} from '../features/people/application/team-invitations'
import type { TeamView } from '../features/people/application/team-book'
import TeamMembershipPanel from './TeamMembershipPanel.vue'
import PeopleIcon from '../features/people/ui/PeopleIcon.vue'
import PeopleSheet from '../features/people/ui/PeopleSheet.vue'
import {contactsShellActions,clearContactsShellActions}
  from '../features/people/application/contacts-shell-actions'
import {listTeamAssignments,type TeamAssignmentRow} from '../features/assignments/application/team-assignment-list'

import {readContentHead,contentEditState,type ContentHead}
  from '../features/local-storage/application/private-content-revision'

defineOptions({name:'ContactsTeamsView'})
const route=useRoute()
const tabActive=ref(true)
let activationEpoch=0
const isActive=()=>tabActive.value&&route.path==='/contacts'
const ownedMembership=ref<{hasPendingOperation:()=>boolean}|null>(null)
const inboxMembership=ref<{hasPendingOperation:()=>boolean}|null>(null)
const router=useRouter()
const tabMemoryLease=dockTabMemory.lease()
const activeTab = computed(() => route.query.tab === 'contacts' && !route.query.teamId ? 'contacts' : 'teams')
function selectTab(tab: 'contacts' | 'teams'): void {
  void router.replace({ query: { ...route.query, teamId:undefined, tab: tab === 'contacts' ? tab : undefined } })
  if (tab === 'teams') void reloadTeams()
}
const contactSheet=ref(false)
const contacts=ref<ConfirmedContact[]>([])
const blocked=ref<LocallyBlockedPeer[]>([])
const showBlacklist=ref(false)
const selectedBlocked=ref<string|null>(null)
const contactAction=ref<'remove'|'block'|null>(null)
const shellOwner={}
function updateShellBlacklist():void{
  if(isActive()&&contactsShellActions.value?.owner===shellOwner)
    contactsShellActions.value={owner:shellOwner,open:showBlacklist.value,
      toggle:toggleBlacklist}
}
watch(showBlacklist,updateShellBlacklist)
function toggleBlacklist():void{
  if(showBlacklist.value){returnToContacts();return}
  closeTeamCard()
  showBlacklist.value=true
}
function returnToContacts(focus=false):void{
  showBlacklist.value=false
  closeTeamCard()
  selectTab('contacts')
  if(focus)void nextTick(()=>document.getElementById('contact-query')?.focus())
}
const teams=ref<TeamView[]>([])
const joinedTeams=ref<JoinedTeam[]>([])
const teamAvatars=ref<Record<string,string[]>>({})
const selectedTeamId=ref<string|null>(null)
const selectedJoinedTeam=computed(()=>joinedTeams.value.find(team=>team.teamId===selectedTeamId.value))
const teamAssignments=ref<TeamAssignmentRow[]>([])
const teamAssignmentsLoading=ref(false)
const teamAssignmentsError=ref(false)
const showTeamSettings=ref(false)
const settingsName=ref(''),settingsDescription=ref(''),settingsError=ref('')
const settingsHead=ref<ContentHead>()
const settingsPending=ref(false),settingsBusy=ref(false)
const teamMenuId=ref<string|null>(null)
const selectedTeam=computed(()=>teams.value.find(
  team=>team.teamId===selectedTeamId.value)??null)
const menuTeam=computed(()=>teams.value.find(team=>team.teamId===teamMenuId.value))
const menuJoinedTeam=computed(()=>joinedTeams.value.find(team=>team.teamId===teamMenuId.value))
function openJoinedTeam(id:string):void{
  selectedTeamId.value=id
  teamMenuId.value=null
}
watch([showTeamSettings,selectedTeamId],async([open,id],_prior,cleanup)=>{
  let canceled=false
  cleanup(()=>{canceled=true})
  settingsHead.value=undefined;settingsError.value='';settingsPending.value=false
  const team=selectedTeam.value
  if(!isActive()||!open||!id||!team)return
  settingsName.value=team.name;settingsDescription.value=team.description
  try{
    const [head,state]=await Promise.all([readContentHead('team',id),contentEditState('team',id)])
    if(canceled||!isActive())return
    settingsHead.value=head
    settingsPending.value=state==='queued'
    if(!head)settingsError.value='Настройки команды доступны после синхронизации.'
    if(state==='conflict')settingsError.value='Сервер уже сохранил другую версию. Проверьте данные перед повтором.'
  }catch{if(!canceled&&isActive())settingsError.value='Не удалось загрузить настройки команды.'}
})
const settingsCanSave=computed(()=>!!settingsHead.value?.editable&&!settingsPending.value&&!settingsBusy.value
  &&!!settingsName.value.trim()&&(settingsName.value.trim()!==selectedTeam.value?.name
    ||settingsDescription.value.trim()!==selectedTeam.value?.description))
async function submitTeamSettings():Promise<void>{
  const team=selectedTeam.value,head=settingsHead.value,owner=identity()
  if(!team||!head||!settingsCanSave.value)return
  settingsBusy.value=true;settingsError.value=''
  try{
    const state=await saveTeamProfile(team.teamId,{name:settingsName.value,description:settingsDescription.value},head)
    if(identity()!==owner)return
    teams.value=await listLocalTeams()
    showTeamSettings.value=false
    teamNotice.value=state==='synced'?'Настройки команды сохранены.':'Правки команды ожидают синхронизации.'
  }catch{
    if(identity()!==owner)return
    settingsError.value='Не удалось сохранить настройки. Проверьте связь и актуальность команды.'
    try{settingsHead.value=await readContentHead('team',team.teamId)}catch{settingsHead.value=undefined}
  }finally{settingsBusy.value=false}
}
function participantName(id:string):string{
  return contacts.value.find(person=>person.peerAccountId===id)?.alias||'#'+id
}
function rememberRoster(id:string,members:string[]):void{
  if(id===selectedTeamId.value)teamAvatars.value={...teamAvatars.value,[id]:members}
}
watch([selectedTeamId,activeSession],async ([id,session],_,onCleanup)=>{
  teamAssignments.value=[]
  teamAssignmentsError.value=false
  teamAssignmentsLoading.value=!!id&&!!session
  if(!isActive()||!id||!session||(!selectedTeam.value&&!selectedJoinedTeam.value))return
  let current=true
  onCleanup(()=>{current=false})
  try{
    const cached=await listTeamAssignments(id)
    if(!current||!isActive())return
    teamAssignments.value=cached
    if(session.online&&navigator.onLine){
      const fresh=await listTeamAssignments(id,true)
      if(current&&isActive())teamAssignments.value=fresh
    }
  }catch{
    if(current)teamAssignmentsError.value=true
  }finally{
    if(current)teamAssignmentsLoading.value=false
  }
})
watch(()=>teams.value.find(team=>team.teamId===route.query.teamId),team=>{
  if(isActive()&&team&&selectedTeamId.value!==team.teamId)openTeamCard(team)
})
function openTeamCard(team:TeamView,settings=false):void{
  selectedTeamId.value=team.teamId
  showTeamSettings.value=settings&&team.delivery==='synced'
  teamMenuId.value=null
  teamForm.value=false
}
function closeTeamCard():void{
  selectedTeamId.value=null
  showTeamSettings.value=false
  teamMenuId.value=null
  viewedJoinedMember.value=null
}
function returnToTeams():void{
  closeTeamCard()
  if(route.query.teamId)void router.replace({path:'/contacts'})
}
const viewedJoinedMember=ref<'owner'|'self'|null>(null)
const teamForm=ref(false)
const teamName=ref('')
const teamDescription=ref('')
const teamMembers=ref<Array<{id:string;role:TeamRole}>>([])
const teamContactPicker=ref(false)
const teamContactSearch=ref('')
const draftMemberId=ref<string|null>(null)
const draftMember=computed(()=>teamMembers.value.find(member=>member.id===draftMemberId.value))
const draftRole=ref<TeamRole>('contributor')
const availableTeamContacts=computed(()=>{
  const query=teamContactSearch.value.trim().toLocaleLowerCase().replace(/^[@#]/,'')
  return contacts.value.filter(contact=>!teamMembers.value.some(member=>member.id===contact.peerAccountId)
    &&[contact.alias,contact.peerAccountId].some(value=>value.toLocaleLowerCase().includes(query)))
})
const teamRoleOptions:ReadonlyArray<{value:TeamRole;label:string}>=[
  {value:'curator',label:'Куратор'},{value:'contributor',label:'Исполнитель'},{value:'viewer',label:'Наблюдатель'},
]
function startTeam():void{
  teamName.value='';teamDescription.value='';teamMembers.value=[]
  teamContactPicker.value=false;teamContactSearch.value='';draftMemberId.value=null;teamError.value=''
  teamForm.value=true
}
function addDraftMember(id:string):void{
  if(!availableTeamContacts.value.some(contact=>contact.peerAccountId===id))return
  const member={id,role:'contributor' as const}
  teamMembers.value.push(member)
  teamContactPicker.value=false
  teamContactSearch.value=''
  openDraftMember(member)
}
function openDraftMember(member:{id:string;role:TeamRole}):void{
  draftMemberId.value=member.id
  draftRole.value=member.role
}
function closeTeamForm():void{
  if(teamBusy.value)return
  if(draftMemberId.value){draftMemberId.value=null;return}
  if(teamContactPicker.value){teamContactPicker.value=false;return}
  teamForm.value=false
}
const teamBusy=ref(false)
const teamLoading=ref(false)
const teamError=ref('')
const teamNotice=ref('')
let teamRun=0
let loadedTeamIdentity=''
function sameTeamIdentity(expected:string,token:number):boolean{
  return isActive()&&identity()===expected&&token===teamRun
}
async function reloadTeams():Promise<void>{
  if(!isActive())return
  const token=++teamRun,owner=identity()
  // Keep the encrypted cached list visible during a same-account refresh.
  // Identity transitions clear previous-account records synchronously.
  if(loadedTeamIdentity!==owner){
    teams.value=[]
    teamMenuId.value=null
    loadedTeamIdentity=owner
  }
  teamError.value='';teamLoading.value=false
  if(!owner)return
  try{
    const local=await listLocalTeams()
    if(!sameTeamIdentity(owner,token))return
    teams.value=local // Offline-first: never wait for HTTP to show cached teams.
  }catch(e){
    if(sameTeamIdentity(owner,token))
      teamError.value=e instanceof Error?e.message:'teams.local_unavailable'
    return
  }
  if(!activeSession.value?.online
    ||typeof navigator!=='undefined'&&!navigator.onLine)return
  teamLoading.value=true
  try{
    const latest=await refreshTeams()
    if(sameTeamIdentity(owner,token))teams.value=latest
  }catch(e){
    if(sameTeamIdentity(owner,token))
      teamError.value=e instanceof Error?e.message:'teams.sync_unavailable'
  }finally{
    if(sameTeamIdentity(owner,token))teamLoading.value=false
  }
}
async function createTeam():Promise<void>{
  if(teamBusy.value)return
  teamBusy.value=true;teamError.value='';teamNotice.value=''
  const owner=identity()
  const members=teamMembers.value.map(member=>({...member}))
  try{
    const created=await queueTeam(teamName.value,teamDescription.value)
    if(identity()!==owner)return
    teams.value=[...teams.value.filter(x=>x.teamId!==created.teamId),created]
      .sort((a,b)=>a.name.localeCompare(b.name))
    teamName.value='';teamDescription.value='';teamMembers.value=[];teamForm.value=false
    teamNotice.value='Команда зашифрована и сохранена. Синхронизация проверяется отдельно.'
    openTeamCard(created)
    if(!members.length){void reloadTeams();return}
    if(!activeSession.value?.online)await reauthenticate()
    const updated=await refreshTeams()
    if(identity()!==owner)return
    teams.value=updated
    if(!updated.some(team=>team.teamId===created.teamId&&team.delivery==='synced'))
      throw Error('Команда сохранена на устройстве. Приглашения можно отправить после синхронизации.')
    let queued=0
    for(const member of members){
      const hidden=await listLocallyBlockedPeers()
      if(identity()!==owner)return
      if(!contacts.value.some(contact=>contact.peerAccountId===member.id)
        ||hidden.some(peer=>peer.peerAccountId===member.id))continue
      try{await queueTeamInvitation(created.teamId,member.id,member.role);queued++}
      catch{/* Other contacts retain their independently signed outbox operations. */}
    }
    try{await syncTeamMemberOperations()}catch{/* Saved invitations remain queued. */}
    if(identity()!==owner)return
    teamNotice.value=queued===members.length?'Приглашения сохранены в очереди.'
      :`Не все приглашения сохранены (${queued} из ${members.length}). Остальных можно пригласить из карточки команды.`
    openTeamCard(updated.find(team=>team.teamId===created.teamId)!)
  }catch(e){
    if(identity()===owner)
      teamError.value=e instanceof Error?e.message:'teams.create_failed'
  }finally{if(identity()===owner)teamBusy.value=false}
}
function handleTeamOnline():void{void reloadTeams()}

const query=ref('')
const candidate=ref<{id:string;fingerprint:string;confirmed:boolean}|null>(null)
const fingerprintAgreed=ref(false)
const alias=ref('')
const selected=ref<string|null>(null)
const selectedContact=computed(()=>contacts.value.find(person=>person.peerAccountId===selected.value))
const editAlias=ref('')
const busy=ref(false)
const loading=ref(false)
const message=ref('')
const error=ref('')
let run=0
let mutationRun=0

function identity(){
  const session=activeSession.value
  return session?[
    session.accountId,session.deviceId,session.pkg.accountSpki,
    session.pkg.akek,session.pkg.revision,
  ].join('|'):''
}
function sessionMatches(expected:string,token:number):boolean{
  return isActive()&&token===run&&identity()===expected
}
// Every mutation must re-read the encrypted blocklist before publishing a contact list.
// An unreadable/corrupted blocklist is fail-closed: no hidden peer is flashed.
async function refreshVisibleContacts():Promise<void>{
  const owner=identity(),token=run
  contacts.value=[]
  const hidden=await listLocallyBlockedPeers()
  if(!sessionMatches(owner,token))return
  blocked.value=hidden
  const rows=await listConfirmedContacts()
  if(sessionMatches(owner,token))
    contacts.value=excludeLocallyBlockedContacts(rows,hidden)
}
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
async function reload():Promise<void>{
  if(!isActive())return
  const token=++run,owner=identity()
  contacts.value=[];blocked.value=[];selected.value=null
  error.value='';loading.value=true
  if(!owner){loading.value=false;return}
  try{
    await refreshVisibleContacts()
  }catch(e){
    if(sessionMatches(owner,token))
      error.value=e instanceof Error?e.message:'contacts.unavailable'
  }finally{
    if(sessionMatches(owner,token))loading.value=false
  }
}
async function operate(action:()=>Promise<void>):Promise<void>{
  if(busy.value)return
  busy.value=true;error.value='';message.value=''
  // reload() advances the read generation during block/unblock. Its token
  // must not strand this independent mutation's controls in a busy state.
  const owner=identity(),token=++mutationRun
  const current=()=>identity()===owner&&token===mutationRun
  try{
    await action()
    if(!current())return
  }catch(e){
    if(current())
      error.value=e instanceof Error?e.message:'contacts.operation_failed'
  }finally{if(current())busy.value=false}
}
function resetSearch():void{
  candidate.value=null;contactSheet.value=false;fingerprintAgreed.value=false;alias.value=''
}
function lookup():void{
  void operate(async()=>{
    resetSearch()
    const id=query.value.trim().toLowerCase().replace(/^#/,'')
    const owner=identity(),token=run
    const saved=contacts.value.find(person=>person.peerAccountId===id||person.alias.toLowerCase()===id.replace(/^@/,''))
    if(saved){view(saved);return}
    if(!uuidPattern.test(id))throw Error('Для поиска нового контакта введите полный #ID.')
    if(blocked.value.some(x=>x.peerAccountId===id))
      throw Error('contacts.peer_locally_blocked')
    if(!activeSession.value?.online)await reauthenticate()
    if(!sessionMatches(owner,token)
      ||query.value.trim().toLowerCase().replace(/^#/,'')!==id)return
    const {directory,confirmed}=await inspectPeer(id)
    if(!sessionMatches(owner,token)
      ||query.value.trim().toLowerCase().replace(/^#/,'')!==id)return
    candidate.value={
      id,fingerprint:directory.safetyFingerprint,confirmed,
    }
    fingerprintAgreed.value=false
  })
}
function approve():void{
  void operate(async()=>{
    const person=candidate.value
    if(!person||!fingerprintAgreed.value)throw Error('contacts.fingerprint_required')
    const owner=identity(),token=run
    await confirmPeer(person.id,person.fingerprint)
    if(!sessionMatches(owner,token)||candidate.value!==person)return
    candidate.value={...person,confirmed:true}
    message.value='Отпечаток подтверждён на этом устройстве.'
  })
}
function add():void{
  void operate(async()=>{
    const person=candidate.value
    if(!person?.confirmed)throw Error('contacts.fingerprint_required')
    if(blocked.value.some(x=>x.peerAccountId===person.id))
      throw Error('contacts.peer_locally_blocked')
    const owner=identity(),token=run
    await saveConfirmedContact(person.id,person.fingerprint,alias.value)
    if(!sessionMatches(owner,token))return
    await refreshVisibleContacts()
    if(!sessionMatches(owner,token))return
    resetSearch();query.value=''
    message.value='Контакт сохранён в зашифрованной локальной книге.'
  })
}
function view(person:ConfirmedContact):void{
  selected.value=person.peerAccountId
  contactAction.value=null
  editAlias.value=person.alias
}
function saveAlias():void{
  void operate(async()=>{
    const item=contacts.value.find(x=>x.peerAccountId===selected.value)
    if(!item)throw Error('contacts.not_found')
    const owner=identity(),token=run
    await saveConfirmedContact(item.peerAccountId,item.safetyFingerprint,editAlias.value)
    if(!sessionMatches(owner,token))return
    await refreshVisibleContacts()
    if(sessionMatches(owner,token))
      message.value='Локальное имя обновлено.'
  })
}
function remove():void{
  const id=selected.value
  if(!id||contactAction.value!=='remove')return
  void operate(async()=>{
    const owner=identity(),token=run
    await removeConfirmedContact(id)
    if(!sessionMatches(owner,token))return
    await refreshVisibleContacts()
    if(!sessionMatches(owner,token))return
    selected.value=null
    message.value='Контакт удалён из локальной книги. Старые разрешения не изменены.'
  })
}
function blockContact():void{
  const id=selected.value
  if(!id||contactAction.value!=='block'||busy.value||!contacts.value.some(x=>x.peerAccountId===id))return
  void operate(async()=>{
    const owner=identity()
    await locallyBlockPeer(id)
    if(identity()!==owner)return
    await reload()
    if(identity()===owner)
      message.value='Контакт скрыт локально. Старые серверные разрешения НЕ отозваны.'
  })
}
function unblockContact(id:string):void{
  if(busy.value||!blocked.value.some(x=>x.peerAccountId===id))return
  void operate(async()=>{
    const owner=identity()
    await locallyUnblockPeer(id)
    if(identity()!==owner)return
    await reload()
    if(identity()===owner)
      selectedBlocked.value=null
  })
}
function matches(person:ConfirmedContact):boolean{
  const search=query.value.trim().toLocaleLowerCase().replace(/^[@#]/,'')
  return !search||person.alias.toLocaleLowerCase().includes(search)
    ||person.peerAccountId.includes(search)
}
watch(activeSession,(now,previous)=>{
  if(!isActive())return
  const prev=previous?[
    previous.accountId,previous.deviceId,previous.pkg.accountSpki,
    previous.pkg.akek,previous.pkg.revision,
  ].join('|'):''
  if(identity()!==prev){
    ++mutationRun
    resetSearch();query.value='';selected.value=null;editAlias.value=''
    contacts.value=[];blocked.value=[];showBlacklist.value=false
    selectedBlocked.value=null;contactAction.value=null;joinedTeams.value=[];teamAvatars.value={}
    busy.value=false;message.value='';error.value=''
    teamBusy.value=false;teamLoading.value=false;teamError.value=''
    teamNotice.value=''
    teams.value=[];teamForm.value=false;teamName.value='';teamDescription.value=''
    loadedTeamIdentity=''
    closeTeamCard()
    ++teamRun
    void reload();void reloadTeams()
  }else if(now?.online&&!previous?.online){
    // Local-first creation can precede the genuine online proof. Retry the
    // durable signed Team outbox when that proof completes for this identity.
    void reloadTeams()
  }
})
let contactsTabMounted=false
let tabScrollRestore:ReturnType<typeof beginDockScrollRestore>|undefined
onBeforeRouteLeave((_to,from)=>{
  if(dockTabMemory.valid(tabMemoryLease)&&(busy.value||teamBusy.value||settingsBusy.value||ownedMembership.value?.hasPendingOperation()||inboxMembership.value?.hasPendingOperation())){
    message.value='Дождитесь завершения операции.';return false
  }
  dockTabMemory.save(tabMemoryLease,'contacts',{route:from.fullPath,query:query.value,teamId:selectedTeamId.value,
    contactId:selected.value,scrollTop:dockScrollTop()})
})
function resumeContacts():void{
  tabActive.value=true
  contactsTabMounted=true
  const epoch=activationEpoch
  contactsShellActions.value={owner:shellOwner,open:showBlacklist.value,
    toggle:toggleBlacklist}
  const saved=dockTabMemory.read(tabMemoryLease,'contacts'),owner=identity()
  const state=saved?.route===route.fullPath?saved:undefined
  if(state)query.value=state.query
  if(state)tabScrollRestore=beginDockScrollRestore(state.scrollTop,()=>contactsTabMounted&&dockTabMemory.valid(tabMemoryLease)&&identity()===owner&&route.fullPath===state.route)
  const loadingContacts=reload(),loadingTeams=reloadTeams()
  if(state)void Promise.allSettled([loadingContacts,loadingTeams]).then(async()=>{
    if(epoch!==activationEpoch||!dockTabMemory.valid(tabMemoryLease)||!contactsTabMounted||identity()!==owner||route.fullPath!==state.route)return
    if(!route.query.teamId&&!selectedTeamId.value&&!selected.value){
      const team=teams.value.find(row=>row.teamId===state.teamId)
      const contact=contacts.value.find(row=>row.peerAccountId===state.contactId)
      if(team)openTeamCard(team)
      else if(joinedTeams.value.some(row=>row.teamId===state.teamId)&&state.teamId)openJoinedTeam(state.teamId)
      else if(contact)view(contact)
    }
    await nextTick()
    if(epoch===activationEpoch&&dockTabMemory.valid(tabMemoryLease)&&contactsTabMounted&&identity()===owner&&route.fullPath===state.route)tabScrollRestore?.finish()
  })
  window.addEventListener('online',handleTeamOnline)
}
function suspendContacts():void{
  if(!tabActive.value)return
  tabActive.value=false;activationEpoch++
  contactsTabMounted=false;tabScrollRestore?.cancel();tabScrollRestore=undefined
  ++mutationRun
  clearContactsShellActions(shellOwner)
  ++run;++teamRun;candidate.value=null;contacts.value=[];blocked.value=[]
  showBlacklist.value=false;teams.value=[]
  loadedTeamIdentity=''
  closeTeamCard()
  window.removeEventListener('online',handleTeamOnline)
  // Only the navigation snapshot survives. Remove all decrypted names,
  // membership records, roster, fingerprints and confirmation forms.
  resetSearch();query.value='';selected.value=null;selectedBlocked.value=null;contactAction.value=null;editAlias.value=''
  joinedTeams.value=[];teamAvatars.value={};teamAssignments.value=[];teamAssignmentsLoading.value=false;teamAssignmentsError.value=false
  teamForm.value=false;teamName.value='';teamDescription.value='';teamMembers.value=[];teamContactPicker.value=false;teamContactSearch.value='';draftMemberId.value=null;draftRole.value='contributor'
  settingsName.value='';settingsDescription.value='';settingsHead.value=undefined;settingsError.value='';settingsPending.value=false;settingsBusy.value=false
  busy.value=false;loading.value=false;teamBusy.value=false;teamLoading.value=false;teamError.value='';teamNotice.value='';error.value='';message.value=''
}
onMounted(resumeContacts)
onActivated(()=>{if(!tabActive.value)resumeContacts()})
onDeactivated(suspendContacts)
onBeforeUnmount(suspendContacts)
</script>

<template>
  <section class="approved-contacts content" data-testid="contacts-teams">
    <template v-if="showBlacklist">
      <div class="page-heading"><div><h1>{{ t('Контакты и Команды') }}</h1></div></div>
      <div class="team-detail-title">
        <button type="button" class="back-link" :aria-label="t('Назад к контактам')" @click="returnToContacts()"><PeopleIcon name="back"/></button>
        <strong>Blacklist ({{blocked.length}})</strong>
      </div>
      <div class="item-list" data-testid="contacts-local-blacklist">
        <button v-for="person in blocked" :key="person.peerAccountId" type="button" class="person-row"
          :data-testid="'blocked-row-'+person.peerAccountId" @click="selectedBlocked=person.peerAccountId">
          <span class="person-avatar avatar-gray">#</span>
          <span class="person-text"><strong>#{{person.peerAccountId}}</strong><small>{{ t('Заблокирован') }}</small></span>
          <span class="row-end"><PeopleIcon name="chevron"/></span>
        </button>
        <div v-if="!blocked.length" class="empty-state">{{ t('Список заблокированных пуст') }}</div>
      </div>
    </template>

    <div v-else-if="selectedTeam" class="team-detail" data-testid="team-profile">
      <div class="team-detail-title">
        <button type="button" class="back-link" data-testid="team-profile-back" :aria-label="t('К списку команд')" @click="returnToTeams"><PeopleIcon name="back"/></button>
        <strong>{{ t('Контакты и Команды') }}</strong>
        <button type="button" class="icon-more" style="margin-left:auto" :aria-label="t('Настройки команды')"
          :title="t('Настройки команды')" aria-haspopup="dialog" data-testid="team-profile-settings"
          :disabled="selectedTeam.delivery!=='synced'" @click="showTeamSettings=true"><PeopleIcon name="gear"/></button>
      </div>
      <section class="profile-hero">
        <div class="team-hero-copy">
          <h2 data-testid="team-profile-name">{{selectedTeam.name}}</h2>
          <p data-testid="team-profile-members">{{selectedTeam.memberCount}} участников · Вы — владелец</p>
          <p v-if="selectedTeam.description" class="team-hero-description" data-testid="team-profile-description">{{selectedTeam.description}}</p>
        </div>
      </section>
      <p v-if="selectedTeam.delivery!=='synced'" class="sheet-help" data-testid="team-profile-delivery">
        {{selectedTeam.delivery==='conflict'?t('Конфликт синхронизации'):t('Сохранено на устройстве · ожидает отправки')}}
      </p>
      <TeamMembershipPanel v-if="tabActive&&selectedTeam.delivery==='synced'" ref="ownedMembership" :key="selectedTeam.teamId"
        :owned-teams="teams" :contacts="contacts" :initial-team-id="selectedTeam.teamId"
        @refresh="reloadTeams" @roster="rememberRoster"/>
      <div class="section-head"><strong>{{ t('Задания команды') }}</strong><small>{{teamAssignments.length}}</small></div>
      <div class="item-list">
        <RouterLink v-for="item in teamAssignments" :key="item.id" class="assignment-row"
          :to="{path:'/assignments',query:{assignmentId:item.id}}">
          <span class="assignment-icon"><PeopleIcon name="folder"/></span>
          <div style="min-width:0;flex:1"><strong>{{item.title}}</strong><small>{{ t(item.status) }}</small></div>
          <PeopleIcon name="chevron"/>
        </RouterLink>
        <p v-if="teamAssignmentsError" class="sheet-help" role="status">{{ t('Не удалось обновить задания команды.') }}</p>
        <div v-else-if="!teamAssignments.length" class="empty-state">{{teamAssignmentsLoading?t('Загрузка…'):t('Нет связанных заданий')}}</div>
        <RouterLink class="sheet-button ghost" :to="{path:'/assignments/new',query:{teamId:selectedTeam.teamId}}"><PeopleIcon name="plus"/> {{ t('Создать задание') }}</RouterLink>
      </div>
    </div>

    <div v-else-if="selectedJoinedTeam" class="team-detail" data-testid="joined-team-profile">
      <div class="team-detail-title">
        <button type="button" class="back-link" :aria-label="t('К списку команд')" @click="returnToTeams"><PeopleIcon name="back"/></button>
        <strong>{{ t('Контакты и Команды') }}</strong>
      </div>
      <section class="profile-hero">
        <div class="team-hero-copy">
          <h2>{{selectedJoinedTeam.name}}</h2>
          <p>{{ t('Участник') }}</p>
          <p v-if="selectedJoinedTeam.description" class="team-hero-description">{{selectedJoinedTeam.description}}</p>
        </div>
      </section>
      <div class="section-head"><strong>{{ t('Участники') }}</strong></div>
      <section class="form-section">
        <div class="team-member">
          <span class="person-avatar avatar-gray">{{participantName(selectedJoinedTeam.ownerAccountId).charAt(0)}}</span>
          <span class="person-text"><strong>{{participantName(selectedJoinedTeam.ownerAccountId)}}</strong><small>{{ t('Владелец') }}</small></span>
          <button type="button" class="icon-more" :aria-label="t('Действия участника: владелец')" @click="viewedJoinedMember='owner'"><PeopleIcon name="more"/></button>
        </div>
        <div class="team-member">
          <span class="person-avatar avatar-moss">{{ t('Вы') }}</span>
          <span class="person-text"><strong>{{ t('Вы') }}</strong><small>{{t(teamRoleOptions.find(role=>role.value===selectedJoinedTeam?.role)?.label??'')}}</small></span>
          <button type="button" class="icon-more" :aria-label="t('Действия участника: вы')" @click="viewedJoinedMember='self'"><PeopleIcon name="more"/></button>
        </div>
      </section>
      <div class="section-head"><strong>{{ t('Задания команды') }}</strong><small>{{teamAssignments.length}}</small></div>
      <div class="item-list">
        <RouterLink v-for="item in teamAssignments" :key="item.id" class="assignment-row"
          :to="{path:'/assignments',query:{assignmentId:item.id}}">
          <span class="assignment-icon"><PeopleIcon name="folder"/></span>
          <div style="min-width:0;flex:1"><strong>{{item.title}}</strong><small>{{ t(item.status) }}</small></div>
          <PeopleIcon name="chevron"/>
        </RouterLink>
        <p v-if="teamAssignmentsError" class="sheet-help" role="status">{{ t('Не удалось обновить задания команды.') }}</p>
        <div v-else-if="!teamAssignments.length" class="empty-state">{{teamAssignmentsLoading?t('Загрузка…'):t('Нет связанных заданий')}}</div>
      </div>
    </div>

    <template v-else>
      <div class="page-heading"><div><h1>{{ t('Контакты и Команды') }}</h1></div></div>
      <nav class="main-tabs" role="tablist" :aria-label="t('Контакты и Команды')">
        <button type="button" role="tab" :class="{active:activeTab==='teams'}" :aria-selected="activeTab==='teams'"
          @click="selectTab('teams')">{{t('Команды')}} ({{teams.length+joinedTeams.length}})</button>
        <button type="button" role="tab" :class="{active:activeTab==='contacts'}" :aria-selected="activeTab==='contacts'"
          @click="selectTab('contacts')">{{t('Контакты')}} ({{contacts.length}})</button>
      </nav>
      <div v-if="!activeSession" class="empty-state"><RouterLink to="/welcome">{{ t('Создать или восстановить аккаунт') }}</RouterLink></div>
      <template v-else-if="activeTab==='teams'">
        <button type="button" class="create-team-button" @click="startTeam"><PeopleIcon name="plus"/> {{ t('Создать команду') }}</button>
        <div class="item-list team-grid" :data-testid="joinedTeams.length?'team-joined-list':undefined">
          <article v-for="team in teams" :key="team.teamId" class="team-card" :data-testid="'team-row-'+team.teamId">
            <button type="button" class="item-main" :data-testid="'team-open-'+team.teamId" @click="openTeamCard(team)">
              <strong>{{team.name}}</strong>
              <small v-if="team.description">{{team.description}}</small>
              <span class="item-sub">
                <span class="mini-stack">
                  <span class="mini-avatar avatar-gray" :title="t('Вы')">{{ t('Вы') }}</span>
                  <span v-for="id in teamAvatars[team.teamId]?.slice(0,3)" :key="id" class="mini-avatar avatar-gray" :title="participantName(id)">{{participantName(id).charAt(0).toUpperCase()}}</span>
                </span>
                <span>{{team.memberCount}} участников</span>
              </span>
            </button>
            <button type="button" class="icon-more" :data-testid="'team-actions-toggle-'+team.teamId"
              :aria-label="t('Действия с командой ')+team.name" @click="teamMenuId=team.teamId"><PeopleIcon name="more"/></button>
          </article>
          <article v-for="team in joinedTeams" :key="team.teamId" class="team-card" :data-testid="'joined-team-'+team.teamId">
            <button type="button" class="item-main" @click="openJoinedTeam(team.teamId)">
              <strong>{{team.name}}</strong>
              <small v-if="team.description">{{team.description}}</small>
              <span class="item-sub"><span class="mini-stack"><span class="mini-avatar avatar-gray" :title="participantName(team.ownerAccountId)">{{participantName(team.ownerAccountId).replace(/^#/,'').slice(0,2).toUpperCase()}}</span><span class="mini-avatar avatar-gray" :title="t('Вы')">{{ t('Вы') }}</span></span>
                <span>{{t(teamRoleOptions.find(role=>role.value===team.role)?.label??'')}}<template v-if="!team.verifiedOnline"> {{ t('· Локальная копия') }}</template></span>
              </span>
            </button>
            <button type="button" class="icon-more" :aria-label="t('Действия с командой ')+team.name"
              @click="teamMenuId=team.teamId"><PeopleIcon name="more"/></button>
          </article>
        </div>
        <div v-if="!teams.length&&!joinedTeams.length&&!teamLoading" class="empty-state">{{ t('Команд пока нет') }}</div>
      </template>
      <template v-else>
        <form class="search-box" id="search-form" @submit.prevent="lookup">
          <input name="contactSearch" id="contact-query" v-model="query" @input="resetSearch" type="search" autocomplete="off"
            autocapitalize="none" spellcheck="false" maxlength="64" :placeholder="t('Поиск по @username или #ID')"
            :aria-label="t('Поиск по контактам или ID')" data-testid="contacts-lookup-id">
          <button type="submit" class="search-submit" :aria-label="t('Найти контакт')" :disabled="busy||!query.trim()"><PeopleIcon name="search"/></button>
        </form>
        <section v-if="candidate" class="search-result" :aria-hidden="contactSheet?'true':undefined">
          <small>{{ t('Найден пользователь') }}</small>
          <button type="button" class="person-row" @click="contactSheet=true">
            <span class="person-avatar avatar-gray">#</span>
            <span class="person-text"><strong>#{{candidate.id}}</strong></span>
            <span class="row-end"><PeopleIcon name="chevron"/></span>
          </button>
          <button type="button" class="add-contact" @click="contactSheet=true">{{ t('Добавить в контакты') }}</button>
        </section>
        <div class="item-list" id="contacts-list">
          <button v-for="person in contacts.filter(matches)" :key="person.peerAccountId" type="button" class="person-row"
            :data-testid="'contacts-row-'+person.peerAccountId" @click="view(person)">
            <span class="person-avatar avatar-moss">{{(person.alias||'#').charAt(0).toUpperCase()}}</span>
            <span class="person-text"><strong>{{person.alias||'#'+person.peerAccountId}}</strong><small v-if="person.alias">#{{person.peerAccountId}}</small></span>
            <span class="row-end"><PeopleIcon name="chevron"/></span>
          </button>
          <div v-if="!contacts.some(matches)&&!candidate&&!busy&&!loading" class="empty-state">{{ t('Ничего не найдено') }}</div>
        </div>
      </template>
    </template>

    <TeamMembershipPanel v-if="tabActive&&activeSession&&!selectedTeam&&!showBlacklist&&activeTab==='teams'" ref="inboxMembership"
      v-show="!selectedJoinedTeam" :owned-teams="teams" :contacts="contacts" hide-joined
      @refresh="reloadTeams" @joined="joinedTeams=$event"/>

    <p v-if="teamLoading||loading||busy" role="status" class="sheet-help">{{ t('Загрузка…') }}</p>
    <p v-if="(teamError||error)&&!teamForm&&!contactSheet&&!selectedContact&&!selectedBlocked" role="alert" class="dialog-error">{{ t(teamError||error) }}</p>
    <p v-if="message||teamNotice" role="status" class="status-toast">{{ t(message||teamNotice) }}</p>

    <PeopleSheet v-if="tabActive&&selectedTeam&&showTeamSettings" :title="t('Настройки команды')" @close="!settingsBusy&&(showTeamSettings=false)">
      <form class="sheet-body" @submit.prevent="submitTeamSettings">
        <label class="sheet-label">{{ t('Название команды') }}<input v-model="settingsName" maxlength="64" required :readonly="!settingsHead?.editable||settingsBusy||settingsPending"></label>
        <label class="sheet-label">{{ t('Описание') }}<textarea v-model="settingsDescription" maxlength="1024" rows="3" :readonly="!settingsHead?.editable||settingsBusy||settingsPending"></textarea></label>
        <div class="section-head"><strong>{{ t('Участники') }}</strong><small>{{selectedTeam.memberCount}}</small></div>
        <div class="mini-list">
          <div v-for="id in teamAvatars[selectedTeam.teamId]" :key="id" class="person-row">
            <span class="person-avatar avatar-gray">{{participantName(id).charAt(0)}}</span>
            <span class="person-text"><strong>{{participantName(id)}}</strong></span>
          </div>
        </div>
        <p v-if="settingsError" role="alert" class="dialog-error">{{ t(settingsError) }}</p>
        <p v-if="settingsPending" role="status">{{ t('Правки команды ожидают синхронизации.') }}</p>
        <button type="submit" class="sheet-button primary" :disabled="!settingsCanSave">{{ t('Сохранить изменения') }}</button>
      </form>
    </PeopleSheet>

    <PeopleSheet v-if="tabActive&&viewedJoinedMember&&selectedJoinedTeam" :title="t('Участник')" @close="viewedJoinedMember=null">
      <div class="sheet-body">
        <div class="profile-in-sheet">
          <span class="person-avatar avatar-gray">{{viewedJoinedMember==='owner'?participantName(selectedJoinedTeam.ownerAccountId).charAt(0):t('Вы')}}</span>
          <span class="person-text"><strong>{{viewedJoinedMember==='owner'?participantName(selectedJoinedTeam.ownerAccountId):t('Вы')}}</strong></span>
        </div>
        <label class="sheet-label">{{ t('Роль') }}
          <select disabled><option>{{viewedJoinedMember==='owner'?t('Владелец'):t(teamRoleOptions.find(role=>role.value===selectedJoinedTeam?.role)?.label??'')}}</option></select>
        </label>
        <label class="sheet-label">{{ t('Доступ к файлам') }}<select disabled><option>{{ t('По правилам задания') }}</option></select></label>
      </div>
    </PeopleSheet>

    <PeopleSheet v-if="tabActive&&teamForm" :title="draftMember?t('Участник'):teamContactPicker?t('Добавить участника'):t('Новая команда')" @close="closeTeamForm">
      <div v-if="draftMember" class="sheet-body">
        <div class="profile-in-sheet">
          <span class="person-avatar avatar-moss">{{participantName(draftMember.id).charAt(0)}}</span>
          <span class="person-text"><strong>{{participantName(draftMember.id)}}</strong><small>#{{draftMember.id}}</small></span>
        </div>
        <label class="sheet-label">{{ t('Роль') }}
          <select v-model="draftRole" :aria-label="t('Роль участника')"><option v-for="role in teamRoleOptions" :key="role.value" :value="role.value">{{ t(role.label) }}</option></select>
        </label>
        <label class="sheet-label">{{ t('Доступ к файлам') }}<select disabled><option>{{ t('По правилам задания') }}</option></select></label>
        <button type="button" class="sheet-button primary" @click="draftMember.role=draftRole;draftMemberId=null">{{ t('Применить') }}</button>
        <button type="button" class="sheet-button danger" @click="teamMembers=teamMembers.filter(person=>person.id!==draftMemberId);draftMemberId=null"><PeopleIcon name="trash"/> {{ t('Убрать из приглашения') }}</button>
      </div>
      <div v-else-if="teamContactPicker" class="sheet-body">
        <p class="sheet-help">{{ t('В команду можно добавлять пользователей из контактов.') }}</p>
        <div class="search-box" style="margin:0"><input v-model="teamContactSearch" type="search" :placeholder="t('Поиск контактов')" autocomplete="off" :aria-label="t('Поиск контактов')"><PeopleIcon name="search"/></div>
        <div class="mini-list">
          <button v-for="person in availableTeamContacts" :key="person.peerAccountId" type="button" class="person-row"
            :data-testid="'team-draft-contact-'+person.peerAccountId" @click="addDraftMember(person.peerAccountId)">
            <span class="person-avatar avatar-moss">{{(person.alias||'#').charAt(0).toUpperCase()}}</span>
            <span class="person-text"><strong>{{person.alias||'#'+person.peerAccountId}}</strong><small>#{{person.peerAccountId}}</small></span>
            <span class="row-end"><PeopleIcon name="plus"/></span>
          </button>
          <p v-if="!availableTeamContacts.length" class="sheet-help">{{ t('Нет подходящих контактов') }}</p>
        </div>
        <button type="button" class="sheet-button ghost" @click="teamForm=false;teamContactPicker=false;returnToContacts(true)">{{ t('Перейти к контактам') }}</button>
        <button type="button" class="sheet-button ghost" @click="teamContactPicker=false">{{ t('Назад') }}</button>
      </div>
      <form v-else class="sheet-body" data-testid="team-create-form" @submit.prevent="createTeam">
        <label class="sheet-label">{{ t('Название команды') }}<input type="text" v-model="teamName" maxlength="64" :placeholder="t('Название')" required data-testid="team-name"></label>
        <label class="sheet-label">{{ t('Описание') }} <span class="optional-label">{{ t('(необязательно)') }}</span><textarea v-model="teamDescription" maxlength="1024" rows="3" :placeholder="t('Для чего нужна команда')"></textarea></label>
        <div class="section-head"><strong>{{ t('Участники') }}</strong><small>{{1+teamMembers.length}}</small></div>
        <div class="mini-list">
          <button v-for="member in teamMembers" :key="member.id" type="button" class="person-row" @click="openDraftMember(member)">
            <span class="person-avatar avatar-gray">{{participantName(member.id).charAt(0)}}</span>
            <span class="person-text"><strong>{{participantName(member.id)}}</strong><small>{{t(teamRoleOptions.find(role=>role.value===member.role)?.label??'')}}</small></span>
            <span class="row-end"><PeopleIcon name="more"/></span>
          </button>
        </div>
        <button type="button" class="sheet-button ghost" :disabled="teamBusy" @click="teamContactPicker=true"><PeopleIcon name="plus"/> {{ t('Добавить участника') }}</button>
        <p v-if="teamError" role="alert" class="dialog-error">{{ t(teamError) }}</p>
        <button class="sheet-button primary" type="submit" :disabled="teamBusy||!teamName.trim()" data-testid="team-create-submit">{{ t('Создать команду') }}</button>
      </form>
    </PeopleSheet>

    <PeopleSheet v-if="tabActive&&(menuTeam||menuJoinedTeam)" :title="t('Действия с командой')" @close="teamMenuId=null">
      <div class="sheet-body" data-testid="team-actions-menu">
        <button v-if="menuTeam" type="button" class="sheet-button" data-testid="team-actions-open" @click="openTeamCard(menuTeam)"><PeopleIcon name="users"/> {{ t('Открыть команду') }}</button>
        <button v-else-if="menuJoinedTeam" type="button" class="sheet-button" data-testid="team-actions-open" @click="openJoinedTeam(menuJoinedTeam.teamId)"><PeopleIcon name="users"/> {{ t('Открыть команду') }}</button>
        <button v-if="menuTeam?.delivery==='synced'" type="button" class="sheet-button" data-testid="team-actions-settings"
          @click="openTeamCard(menuTeam,true)"><PeopleIcon name="edit"/> {{ t('Изменить команду') }}</button>
      </div>
    </PeopleSheet>

    <PeopleSheet v-if="tabActive&&contactSheet&&candidate"  :title="t('Добавить контакт')" @close="contactSheet=false">
      <div class="sheet-body">
        <div class="profile-in-sheet">
          <span class="person-avatar avatar-gray">#</span><span class="person-text"><strong>#{{candidate.id}}</strong></span>
        </div>
        <section class="contact-fingerprint" data-testid="contacts-fingerprint">
          <strong>{{ t('Отпечаток ключа') }}</strong>
          <code>{{candidate.fingerprint}}</code>
        </section>
        <template v-if="!candidate.confirmed">
          <p class="sheet-help">{{ t('Сверьте отпечаток с владельцем аккаунта через независимый канал.') }}</p>
          <label><input v-model="fingerprintAgreed" type="checkbox" data-testid="contacts-fingerprint-ack"> {{ t('Я независимо сверил отпечаток') }}</label>
          <button type="button" class="sheet-button primary" :disabled="busy||!fingerprintAgreed" @click="approve">{{ t('Подтвердить отпечаток') }}</button>
        </template>
        <template v-else>
          <p class="status-text">{{ t('Ключ подтверждён на этом устройстве.') }}</p>
          <label class="sheet-label" for="contact-alias">Моё локальное имя (необязательно)
            <input id="contact-alias" v-model="alias" maxlength="64" data-testid="contacts-alias" :placeholder="t('Название контакта')">
          </label>
          <button type="button" class="sheet-button primary" :disabled="busy" @click="add">{{ t('Добавить в контакты') }}</button>
        </template>
        <p v-if="error" role="alert" class="dialog-error">{{ t(error) }}</p>
      </div>
    </PeopleSheet>

    <PeopleSheet v-if="tabActive&&selected" :title="contactAction==='block'?t('Заблокировать контакт?'):contactAction==='remove'?t('Удалить контакт?'):t('Контакт')"
      @close="contactAction?contactAction=null:selected=null">
      <div v-if="selectedContact" class="sheet-body" data-testid="contacts-card">
        <template v-if="contactAction">
          <p class="sheet-help">{{contactAction==='block'?t('Контакт будет скрыт на этом устройстве. Действующие приглашения и разрешения сохранятся.'):t('Контакт будет удалён из локальной книги. Участие в командах сохранится.')}}</p>
          <button type="button" class="sheet-button danger" :disabled="busy" @click="contactAction==='block'?blockContact():remove()">{{contactAction==='block'?t('Заблокировать'):t('Удалить контакт')}}</button>
          <button type="button" class="sheet-button ghost" @click="contactAction=null">{{ t('Отмена') }}</button>
        </template>
        <template v-else>
          <div class="profile-in-sheet">
            <span class="person-avatar avatar-moss">{{(selectedContact.alias||'#').charAt(0).toUpperCase()}}</span>
            <div class="person-text"><strong>{{selectedContact.alias||'#'+selectedContact.peerAccountId}}</strong><small v-if="selectedContact.alias">#{{selectedContact.peerAccountId}}</small></div>
          </div>
          <RouterLink class="sheet-button" :to="{path:'/messages',query:{peer:selectedContact.peerAccountId}}"
            data-testid="contacts-message-draft-link"><PeopleIcon name="message"/> {{ t('Написать') }}</RouterLink>
          <form class="sheet-body" @submit.prevent="saveAlias">
            <label class="sheet-label" for="contacts-edit-alias">{{ t('Локальное имя') }}<input id="contacts-edit-alias" v-model="editAlias" maxlength="64"></label>
            <button type="submit" class="sheet-button ghost" :disabled="busy||editAlias.trim()===selectedContact.alias"><PeopleIcon name="edit"/> {{ t('Сохранить имя') }}</button>
          </form>
          <button type="button" class="sheet-button danger" :disabled="busy" @click="contactAction='remove'"><PeopleIcon name="user"/> {{ t('Удалить из контактов') }}</button>
          <button type="button" class="sheet-button danger" data-testid="contacts-local-block" :disabled="busy" @click="contactAction='block'"><PeopleIcon name="lock"/> {{ t('Заблокировать') }}</button>
        </template>
        <p v-if="error" role="alert" class="dialog-error">{{ t(error) }}</p>
      </div>
    </PeopleSheet>

    <PeopleSheet v-if="tabActive&&selectedBlocked" :title="t('Контакт')" @close="selectedBlocked=null">
      <div class="sheet-body">
        <div class="profile-in-sheet">
          <span class="person-avatar avatar-gray">#</span><span class="person-text"><strong>#{{selectedBlocked}}</strong><small>{{ t('Заблокирован') }}</small></span>
        </div>
        <button type="button" class="sheet-button primary" :disabled="busy" @click="unblockContact(selectedBlocked)"><PeopleIcon name="lock"/> {{ t('Разблокировать') }}</button>
        <p v-if="error" role="alert" class="dialog-error">{{ t(error) }}</p>
      </div>
    </PeopleSheet>
  </section>
</template>
<style scoped src="../ui/approved/contacts.css"></style>
