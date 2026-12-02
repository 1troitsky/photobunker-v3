<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import {
  activeSession,enrollAppPinWithRecovery,logout,updateAppPinSettings,
} from '../features/identity/application/session'
import { jsonApi } from '../features/identity/infrastructure/api'

const route = useRoute()
const pinConfigured=computed(()=>Boolean((activeSession.value?.device as {pinMode?:string}|undefined)?.pinMode==='pin-v1'))
const pinSetupOpen=ref(false)
const pinSettingsOpen=ref<'change'|'disable'|'delay'|null>(null)
const currentPin=ref(''),changedPin=ref(''),changedPinRepeat=ref(''),pinSettingAck=ref(false)
const pinDelayMinutes=ref(0),pinSettingsBusy=ref(false),pinSettingsError=ref('')
const confirmedPinDelayMinutes=ref(0)
let policyGeneration=0
watch(activeSession,async session=>{
  const generation=++policyGeneration;confirmedPinDelayMinutes.value=0;pinDelayMinutes.value=0
  if(!session||!pinConfigured.value)return
  try{
    const {readVerifiedPinRelockDelay}=await import('../features/security/application/pin-verifier')
    const device=session.device as unknown as import('../features/security/application/pin-device-migration').SealedPinDevice
    const delay=await readVerifiedPinRelockDelay({accountId:session.accountId,deviceId:session.deviceId},device.pinHmacKey,device.pinVerifier)
    if(generation===policyGeneration&&activeSession.value===session){confirmedPinDelayMinutes.value=delay/60000;pinDelayMinutes.value=delay/60000}
  }catch{ /* The session admission also fails closed for unauthenticated policy. */ }
},{immediate:true})
function closePinSettings():void{if(pinSettingsBusy.value)return;pinSettingsOpen.value=null;currentPin.value='';changedPin.value='';changedPinRepeat.value='';pinSettingAck.value=false;pinSettingsError.value=''}
const validPinChange=computed(()=>/^[0-9]{4,8}$/.test(currentPin.value)&&pinSettingAck.value
  &&(pinSettingsOpen.value!=='change'||(/^[0-9]{4,8}$/.test(changedPin.value)&&changedPin.value===changedPinRepeat.value)))
async function savePinSettings():Promise<void>{
  const mode=pinSettingsOpen.value;if(!mode||!validPinChange.value||pinSettingsBusy.value)return
  const candidate=currentPin.value,newPin=changedPin.value
  currentPin.value='';changedPin.value='';changedPinRepeat.value='';pinSettingsBusy.value=true;pinSettingsError.value=''
  try{await updateAppPinSettings(candidate,mode==='change'?{kind:'change',newPin}:mode==='disable'?{kind:'disable'}:{kind:'delay',delayMs:pinDelayMinutes.value*60000})}
  catch{pinSettingsError.value='Изменение не подтверждено. Введите действующий PIN на экране блокировки; настройки остаются защищёнными.'}
  finally{pinSettingsBusy.value=false}
}
const pinSetupBusy=ref(false)
const pinSetupError=ref('')
const pinSetupCode=ref('')
const pinSetupRepeat=ref('')
const pinSetupRecovery=ref('')
const pinSetupAcknowledged=ref(false)
const pinSetupValid=computed(()=>/^[0-9]{4,8}$/.test(pinSetupCode.value)
  &&pinSetupCode.value===pinSetupRepeat.value
  &&pinSetupRecovery.value.trim().startsWith('PB2.')
  &&pinSetupAcknowledged.value)
function closePinSetup():void{
  if(pinSetupBusy.value)return
  pinSetupOpen.value=false
  pinSetupCode.value=''
  pinSetupRepeat.value=''
  pinSetupRecovery.value=''
  pinSetupAcknowledged.value=false
  pinSetupError.value=''
}
async function installAppPin():Promise<void>{
  if(pinSetupBusy.value||!pinSetupValid.value||pinConfigured.value)return
  const pin=pinSetupCode.value
  const key=pinSetupRecovery.value.trim()
  pinSetupBusy.value=true;pinSetupError.value=''
  // Confirmation values never survive the asynchronous crypto operation.
  pinSetupCode.value='';pinSetupRepeat.value='';pinSetupRecovery.value=''
  try{
    await enrollAppPinWithRecovery(key,pin)
    // The root app immediately switches to the approved PIN Shell. No
    // unprotected private screen should remain visible after this point.
    pinSetupOpen.value=false
  }catch(error){
    pinSetupError.value=error instanceof Error?error.message:'pin.unavailable'
  }finally{pinSetupBusy.value=false}
}

type TrustedDevice={id:string;created_at:string;revoked_at:string|null}
const busy=ref(false),status=ref(''),error=ref('')
const devices=ref<TrustedDevice[]>([])
const deviceLoading=ref(false),deviceError=ref('')
// Identity may retain an authenticated token while the browser loses network.
// Disable server-verification actions on offline, and never infer a new ACK.
const networkOnline=ref(typeof navigator==='undefined'||navigator.onLine!==false)
let request=0
const fields=['pin','relock','emergency','devices','key','inactivity'] as const
async function focusRequested():Promise<void>{
  const field=route.query.field
  if(typeof field!=='string'||!(fields as readonly string[]).includes(field))return
  await nextTick()
  const target=document.getElementById('setting-'+field)??document.getElementById('section-'+field)
  target?.scrollIntoView({block:'start'})
  if(target instanceof HTMLElement)target.focus({preventScroll:true})
}
watch(()=>route.query.field,()=>{void focusRequested()})
onMounted(()=>{
  void focusRequested()
  window.addEventListener('offline',handleOffline)
  window.addEventListener('online',handleOnline)
})
onUnmounted(()=>{
  // A completed request after the screen is gone must never render a stale
  // device list in another account/session.
  ++request;policyGeneration++
  currentPin.value='';changedPin.value='';changedPinRepeat.value=''
  pinSetupCode.value='';pinSetupRepeat.value='';pinSetupRecovery.value=''
  window.removeEventListener('offline',handleOffline)
  window.removeEventListener('online',handleOnline)
})
function handleOffline():void{
  // Browser connectivity may change without a new activeSession object.
  // Invalidate the pending request before it can commit or clear a later state.
  networkOnline.value=false
  ++request
  devices.value=[]
  deviceLoading.value=false
  deviceError.value=''
}
function handleOnline():void{
  networkOnline.value=typeof navigator==='undefined'||navigator.onLine!==false
  if(networkOnline.value&&activeSession.value?.online)void loadDevices()
}
watch(activeSession,(next,previous)=>{
  if(next?.accountId!==previous?.accountId||next?.deviceId!==previous?.deviceId||next?.pkg?.akek!==previous?.pkg?.akek){
    currentPin.value='';changedPin.value='';changedPinRepeat.value='';pinSettingAck.value=false;pinSettingsOpen.value=null
    pinSetupCode.value='';pinSetupRepeat.value='';pinSetupRecovery.value='';pinSetupAcknowledged.value=false;pinSetupOpen.value=false
  }
  devices.value=[];error.value='';status.value=''
  if(!activeSession.value)closePinSetup()
  void loadDevices()
},{immediate:true})
async function loadDevices():Promise<boolean>{
  const session=activeSession.value,token=++request
  devices.value=[];deviceError.value=''
  // A superseded online request must not leave a permanent spinner when
  // switching accounts, signing out or going offline during its response.
  deviceLoading.value=false
  if(!session?.online||!networkOnline.value
    ||typeof navigator!=='undefined'&&navigator.onLine===false)return false
  deviceLoading.value=true
  try{
    const payload=await jsonApi<unknown>('/identity/v2/devices')
    if(!payload||typeof payload!=='object'||!Array.isArray((payload as {devices?:unknown}).devices))
      throw Error('identity.devices_invalid')
    const rows=(payload as {devices:unknown[]}).devices.map(item=>{
      if(!item||typeof item!=='object')throw Error('identity.devices_invalid')
      const v=item as TrustedDevice
      if(typeof v.id!=='string'||typeof v.created_at!=='string'
        ||(v.revoked_at!==null&&typeof v.revoked_at!=='string'))
        throw Error('identity.devices_invalid')
      return v
    })
    if(request===token&&activeSession.value===session&&networkOnline.value){
      devices.value=rows
      return true
    }
  }catch(e){if(request===token)deviceError.value=e instanceof Error?e.message:'Ошибка списка устройств'}
  finally{if(request===token)deviceLoading.value=false}
  return false
}
async function verifySession():Promise<void>{
  const session=activeSession.value
  if(busy.value||!session)return
  busy.value=true;status.value='';error.value=''
  try{
    // reauthenticate() returns immediately for an already-online session.
    // A no-op is NOT a fresh server confirmation. Require an actual,
    // schema-validated authenticated response for THIS exact session.
    const confirmed=await loadDevices()
    if(activeSession.value!==session)return
    if(confirmed)
      status.value='Сервер подтвердил доступ к устройствам текущего аккаунта.'
    else
      error.value='Сервер не подтвердил текущую сессию. Проверьте связь и повторите запрос.'
  }catch{
    if(activeSession.value===session)
      error.value='Не удалось проверить сессию на сервере.'
  }finally{busy.value=false}
}
async function signOut():Promise<void>{
  if(busy.value||!activeSession.value)return
  busy.value=true;status.value='';error.value=''
  try{await logout();status.value='Доступ на этом устройстве закрыт'}
  catch(e){error.value=e instanceof Error?e.message:'Ошибка выхода'}
  finally{busy.value=false}
}
async function copyDeviceId(id:string):Promise<void>{
  try{await navigator.clipboard.writeText(id);status.value='ID устройства скопирован'}
  catch{error.value='Буфер обмена недоступен'}
}
</script>

<template>
<section class="security-page" data-testid="security-privacy-page">
  <RouterLink class="security-back" to="/settings">‹ Настройки</RouterLink>
  <div class="security-heading">
    <h1>Безопасность и приватность</h1>
    <p>Доступ к приложению, устройства, ключи и жизненный цикл аккаунта.</p>
  </div>
  <p v-if="!activeSession" class="security-hint">
    Для работы с настройками безопасности необходимо открыть аккаунт.
    <RouterLink to="/settings">Создать или восстановить аккаунт</RouterLink>
  </p>
  <template v-else>
    <p v-if="status" role="status" class="security-feedback">{{status}}</p>
    <p v-if="error" role="alert" class="security-feedback warning">{{error}}</p>
    <div class="security-tiles">
      <section id="section-pin" class="security-section" tabindex="-1">
        <h2>PIN входа</h2>
        <div class="security-panel">
          <div id="setting-pin" class="security-item" tabindex="-1">
            <span class="security-item-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></span>
            <div class="security-copy">
              <strong>PIN входа</strong>
              <small>Код из 4–8 цифр для разблокировки приложения.</small>
              <span class="status" :class="{active:pinConfigured}">
                {{ pinConfigured?'Установлен':'Не установлен' }}
              </span>
            </div>
            <button v-if="!pinConfigured" type="button"
              class="small-button emphasis" data-testid="security-pin-create"
              :disabled="busy||!activeSession.online||!networkOnline"
              @click="pinSetupOpen=true">Создать</button>
            <template v-else><button type="button" class="small-button" :disabled="!activeSession.online||!networkOnline" data-testid="security-pin-change" @click="pinSettingsOpen='change'">Изменить</button><button type="button" class="small-button" :disabled="!activeSession.online||!networkOnline" data-testid="security-pin-disable" @click="pinSettingsOpen='disable'">Отключить</button></template>
          </div>
          <div id="setting-relock" class="pin-relock" tabindex="-1">
            <div class="pin-relock-top"><strong>Через какое время запрашивать PIN</strong><output>{{confirmedPinDelayMinutes?confirmedPinDelayMinutes+' мин':'Сразу'}}</output></div>
            <p class="pin-relock-note">{{pinConfigured?'Изменение подтверждается действующим PIN.':'Настройка станет доступна после создания PIN входа.'}}</p>
            <input v-model.number="pinDelayMinutes" class="pin-slider" type="range" min="0" max="5" step="1" :disabled="!pinConfigured||!activeSession.online||!networkOnline" aria-label="Через какое время запрашивать PIN" @change="pinSettingsOpen='delay'">
            <div class="pin-slider-labels"><span>Сразу</span><span>5 мин</span></div>
          </div>
        </div>
      </section>

      <section id="section-emergency" class="security-section" tabindex="-1">
        <h2>PIN экстренного удаления данных</h2>
        <div class="security-panel">
          <div id="setting-emergency" class="security-item" tabindex="-1">
            <span class="security-item-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 3 10 18H2L12 3Z"/><path d="M12 9v5M12 17h.01"/></svg></span>
            <div class="security-copy">
              <strong>PIN экстренного удаления данных</strong>
              <span class="status">{{pinConfigured
                ?'Ожидается безопасное подключение удаления'
                :'Сначала создайте PIN входа'}}</span>
            </div>
            <button type="button" class="small-button" disabled>Создать</button>
          </div>
          <div class="emergency-detail">
            <p class="emergency-alert">При вводе экстренного PIN доступ должен немедленно блокироваться, а удаление данных из облака подтверждаться сервером.</p>
            <p class="emergency-note">Оба PIN должны иметь одинаковую длину. При смене длины обычного PIN экстренный PIN необходимо создать заново.</p>
            <p class="security-limits">Функция не активна: пока не подтверждены безопасное локальное и облачное удаление. Данные не удаляются.</p>
          </div>
        </div>
      </section>

      <section id="section-devices" class="security-section" tabindex="-1">
        <h2>Устройства и ключ</h2>
        <div id="setting-devices" class="security-panel security-devices" tabindex="-1">
          <div v-for="item in devices" :key="item.id" class="security-item" data-testid="account-device">
            <span class="security-item-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M10 17h4"/></svg></span>
            <div class="security-copy">
              <strong>{{ item.id===activeSession.deviceId?'Это устройство':'Устройство' }}</strong>
              <small class="device-meta">{{item.id}} · {{item.created_at}}</small>
            </div>
            <span v-if="item.id===activeSession.deviceId" class="security-device-current">Сейчас</span>
            <span v-else-if="item.revoked_at" class="security-device-revoked">Отозвано</span>
            <button v-else type="button" class="small-button" disabled title="Удалённое отключение пока не подтверждено">Отключить</button>
          </div>
          <p v-if="deviceLoading" class="security-subline" role="status">Загружаем устройства с сервера…</p>
          <p v-if="deviceError" class="security-subline warning" role="alert">{{deviceError}}</p>
          <p v-if="!devices.length&&!deviceLoading&&!deviceError" class="security-subline">
            Список устройств не подтверждён. Не показываем вымышленные данные.
          </p>
          <div class="security-actions-row">
            <button type="button" class="small-button" :disabled="deviceLoading||!activeSession.online||!networkOnline" @click="loadDevices">Обновить устройства</button>
            <button type="button" class="small-button" :disabled="busy||!activeSession.online||!networkOnline" @click="verifySession">Проверить сессию</button>
          </div>
        </div>
        <p class="privacy-footer">Отключение устройства должно закрывать его будущие сеансы; без сети нельзя гарантировать мгновенное удаление данных.</p>
        <div id="setting-key" class="security-panel security-devices security-key-panel" tabindex="-1">
          <div class="security-item">
            <span class="security-item-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="8" cy="14" r="5"/><path d="M12 11l9-9M17 6l3 3"/></svg></span>
            <div class="security-copy">
              <strong>Recovery Key</strong>
              <small>Ключ входа в аккаунт и восстановления доступа.</small>
              <div class="row-actions">
                <button type="button" class="small-button" disabled title="Приложение не хранит Recovery Key в открытом виде">Показать / Скачать ключ</button>
                <button type="button" class="small-button" disabled>Сменить ключ</button>
              </div>
            </div>
          </div>
          <div class="security-subline">Храните свой Recovery Key отдельно от устройства. Он не восстанавливается из данных сервера.</div>
        </div>
        <p class="privacy-footer">Восстановление и резервные копии находятся в разделе
          <RouterLink class="security-inline-link" to="/settings/storage">«Данные и хранилище»</RouterLink>.
        </p>
      </section>

      <section id="section-inactivity" class="security-section" tabindex="-1">
        <div class="security-panel inactivity-card" id="setting-inactivity" tabindex="-1">
          <div class="inactivity-card-heading">
            <h2>Dead Man’s Switch</h2>
            <p>Автоматическое удаление аккаунта при длительной неактивности.</p>
          </div>
          <div class="inactivity-select-wrap">
            <label for="inactivity-select">Срок неактивности</label>
            <select id="inactivity-select" aria-label="Срок неактивности" disabled>
              <option value="off">Выключено</option><option value="4">Через 4 месяца</option>
              <option value="6">Через 6 месяцев</option><option value="12">Через 12 месяцев</option>
              <option value="24">Через 24 месяца</option>
            </select>
          </div>
          <p class="inactivity-card-footer">Удаление аккаунта необратимо. Настройка не продлевает срок хранения файлов. Автоматическое удаление ещё не активировано.</p>
        </div>
      </section>
    </div>
    <div v-if="pinSettingsOpen" class="pin-enrollment-overlay" @click.self="closePinSettings">
      <section class="pin-enrollment-sheet" role="dialog" aria-modal="true" aria-label="Изменение защиты PIN" data-testid="security-pin-settings-dialog" @keydown.esc.stop.prevent="closePinSettings">
        <header class="pin-enrollment-heading"><h2>{{pinSettingsOpen==='change'?'Изменить PIN':pinSettingsOpen==='disable'?'Отключить PIN':'Изменить задержку PIN'}}</h2><button type="button" aria-label="Закрыть" :disabled="pinSettingsBusy" @click="closePinSettings">×</button></header>
        <div class="pin-fields"><label>Действующий PIN<input v-model="currentPin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" :disabled="pinSettingsBusy" data-testid="security-pin-current"></label>
        <template v-if="pinSettingsOpen==='change'"><label>Новый PIN<input v-model="changedPin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" :disabled="pinSettingsBusy" data-testid="security-pin-changed"></label><label>Повторите новый PIN<input v-model="changedPinRepeat" type="password" inputmode="numeric" maxlength="8" autocomplete="off" :disabled="pinSettingsBusy" data-testid="security-pin-changed-repeat"></label></template>
        <label class="pin-ack-row"><input v-model="pinSettingAck" type="checkbox" :disabled="pinSettingsBusy" data-testid="security-pin-settings-ack">{{pinSettingsOpen==='disable'?'Разрешаю снять локальную PIN-защиту. Аварийный PIN также будет отключён.':pinSettingsOpen==='change'?'Подтверждаю смену PIN. Аварийный PIN, если был настроен, потребуется настроить заново.':'Подтверждаю выбранную задержку повторной блокировки.'}}</label></div>
        <p class="pin-help">Закройте другие вкладки приложения перед изменением. После подтверждения потребуется PIN; исходные зашифрованные фото не удаляются.</p>
        <p v-if="pinSettingsError" role="alert">{{pinSettingsError}}</p><button type="button" :disabled="!validPinChange||pinSettingsBusy" data-testid="security-pin-settings-save" @click="savePinSettings">Подтвердить изменение</button>
      </section>
    </div>
    <div v-if="pinSetupOpen" class="pin-enrollment-overlay"
      data-testid="security-pin-dialog-backdrop" @click.self="closePinSetup">
      <section class="pin-enrollment-sheet" role="dialog" aria-modal="true"
        aria-label="Создать PIN входа" data-testid="security-pin-dialog"
        @keydown.esc.stop.prevent="closePinSetup">
        <header class="pin-enrollment-heading">
          <h2>Создать PIN входа</h2>
          <button type="button" class="pin-close" aria-label="Закрыть"
            :disabled="pinSetupBusy" @click="closePinSetup">×</button>
        </header>
        <div class="pin-fields">
          <label for="security-pin-new">Новый PIN (4–8 цифр)</label>
          <input id="security-pin-new" v-model="pinSetupCode" type="password"
            inputmode="numeric" pattern="[0-9]*" maxlength="8"
            autocomplete="off" :disabled="pinSetupBusy"
            data-testid="security-pin-new">
          <label for="security-pin-repeat">Повторите PIN</label>
          <input id="security-pin-repeat" v-model="pinSetupRepeat" type="password"
            inputmode="numeric" pattern="[0-9]*" maxlength="8"
            autocomplete="off" :disabled="pinSetupBusy"
            data-testid="security-pin-repeat">
          <label for="security-pin-recovery">Подтвердите Recovery Key аккаунта</label>
          <textarea id="security-pin-recovery" v-model="pinSetupRecovery"
            rows="3" spellcheck="false" autocorrect="off"
            autocapitalize="off" autocomplete="off"
            :disabled="pinSetupBusy" placeholder="PB2.…"
            data-testid="security-pin-recovery"/>
          <label class="pin-ack-row">
            <input v-model="pinSetupAcknowledged" type="checkbox"
              :disabled="pinSetupBusy" data-testid="security-pin-ack">
            Recovery Key сохранён отдельно и необходим для восстановления.
          </label>
        </div>
        <p class="pin-help">После сохранения приложение будет заблокировано.
          Для входа потребуется новый PIN. Recovery Key остаётся способом восстановления.</p>
        <p v-if="pinSetupError" class="pin-error" role="alert">{{pinSetupError}}</p>
        <div class="pin-buttons">
          <button type="button" class="small-button" :disabled="pinSetupBusy"
            @click="closePinSetup">Отмена</button>
          <button type="button" class="small-button emphasis"
            data-testid="security-pin-save"
            :disabled="pinSetupBusy||!pinSetupValid"
            @click="installAppPin">{{pinSetupBusy?'Проверка…':'Сохранить PIN'}}</button>
        </div>
      </section>
    </div>
    <div class="security-actions-row">
      <button type="button" class="small-button" :disabled="busy" @click="signOut">Выйти на этом устройстве</button>
      <button type="button" class="small-button" @click="copyDeviceId(activeSession.deviceId)">Скопировать ID устройства</button>
    </div>
  </template>
</section>
</template>
<style scoped>
/* Preserved structural rules from owner-approved docs/ux/security-privacy/style.css,
   Security & Privacy 1.3 section. The app has the one shared Fieldwork Shell. */
.security-page{max-width:700px;margin:0 auto}
.security-heading{margin:1px 0 29px}
.security-heading h1{margin:0 0 8px;font-size:27px;letter-spacing:-.045em;line-height:1.12;font-weight:800}
.security-heading p{margin:0;color:var(--ui-muted);font-size:12px;line-height:1.45}
.security-section{margin:0 0 24px;scroll-margin-top:14px;outline:0}
.security-section h2{margin:0 0 10px 3px;font-size:11px;font-weight:760;color:var(--ui-muted);letter-spacing:.022em}
.security-panel{border-radius:11px;background:var(--ui-surface);overflow:hidden}
.security-item{display:flex;align-items:center;gap:11px;min-height:76px;padding:15px;outline:0}
.security-item+.security-item{border-top:1px solid var(--ui-border)}
.security-item-icon{width:28px;flex:0 0 28px;align-self:flex-start;color:var(--ui-muted);padding-top:3px}
.security-item-icon svg{width:20px;height:20px}
.security-copy{min-width:0;flex:1}
.security-copy strong{display:block;font-size:13px;font-weight:670;line-height:1.3}
.security-copy small{display:block;margin-top:6px;color:var(--ui-muted);line-height:1.43;font-size:11px}
.security-copy .status{display:inline-flex;color:var(--ui-muted);font-size:10.5px;font-weight:650;margin-top:5px}
.security-copy .status.active{color:#90e3a6}
.security-item .small-button{align-self:center;margin-left:auto;flex:none}
.small-button{background:var(--ui-raised);border:1px solid var(--ui-border-strong);border-radius:8px;padding:9px 11px;min-height:35px;white-space:nowrap;color:var(--ui-text);font-size:11px;font-weight:670}
.small-button:hover:not(:disabled){background:var(--ui-hover)}
.small-button.emphasis{color:#c7f8d4;border-color:#40754d;background:#294731}
.small-button.danger{color:#ffd4cd;border-color:#6b4a48;background:#493230}
.security-subline{padding:0 16px 15px;color:var(--ui-muted);font-size:11px;line-height:1.5}
.security-hint{padding:13px 15px;background:var(--ui-control);border:1px solid var(--ui-border);border-radius:9px;color:var(--ui-muted);font-size:11px;line-height:1.5;margin-top:9px}
.security-hint .lead{font-weight:700;color:var(--ui-text)}
.security-choices{padding:12px 13px 14px;display:flex;flex-wrap:wrap;gap:8px}
.security-devices .device-meta{font-size:10px;color:var(--ui-muted);margin-top:5px}
.row-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:11px}
.section-label-note{margin:0 3px 10px;color:var(--ui-subtle);font-size:11px;line-height:1.5}
.privacy-choice{display:grid;gap:9px;padding:14px 15px 16px}
.privacy-choice label{font-size:11px;color:var(--ui-muted)}
.privacy-choice select{width:100%;height:43px;border:1px solid var(--ui-border-strong);border-radius:8px;padding:0 12px;color:var(--ui-text);background:var(--ui-raised);appearance:auto}
.privacy-footer{margin:11px 3px 0;color:var(--ui-muted);font-size:11px;line-height:1.5}
.security-menu{margin-top:18px}.security-menu h1{font-size:27px;margin:0 0 22px}
.security-menu .menu-row{cursor:pointer}
.pin-sheet{max-height:80%;padding-bottom:22px}
.pin-fields{display:grid;gap:8px}
.pin-fields label{font-size:11px;color:var(--ui-muted)}
.pin-fields input{height:48px;padding:0 12px;border:1px solid var(--ui-border-strong);border-radius:9px;background:var(--ui-control);color:var(--ui-text);letter-spacing:.23em;font-size:21px;width:100%;font-variant-numeric:tabular-nums}
.pin-help{font-size:10.5px;color:var(--ui-muted);line-height:1.5}
.pin-error{color:#ffb3ae;font-size:11px;line-height:1.45;min-height:0}
.pin-buttons{display:flex;gap:9px;margin-top:17px}
.pin-buttons .action-button{min-width:0}
.pin-buttons .action-button.negative{background:#6b3330;border-color:#86534f}
.pin-relock{border-top:1px solid var(--ui-border);padding:16px 17px 18px}
.pin-relock-top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:17px}
.pin-relock-top strong{font-size:12px;font-weight:660;line-height:1.35}
.pin-relock-top output{font-size:11.5px;font-weight:680;color:#9de6b1;white-space:nowrap}
.pin-slider{width:100%;margin:0;display:block;accent-color:#1ed760;cursor:pointer;height:22px}
.pin-slider:disabled{opacity:.35;cursor:not-allowed}
.pin-slider-labels{display:flex;justify-content:space-between;gap:8px;color:var(--ui-muted);font-size:10.5px;margin-top:7px}
.pin-relock-note{font-size:11px;line-height:1.45;color:var(--ui-muted);margin:10px 0 0}
.emergency-detail{padding:0 16px 16px}
.emergency-alert{margin:0 0 10px;color:#f29c97;font-size:12px;font-weight:620;line-height:1.52}
.emergency-note{margin:0;color:var(--ui-muted);font-size:11.5px;line-height:1.55}
.inactivity-list{display:block}
.inactivity-row{width:100%;border:0;border-top:1px solid var(--ui-border);background:transparent;color:var(--ui-text);min-height:53px;padding:12px 16px;text-align:left;display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12.5px;cursor:pointer}
.inactivity-row:first-child{border-top:0}
.inactivity-row:hover{background:var(--ui-control)}
.inactivity-row.active{color:#f3fff5}
.inactivity-mark{display:flex;align-items:center;justify-content:center;width:21px;height:21px;border:1px solid var(--ui-border-strong);border-radius:6px;color:var(--ui-accent-on);background:var(--ui-control);flex:0 0 21px}
.inactivity-row.active .inactivity-mark{background:#22492e;border-color:#4b9b63;color:#a8ffbd}
.inactivity-mark svg{width:16px;height:16px}
.inactivity-subtitle{font-size:11px;color:var(--ui-muted);line-height:1.5;margin:0 0 13px;padding:0 3px}
.pin-relock-top{margin-bottom:12px}
.pin-relock-note{margin:0 0 13px;color:var(--ui-muted);font-size:11px;line-height:1.5}
.inactivity-card-heading{padding:17px 17px 13px}
.inactivity-card-heading h2{margin:0 0 7px;font-size:14px;font-weight:700}
.inactivity-card-heading p{font-size:11.5px;line-height:1.5;color:var(--ui-muted);margin:0}
.inactivity-list{border-top:1px solid var(--ui-border);border-bottom:1px solid var(--ui-border)}
.inactivity-row.active{background:#27392b}
.inactivity-selected{color:#9fe6b4;font-size:10.5px;font-weight:650;white-space:nowrap}
.inactivity-card-footer{padding:14px 17px 17px;color:var(--ui-muted);font-size:11px;line-height:1.55;margin:0}
.recovery-key-display{border:1px solid var(--ui-border-strong);background:var(--ui-control);border-radius:9px;padding:16px 12px;font:700 12px/1.8 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.055em;overflow-wrap:anywhere;user-select:text;color:var(--ui-text);text-align:center}
.recovery-key-warning{margin:14px 0!important;color:var(--ui-text)!important;font-size:12px!important;font-weight:600}
.recovery-key-actions{display:flex;gap:9px;align-items:stretch}
.recovery-key-actions .action-button{flex:1;min-width:0;padding:10px 9px}
.recovery-reset-warning{color:#efb6b0!important;font-weight:550;font-size:12px!important}
.recovery-ack{padding:5px 0 12px;align-items:center}
.security-item .row-actions{justify-content:flex-start;align-items:center;gap:9px;flex-wrap:wrap}
.security-item .row-actions .small-button{margin-left:0;align-self:auto;flex:0 0 auto}
.recovery-key-display{width:100%;min-height:112px;max-height:210px;display:block;resize:vertical;text-align:left;overflow-wrap:normal;white-space:pre-wrap;user-select:text;line-height:1.65}
.recovery-key-display:focus{outline:1px solid #9dd8af;outline-offset:2px}
.recovery-key-actions .action-button{display:flex;align-items:center;justify-content:center;gap:7px;white-space:normal}
.recovery-key-actions .action-button svg{width:17px;height:17px;flex:0 0 17px}
.security-inline-link{color:#a1e8b6;text-decoration:underline;text-underline-offset:2px;font-weight:620}
.security-inline-link:hover{color:#d3ffe1}
.inactivity-card-heading{padding:18px 17px 8px}
.inactivity-card-heading h2{color:var(--ui-text)!important;font-size:15px!important;letter-spacing:0;font-weight:730!important}
.inactivity-select-wrap{padding:11px 17px 7px;display:grid;gap:9px}
.inactivity-select-wrap label{font-size:11px;font-weight:650;color:var(--ui-muted)}
.inactivity-select-wrap select{display:block;width:100%;height:44px;border:1px solid var(--ui-border-strong);border-radius:8px;padding:0 12px;background:var(--ui-raised);color:var(--ui-text);appearance:auto;cursor:pointer}
.inactivity-card-footer{border:0;padding-top:12px}
.security-page{--green:#1ed760;max-width:760px;padding:24px 16px 100px}
.security-back{display:inline-block;color:#c7e9d0;text-decoration:none;font-size:12px;margin-bottom:20px}
.security-heading{margin:0 0 29px}
.security-item-icon{align-self:flex-start;display:block}
.security-item-icon svg{width:20px;height:20px}
.security-tiles{display:grid;grid-template-columns:1fr;gap:5px}
.security-section{min-width:0}
.security-hint{padding:17px;background:var(--ui-surface);border:1px solid var(--ui-border);border-radius:9px;font-size:12px;color:#d4ded6;line-height:1.65}
.security-hint a{color:#a1e8b6}
.security-feedback{background:#233527;color:#c8ead0;padding:11px;border-radius:8px;font-size:12px}
.security-feedback.warning,.warning{color:#efb6a9}
.security-limits{font-size:11px;color:#bdaba5}
.security-item .small-button:disabled{opacity:.5;cursor:not-allowed}
.security-actions-row{display:flex;flex-wrap:wrap;gap:9px;padding:12px 15px}
.security-device-current{color:#a5eab6;white-space:nowrap;font-size:11px}
.security-device-revoked{color:var(--ui-muted);white-space:nowrap;font-size:11px}
.security-key-panel{margin-top:13px}
.security-page .security-copy{overflow-wrap:anywhere}
@media(min-width:700px){.security-tiles{grid-template-columns:1fr 1fr;column-gap:18px}.security-tiles #section-pin,.security-tiles #section-emergency{grid-column:span 1}.security-tiles #section-devices,.security-tiles #section-inactivity{grid-column:span 2}}
@media(max-width:430px){.security-item{padding:13px}.security-item-icon{width:22px;flex-basis:22px}.security-page{padding:19px 12px 100px}}

.pin-enrollment-overlay{position:fixed;inset:0;z-index:90;
  background:#000b;display:flex;align-items:flex-end;justify-content:center;
  padding:14px 12px max(16px,env(safe-area-inset-bottom,0px))}
.pin-enrollment-sheet{width:min(100%,520px);max-height:min(86dvh,740px);
  overflow:auto;background:var(--ui-surface);border:1px solid var(--ui-border);
  border-radius:14px;padding:18px 17px 22px;box-shadow:0 18px 52px #0009}
.pin-enrollment-heading{display:flex;justify-content:space-between;
  align-items:center;gap:12px;margin-bottom:19px}
.pin-enrollment-heading h2{font-size:16px!important;color:var(--ui-text)!important;
  margin:0!important}
.pin-close{border:0;background:transparent;color:var(--ui-text);cursor:pointer;
  font-size:24px;line-height:1;padding:2px 7px}
.pin-fields textarea{width:100%;min-height:82px;resize:vertical;
  background:var(--ui-control);color:var(--ui-text);border:1px solid var(--ui-border-strong);border-radius:9px;
  padding:10px;font:12px/1.4 ui-monospace,SFMono-Regular,monospace}
.pin-fields .pin-ack-row{display:flex;align-items:flex-start;gap:9px;
  margin:4px 0 0;line-height:1.5;color:var(--ui-text)}
.pin-ack-row input{accent-color:#1ed760;flex:none;margin-top:2px}
.pin-buttons .small-button{flex:1}
@media(min-width:600px){.pin-enrollment-overlay{align-items:center}}

.security-page{--green:var(--ui-accent-fill);color:var(--ui-text);padding:12px 16px 30px;font-size:17px}
.security-heading h1{font-size:24px}
.security-heading p,.security-copy small,.security-subline,.security-hint,.security-limits,.privacy-footer,.section-label-note,.pin-help,.pin-relock-note,.emergency-note,.inactivity-card-footer{font-size:15px;line-height:1.5;color:var(--ui-muted)}
.security-section h2,.inactivity-card-heading h2{font-size:20px!important;color:var(--ui-text)!important;letter-spacing:0}
.security-panel{border-radius:0;background:transparent;border-bottom:1px solid var(--ui-border)}
.security-item{padding:14px 0;gap:12px;flex-wrap:wrap;min-height:74px}
.security-item+.security-item,.pin-relock{border-color:var(--ui-border)}
.security-item-icon{width:32px;flex-basis:32px;color:var(--ui-secondary)}
.security-item-icon svg{width:26px;height:26px}
.security-copy strong{font-size:18px}
.security-copy .status,.security-device-current,.security-device-revoked{font-size:14px}
.security-copy .status.active,.security-device-current{color:var(--ui-success)}
.small-button{min-height:44px;padding:11px 15px;border:0;border-radius:22px;font-size:16px;white-space:normal;background:var(--ui-control);color:var(--ui-text)}
.small-button.emphasis{color:var(--ui-accent-on);background:var(--ui-accent-fill)}
.small-button.danger{color:var(--ui-danger);background:color-mix(in srgb,var(--ui-danger) 12%,var(--ui-surface))}
.small-button:hover:not(:disabled){background:var(--ui-hover)}
.small-button.emphasis:hover:not(:disabled){background:var(--ui-accent-fill)}
.pin-enrollment-sheet{background:var(--ui-surface);color:var(--ui-text);border-radius:30px;border-color:var(--ui-border)}
.pin-enrollment-heading h2{font-size:22px!important}
.pin-close{min-width:44px;min-height:44px;color:var(--ui-text)}
.pin-fields label,.pin-fields .pin-ack-row,.inactivity-select-wrap label,.privacy-choice label{font-size:16px;color:var(--ui-secondary)}
.pin-fields input:not([type=checkbox]),.pin-fields textarea,.inactivity-select-wrap select,.privacy-choice select{min-height:50px;background:var(--ui-control);color:var(--ui-text);border:0;border-radius:15px}
.pin-slider,.pin-ack-row input{accent-color:var(--ui-accent-fill)}
.pin-relock-top strong,.inactivity-row{font-size:17px}
.inactivity-row{min-height:58px}
.inactivity-row.active{background:var(--ui-accent-soft);color:var(--ui-text)}
.inactivity-row.active .inactivity-mark{background:var(--ui-accent-fill);color:var(--ui-accent-on);border-color:var(--ui-accent-fill)}
.inactivity-selected,.security-inline-link,.security-back,.pin-relock-top output{color:var(--ui-accent-text);font-size:15px}
.security-feedback{font-size:15px;background:var(--ui-control);color:var(--ui-text)}
.security-feedback.warning,.pin-error,.emergency-alert,.recovery-reset-warning{color:var(--ui-danger)!important;font-size:15px!important}
.recovery-key-display{background:var(--ui-control);color:var(--ui-text);border-color:var(--ui-border);font-size:15px;border-radius:15px}
.recovery-key-warning{color:var(--ui-text)!important;font-size:15px!important}
@media(max-width:375px){.security-page{padding-inline:12px}.security-item{gap:9px}.security-item .small-button{max-width:100%;margin-left:0}}
</style>
