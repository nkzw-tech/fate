<script setup lang="ts">
import '@nkzw/design/apollo.css';
import '../src/style.css';
import { Link } from '@void/vue';
import { onErrorCaptured, ref } from 'vue';
import { FateClient } from 'vue-fate';
import { getTaskClient } from '../src/lib/taskClient.ts';

const client = getTaskClient();
const error = ref('');
onErrorCaptured((cause) => {
  error.value = String(cause);
  return false;
});
</script>

<template>
  <div data-nkzw="auto">
    <div class="nkzw-page" data-nkzw-width="reading">
      <nav class="nkzw-row" aria-label="Main navigation">
        <img alt="fate" height="36" src="/fate-logo.svg" width="67" />
        <Link class="nkzw-button" href="/">Tasks</Link>
        <Link class="nkzw-button" href="/about">About</Link>
      </nav>
      <main class="nkzw-panel">
        <p v-if="error" role="alert">{{ error }}</p>
        <FateClient v-else :client="client">
          <Suspense>
            <slot />
            <template #fallback><p>Restoring tasks…</p></template>
          </Suspense>
        </FateClient>
      </main>
    </div>
  </div>
</template>
