<script lang="ts">
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false });
</script>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ content: string }>();
const html = computed(() => markdown.render(props.content ?? ''));
</script>

<template>
  <div class="nkzw-markdown" v-html="html"></div>
</template>
