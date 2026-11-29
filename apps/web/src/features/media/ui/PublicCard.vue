<script setup lang="ts">
import {computed,nextTick,onUnmounted,ref,watch} from 'vue'
import {RouterLink} from 'vue-router'
import {brand} from '../../../config/brand'
import {publicCardMarkUrl} from '../../../config/brand-build'

const props=withDefaults(defineProps<{
  card?:{
    image:string
    name:string
    fileId:string
    description:string
    width:number
    height:number
    expiresAt?:number
    allowDownload?:boolean
  }
  link?:string
  state?:'loading'|'unavailable'|'expired'|'preview'
  errorText?:string
  embedded?:boolean
}>(),{state:'unavailable'})
const emit=defineEmits<{imageLoaded:[];imageError:[]}>()

const installRoute=computed(()=>({
  path:'/install',state:{fromPublicCard:!props.embedded},
}))
const zoomTrigger=ref<HTMLButtonElement|null>(null)
const lightbox=ref<HTMLDialogElement|null>(null)
const zoomed=ref(false)
const notice=ref('')
let noticeTimer:ReturnType<typeof setTimeout>|undefined
const expired=computed(()=>props.state==='expired')
const photo=computed(()=>expired.value?undefined:props.card)
const published=computed(()=>props.state!=='preview'&&!!photo.value?.expiresAt&&!!props.link)
const deadlineFormat=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric'})
const daysFormat=new Intl.NumberFormat('ru-RU',{style:'unit',unit:'day',unitDisplay:'long'})
const until=computed(()=>photo.value?.expiresAt
  ?deadlineFormat.format(photo.value.expiresAt).replace(/ г\.$/u,''):'')
const daysLeft=computed(()=>photo.value?.expiresAt
  ?daysFormat.format(Math.max(0,Math.ceil((photo.value.expiresAt-Date.now())/86_400_000))):'')

function activePhoto():boolean{
  const card=photo.value
  return !!card?.image&&(!card.expiresAt||card.expiresAt>Date.now())
}
function notify(message:string):void{
  clearTimeout(noticeTimer)
  notice.value=message
  noticeTimer=setTimeout(()=>{notice.value=''},2600)
}
async function copyLink():Promise<void>{
  if(!published.value||!activePhoto()||!props.link)return
  try{
    await navigator.clipboard.writeText(props.link)
    notify('Ссылка скопирована')
  }catch{
    notify('Не удалось скопировать ссылку')
  }
}
async function share():Promise<void>{
  if(!published.value||!activePhoto()||!props.link)return
  if(navigator.share){
    try{
      await navigator.share({url:props.link,title:photo.value?.name})
      return
    }catch(error){
      if(error instanceof DOMException&&error.name==='AbortError')return
    }
  }
  await copyLink()
}
function download():void{
  if(!published.value||!activePhoto()||!photo.value?.allowDownload)return
  const link=document.createElement('a')
  link.href=photo.value.image
  link.download='safe-photo.jpg'
  link.rel='noopener'
  link.click()
}
async function openLightbox():Promise<void>{
  if(!activePhoto()||zoomed.value)return
  zoomed.value=true
  await nextTick()
  if(zoomed.value&&lightbox.value&&!lightbox.value.open)lightbox.value.showModal()
}
function closeLightbox():void{
  if(!zoomed.value)return
  lightbox.value?.close()
  zoomed.value=false
  zoomTrigger.value?.focus({preventScroll:true})
}
watch(()=>photo.value?.image,image=>{
  if(!image){
    closeLightbox()
    clearTimeout(noticeTimer)
    notice.value=''
  }
})
onUnmounted(()=>clearTimeout(noticeTimer))
</script>

<template>
  <div class="approved-public-card site"
    :data-testid="embedded?'public-card-preview':photo?'public-card-live':'public-card-unavailable'">
    <header class="site-head">
      <RouterLink class="site-logo" to="/welcome" :aria-label="brand.name+' — главная'"
        :target="embedded?'_blank':undefined" :rel="embedded?'noopener noreferrer':undefined">
        <span class="site-logo-mark"><img :src="publicCardMarkUrl(brand)" alt=""></span>
        <strong>{{brand.name}}</strong>
      </RouterLink>
      <RouterLink :to="installRoute" class="install-link" data-testid="public-card-install"
        :target="embedded?'_blank':undefined" :rel="embedded?'noopener noreferrer':undefined">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2-4.5-4.4 6.2-.9Z"/><path d="m9.2 12 2 2 3.6-3.6"/></svg>
        <span>Установить приложение</span>
      </RouterLink>
    </header>
    <main class="page">
      <p v-if="state==='loading'&&!photo" role="status">{{embedded?'Готовим предпросмотр…':'Загружаем карточку…'}}</p>
      <template v-else>
        <div class="card-title">
          <div class="name-wrap">
            <h1 class="file-name">{{photo?.name??'Карточка недоступна'}}</h1>
            <p v-if="photo?.fileId" class="file-id">#<b>{{photo.fileId.slice(0,8)}}</b></p>
          </div>
          <div class="file-actions" role="group" aria-label="Действия с публичной карточкой">
            <button class="icon-button" type="button" aria-label="Копировать ссылку" title="Копировать ссылку"
              :disabled="!published" @click="copyLink">
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
            </button>
            <button class="icon-button" type="button" aria-label="Скачать файл" title="Скачать файл"
              :disabled="!published||!photo?.allowDownload" @click="download">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4"/></svg>
            </button>
            <button class="icon-button" type="button" aria-label="Поделиться" title="Поделиться"
              :disabled="!published" @click="share">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 14v7h16v-7"/></svg>
            </button>
          </div>
        </div>
        <div v-if="photo" class="media">
          <img :src="photo.image" :alt="photo.name" :width="photo.width" :height="photo.height"
            class="safe-media" data-testid="public-card-image" draggable="false"
            @load="emit('imageLoaded')" @error="emit('imageError')">
          <button ref="zoomTrigger" type="button" aria-label="Увеличить изображение"
            aria-haspopup="dialog" @click="openLightbox"></button>
        </div>
        <div v-else class="expired-stage">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4 20 20M12 3a9 9 0 1 1-9 9"/></svg>
          <h2>{{expired?'Срок доступа истёк':'Доступ закрыт'}}</h2>
          <p>{{errorText||(expired?'Этот файл больше недоступен по публичной ссылке.':'Этот файл недоступен по публичной ссылке.')}}</p>
        </div>
        <div class="info">
          <section v-if="photo?.description" class="info-section">
            <h2 class="section-label">Описание</h2>
            <p class="description">{{photo.description}}</p>
          </section>
          <section v-if="until||(!photo&&!embedded)" class="info-section">
            <div class="availability">
              <div class="time-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></div>
              <div>
                <div class="time-title">{{until?'Карточка действует до '+until:'Карточка недоступна'}}</div>
                <div class="time-caption">{{until?'Срок публичного доступа завершится в эту дату':expired?'Срок публичного доступа завершён':'Ссылка не найдена, истекла или отозвана'}}</div>
              </div>
              <span class="time-pill" :class="{expired:!photo}">{{until?daysLeft:expired?'Истекла':'Недоступна'}}</span>
            </div>
          </section>
          <section v-if="published" class="info-section">
            <h2 class="section-label">Ссылка на карточку</h2>
            <div class="share-row">
              <span class="share-url">{{link}}</span>
              <button type="button" class="share-copy" aria-label="Копировать ссылку" @click="copyLink">
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
              </button>
            </div>
          </section>
        </div>
      </template>
      <footer class="bottom-brand">
        Опубликовано через
        <RouterLink :to="installRoute" :target="embedded?'_blank':undefined"
          :rel="embedded?'noopener noreferrer':undefined">{{brand.name}}</RouterLink>
        <span class="copyright">© {{new Date().getFullYear()}} {{brand.name}}</span>
      </footer>
    </main>
    <dialog v-if="zoomed&&photo" ref="lightbox" class="lightbox" aria-label="Увеличенное фото"
      data-testid="public-card-lightbox" @click.self="closeLightbox" @cancel.prevent="closeLightbox">
      <button type="button" class="lightbox-close" aria-label="Закрыть увеличенное фото" autofocus
        @click="closeLightbox"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19"/></svg></button>
      <img :src="photo.image" :alt="photo.name" class="safe-media" draggable="false">
    </dialog>
    <div v-if="notice" class="toast" role="status">{{notice}}</div>
  </div>
</template>

<style scoped src="../../../ui/approved/public-card.css"></style>
