<script setup lang="ts">
import { onErrorCaptured, ref } from 'vue';
import Error from './Error.vue';

const error = ref<unknown>(null);

onErrorCaptured((capturedError) => {
  error.value = capturedError;
  return false;
});
</script>

<template>
  <main class="nkzw-stack" data-nkzw-gap="16" v-if="error">
    <article class="nkzw-card">
      <Error :error="error" />
    </article>
  </main>
  <slot v-else />
</template>
