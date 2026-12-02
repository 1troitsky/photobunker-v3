<script setup lang="ts">
import {ref,watch} from 'vue'
import {activeSession} from '../../identity/application/session'
import {loadCameraPresetCatalog} from '../../media/application/camera-presets'
import type {CameraPreset} from '../../media/application/camera-presets'
import {portableAssignmentPreset} from '../domain/assignment-camera-preset'
import type {AssignmentCameraPreset} from '../domain/assignment-camera-preset'
import {t} from '../../../ui/fieldwork/ui-language'
const props=defineProps<{modelValue:AssignmentCameraPreset|null;disabled?:boolean}>()
const emit=defineEmits<{'update:modelValue':[AssignmentCameraPreset|null]}>()
const options=ref<CameraPreset[]>([]),loading=ref(false),error=ref('')
watch(activeSession,async(session,_,onCleanup)=>{
  let current=true
  onCleanup(()=>{current=false})
  options.value=[];error.value='';loading.value=!!session
  if(!session)return
  try{
    const catalog=await loadCameraPresetCatalog()
    if(current&&activeSession.value===session)options.value=catalog.presets
  }catch{if(current)error.value='Не удалось загрузить пресеты камеры.'}
  finally{if(current)loading.value=false}
},{immediate:true})
function choose(event:Event):void{
  if(props.disabled)return
  const id=(event.target as HTMLSelectElement).value
  if(id==='device'){emit('update:modelValue',null);return}
  const preset=options.value.find(p=>p.id===id)
  if(preset)emit('update:modelValue',portableAssignmentPreset(preset))
}
</script>
<template>
  <label class="field">{{ t('Пресет камеры задания') }}
    <select data-testid="assignment-camera-preset" :value="modelValue?'saved':'device'" :disabled="disabled||loading" @change="choose">
      <option value="device">{{ t('Настройки устройства') }}</option>
      <option v-if="modelValue" value="saved">{{ modelValue.name }}</option>
      <option v-for="preset in options" :key="preset.id" :value="preset.id">{{ preset.name }}</option>
    </select>
  </label>
  <p v-if="error" class="hint" role="alert">{{ t(error) }}</p>
  <p class="hint">{{ t('Пресет хранится в зашифрованном задании. Разрешения устройства, GPS и типы файлов не меняются.') }}</p>
</template>
<style scoped src="../../../ui/approved/assignment-editor.css"></style>
