<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { activeSession } from '../features/identity/application/session'
import type { ConfirmedContact } from '../features/people/application/contact-book'
import type { TeamView } from '../features/people/application/team-book'
import {
  listOwnerTeamRoster, listIncomingTeamInvites, listCachedJoinedTeams,
  queueTeamInvitation, queueTeamAcceptance, syncTeamMemberOperations,
  queueTeamMembershipChange, verifiedTeamMembershipHistory,
  dropRevokedJoinedTeam,
} from '../features/people/application/team-invitations'
import type {
  TeamRole, TeamInvitation, TeamRosterMember, JoinedTeam,
} from '../features/people/application/team-invitations'
import {
  openAnyJoinedTeam, ownerEpochStatus, queueTeamKeyRotation,
  syncTeamKeyRotations, openVerifiedCurrentEpochMember,
} from '../features/people/application/team-epochs'
import {
  listEpochInvites, listOwnerEpochRoster,
  queueEpochInvitation, queueEpochAcceptance,
  queueEpochMembershipChange, syncEpochInvitationOperations,
  openJoinedEpochInvite,
} from '../features/people/application/team-epoch-invitations'
import type {
  EpochTeamInvite, EpochRosterMember,
} from '../features/people/application/team-epoch-invitations'
import {pinnedPeer} from '../features/sharing/key-directory'
import {listLocallyBlockedPeers} from '../features/people/application/contact-blocklist'
import PeopleIcon from '../features/people/ui/PeopleIcon.vue'
import PeopleSheet from '../features/people/ui/PeopleSheet.vue'

const props=withDefaults(defineProps<{
  ownedTeams:TeamView[]
  contacts:ConfirmedContact[]
  initialTeamId?:string|null
  hideJoined?:boolean
}>(),{initialTeamId:null})
const emit=defineEmits<{refresh:[];joined:[teams:JoinedTeam[]];roster:[teamId:string,members:string[]]}>()
const selectedTeam=ref('')
const selectedContact=ref('')
const selectedRole=ref<TeamRole>('contributor')
const roster=ref<Array<TeamRosterMember|EpochRosterMember>>([])
const incoming=ref<Array<TeamInvitation|EpochTeamInvite>>([])
const joined=ref<JoinedTeam[]>([])
watch(joined,teams=>emit('joined',teams))
const revokedTeamIds=ref<string[]>([])
const suspendedTeamIds=ref<string[]>([])
const showInvite=ref(false)
watch(roster,members=>{
  if(selectedTeam.value)emit('roster',selectedTeam.value,
    members.filter(member=>member.state==='accepted').map(member=>member.recipientAccountId))
})
const inviteSearch=ref('')
const inviteSearchInput=ref<HTMLInputElement|null>(null)
const inviteContacts=computed(()=>{
  const query=inviteSearch.value.trim().replace(/^[@#]/,'').toLocaleLowerCase()
  return props.contacts.filter(contact=>
    !roster.value.some(member=>member.recipientAccountId===contact.peerAccountId&&member.state!=='revoked')
    &&[contact.alias,contact.peerAccountId].some(value=>value.toLocaleLowerCase().includes(query)))
})
const inviteContact=computed(()=>props.contacts.find(contact=>contact.peerAccountId===selectedContact.value))
function openInvite():void{
  selectedContact.value=''
  selectedRole.value='contributor'
  inviteSearch.value=''
  showInvite.value=true
  void nextTick(()=>inviteSearchInput.value?.focus())
}
const rotationRequired=ref(false)
const keyEpoch=ref(1)
const roleEditId=ref<string|null>(null)
const roleDraft=ref<TeamRole>('viewer')
const ownerActionsOpen=ref(false)
const selectedMember=computed(()=>roster.value.find(
  person=>person.inviteId===roleEditId.value)??null)
let memberActionsOpener:HTMLElement|null=null
const memberSheetClose=ref<HTMLButtonElement|null>(null)
function openMemberActions(person:TeamRosterMember|EpochRosterMember):void{
  if(!confirmedOwnTeam(selectedTeam.value))return
  ownerActionsOpen.value=false
  roleEditId.value=person.inviteId
  roleDraft.value=person.role
  memberActionsOpener=document.activeElement instanceof HTMLElement
    ?document.activeElement:null
  void nextTick(()=>memberSheetClose.value?.focus())
}
function openOwnerActions():void{
  if(!confirmedOwnTeam(selectedTeam.value))return
  roleEditId.value=null
  ownerActionsOpen.value=true
  memberActionsOpener=document.activeElement instanceof HTMLElement
    ?document.activeElement:null
  void nextTick(()=>memberSheetClose.value?.focus())
}
function closeMemberActions():void{
  ownerActionsOpen.value=false
  roleEditId.value=null
  const prior=memberActionsOpener
  memberActionsOpener=null
  void nextTick(()=>{if(prior?.isConnected)prior.focus()})
}
function memberSheetKeydown(e:KeyboardEvent):void{
  if(e.key==='Escape'){e.preventDefault();closeMemberActions();return}
  if(e.key!=='Tab')return
  const sheet=document.querySelector<HTMLElement>('[data-testid="team-member-sheet"]')
  const controls=Array.from(sheet?.querySelectorAll<HTMLElement>(
    'button:not(:disabled),select:not(:disabled),input:not(:disabled),a[href]',
  )??[])
  if(!controls.length)return
  const first=controls[0]!,last=controls[controls.length-1]!
  if(e.shiftKey&&document.activeElement===first){
    e.preventDefault();last.focus()
  }else if(!e.shiftKey&&document.activeElement===last){
    e.preventDefault();first.focus()
  }
}
const busy=ref(false)
defineExpose({hasPendingOperation:()=>busy.value})
const loading=ref(false)
const error=ref('')
const notice=ref('')
let generation=0
let rosterEpoch=0
function identity():string{
  const s=activeSession.value
  return s?[s.accountId,s.deviceId,s.pkg.accountSpki,s.pkg.akek,s.pkg.revision].join('|'):''
}
function current(expected:string,token:number):boolean{
  return identity()===expected&&token===generation
}
function confirmedOwnTeam(id:string):boolean{
  return props.ownedTeams.some(team=>team.teamId===id&&team.delivery==='synced')
}
function isEpochInvite(item:TeamInvitation|EpochTeamInvite):item is EpochTeamInvite{
  return 'version' in item&&item.version===2
}
function isEpochMember(
  item:TeamRosterMember|EpochRosterMember,
):item is EpochRosterMember{
  return 'protocolVersion' in item&&item.protocolVersion===2
}
function roleText(role:TeamRole):string{
  return role==='curator'?'Куратор':role==='viewer'?'Наблюдатель':'Исполнитель'
}
function hasNetwork():boolean{
  return !!activeSession.value?.online
    &&(typeof navigator==='undefined'||navigator.onLine)
}
async function reload():Promise<void>{
  const scope=identity(),token=++generation
  incoming.value=[];joined.value=[];revokedTeamIds.value=[]
  suspendedTeamIds.value=[];error.value=''
  if(!scope)return
  try{
    const cached=await listCachedJoinedTeams()
    if(current(scope,token))joined.value=cached
  }catch(e){
    if(current(scope,token))error.value=e instanceof Error?e.message:'teams.cache_error'
    return
  }
  if(!hasNetwork())return
  loading.value=true
  try{
    await syncTeamMemberOperations()
    await syncEpochInvitationOperations()
    const [legacy,epoch]=await Promise.all([
      listIncomingTeamInvites(),listEpochInvites(),
    ])
    if(!current(scope,token))return
    const entries=[...legacy.invites,...epoch.invites]
    incoming.value=entries
    const signedVerified=await Promise.all(entries.filter(x=>
      x.state==='accepted'&&x.trustedOwner).map(async item=>{
        try{
          return isEpochInvite(item)
            ?await openJoinedEpochInvite(item)
            :await openAnyJoinedTeam(item)
        }catch{return null}
      }))
    // Once a member has moved to a newer epoch, inboxes never re-send the
    // historical ECDH key. A signed active Team epoch grant is mandatory.
    const superseded=[...legacy.superseded,...epoch.superseded]
    const newVerified=await Promise.all(superseded.map(async item=>{
      try{
        const pin=await pinnedPeer(item.ownerAccountId)
        if(pin.accountSpki!==item.ownerAccountSpki)return null
        return await openVerifiedCurrentEpochMember(
          item.teamId,item.ownerAccountId)
      }catch{return null}
    }))
    if(!current(scope,token))return
    const known=new Map<string,JoinedTeam>()
    for(const item of [...signedVerified,...newVerified]){
      if(item)known.set(item.teamId,item)
    }
    const suspended=new Set([
      ...legacy.suspendedTeamIds,...epoch.suspendedTeamIds,
    ])
    const revoked=new Set([
      ...legacy.revokedTeamIds,...epoch.revokedTeamIds,
    ].filter(id=>!known.has(id)))
    revokedTeamIds.value=[...revoked]
    suspendedTeamIds.value=[...suspended].filter(id=>!known.has(id))
    for(const id of revoked)await dropRevokedJoinedTeam(id)
    if(!current(scope,token))return
    joined.value=[
      ...known.values(),
      ...joined.value.filter(x=>!known.has(x.teamId)&&!revoked.has(x.teamId))
        .map(x=>({...x,verifiedOnline:false})),
    ]
  }catch(e){
    if(current(scope,token))
      error.value=e instanceof Error?e.message:'teams.membership_error'
  }finally{if(current(scope,token))loading.value=false}
}
async function reloadRoster():Promise<void>{
  const scope=identity(),id=selectedTeam.value,epoch=++rosterEpoch
  ownerActionsOpen.value=false
  memberActionsOpener=null
  const stillCurrent=()=>scope!==''&&identity()===scope
    &&epoch===rosterEpoch&&selectedTeam.value===id&&confirmedOwnTeam(id)
  roster.value=[];rotationRequired.value=false;keyEpoch.value=1
  roleEditId.value=null;error.value=''
  if(!id)return
  if(!confirmedOwnTeam(id)){
    // A previously selected owner Team is no longer server-confirmed.
    // Its historical cached roster must not remain actionable.
    selectedTeam.value=''
    return
  }
  if(!hasNetwork()){error.value='teams.roster_requires_online';return}
  try{
    await syncTeamKeyRotations()
    if(!stillCurrent())return
    await syncEpochInvitationOperations()
    if(!stillCurrent())return
    const teamEpoch=await ownerEpochStatus(id)
    if(!stillCurrent())return
    const [oldMembers,history]=await Promise.all([
      listOwnerTeamRoster(id),verifiedTeamMembershipHistory(id),
    ])
    if(!stillCurrent())return
    // Preserve the independently working original Team protocol.
    const epochMembers=teamEpoch.keyEpoch>=2
      ?await listOwnerEpochRoster(id):[]
    if(!stillCurrent())return
    if(teamEpoch.membershipRevision!==history.revision
      ||teamEpoch.rotationRequired!==history.rotationRequired)
      throw Error('teams.membership_epoch_mismatch')
    const activeFirst=new Map<string,TeamRosterMember|EpochRosterMember>()
    for(const person of [...oldMembers,...epochMembers]){
      const prior=activeFirst.get(person.recipientAccountId)
      if(!prior||person.state==='accepted'
        ||(prior.state!=='accepted'&&isEpochMember(person)))
        activeFirst.set(person.recipientAccountId,person)
    }
    if(!stillCurrent())return
    roster.value=[...activeFirst.values()]
    rotationRequired.value=history.rotationRequired
    keyEpoch.value=teamEpoch.keyEpoch
  }catch(e){
    if(stillCurrent())
      error.value=e instanceof Error?e.message:'teams.roster_error'
  }
}
async function rotateTeam():Promise<void>{
  if(busy.value||!selectedTeam.value||!rotationRequired.value)return
  const scope=identity(),teamId=selectedTeam.value,epoch=rosterEpoch
  const stillCurrent=()=>identity()===scope
    &&selectedTeam.value===teamId&&rosterEpoch===epoch
    &&confirmedOwnTeam(teamId)
  if(!confirmedOwnTeam(teamId)||!window.confirm(
    'Выпустить новый ключ команды и заново зашифровать её профиль? '+
    'Новый ключ получат только оставшиеся действующие участники. '+
    'Уже сохранённые бывшими участниками данные невозможно отозвать.',
  ))return
  busy.value=true;error.value='';notice.value=''
  try{
    await queueTeamKeyRotation(teamId)
    if(!stillCurrent())return
    notice.value='Новый ключ подписан и сохранён в зашифрованной очереди.'
    await syncTeamKeyRotations()
    if(!stillCurrent())return
    const pending=reloadRoster(),reloadedEpoch=rosterEpoch
    await pending
    if(identity()===scope&&selectedTeam.value===teamId
      &&rosterEpoch===reloadedEpoch&&confirmedOwnTeam(teamId)){
      notice.value='Новая эпоха подтверждена сервером. Текущий профиль защищён новым ключом.'
      emit('refresh')
    }
  }catch(e){
    if(stillCurrent())
      error.value=e instanceof Error?e.message:'teams.epoch_rotation_failed'
  }finally{if(identity()===scope)busy.value=false}
}
async function memberAction(
  person:TeamRosterMember,action:'change_role'|'remove',nextRole:TeamRole|null,
):Promise<void>{
  if(busy.value||rotationRequired.value||person.state==='revoked'
    ||!confirmedOwnTeam(selectedTeam.value)
    ||action==='change_role'&&(
      person.state!=='accepted'||nextRole===person.role))return
  const label=action==='remove'
    ?'Исключить участника? Его серверный доступ будет отозван. Команда заблокирует выдачу старого ключа до ротации Team DEK.'
    :'Изменить роль участника? Это не выдаёт прав на файлы или задания.'
  if(!window.confirm(label))return
  busy.value=true;error.value='';notice.value=''
  const scope=identity(),teamId=selectedTeam.value,epoch=rosterEpoch
  const stillCurrent=()=>identity()===scope
    &&selectedTeam.value===teamId&&rosterEpoch===epoch
    &&confirmedOwnTeam(teamId)
  try{
    // Capture target BEFORE any async queue/encryption. A rapid Team switch
    // cannot reroute a signed role change to a different Team.
    if(isEpochMember(person))
      await queueEpochMembershipChange(teamId,person,action,nextRole)
    else await queueTeamMembershipChange(teamId,person,action,nextRole)
    if(!stillCurrent())return
    notice.value='Изменение подписано и сохранено в очереди.'
    closeMemberActions()
    try{
      if(isEpochMember(person))
        await syncEpochInvitationOperations()
      else await syncTeamMemberOperations()
      if(!stillCurrent())return
      const pending=reloadRoster(),reloadedEpoch=rosterEpoch
      await pending
      if(identity()!==scope||selectedTeam.value!==teamId
        ||rosterEpoch!==reloadedEpoch||!confirmedOwnTeam(teamId))return
      notice.value=action==='remove'
        ?'Участник исключён сервером. Выдача старого Team DEK заблокирована до ротации.'
        :'Роль изменена и подтверждена сервером.'
      emit('refresh')
    }catch(e){
      if(stillCurrent())
        error.value=e instanceof Error?e.message:'teams.membership_retry_required'
    }
  }catch(e){
    if(stillCurrent())
      error.value=e instanceof Error?e.message:'teams.membership_change_failed'
  }finally{if(identity()===scope)busy.value=false}
}
// A contact hidden by local Blacklist may still be selected in a stale form.
// Never create a new signed invite from an out-of-date visible selection.
watch(()=>props.contacts.map(x=>x.peerAccountId).join('|'),()=>{
  if(selectedContact.value
    &&!props.contacts.some(x=>x.peerAccountId===selectedContact.value))
    selectedContact.value=''
})
async function sendInvite():Promise<void>{
  if(busy.value||rotationRequired.value
    ||!selectedTeam.value||!selectedContact.value
    ||!confirmedOwnTeam(selectedTeam.value))return
  if(!props.contacts.some(x=>x.peerAccountId===selectedContact.value)){
    selectedContact.value=''
    error.value='teams.invite_contact_not_available'
    return
  }
  busy.value=true;notice.value='';error.value=''
  const scope=identity(),teamId=selectedTeam.value,
    contact=selectedContact.value,role=selectedRole.value,
    epoch=rosterEpoch,encryptedEpoch=keyEpoch.value>1
  const stillCurrent=()=>identity()===scope
    &&selectedTeam.value===teamId&&rosterEpoch===epoch
    &&confirmedOwnTeam(teamId)
  try{
    // A blocklist read may wait for disk/crypto while the owner switches
    // Teams. The signed target, role and key epoch belong to the original
    // explicit submit, never the subsequently selected UI Team.
    const blocked=await listLocallyBlockedPeers()
    if(!stillCurrent())return
    if(selectedContact.value!==contact
      ||!props.contacts.some(x=>x.peerAccountId===contact)
      ||blocked.some(x=>x.peerAccountId===contact))
      throw Error('teams.invite_contact_not_available')
    if(encryptedEpoch)
      await queueEpochInvitation(teamId,contact,role)
    else await queueTeamInvitation(teamId,contact,role)
    if(!stillCurrent())return
    notice.value='Приглашение сохранено в зашифрованной очереди.'
    showInvite.value=false
    try{
      if(encryptedEpoch)await syncEpochInvitationOperations()
      else await syncTeamMemberOperations()
      if(!stillCurrent())return
      const pending=reloadRoster(),reloadedEpoch=rosterEpoch
      await pending
      if(identity()!==scope||selectedTeam.value!==teamId
        ||rosterEpoch!==reloadedEpoch||!confirmedOwnTeam(teamId))return
      notice.value='Приглашение отправлено; согласие получателя ещё требуется.'
      emit('refresh')
    }catch(e){
      if(stillCurrent())
        error.value=e instanceof Error?e.message:'teams.invite_retry_required'
    }
  }catch(e){
    if(stillCurrent())
      error.value=e instanceof Error?e.message:'teams.invite_error'
  }finally{if(identity()===scope)busy.value=false}
}
async function acceptInvite(item:TeamInvitation|EpochTeamInvite):Promise<void>{
  if(busy.value||!item.trustedOwner||item.expired)return
  busy.value=true;notice.value='';error.value=''
  const scope=identity()
  try{
    if(isEpochInvite(item))
      await queueEpochAcceptance(item)
    else await queueTeamAcceptance(item)
    if(identity()!==scope)return
    notice.value='Согласие подписано и сохранено в очереди.'
    try{
      if(isEpochInvite(item))
        await syncEpochInvitationOperations()
      else await syncTeamMemberOperations()
      if(identity()===scope){
        await reload()
        if(joined.value.some(team=>team.teamId===item.teamId&&team.verifiedOnline))
          notice.value='Участие подтверждено сервером.'
      }
    }catch(e){
      if(identity()===scope)
        error.value=e instanceof Error?e.message:'teams.accept_retry_required'
    }
  }catch(e){
    if(identity()===scope)
      error.value=e instanceof Error?e.message:'teams.accept_error'
  }finally{if(identity()===scope)busy.value=false}
}
function online():void{void reload();void reloadRoster()}
function applyTeamContext():void{
  const id=props.initialTeamId
  if(!id||selectedTeam.value===id||!confirmedOwnTeam(id))return
  selectedTeam.value=id
  void reloadRoster()
}
function onTeamsChanged():void{
  const id=selectedTeam.value
  if(id&&!confirmedOwnTeam(id)){
    ++rosterEpoch
    selectedTeam.value=''
    roster.value=[]
    rotationRequired.value=false
    keyEpoch.value=1
    roleEditId.value=null
    ownerActionsOpen.value=false
    memberActionsOpener=null
    showInvite.value=false
    selectedContact.value=''
    error.value=''
  }
  applyTeamContext()
}
watch(()=>[props.initialTeamId,
  props.ownedTeams.map(team=>team.teamId+':'+team.delivery).join('|')],
  onTeamsChanged,{immediate:true})
watch(activeSession,(next,previous)=>{
  ++generation;++rosterEpoch
  const scope=(s:typeof activeSession.value)=>s
    ?[s.accountId,s.deviceId,s.pkg.accountSpki,s.pkg.akek,s.pkg.revision].join('|'):''
  const changed=scope(next)!==scope(previous)
  if(changed){
    selectedTeam.value='';selectedContact.value='';showInvite.value=false
    roster.value=[];incoming.value=[];joined.value=[]
    revokedTeamIds.value=[];suspendedTeamIds.value=[]
    rotationRequired.value=false;keyEpoch.value=1
    roleEditId.value=null
    ownerActionsOpen.value=false
    memberActionsOpener=null
    busy.value=false;loading.value=false
    notice.value='';error.value=''
  }
  void reload()
  if(!changed&&selectedTeam.value)void reloadRoster()
})
onMounted(()=>{void reload();window.addEventListener('online',online)})
onUnmounted(()=>{
  ++generation;++rosterEpoch
  window.removeEventListener('online',online)
})
</script>

<template>
  <div v-if="props.initialTeamId||incoming.length||joined.length||loading||error" class="approved-contacts" data-testid="team-membership-panel">
    <div v-if="props.initialTeamId" class="section-head">
      <strong>Участники</strong>
      <small>{{1+roster.filter(member=>member.state==='accepted').length}}</small>
    </div>
    <template v-if="ownedTeams.length&&props.initialTeamId">
      <template v-if="selectedTeam">
        <section class="form-section">
        <div class="team-member" data-testid="team-owner-member"><span class="person-avatar avatar-moss">Вы</span>
          <div class="person-text">
            <strong>Вы</strong><small>Владелец</small>
          </div>
          <button type="button" class="icon-more"
            data-testid="team-owner-actions"
            aria-label="Действия участника: владелец"
            @click="openOwnerActions"><PeopleIcon name="more"/></button>
        </div>
        <p v-if="rotationRequired" role="alert" class="error-text"
          data-testid="team-rotation-required">
          Выдача старого Team DEK заблокирована после исключения участника.
          Нужно выпустить новый ключ для оставшихся участников.
        </p>
        <button v-if="rotationRequired" type="button" class="create-team-button"
          :disabled="busy||!hasNetwork()" data-testid="team-rotate-key"
          @click="rotateTeam">Обновить ключ команды</button>
        <p v-if="keyEpoch>1&&!rotationRequired" class="muted"
          data-testid="team-key-epoch">
          Ключ команды обновлён (эпоха {{ keyEpoch }}).
          Новые приглашения защищены ключом этой эпохи.
        </p>
        <div v-for="person in roster" :key="person.inviteId"
          class="team-member"
          :data-testid="'team-member-'+person.recipientAccountId"><span class="person-avatar avatar-gray">{{(contacts.find(contact=>contact.peerAccountId===person.recipientAccountId)?.alias||'#').charAt(0).toUpperCase()}}</span>
          <div class="person-text">
            <strong>{{contacts.find(contact=>contact.peerAccountId===person.recipientAccountId)?.alias||'#'+person.recipientAccountId}}</strong>
            <small>{{person.state==='accepted'?'':person.state==='revoked'?'Исключён · ':'Приглашён · '}}{{roleText(person.role)}}</small>
          </div>
          <button type="button" class="icon-more"
            data-testid="team-member-actions"
            :aria-label="'Действия участника '+person.recipientAccountId"
            @click="openMemberActions(person)"><PeopleIcon name="more"/></button>
        </div>
        </section>
        <button type="button" class="create-team-button team-add-button"
          :disabled="!hasNetwork()||rotationRequired" @click="openInvite">
          <PeopleIcon name="plus"/> Добавить участника
        </button>
        <button v-if="error||roster.some(member=>member.state==='pending')" type="button"
          class="sheet-button ghost" :disabled="loading||busy" @click="reloadRoster">Обновить участников</button>
        <PeopleSheet v-if="showInvite" :title="inviteContact?'Участник':'Добавить участника'" @close="showInvite=false">
              <form class="sheet-body" data-testid="team-invite-form" @submit.prevent="sendInvite">
                <template v-if="!inviteContact">
                <p class="sheet-help">В команду можно добавлять пользователей из контактов.</p>
                <div class="search-box" style="margin:0">
                  <input ref="inviteSearchInput" v-model="inviteSearch" type="search"
                    placeholder="Поиск контактов" autocomplete="off" aria-label="Поиск контактов">
                  <PeopleIcon name="search"/>
                </div>
                <div class="mini-list" data-testid="team-invite-contact">
                  <button v-for="contact in inviteContacts" :key="contact.peerAccountId"
                    type="button" class="person-row" :class="{'selected-row':contact.peerAccountId===selectedContact}" :aria-pressed="contact.peerAccountId===selectedContact"
                    :data-testid="'team-invite-contact-'+contact.peerAccountId" @click="selectedContact=contact.peerAccountId">
                    <span class="person-avatar avatar-moss" aria-hidden="true">{{(contact.alias||'#').charAt(0).toUpperCase()}}</span>
                    <span class="person-text"><strong>{{contact.alias||'#'+contact.peerAccountId}}</strong><small>#{{contact.peerAccountId}}</small></span>
                    <span class="row-end"><PeopleIcon name="plus"/></span>
                  </button>
                  <p v-if="!inviteContacts.length" class="sheet-help">Нет доступных контактов.</p>
                </div>
                </template>
                <div v-else class="profile-in-sheet">
                  <span class="person-avatar avatar-moss">{{(inviteContact.alias||'#').charAt(0).toUpperCase()}}</span>
                  <span class="person-text"><strong>{{inviteContact.alias||'#'+inviteContact.peerAccountId}}</strong><small>#{{inviteContact.peerAccountId}}</small></span>
                </div>
                <label class="sheet-label" v-if="inviteContact">
                  Роль
                  <select v-model="selectedRole" data-testid="team-invite-role">
                    <option value="curator">Куратор</option>
                    <option value="contributor">Исполнитель</option>
                    <option value="viewer">Наблюдатель</option>
                  </select>
                </label>
                <label v-if="inviteContact" class="sheet-label">Доступ к файлам
                  <select disabled><option>По правилам задания</option></select>
                </label>
                <p v-if="error" role="alert" class="dialog-error">{{error}}</p>
                <button v-if="inviteContact" type="submit" class="sheet-button primary" :disabled="busy" data-testid="team-invite-submit">Пригласить</button>
              </form>
        </PeopleSheet>
      </template>
    </template>
    <p v-if="suspendedTeamIds.length" role="status"
      data-testid="team-suspended-notice">
      Команда ожидает ротацию ключа после изменения состава.
      Старые ключевые конверты временно не выдаются.
    </p>
    <p v-if="revokedTeamIds.length" role="status"
      data-testid="team-revoked-notice">
      Доступ к команде отозван. Зашифрованный локальный снимок удалён.
    </p>
    <div v-if="incoming.length" data-testid="team-incoming-invites">
      <h3>Полученные приглашения</h3>
      <div v-for="item in incoming" :key="item.inviteId"
        :data-testid="'team-invite-'+item.inviteId" class="team-member">
        <div class="person-text">
          <strong>{{ roleText(item.role) }}</strong>
          <code>От {{ item.ownerAccountId }}</code>
          <small>{{ item.state==='revoked'?'Отозвано':item.state==='accepted'?'Принято':item.expired?'Истекло':'Ожидает ответа' }}</small>
          <small v-if="!item.trustedOwner">
            Не подтверждён ключ владельца — проверьте его отпечаток в Контактах.
          </small>
        </div>
        <button v-if="item.state==='pending'" type="button"
          :disabled="busy||!item.trustedOwner||item.expired"
          @click="acceptInvite(item)">Принять</button>
      </div>
    </div>
    <div v-if="joined.length&&!hideJoined" data-testid="team-joined-list">
      <h3>Участие в командах</h3>
      <div v-for="team in joined" :key="team.teamId"
        class="team-member" :data-testid="'joined-team-'+team.teamId">
        <span class="contacts-avatar" aria-hidden="true">
          {{ team.name.slice(0,1).toUpperCase() }}
        </span>
        <div class="person-text">
          <strong>{{ team.name }}</strong>
          <p class="muted">{{ team.description }}</p>
          <small>{{ roleText(team.role) }} · {{ team.verifiedOnline?'Подтверждено сервером':'Локальная копия; права требуют сети' }}</small>
        </div>
      </div>
    </div>
    <Teleport to="body"><div v-if="(ownerActionsOpen||selectedMember)&&selectedTeam" class="approved-contacts overlay people-overlay" data-testid="team-member-backdrop" @click.self="closeMemberActions">
      <section class="sheet" role="dialog" aria-modal="true"
        aria-label="Действия участника"
        data-testid="team-member-sheet" @keydown="memberSheetKeydown">
        <header class="sheet-header">
          <strong>Участник</strong>
          <button ref="memberSheetClose" type="button"
            data-testid="team-member-sheet-close" aria-label="Закрыть действия участника"
            @click="closeMemberActions"><PeopleIcon name="close"/></button>
        </header><div class="sheet-body">
        <div class="profile-in-sheet" data-testid="team-member-sheet-identity">
          <span class="person-avatar avatar-moss">{{ownerActionsOpen?'Вы':'#'}}</span>
          <span class="person-text"><strong>{{ownerActionsOpen?'Вы':'#'+selectedMember?.recipientAccountId}}</strong></span>
        </div>
        <label class="sheet-label">
          Роль
          <select v-if="ownerActionsOpen" disabled data-testid="team-member-sheet-role">
            <option>Владелец</option>
          </select>
          <select v-else v-model="roleDraft" data-testid="team-member-sheet-role"
            :disabled="busy||rotationRequired||selectedMember?.state!=='accepted'">
            <option value="curator">Куратор</option>
            <option value="contributor">Исполнитель</option>
            <option value="viewer">Наблюдатель</option>
          </select>
        </label>
        <p v-if="ownerActionsOpen" class="muted">
          Роль владельца и его участие в собственной команде изменить нельзя.
        </p>
        <p v-else-if="rotationRequired" role="alert" class="muted">
          Изменение состава заблокировано до ротации ключа команды.
        </p>
        <label class="sheet-label">Доступ к файлам
          <select disabled><option>По правилам задания</option></select>
        </label>
        <button v-if="selectedMember" type="button"
          class="sheet-button primary" data-testid="team-member-sheet-apply"
          :disabled="busy||rotationRequired||selectedMember.state!=='accepted'
            ||roleDraft===selectedMember.role"
          @click="memberAction(selectedMember,'change_role',roleDraft)">
          Применить
        </button>
        <button v-if="selectedMember" type="button"
          class="sheet-button danger" data-testid="team-member-sheet-remove"
          :disabled="busy||rotationRequired||selectedMember.state==='revoked'"
          @click="memberAction(selectedMember,'remove',null)">
          <PeopleIcon name="trash"/> Удалить из команды
        </button>
      </div>      </section>
    </div></Teleport>
    <p v-if="loading" role="status" class="muted">Проверяем доступ и согласия…</p>
    <p v-if="notice" role="status" class="status-text">{{ notice }}</p>
    <p v-if="error" role="alert" class="error-text">{{ error }}</p>
  </div>
</template>

<style scoped src="../ui/approved/contacts.css"></style>
