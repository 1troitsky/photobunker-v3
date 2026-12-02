<script setup lang="ts">
import {t} from '../ui/fieldwork/ui-language'
import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {RouterLink,useRoute,useRouter} from 'vue-router'
import {searchSettings} from '../ui/fieldwork/settings-search'
import {settingsGroups} from '../ui/fieldwork/settings-navigation'
import SettingsIcon from '../ui/fieldwork/SettingsIcon.vue'

const route=useRoute()
const router=useRouter()
const query=ref(typeof route.query.q==='string'?route.query.q:'')
const searchInput=ref<HTMLInputElement|null>(null)
const trayTarget=ref<HTMLElement|null>(null)
const results=computed(()=>searchSettings(query.value))
const menuEntries=settingsGroups.flatMap(group=>group.entries)
const routeIcon=(to:string|null)=>menuEntries.find(entry=>to?.split('?')[0]===entry.to.split('?')[0])?.icon??'user'

watch(()=>route.query.q,value=>{
  const next=typeof value==='string'?value:''
  if(next!==query.value)query.value=next
})
watch(query,value=>{
  if(value===(typeof route.query.q==='string'?route.query.q:''))return
  void router.replace({path:'/settings/search',query:value?{q:value}:{}})
})

function close():void{
  const back=window.history.state?.back
  if(typeof back==='string'&&/^\/settings(?:[?#].*|\/(?!search(?:$|[?#])).*)?$/u.test(back))
    router.back()
  else void router.replace('/settings')
}
function onEscape(event:KeyboardEvent):void{
  if(event.key==='Escape'){event.preventDefault();close()}
}
function clear():void{
  query.value=''
  searchInput.value?.focus({preventScroll:true})
}
onMounted(async ()=>{
  trayTarget.value=document.getElementById('settings-search-slot')
  await nextTick()
  searchInput.value?.focus({preventScroll:true})
  window.addEventListener('keydown',onEscape)
})
onBeforeUnmount(()=>window.removeEventListener('keydown',onEscape))
</script>

<template>
  <Teleport :to="trayTarget??'body'" :disabled="!trayTarget">
    <div class="search-tray">
      <div class="search-input-wrap">
        <SettingsIcon name="search"/>
        <input id="settings-query" ref="searchInput" v-model="query"
          type="search" maxlength="200" :placeholder="t('Поиск по настройкам')" :aria-label="t('Поиск по настройкам')"
          autocomplete="off" autocapitalize="none" spellcheck="false" data-testid="settings-search-input">
        <button v-if="query" type="button" class="clear-button" :aria-label="t('Очистить поиск')" @click="clear">
          <SettingsIcon name="close"/>
        </button>
      </div>
      <button type="button" class="close-search" @click="close">{{ t('Отмена') }}</button>
    </div>
  </Teleport>
  <section class="settings-content" data-testid="settings-search-page">
    <div class="profile-narrow">
      <div class="page-heading"><h1>{{ t('Поиск по настройкам') }}</h1></div>
      <p class="result-count" data-testid="settings-search-count">
        {{query.trim()?t('Найдено:')+' '+results.length:t('Все разделы настроек')}}
      </p>
      <div v-if="results.length" class="search-list">
        <template v-for="entry in results" :key="entry.id">
          <RouterLink v-if="entry.to" :to="entry.to" class="search-result"
            :data-testid="'settings-search-result-'+entry.id">
            <span class="row-icon"><SettingsIcon :name="routeIcon(entry.to)"/></span>
            <span class="result-copy"><strong>{{t(entry.label)}}</strong><small>{{t(entry.group)}} · {{t(entry.description)}}</small></span>
            <SettingsIcon name="chevron"/>
          </RouterLink>
          <div v-else class="search-result" aria-disabled="true" :data-testid="'settings-search-pending-'+entry.id">
            <span class="row-icon"><SettingsIcon name="user"/></span>
            <span class="result-copy"><strong>{{t(entry.label)}}</strong><small>{{t(entry.group)}} · {{t(entry.description)}}</small></span>
          </div>
        </template>
      </div>
      <div v-else class="empty" role="status"><strong>{{ t('Ничего не найдено') }}</strong>{{ t('Попробуйте другое название настройки.') }}</div>
    </div>
  </section>
</template>

<style src="../ui/approved/settings-profile.css" scoped></style>
