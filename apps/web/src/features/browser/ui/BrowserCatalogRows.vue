<script lang="ts">
export type BrowserCatalogRow<Folder, File> =
  | {key:string;file:File;depth:number}
  | {key:string;folder:Folder;groupId:string;children:BrowserCatalogRow<Folder,File>[]}
</script>

<script setup lang="ts" generic="Folder, File">
defineProps<{rows:BrowserCatalogRow<Folder,File>[]}>()
defineSlots<{
  file(props:{item:File;depth:number}):unknown
  folder(props:{folder:Folder}):unknown
}>()
</script>

<template>
  <template v-for="row in rows" :key="row.key">
    <slot v-if="'file' in row" name="file" :item="row.file" :depth="row.depth"/>
    <template v-else>
      <slot name="folder" :folder="row.folder"/>
      <div v-if="row.children.length" :id="row.groupId" style="display:contents">
        <BrowserCatalogRows :rows="row.children">
          <template #file="props"><slot name="file" v-bind="props"/></template>
          <template #folder="props"><slot name="folder" v-bind="props"/></template>
        </BrowserCatalogRows>
      </div>
    </template>
  </template>
</template>
