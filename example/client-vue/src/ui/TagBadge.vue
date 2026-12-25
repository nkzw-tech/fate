<script setup lang="ts">
import type { ViewRef } from 'vue-fate';
import { useView } from 'vue-fate';
import { TagView } from '../fateViews.ts';

const props = defineProps<{
  tag: ViewRef<'Tag'>;
}>();

const tag = useView(TagView, () => props.tag);
</script>

<template>
  <span class="nkzw-badge">#{{ tag?.name }}</span>
</template>
