<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,shallowRef,watch} from 'vue'
import {useRoute} from 'vue-router'
import PublicCard from '../features/media/ui/PublicCard.vue'
import {readPublicCard} from '../features/media/application/public-card-crypto'
import type {PublicCardFields} from '../features/media/application/public-card-fields'

const route=useRoute()
const link=computed(()=>location.origin+route.fullPath)
const state=ref<'loading'|'unavailable'|'expired'>('loading')
const card=shallowRef<{
  image:string
  name:string
  description:string
  fields?:PublicCardFields
  fileId:string
  expiresAt:number
  allowDownload:boolean
  width:number
  height:number
}>()
let digest=''
let generation=0
let controller:AbortController|undefined
let refreshTimer:ReturnType<typeof setTimeout>|undefined
let expiryTimer:ReturnType<typeof setTimeout>|undefined

function stopRequests():void{
  generation++
  controller?.abort()
  clearTimeout(refreshTimer)
  clearTimeout(expiryTimer)
}
function clear(next:typeof state.value):void{
  if(card.value)URL.revokeObjectURL(card.value.image)
  card.value=undefined
  digest=''
  state.value=next
}
function expireIfDue():void{
  if(!card.value||card.value.expiresAt>Date.now())return
  stopRequests()
  clear('expired')
}
function onResume():void{
  if(!document.hidden)expireIfDue()
}
async function load(token:string,fragment:string,epoch:number):Promise<void>{
  controller?.abort()
  controller=new AbortController()
  try{
    const {image:jpeg,payload,contract}=await readPublicCard(token,fragment,controller.signal)
    if(epoch!==generation)return
    const previous=card.value?.image
    const image=previous&&digest===contract.sha256?previous:URL.createObjectURL(jpeg)
    card.value={
      image,name:payload.name,description:payload.description,fields:payload.fields,
      fileId:typeof contract.sourceId==='string'?contract.sourceId:'',
      expiresAt:contract.expiresAt,allowDownload:contract.allowDownload,
      width:contract.width,height:contract.height,
    }
    digest=contract.sha256
    if(previous&&previous!==image)URL.revokeObjectURL(previous)
    clearTimeout(expiryTimer)
    expiryTimer=setTimeout(()=>{
      if(epoch!==generation)return
      expireIfDue()
    },Math.max(1,contract.expiresAt-Date.now()))
    refreshTimer=setTimeout(()=>{if(epoch===generation)void load(token,fragment,epoch)},15000)
  }catch{
    if(epoch!==generation)return
    const expired=!!card.value&&card.value.expiresAt<=Date.now()
    stopRequests()
    clear(expired?'expired':'unavailable')
  }
}
watch(()=>route.fullPath,()=>{
  stopRequests()
  clear('loading')
  void load(String(route.params.token??''),route.hash.slice(1),generation)
},{immediate:true})
onMounted(()=>{
  document.addEventListener('visibilitychange',onResume)
  window.addEventListener('pageshow',onResume)
})
onUnmounted(()=>{
  document.removeEventListener('visibilitychange',onResume)
  window.removeEventListener('pageshow',onResume)
  stopRequests()
  clear('unavailable')
})
</script>

<template>
  <PublicCard :card="card" :link="link" :state="state"/>
</template>
