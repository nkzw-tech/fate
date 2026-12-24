<script setup lang="ts">
import type { ViewRef } from 'vue-fate';
import { useView } from 'vue-fate';
import { UserView } from '../fateViews.ts';

const props = defineProps<{
  viewer: ViewRef<'User'>;
}>();

const viewer = useView(UserView, () => props.viewer);
</script>

<template>
  <article class="nkzw-card" v-if="viewer">
    <div class="nkzw-stack" data-nkzw-gap="8">
      <h2 class="muted">Viewer</h2>
      <p>
        {{ viewer.name ?? viewer.username ?? viewer.id }}
      </p>
    </div>
  </article>
</template>
