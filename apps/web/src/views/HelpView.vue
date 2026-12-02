<script setup lang="ts">
import { nextTick, onActivated, onDeactivated, ref, watch } from 'vue'
import { onBeforeRouteLeave, RouterLink, useRoute, useRouter } from 'vue-router'
import {dockTabMemory,dockScrollTop,restoreDockScroll} from '../ui/fieldwork/dock-tab-memory'
import HelpCenter from '../features/help/ui/HelpCenter.vue'
import type { HelpLocale } from '../features/help/domain/help-content'
import {brand} from '../config/brand'

const router = useRouter()
const route = useRoute()
defineOptions({name:'HelpView'})
const lease=dockTabMemory.lease()
const requestedPage=(): 'terms'|'home' => route.query.section==='terms'?'terms':'home'
const helpPage=ref<'terms'|'home'>(requestedPage())
const locale=ref<HelpLocale>('ru')
const childEpoch=ref(0)
let retained=false
let savedScroll=0
let active=true
watch(()=>[route.path,route.query.section],()=>{
  if(active&&route.path==='/settings/help')helpPage.value=requestedPage()
})
onBeforeRouteLeave((to,from)=>{
  retained=dockTabMemory.valid(lease)&&dockTabMemory.isSwitch(from,to)
  savedScroll=retained?dockScrollTop():0
})
onDeactivated(()=>{
  active=false
  if(!retained){locale.value='ru';helpPage.value='home';childEpoch.value++}
})
onActivated(()=>{
  active=true
  if(route.path!=='/settings/help')return
  if(!retained){helpPage.value=requestedPage();return}
  // Reopening a suspended Help tab preserves its own internal FAQ stack,
  // search and support form, independent of the global route query.
  if(helpPage.value!==requestedPage())helpPage.value=requestedPage()
  else void nextTick(()=>{if(active&&dockTabMemory.valid(lease)&&route.path==='/settings/help')restoreDockScroll(savedScroll)})
  retained=false
})
function leaveHelp(): void { void router.push('/settings') }
</script>

<template>
  <section data-testid="help-shell-page" class="help-shell-view">
    <nav class="help-language-nav" aria-label="Язык справки">
      <RouterLink to="/install" class="help-install-link" data-testid="help-install-link">
        Установить {{ brand.name }}
      </RouterLink>
      <button type="button" :aria-pressed="locale==='ru'"
        data-testid="help-language-ru" @click="locale='ru'">Русский</button>
      <button type="button" :aria-pressed="locale==='en'"
        data-testid="help-language-en" @click="locale='en'">English</button>
    </nav>
    <HelpCenter :key="locale+helpPage+childEpoch" :locale="locale" :initial-page="helpPage" @back="leaveHelp"/>
  </section>
</template>

<style scoped>
.help-shell-view{width:100%;min-width:0;margin:0 auto;max-width:980px}
.help-install-link{display:inline-flex;align-items:center;text-decoration:none;min-height:38px;
  color:#b4dfbe;border:1px solid var(--ui-border);border-radius:7px;padding:8px 12px;font-size:12px}
.help-install-link:focus-visible{outline:2px solid #1ed760;outline-offset:2px}
.help-language-nav{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:7px;padding:12px 14px 0}
.help-language-nav button{min-height:38px;padding:8px 12px;border-radius:7px;
  border:1px solid var(--ui-border);background:var(--ui-surface);color:var(--ui-muted);cursor:pointer}
.help-language-nav button[aria-pressed=true]{border-color:#1ed760;color:#e3f5e6}
.help-language-nav button:focus-visible{outline:2px solid #1ed760;outline-offset:2px}

.help-language-nav{padding:8px 16px 0}
.help-language-nav button,.help-install-link{min-height:44px;border:0;border-radius:22px;background:var(--ui-control);color:var(--ui-text);font-size:16px}
.help-language-nav button[aria-pressed=true]{background:var(--ui-accent-soft);color:var(--ui-accent-text)}
.help-language-nav button:focus-visible,.help-install-link:focus-visible{outline-color:var(--ui-accent-text)}
</style>
