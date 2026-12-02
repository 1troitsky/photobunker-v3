<script setup lang="ts">
import {computed,nextTick,onUnmounted,ref,watch} from 'vue'
import {RouterLink,useRouter,onBeforeRouteLeave} from 'vue-router'
import {activeSession} from '../features/identity/application/session'
import {blankProfile,readLocalProfile,saveLocalProfile,type Profile,type Visibility} from '../features/profile/application/local-profile'
import SettingsIcon from '../ui/fieldwork/SettingsIcon.vue'
import {dockTabMemory,dockScrollTop,restoreDockScroll} from '../ui/fieldwork/dock-tab-memory'

const router=useRouter()
const tabLease=dockTabMemory.lease()
const draft=ref<Profile>(blankProfile())
const original=ref<Profile>(blankProfile())
const loading=ref(false)
const saving=ref(false)
const error=ref('')
const usernameField=ref<HTMLInputElement|null>(null)
const discardDialog=ref<HTMLDialogElement|null>(null)
const sessionScope=computed(()=>{
  const session=activeSession.value
  return session?session.accountId+'/'+session.deviceId+'/'+session.pkg.revision:''
})
const dirty=computed(()=>JSON.stringify(draft.value)!==JSON.stringify(original.value))

const visibility:{value:Visibility;card:string;teams:string}[]=[
  {value:'everyone',card:'Всем пользователям',teams:'Все пользователи'},
  {value:'contacts',card:'Только контактам',teams:'Мои контакты'},
  {value:'team',card:'Контактам и участникам команд',teams:'Контакты и участники команд'},
  {value:'nobody',card:'Никому',teams:'Никто'},
]
const presenceOptions:{value:Visibility;label:string;description:string}[]=[
  {value:'everyone',label:'Всем',description:'Любой пользователь может видеть, что вы онлайн.'},
  {value:'contacts',label:'Только контактам',description:'Статус доступен только вашим контактам.'},
  {value:'nobody',label:'Никому',description:'Ваше присутствие скрыто для всех.'},
]

watch(sessionScope,async (scope,_,onCleanup)=>{
  let stale=false
  onCleanup(()=>{stale=true})
  draft.value=blankProfile()
  original.value=blankProfile()
  error.value=''
  loading.value=!!scope
  if(!scope)return
  try{
    const value=await readLocalProfile()
    if(!stale){
      const suspended=dockTabMemory.take(tabLease,'profileEdit')
      original.value={...value}
      if(suspended&&JSON.stringify(value)===JSON.stringify(suspended.baseline)){
        draft.value={...suspended.draft}
        void nextTick(()=>{if(!stale&&dockTabMemory.valid(tabLease))restoreDockScroll(suspended.scrollTop)})
      }else{
        draft.value=value
        if(suspended)error.value='Профиль изменился. Предыдущий несохранённый черновик не применён.'
      }
    }
  }catch{
    if(!stale)error.value='Не удалось открыть настройки профиля.'
  }finally{
    if(!stale)loading.value=false
  }
},{immediate:true})

let resolveDiscard:((allow:boolean)=>void)|undefined
function finishDiscard(allow=false):void{
  discardDialog.value?.close()
  const resolve=resolveDiscard
  resolveDiscard=undefined
  resolve?.(allow)
}
onUnmounted(()=>finishDiscard())
onBeforeRouteLeave(async (to,from)=>{
  if(!activeSession.value)return true
  if(resolveDiscard)return false
  if(!loading.value&&dockTabMemory.valid(tabLease)&&dockTabMemory.isSwitch(from,to)){
    if(saving.value)return false
    dockTabMemory.save(tabLease,'profileEdit',{draft:{...draft.value},baseline:{...original.value},scrollTop:dockScrollTop()})
    return true
  }
  if(!loading.value)dockTabMemory.take(tabLease,'profileEdit')
  if(!dirty.value)return true
  if(saving.value)return false
  const pending=new Promise<boolean>(resolve=>{resolveDiscard=resolve})
  await nextTick()
  if(!discardDialog.value){finishDiscard();return pending}
  discardDialog.value.showModal()
  return pending
})

async function save():Promise<void>{
  if(!activeSession.value||saving.value||loading.value)return
  const value={...draft.value,name:draft.value.name.trim(),about:draft.value.about.trim(),
    username:draft.value.username.trim().replace(/^@/u,'')}
  if(value.username&&!/^[a-z0-9][a-z0-9.-]{1,13}[a-z0-9]$/u.test(value.username)){
    error.value='Username должен содержать от 3 до 15 символов. Допустимы латинские строчные буквы, цифры, точка и дефис. Первый и последний символ — буква или цифра.'
    usernameField.value?.focus()
    return
  }
  const scope=sessionScope.value
  saving.value=true
  error.value=''
  try{
    await saveLocalProfile(value)
    if(scope!==sessionScope.value)return
    draft.value=value
    original.value={...value}
    await router.replace('/settings/profile')
  }catch{
    if(scope===sessionScope.value)error.value='Не удалось сохранить профиль.'
  }finally{
    saving.value=false
  }
}
</script>

<template>
  <section class="settings-content" data-testid="profile-edit">
    <div class="profile-narrow">
      <div class="page-heading">
        <div class="title-row">
          <RouterLink class="back-link" to="/settings" aria-label="Назад"><SettingsIcon name="back"/></RouterLink>
          <div><h1>Настройки профиля</h1><p>Данные и приватность карточки</p></div>
        </div>
      </div>
      <p v-if="!activeSession" role="status" class="footnote"><RouterLink to="/settings">Войти в аккаунт</RouterLink></p>
      <p v-else-if="loading" role="status" class="footnote">Открываем настройки профиля…</p>

      <form v-else id="profile-form" novalidate @submit.prevent="save">
        <div class="form-card">
          <div class="profile-avatar-editor">
            <span class="person-avatar medium" aria-hidden="true">{{(draft.name||draft.username||'Я').slice(0,1).toUpperCase()}}</span>
            <div class="avatar-actions">
              <strong>Аватар профиля</strong>
              <button type="button" class="text-button" disabled title="Загрузка аватара недоступна">Изменить фото</button>
            </div>
          </div>
          <label class="field">
            <span>Имя</span>
            <input v-model="draft.name" type="text" :maxlength="Math.max(60,original.name.length)"
              autocomplete="off" placeholder="Как к вам обращаться" data-testid="profile-name">
            <small class="hint">Необязательно.</small>
          </label>
          <label class="field">
            <span>Username</span>
            <span class="inline-input">
              <span aria-hidden="true">@</span>
              <input ref="usernameField" v-model="draft.username" type="text" minlength="3" maxlength="15"
                autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="username"
                data-testid="profile-username" @input="error=''">
            </span>
            <small class="hint">3–15 символов: a–z, 0–9, точка или дефис. Первый и последний символ — буква или цифра.</small>
          </label>
          <label class="field">
            <span>О себе</span>
            <textarea v-model="draft.about" :maxlength="Math.max(240,original.about.length)"
              placeholder="Краткое описание" data-testid="profile-about"></textarea>
            <small class="hint split"><span>Необязательно</span><span>{{draft.about.length}}/{{Math.max(240,original.about.length)}}</span></small>
          </label>
          <label class="field">
            <span>Кому видна карточка</span>
            <select v-model="draft.cardVisibility" data-testid="profile-card-visibility">
              <option v-for="option in visibility" :key="option.value" :value="option.value">{{option.card}}</option>
            </select>
          </label>
        </div>
        <h2 class="section-title">Видимость команд</h2>
        <div class="form-card">
          <label class="field">
            <span>Кто видит команды, в которых я состою</span>
            <select v-model="draft.teamsVisibility">
              <option v-for="option in visibility" :key="option.value" :value="option.value">{{option.teams}}</option>
            </select>
          </label>
        </div>
        <h2 class="section-title">Онлайн-статус</h2>
        <div class="choice-list" role="radiogroup" aria-label="Кто видит, что вы в сети">
          <label v-for="option in presenceOptions" :key="option.value" class="choice-row"
            :class="{selected:draft.presenceVisibility===option.value}">
            <input v-model="draft.presenceVisibility" type="radio" name="online-visibility" :value="option.value">
            <span class="radio-indicator" aria-hidden="true"></span>
            <span class="choice-text"><strong>{{option.label}}</strong><small>{{option.description}}</small></span>
          </label>
        </div>
        <p class="footnote">Данные профиля и настройки видимости сохраняются на этом устройстве.</p>
        <p v-if="error" role="alert" class="form-error">{{error}}</p>
        <div class="form-footer">
          <RouterLink class="profile-cancel" to="/settings">Отмена</RouterLink>
          <button type="submit" class="save" :disabled="saving" data-testid="profile-save">Сохранить</button>
        </div>
      </form>
    </div>
  </section>

  <dialog ref="discardDialog" class="profile-discard" aria-labelledby="profile-discard-title"
    @cancel.prevent="finishDiscard()" @click.self="finishDiscard()">
    <div class="sheet-header">
      <strong id="profile-discard-title">Несохранённые изменения</strong>
      <button type="button" aria-label="Закрыть" @click="finishDiscard()"><SettingsIcon name="close"/></button>
    </div>
    <div class="sheet-body">
      <p>Изменения профиля не сохранены. Выйти без сохранения?</p>
      <button type="button" class="sheet-button danger" @click="finishDiscard(true)">Не сохранять</button>
      <button type="button" class="sheet-button primary" @click="finishDiscard()">Продолжить редактирование</button>
    </div>
  </dialog>
</template>

<style src="../ui/approved/settings-profile.css" scoped></style>
<style scoped>
.inline-input { display:block }
.avatar-actions strong { font-size:12px }
.text-button:disabled { opacity:.43 }
.form-footer .profile-cancel { display:grid;place-items:center;min-height:44px;background:var(--ui-raised);
  color:inherit;text-decoration:none;border-radius:7px;font-size:12px;font-weight:700 }

.avatar-actions strong{font-size:17px}
.form-footer .profile-cancel{background:var(--ui-control);color:var(--ui-text);border-radius:25px;font-size:17px;min-height:50px}
</style>
