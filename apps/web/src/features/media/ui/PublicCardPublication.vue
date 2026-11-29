<script setup lang="ts">
import {nextTick,onMounted,onUnmounted,ref,watch} from 'vue'
import {brand} from '../../../config/brand'
import {activeSession,reauthenticate} from '../../identity/application/session'
import {
  listPublications,preparePublication,prepareSafePublicJpeg,readPublicationLink,
  readPublicationSource,revokePublication,sendPublication,
} from '../application/public-card-publisher'
import type {PreparedSafePublicJpeg} from '../application/public-card-publisher'

const props=defineProps<{sourceKind:'photo'|'media';sourceId:string;source:Blob}>()
const emit=defineEmits<{close:[]}>()
const section=ref<'preview'|'publish'>('preview')
const dialog=ref<HTMLDialogElement|null>(null)
const opener=document.activeElement as HTMLElement|null
const publishingHeading=ref<HTMLElement|null>(null)
const confirmedLink=ref<HTMLInputElement|null>(null)
const prepared=ref<PreparedSafePublicJpeg|null>(null)
const image=ref('')
const loaded=ref(false)
const reviewed=ref(false)
const allowDownload=ref(false)
const description=ref('')
const hours=ref(1)
const publicName=ref('Фотография')
const preparing=ref(true)
const busy=ref(false)
const imageError=ref('')
const error=ref('')
const link=ref('')
const notice=ref('')
const checkingSource=ref(false)
const sourceAllowed=ref(false)
const sourceError=ref('')
const listConfirmed=ref(false)
type PublicationEntry=Awaited<ReturnType<typeof listPublications>>['entries'][number]
const rows=ref<PublicationEntry[]>([])
const states:Record<PublicationEntry['state'],string>={
  queued:'В очереди',pending:'Ожидает отправки',active:'Активна',revoked:'Отозвана',expired:'Истекла',
}
let active=true

async function prepareImage():Promise<void>{
  try{
    // P1 decrypted originals can have no Blob type. The safe pipeline
    // independently decodes pixels, flattens and validates its own JPEG.
    const safe=await prepareSafePublicJpeg(new Blob([props.source],{type:'image/jpeg'}))
    if(!active)return
    prepared.value=safe
    image.value=URL.createObjectURL(safe.blob)
  }catch{
    if(active)imageError.value='Не удалось подготовить безопасную JPEG-копию.'
  }finally{
    if(active)preparing.value=false
  }
}

function sourceFailure(failure:unknown):string{
  const code=failure instanceof Error?failure.message:''
  if(code==='api.http_403')return 'Правила этого файла запрещают публикацию.'
  if(code==='api.http_404'||code==='public_card.assignment_or_ttl')
    return 'Файл недоступен для публикации. Для личного фото проверьте синхронизацию в Browser.'
  return 'Не удалось проверить доступ к публикации. Проверьте связь и повторите.'
}

async function verifySource():Promise<void>{
  if(checkingSource.value)return
  checkingSource.value=true
  sourceAllowed.value=false
  sourceError.value=''
  try{
    await reauthenticate()
    if(!active)return
    await readPublicationSource(props.sourceKind,props.sourceId)
    if(active)sourceAllowed.value=true
  }catch(failure){
    if(active)sourceError.value=sourceFailure(failure)
  }finally{
    if(active)checkingSource.value=false
  }
}

async function refresh():Promise<void>{
  try{
    const result=await listPublications(props.sourceKind,props.sourceId)
    if(!active)return
    rows.value=result.entries
    listConfirmed.value=result.confirmed
  }catch{
    if(active)listConfirmed.value=false
  }
}

async function showPublishing():Promise<void>{
  section.value='publish'
  void verifySource().then(()=>{if(active)void refresh()})
  await nextTick()
  publishingHeading.value?.focus({preventScroll:true})
}

function showLink(url:string):void{
  link.value=url
  void nextTick(()=>confirmedLink.value?.scrollIntoView({block:'nearest'}))
}

async function publish():Promise<void>{
  const safe=prepared.value
  if(!safe||!loaded.value||!reviewed.value||!sourceAllowed.value||!publicName.value.trim()||busy.value)return
  busy.value=true
  error.value=''
  let draftId:string|undefined
  try{
    draftId=await preparePublication({
      sourceKind:props.sourceKind,sourceId:props.sourceId,prepared:safe,
      name:publicName.value.trim(),description:description.value,
      expiresAt:Date.now()+hours.value*3600000,allowDownload:allowDownload.value,
      reviewedSha256:safe.sha256,
    })
    if(!active)return
    const url=await sendPublication(draftId)
    if(active){
      showLink(url)
      reviewed.value=false
      notice.value='Публикация подтверждена сервером.'
    }
  }catch(failure){
    if(active)error.value=draftId
      ?'Публикация не подтверждена. Повторите отправку сохранённого черновика.'
      :sourceFailure(failure)
  }finally{
    if(active){busy.value=false;void refresh()}
  }
}

async function showExisting(id:string,retry:boolean):Promise<void>{
  if(busy.value)return
  busy.value=true
  error.value=''
  try{
    const url=retry?await sendPublication(id):await readPublicationLink(id)
    if(active)showLink(url)
  }catch{
    if(active){
      link.value=''
      error.value=retry?'Отправка не подтверждена. Черновик сохранён.'
        :'Ссылка недоступна или срок публикации истёк.'
    }
  }finally{
    if(active){busy.value=false;void refresh()}
  }
}

async function revoke(id:string):Promise<void>{
  if(busy.value)return
  busy.value=true
  error.value=''
  try{
    await revokePublication(id)
    if(active){
      link.value=''
      notice.value='Ссылка отозвана сервером.'
    }
  }catch{
    if(active)error.value='Отзыв не подтверждён. Повторите попытку.'
  }finally{
    if(active){busy.value=false;void refresh()}
  }
}

async function copyLink():Promise<void>{
  try{
    await navigator.clipboard.writeText(link.value)
    if(active)notice.value='Ссылка скопирована.'
  }catch{
    if(active){confirmedLink.value?.focus();confirmedLink.value?.select()}
  }
}

onMounted(()=>{
  dialog.value?.showModal()
  void prepareImage()
  void refresh()
})
watch(activeSession,(next,old)=>{
  if(next?.accountId!==old?.accountId||next?.deviceId!==old?.deviceId
    ||next?.pkg.akek!==old?.pkg.akek||next?.pkg.accountSpki!==old?.pkg.accountSpki){
    active=false
    emit('close')
  }
},{flush:'sync'})
onUnmounted(()=>{
  active=false
  if(image.value)URL.revokeObjectURL(image.value)
  if(opener?.isConnected)opener.focus({preventScroll:true})
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="web-layer" aria-labelledby="public-card-preview-title"
      @click.self="emit('close')" @cancel.prevent="emit('close')">
      <section class="in-app-browser" data-testid="public-card-publication">
        <div class="web-toolbar">
          <button type="button" @click="emit('close')">Готово</button>
          <strong id="public-card-preview-title">PUBLIC CARD</strong>
          <button type="button" aria-label="Закрыть публикацию" @click="emit('close')">✕</button>
        </div>
        <div class="web-page">
          <template v-if="section==='preview'">
            <div class="web-site-head"><strong>{{brand.name}}</strong><span>FILE CARD</span></div>
            <div class="web-image">
              <img v-if="image" :src="image" alt="Безопасная JPEG-копия для предпросмотра"
                @load="loaded=true" @error="loaded=false;reviewed=false">
              <p v-else-if="preparing" role="status">Готовим предпросмотр…</p>
              <p v-else role="alert">{{imageError}}</p>
            </div>
            <div class="web-article">
              <h2>{{publicName||'Фотография'}}</h2>
              <small>#{{sourceId.slice(0,8)}}</small>
              <p v-if="description">{{description}}</p>
              <p>Предпросмотр карточки</p>
            </div>
          </template>
          <div v-else class="publication-content">
            <h2 ref="publishingHeading" tabindex="-1">Публикация карточки</h2>
            <p>Ссылка откроется без регистрации. Проверьте JPEG: видимые лица, текст и координаты внутри изображения не удаляются автоматически.</p>
            <img v-if="image" :src="image" alt="Безопасная JPEG-копия для публикации"
              @load="loaded=true" @error="loaded=false;reviewed=false">
            <p v-if="imageError" role="alert">{{imageError}}</p>
            <label>Название карточки<input v-model="publicName" maxlength="160" :disabled="busy"></label>
            <label>Публичное описание<textarea v-model="description" maxlength="2000" :disabled="busy"/></label>
            <label>Срок ссылки<select v-model.number="hours" :disabled="busy">
              <option :value="1">1 час</option><option :value="24">24 часа</option>
            </select></label>
            <label><input v-model="allowDownload" type="checkbox" :disabled="busy">Разрешить скачивание безопасной копии</label>
            <label><input v-model="reviewed" type="checkbox" :disabled="!loaded||busy"
                data-testid="public-card-publish-review">Я просмотрел(а) именно эту копию и разрешаю её внешний просмотр по ссылке</label>
            <p v-if="checkingSource" role="status">Проверяем доступ к публикации…</p>
            <template v-else-if="sourceError">
              <p role="alert">{{sourceError}}</p>
              <button type="button" :disabled="busy" @click="verifySource">Повторить проверку</button>
            </template>
            <button type="button" :disabled="!reviewed||!loaded||busy||!sourceAllowed||!publicName.trim()"
              class="primary-action" data-testid="public-card-publish" @click="publish">Опубликовать безопасную копию</button>
          </div>
          <div class="publication-content publication-links">
            <p v-if="busy" role="status">Проверяем и сохраняем…</p>
            <p v-if="error" role="alert">{{error}}</p>
            <p v-if="notice" role="status">{{notice}}</p>
            <template v-if="link">
              <label>Ссылка<input ref="confirmedLink" :value="link" readonly
                data-testid="public-card-published-url" @focus="($event.target as HTMLInputElement).select()"></label>
              <div class="link-actions">
                <a :href="link" target="_blank" rel="noopener noreferrer"
                  data-testid="public-card-open-link">Открыть карточку</a>
                <button type="button" @click="copyLink">Копировать ссылку</button>
              </div>
            </template>
            <ul v-if="rows.length">
              <li v-for="row in rows" :key="row.id">
                <span>{{row.id.slice(0,8)}} · {{row.state==='active'&&!listConfirmed?'Ожидает проверки':states[row.state]}}</span>
                <button v-if="row.canRetry" type="button" :disabled="busy" @click="showExisting(row.id,true)">Повторить отправку</button>
                <button v-if="row.state==='active'" type="button" :disabled="busy" @click="showExisting(row.id,false)">Показать ссылку</button>
                <button v-if="row.state==='active'||row.state==='pending'" type="button" :disabled="busy"
                  :data-testid="'public-card-revoke-'+row.id" @click="revoke(row.id)">Отозвать ссылку</button>
              </li>
            </ul>
          </div>
        </div>
        <div class="web-bottom">
          <button type="button" :disabled="section==='preview'" aria-label="Назад к предпросмотру" @click="section='preview'">‹</button>
          <button type="button" :disabled="section==='publish'" aria-label="К настройкам публикации" @click="showPublishing">›</button>
          <small>In-App Browser</small>
          <button v-if="section==='preview'" type="button" class="publish-entry" @click="showPublishing">Настроить публикацию</button>
          <button v-else type="button" aria-label="Закрыть публичную карточку" @click="emit('close')">✕</button>
        </div>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
/* In-App Browser chrome from docs/ux/browser/viewer/style.css. */
.web-layer{position:fixed;inset:auto 0 0;margin:0 auto;padding:0;border:0;width:100%;max-width:100%;height:calc(100dvh - 85px);max-height:100%;overflow:hidden;border-radius:14px 14px 0 0}
.web-layer::backdrop{background:#000b}
.in-app-browser{display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;background:#fff;color:#171717;font:13px Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.web-toolbar{height:59px;flex:0 0 59px;display:flex;align-items:center;justify-content:space-between;padding:0 13px;background:#202020;color:#f4f4f4}
.web-toolbar button{border:0;background:none;color:#eee;font-size:12px;font-weight:700}
.web-page{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;background:#fff;color:#151515}
.web-site-head{height:53px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 17px;border-bottom:1px solid #ddd}
.web-site-head strong{font-weight:850;letter-spacing:-.05em}
.web-site-head span{font-size:10px;color:#666}
.web-image{height:230px;background:#ddd;display:grid;grid-template:minmax(0,1fr)/minmax(0,1fr);place-items:center;overflow:hidden}
.web-image img{width:100%;height:100%;min-height:0;object-fit:contain}
.web-image p{padding:0 15px;text-align:center}
.web-article{padding:20px;color:#222;overflow-wrap:anywhere}
.web-article h2{font-size:23px;line-height:1.15;margin:0}
.web-article p{font-size:13px;line-height:1.6}
.web-bottom{min-height:52px;flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 15px env(safe-area-inset-bottom,0px);background:#202020;color:#aaa}
.web-bottom button{border:0;background:none;color:#eee;font-size:23px}
.web-bottom button:disabled{opacity:.35}
.web-bottom button.publish-entry{font-size:12px;font-weight:700;text-align:right}
.publication-content{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:14px 16px}
.publication-content h2,.publication-content p{margin:0;line-height:1.5}
.publication-content h2{font-size:16px}
.publication-content img{max-height:35dvh;object-fit:contain;width:100%;background:#ddd;border-radius:7px}
.publication-content label{display:grid;gap:6px;font-size:12px}
.publication-content input:not([type=checkbox]),.publication-content textarea,.publication-content select{width:100%;min-width:0;padding:11px;background:#fff;border:1px solid #bbb;border-radius:6px;color:#171717;font:inherit;font-size:16px}
.publication-content textarea{min-height:85px;resize:vertical}
.publication-content label:has(input[type=checkbox]){display:flex;align-items:flex-start;gap:12px}
.publication-content input[type=checkbox]{width:18px;height:18px;flex:0 0 18px;accent-color:#1ed760}
.publication-content button,.link-actions a{padding:10px;border:0;border-radius:6px;background:#ececec;color:#1d1d1d;font-size:13px}
.publication-content button:disabled{opacity:.45}
.publication-content .primary-action{background:#1ed760;color:#122115;text-align:center;font-weight:750}
.publication-links:empty{display:none}
.publication-content ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.publication-content li,.link-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
@media(min-width:700px){.web-layer{max-width:520px}}
@media(prefers-reduced-motion:no-preference){.web-layer[open]{animation:preview-in .3s cubic-bezier(.2,.75,.2,1)}@keyframes preview-in{from{transform:translateY(100%)}to{transform:translateY(0)}}}
</style>
