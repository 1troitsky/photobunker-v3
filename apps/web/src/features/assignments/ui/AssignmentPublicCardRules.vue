<script setup lang="ts">
import {t} from '../../../ui/fieldwork/ui-language'
import type {PublicPolicyDraft,PublicPolicyField} from '../../media/application/public-card-policy'

const policy=defineModel<PublicPolicyDraft>({required:true})
defineProps<{disabled?:boolean}>()
const options:ReadonlyArray<{field:PublicPolicyField;label:string;name:string}>=[
  {field:'authorTeam',label:'Автор / команда',name:'publicContributor'},
  {field:'addedAt',label:'Дата добавления',name:'publicCapturedAt'},
  {field:'modifiedAt',label:'Дата изменения',name:'publicEditedAt'},
  {field:'gps',label:'GPS координаты',name:'publicLocation'},
  {field:'description',label:'Описание',name:'publicDescription'},
  {field:'tags',label:'Теги',name:'publicTags'},
  {field:'metadata',label:'Метаданные',name:'publicMetadata'},
]
</script>
<template>
  <div class="rule-group">
    <h2>Public Card</h2>
    <label class="rule-row"><span><strong>{{ t('Разрешить Public Card') }}</strong><small>{{ t('Какие поля можно показывать в карточке по ссылке') }}</small></span><input class="switch" type="checkbox" role="switch" name="publicEnabled" data-toggle="public" v-model="policy.enabled" :disabled="disabled"></label>
    <div data-dep="public" :hidden="!policy.enabled">
      <label v-for="{field,label,name} in options" :key="name" class="rule-row"><span><strong>{{t(label)}}</strong></span><input class="switch" type="checkbox" role="switch" :name="name" v-model="policy.fields[field]" :disabled="disabled"></label>
    </div>
    <p class="hint public-hint">{{ t('Настройки ограничивают поля карточки, но не создают публичную ссылку и не расширяют права доступа.') }}</p>
    <slot/>
  </div>
</template>
<style scoped src="../../../ui/approved/assignment-editor.css"></style>
