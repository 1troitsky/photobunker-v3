<script setup lang="ts">
import {computed} from 'vue'

const props=defineProps<{
  photo:string|number|null
  video:string|number|null
  audio:string|number|null
}>()
const items=computed(()=>[
  ...(props.photo===null?[]:[{type:'Фото',target:props.photo}]),
  ...(props.video===null?[]:[{type:'Видео',target:props.video}]),
  ...(props.audio===null?[]:[{type:'Аудио',target:props.audio}]),
])
const label=computed(()=>{
  const count=items.value.length
  const goal=items.value.some(item=>item.target!=='')
  return count+' '+(count===1?'тип':'типа')+(goal?' · цели для прогресса':' · без количественных целей')
})
</script>

<template>
  <div class="form-section">
    <div class="section-heading"><h2>Сводка задания</h2><small id="total-count">{{label}}</small></div>
    <div class="summary-counts" id="media-summary">
      <span v-for="item in items" :key="item.type">{{item.type}}: {{item.target||'без цели'}}</span>
    </div>
    <p class="hint">При пустой цели отображается только фактическое количество материалов. Инструкции не создают количественный лимит.</p>
  </div>
</template>

<style scoped src="../../../ui/approved/assignment-editor.css"></style>
