<script setup lang="ts">
import '../src/App.css';
/* __TRANSPORT_IMPORT__ */
import { computed } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
/* __LOCAL_CLIENT_IMPORT__ */
import ErrorBoundary from '../src/ui/ErrorBoundary.vue';
import Header from '../src/ui/Header.vue';
import Thinking from '../src/ui/Thinking.vue';

/* __SHARED_DATA__ */
const fate = computed(() => {
  return createFateClient(__CREATE_FATE_OPTIONS__);
});
</script>

<template>
  <div class="app" data-nkzw="auto">
    <div class="nkzw-page" data-nkzw-width="wide">
      <Header />
      <FateClient :client="fate">
        <ErrorBoundary>
          <Suspense timeout="0">
            <slot />
            <template #fallback>
              <Thinking />
            </template>
          </Suspense>
        </ErrorBoundary>
      </FateClient>
    </div>
  </div>
</template>
