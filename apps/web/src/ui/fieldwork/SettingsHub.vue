<script setup lang="ts">
import {t} from './ui-language'
import {computed,ref,watch} from 'vue'
import {RouterLink} from 'vue-router'
import {activeSession} from '../../features/identity/application/session'
import {blankProfile,readLocalProfile} from '../../features/profile/application/local-profile'
import {settingsGroups} from './settings-navigation'
import SettingsIcon from './SettingsIcon.vue'

const profile=ref(blankProfile())
const handle=computed(()=>profile.value.username?'@'+profile.value.username:'')
const name=computed(()=>profile.value.name||handle.value||t('Мой аккаунт'))

watch(activeSession,async (session,_,onCleanup)=>{
  let stale=false
  onCleanup(()=>{stale=true})
  profile.value=blankProfile()
  if(!session)return
  try{
    const saved=await readLocalProfile()
    if(!stale)profile.value=saved
  }catch{ /* Ignore data that cannot be decrypted for the current device. */ }
},{immediate:true})
</script>

<template>
  <section class="settings-content" data-testid="fieldwork-settings" aria-labelledby="settings-main-title">
    <div class="page-heading"><h1 id="settings-main-title">{{ t('Настройки') }}</h1></div>
    <RouterLink class="account-overview" to="/settings/profile"
      data-testid="settings-own-profile" :aria-label="t('Открыть свою карточку профиля')">
      <span class="person-avatar" aria-hidden="true">{{(profile.name||profile.username||'Я').slice(0,1).toUpperCase()}}</span>
      <span class="account-copy">
        <strong>{{name}}</strong>
        <span v-if="handle&&profile.name">{{handle}}</span>
      </span>
      <span class="row-chevron"><SettingsIcon name="chevron"/></span>
    </RouterLink>

    <div class="settings-grid">
      <section v-for="group in settingsGroups" :key="group.id" class="settings-group"
        :aria-labelledby="'settings-group-'+group.id">
        <h2 class="group-title" :id="'settings-group-'+group.id">{{t(group.title)}}</h2>
        <div class="settings-list">
          <RouterLink v-for="entry in group.entries" :key="entry.id" :to="entry.to"
            class="settings-row" :data-testid="'settings-nav-'+entry.id">
            <span class="row-icon"><SettingsIcon :name="entry.icon"/></span>
            <span class="row-copy"><strong>{{t(entry.label)}}</strong><small>{{t(entry.description)}}</small></span>
            <span class="row-chevron"><SettingsIcon name="chevron"/></span>
          </RouterLink>
        </div>
      </section>
    </div>
  </section>
</template>

<style src="../approved/settings-profile.css" scoped></style>
