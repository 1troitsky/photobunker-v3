<script setup lang="ts">
import {ref} from 'vue'
import {RouterLink,useRouter} from 'vue-router'
import {brand} from '../config/brand'
import {publicCardMarkUrl} from '../config/brand-build'

const router=useRouter()
const returnToCard=window.history.state?.fromPublicCard===true
  &&typeof window.history.state.back==='string'&&window.history.state.back.startsWith('/p/')
const platforms=[
  {id:'ios',label:'iPhone',heading:'Добавить на экран «Домой»'},
  {id:'android',label:'Android',heading:'Установить на Android'},
  {id:'desktop',label:'Компьютер',heading:'Установить на компьютер'},
] as const
type Platform=typeof platforms[number]['id']
const platform=ref<Platform>(/Android/u.test(navigator.userAgent)?'android'
  :/iPhone|iPad|iPod/u.test(navigator.userAgent)?'ios':'desktop')

function back():void{
  if(returnToCard)router.back()
  else void router.push('/welcome')
}
</script>

<template>
<div class="approved-public-card site" data-testid="install-guide-page">
  <header class="site-head">
    <RouterLink to="/welcome" class="site-logo" :aria-label="brand.name+' — главная'">
      <span class="site-logo-mark"><img :src="publicCardMarkUrl(brand)" alt=""></span>
      <strong>{{brand.name}}</strong>
    </RouterLink>
    <button type="button" class="install-link" @click="back">
      {{returnToCard?'Вернуться к файлу':'Открыть приложение'}}
    </button>
  </header>
  <main class="app-explain">
    <div class="app-icon"><img :src="publicCardMarkUrl(brand)" alt=""></div>
    <h1>{{brand.name}} всегда под рукой</h1>
    <p>Снимайте, организуйте задания и делитесь файлами. Установить приложение можно прямо из браузера — без App Store и Google Play.</p>
    <div class="install-choices" role="group" aria-label="Выберите устройство">
      <button v-for="device in platforms" :key="device.id" type="button"
        :class="{selected:platform===device.id}" :aria-pressed="platform===device.id"
        :data-testid="'install-'+device.id" @click="platform=device.id">{{device.label}}</button>
    </div>
    <section class="install-guide" data-testid="install-platform-guide" aria-live="polite">
      <h2>{{platforms.find(device=>device.id===platform)?.heading}}</h2>
      <ol v-if="platform==='ios'">
        <li>Откройте <a :href="brand.publicUrl" target="_blank" rel="noopener noreferrer">{{brand.publicUrl}}</a> <strong>именно в Safari</strong> на iPhone.</li>
        <li>Нажмите «Поделиться» (или сначала меню страницы, затем «Поделиться») и выберите «На экран „Домой“».</li>
        <li>Убедитесь, что переключатель <strong>«Открыть как веб-приложение» включён</strong>.</li>
        <li>Нажмите «Добавить». Значок {{brand.name}} появится на главном экране.</li>
      </ol>
      <ol v-else-if="platform==='android'">
        <li>Откройте <a :href="brand.publicUrl" target="_blank" rel="noopener noreferrer">{{brand.publicUrl}}</a> в <strong>Google Chrome</strong>.</li>
        <li>Нажмите меню <strong>⋮</strong> справа вверху и выберите «Установить приложение» или «Добавить на главный экран».</li>
        <li>Нажмите «Установить» или «Добавить» и следуйте подсказкам.</li>
        <li>Открывайте {{brand.name}} с нового значка на главном экране.</li>
      </ol>
      <ol v-else>
        <li>Откройте <a :href="brand.publicUrl" target="_blank" rel="noopener noreferrer">{{brand.publicUrl}}</a> в <strong>Google Chrome</strong>.</li>
        <li>Нажмите значок установки справа в адресной строке. Если его нет — откройте меню ⋮ и найдите «Установить страницу как приложение».</li>
        <li>Подтвердите установку, после чего запускайте {{brand.name}} из списка приложений.</li>
      </ol>
      <p v-if="platform==='ios'" class="install-tip">На iPhone используйте Safari. Так вы сможете добавить {{brand.name}} на экран «Домой» как отдельное приложение.</p>
      <p v-else-if="platform==='android'" class="install-tip">Название пункта меню зависит от версии Chrome и того, поддерживает ли сайт установку как приложение.</p>
      <p v-else class="install-tip">Для установки требуется работающая веб-версия {{brand.name}}, поддерживающая PWA.</p>
    </section>
    <button v-if="returnToCard" type="button" class="back-to-file" @click="back">Вернуться к файлу</button>
    <footer class="bottom-brand">
      <span class="copyright">© 2026 {{brand.name}}</span>
    </footer>
  </main>
</div>
</template>

<style scoped src="../ui/approved/public-card.css"></style>
