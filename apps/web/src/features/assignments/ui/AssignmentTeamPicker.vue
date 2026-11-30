<script setup lang="ts">
import {computed,ref,watchEffect} from 'vue'
import {RouterLink} from 'vue-router'
import {activeSession} from '../../identity/application/session'
import {listLocalTeams,refreshTeams,type TeamView} from '../../people/application/team-book'

const props=defineProps<{disabled:boolean}>()
const teamId=defineModel<string|null>({required:true})
const teams=ref<TeamView[]>([])
const team=computed(()=>teams.value.find(row=>row.teamId===teamId.value))
const opened=ref(false)
const busy=ref(false)
const error=ref(false)

watchEffect(async onCleanup=>{
  const session=activeSession.value
  const selected=teamId.value
  const pickerOpen=opened.value
  let current=true
  onCleanup(()=>{current=false})
  teams.value=[]
  error.value=false
  busy.value=!!session
  if(!session)return
  try{
    const local=await listLocalTeams()
    if(!current)return
    teams.value=local
    if(session.online&&(pickerOpen||(selected&&!local.some(row=>row.teamId===selected)))){
      const refreshed=await refreshTeams()
      if(current)teams.value=refreshed
    }
  }catch{
    if(current)error.value=true
  }finally{
    if(current)busy.value=false
  }
})

function choose(id:string|null):void{
  if(props.disabled)return
  teamId.value=id
  opened.value=false
}
</script>

<template>
  <div class="form-section">
    <h2>Команда</h2>
    <div class="team-card">
      <span class="team-avatar" aria-hidden="true">▤</span>
      <span class="team-details">
        <strong id="team-name">{{team?.name||(teamId?(busy?'Загрузка команды…':'Команда недоступна'):'Команда не выбрана')}}</strong>
        <small v-if="team">{{team.memberCount}} участников</small>
      </span>
      <button type="button" class="secondary small" :disabled="disabled" @click="opened=true">Выбрать</button>
    </div>
    <p class="hint"><RouterLink class="text-link" :to="{path:'/contacts',query:teamId?{teamId}:{}}">Перейти к настройкам команд</RouterLink></p>
    <div v-if="opened" class="dialog-overlay" @click.self="opened=false" @keydown.esc.stop="opened=false">
      <section class="dialog-sheet" role="dialog" aria-modal="true" aria-label="Выбрать команду">
        <div class="dialog-heading"><strong>Выбрать команду</strong><button type="button" aria-label="Закрыть" @click="opened=false">✕</button></div>
        <div class="dialog-content">
          <div class="search-results">
            <button v-for="row in teams.filter(item=>item.delivery!=='conflict')" :key="row.teamId"
              type="button" class="person-choice" :aria-pressed="teamId===row.teamId" @click="choose(row.teamId)">
              <span class="person-avatar" aria-hidden="true">{{row.name.charAt(0)}}</span>
              <span class="person-data"><strong>{{row.name}}</strong><small>{{row.memberCount}} участников</small></span>
            </button>
          </div>
          <p v-if="error" role="status">Не удалось обновить список команд.</p>
          <p v-else-if="busy" role="status">Загрузка…</p>
          <p v-else-if="!teams.length">Команд пока нет.</p>
          <button v-if="teamId" type="button" class="secondary" @click="choose(null)">Без команды</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped src="../../../ui/approved/assignment-editor.css"></style>
