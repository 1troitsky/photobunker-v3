<script setup lang="ts">
// SVG paths from the accepted Contacts & Teams template.
const icons={
  ban:'<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6 18.4 18.4"/>',
  gear:'<circle cx="12" cy="12" r="3"/><path d="M10 2h4l.7 2.4 2 .9 2.2-1.3 2.8 2.8-1.3 2.2.9 2L24 10v4l-2.4.7-.9 2 1.3 2.2-2.8 2.8-2.2-1.3-2 .9L14 24h-4l-.7-2.4-2-.9-2.2 1.3-2.8-2.8 1.3-2.2-.9-2L0 14v-4l2.4-.7.9-2L2 5.1l2.8-2.8L7 3.6l2-.9z"/>',
  back:'<path d="m15 18-6-6 6-6"/>',
  close:'<path d="M18 6 6 18M6 6l12 12"/>',
  chevron:'<path d="m9 18 6-6-6-6"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  edit:'<path d="M12 20h9M3 17.25V21h3.75L18 9.75 14.25 6 3 17.25z"/>',
  trash:'<path d="M3 6h18M8 6V4h8v2m-10 0 1 15h10l1-15M10 10v7m4-7v7"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  message:'<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.7 0-3.4-.5-4.7-1.4L3 21l1.4-4.8a8.5 8.5 0 1 1 16.6-4.7z"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  folder:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3z"/>',
}
defineProps<{name:keyof typeof icons}>()
</script>

<template>
  <svg viewBox="0 0 24 24" aria-hidden="true" v-html="icons[name]"></svg>
</template>
