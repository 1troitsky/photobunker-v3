<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {RouterLink} from 'vue-router'
import {activeSession} from '../features/identity/application/session'
import {blankProfile,readLocalProfile} from '../features/profile/application/local-profile'
import {listLocalTeams} from '../features/people/application/team-book'
import {listCachedJoinedTeams} from '../features/people/application/team-invitations'
import SettingsIcon from '../ui/fieldwork/SettingsIcon.vue'

const profile=ref(blankProfile())
const teams=ref<{teamId:string;name:string}[]>([])
const busy=ref(false)
const error=ref('')
const notice=ref('')
const visitor=ref(false)
const identityVisible=computed(()=>!visitor.value||profile.value.cardVisibility==='everyone')
const teamsVisible=computed(()=>identityVisible.value&&(!visitor.value||profile.value.teamsVisibility==='everyone'))
const onlineVisible=computed(()=>!visitor.value||profile.value.presenceVisibility==='everyone')
const username=computed(()=>profile.value.username?'@'+profile.value.username:'')

watch(activeSession,async (session,_,onCleanup)=>{
  let stale=false
  onCleanup(()=>{stale=true})
  profile.value=blankProfile()
  teams.value=[]
  busy.value=!!session
  error.value=''
  notice.value=''
  visitor.value=false
  if(!session)return
  const [saved,owned,joined]=await Promise.allSettled([readLocalProfile(),listLocalTeams(),listCachedJoinedTeams()])
  if(stale)return
  if(saved.status==='fulfilled')profile.value=saved.value
  else error.value='Не удалось открыть профиль.'
  const membership=[
    ...(owned.status==='fulfilled'?owned.value:[]),
    ...(joined.status==='fulfilled'?joined.value:[]),
  ]
  teams.value=[...new Map(membership.map(team=>[team.teamId,team])).values()]
  busy.value=false
},{immediate:true})

async function copy(value:string):Promise<void>{
  const session=activeSession.value
  try{
    await navigator.clipboard.writeText(value)
    if(activeSession.value===session)notice.value='Скопировано'
  }catch{
    if(activeSession.value===session)notice.value='Буфер обмена недоступен.'
  }
}
</script>

<template>
  <section class="settings-content" data-testid="profile-page">
    <div class="profile-narrow">
      <div class="page-heading">
        <div class="title-row">
          <RouterLink class="back-link" to="/settings" aria-label="Назад"><SettingsIcon name="back"/></RouterLink>
          <div><h1>Профиль</h1></div>
        </div>
        <button v-if="activeSession&&!busy&&!error" type="button" class="tiny-action" :aria-pressed="visitor"
          @click="visitor=!visitor">{{visitor?'Моя карточка':'Как видят другие'}}</button>
      </div>
      <p v-if="!activeSession" class="footnote"><RouterLink to="/settings">Войти в аккаунт</RouterLink></p>
      <p v-else-if="busy" role="status" class="footnote">Открываем профиль…</p>
      <p v-if="error" role="alert" class="form-error">{{error}}</p>
      <p v-if="notice" role="status" class="profile-notice">{{notice}}</p>

      <template v-if="activeSession&&!busy&&!error">
        <div class="profile-top-clean">
          <span class="person-avatar large" aria-hidden="true">
            {{identityVisible?(profile.name||profile.username||'Я').slice(0,1).toUpperCase():'?'}}
          </span>
          <div v-if="identityVisible" class="profile-center-username">
            <strong>{{username||profile.name||'Мой аккаунт'}}</strong>
            <button v-if="username" class="identity-copy" type="button" aria-label="Скопировать Username"
              @click="copy(username)"><SettingsIcon name="copy"/></button>
          </div>
          <div v-if="!visitor" class="profile-center-id" title="Технический ID аккаунта">
            <span>#{{activeSession.accountId}}</span>
            <button class="identity-copy" type="button" aria-label="Скопировать технический ID"
              @click="copy(activeSession.accountId)"><SettingsIcon name="copy"/></button>
          </div>
          <div v-if="identityVisible" class="profile-center-presence" role="status">
            <span class="presence-dot" :class="{'is-hidden':visitor||!activeSession.online}"></span>
            <span>{{visitor?(onlineVisible?'Статус недоступен':'Статус скрыт'):activeSession.online?'В сети':'Локальный режим'}}</span>
          </div>
          <div class="profile-main-actions">
            <button class="primary-action" type="button" disabled><SettingsIcon name="message"/> Написать</button>
            <button class="secondary-action" type="button" disabled><SettingsIcon name="phone"/> Позвонить</button>
          </div>
        </div>
        <section class="profile-content-block about-block">
          <h2>{{identityVisible?'О себе':'Профиль скрыт'}}</h2>
          <p :class="{'profile-empty':!identityVisible||!profile.about}">
            {{identityVisible?(profile.about||'Пользователь ничего о себе пока не указал.'):'Информация недоступна из-за настроек приватности.'}}
          </p>
        </section>
        <section class="profile-content-block link-block" aria-label="Действия с профилем">
          <button type="button" class="profile-link" disabled title="Публичная ссылка на профиль недоступна">
            <SettingsIcon name="share"/><span>Поделиться профилем</span>
          </button>
          <button type="button" class="profile-link" disabled title="Нельзя добавить свой аккаунт в контакты">
            <SettingsIcon name="plus"/><span>Добавить в контакты</span>
          </button>
          <button type="button" class="profile-link danger" disabled title="Нельзя заблокировать собственный аккаунт">
            <SettingsIcon name="lock"/><span>Заблокировать контакт</span>
          </button>
        </section>
        <section v-if="teamsVisible" class="profile-content-block teams-block">
          <div class="block-heading"><h2>Участник команд</h2><span>{{teams.length}}</span></div>
          <div v-if="teams.length" class="profile-team-list">
            <div v-for="team in teams" :key="team.teamId" class="profile-team-item">
              <span class="team-icon"><SettingsIcon name="users"/></span><span>{{team.name}}</span>
            </div>
          </div>
          <p v-else class="profile-empty">Пока не участвует в командах.</p>
        </section>
        <p v-if="visitor" class="footnote">Локальный предпросмотр для пользователя вне контактов и общих команд.</p>
      </template>
    </div>
  </section>
</template>

<style src="../ui/approved/settings-profile.css" scoped></style>
