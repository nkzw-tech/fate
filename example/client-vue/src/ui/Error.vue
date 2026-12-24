<script setup lang="ts">
defineProps<{ error?: unknown }>();
</script>

<template>
  <div role="alert">
    {{ error instanceof Error ? error.message : 'Something went wrong.' }}
  </div>
</template>
