<script setup lang="ts" generic="Result">
import { ref } from 'vue';
const props = withDefaults(
  defineProps<{
    action?: () => Promise<Result> | Result;
    disabled?: boolean;
    type?: 'button' | 'submit';
  }>(),
  { type: 'button' },
);
const isPending = ref(false);
const onClick = async () => {
  if (!props.action || isPending.value || props.disabled) {
    return;
  }

  isPending.value = true;
  try {
    await props.action();
  } finally {
    isPending.value = false;
  }
};
</script>

<template>
  <button
    class="nkzw-button"
    :aria-busy="isPending"
    :disabled="disabled || isPending"
    :type="type"
    @click="onClick"
  >
    <slot />
  </button>
</template>
