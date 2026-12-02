<script setup lang="ts">
import {nextTick,onMounted,onUnmounted,ref,watch} from 'vue'
import PeopleIcon from './PeopleIcon.vue'

const props=defineProps<{title:string}>()
const emit=defineEmits<{close:[]}>()
const panel=ref<HTMLElement|null>(null)
const close=ref<HTMLButtonElement|null>(null)
let opener:HTMLElement|null=null

onMounted(()=>{
  opener=document.activeElement instanceof HTMLElement?document.activeElement:null
  close.value?.focus({preventScroll:true})
})
onUnmounted(()=>{if(opener?.isConnected)opener.focus({preventScroll:true})})
watch(()=>props.title,()=>{void nextTick(()=>close.value?.focus({preventScroll:true}))})

function handleKey(event:KeyboardEvent):void{
  if(event.key==='Escape'){event.preventDefault();emit('close');return}
  if(event.key!=='Tab')return
  const controls=Array.from(panel.value?.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
  )??[]).filter(element=>element.getClientRects().length)
  const first=controls[0],last=controls.at(-1)
  if(event.shiftKey&&document.activeElement===first&&last){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&document.activeElement===last&&first){
    event.preventDefault();first.focus()
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="approved-contacts overlay people-overlay" @click.self="emit('close')">
      <section ref="panel" class="sheet" role="dialog" aria-modal="true" :aria-label="title" @keydown="handleKey">
        <div class="sheet-header">
          <strong>{{title}}</strong>
          <button ref="close" type="button" aria-label="Закрыть" @click="emit('close')"><PeopleIcon name="close"/></button>
        </div>
        <slot/>
      </section>
    </div>
  </Teleport>
</template>

<style scoped src="../../../ui/approved/contacts.css"></style>
