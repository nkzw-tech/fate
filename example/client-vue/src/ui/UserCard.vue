<script setup lang="ts">
import safeParse from '@nkzw/core/safeParse.js';
import { computed, ref, watch } from 'vue';
import type { ViewRef } from 'vue-fate';
import { useFateClient, useView } from 'vue-fate';
import { UserCardView, UserView } from '../fateViews.ts';
import AuthClient from '../user/AuthClient.ts';
import Button from './Button.vue';

const props = defineProps<{
  viewer: ViewRef<'User'>;
}>();

const fate = useFateClient();
const viewer = useView(UserCardView, () => props.viewer);
const name = ref('');
const error = ref<string | null>(null);
const isPending = ref(false);

watch(
  () => viewer.value?.name,
  (nextName) => {
    name.value = nextName ?? '';
  },
  { immediate: true },
);

const trimmedName = computed(() => name.value.trim());
const originalName = computed(() => viewer.value?.name ?? '');
const isSaveDisabled = computed(
  () =>
    !viewer.value?.id ||
    !trimmedName.value ||
    trimmedName.value === originalName.value ||
    isPending.value,
);

const submit = async () => {
  if (!viewer.value?.id || isSaveDisabled.value) {
    return;
  }

  const newName = trimmedName.value;
  name.value = newName;
  isPending.value = true;

  try {
    error.value = null;
    const result = await fate.mutations.user.update({
      input: { name: newName },
      optimistic: {
        id: viewer.value.id,
        name: newName,
      },
      view: UserView,
    });
    if (result.error) {
      error.value = result.error.message;
      return;
    }
    await AuthClient.updateUser({ name: newName });
  } catch (caughtError) {
    error.value =
      (caughtError instanceof Error &&
        caughtError.message &&
        safeParse<Array<{ message: string }>>(caughtError.message)?.[0]?.message) ||
      'Failed to update user name.';
  } finally {
    isPending.value = false;
  }
};
</script>

<template>
  <article class="nkzw-card" v-if="viewer">
    <div class="nkzw-stack nkzw-between" data-nkzw-gap="16">
      <div class="nkzw-stack" data-nkzw-gap="16">
        <h2>Your account</h2>
        <div class="nkzw-row nkzw-between" data-nkzw-gap="16">
          <p class="muted">
            Signed in as {{ viewer.name }}{{ viewer.email ? ` <${viewer.email}>` : '' }}.
          </p>
        </div>
      </div>
      <form class="nkzw-stack" data-nkzw-gap="12" @submit.prevent="submit">
        <h3>Update Name</h3>
        <label class="visually-hidden" for="header-username">Username</label>
        <input
          class="nkzw-input"
          id="header-username"
          v-model="name"
          :aria-describedby="error ? 'header-username-error' : undefined"
          :aria-invalid="error ? 'true' : undefined"
          :disabled="isPending"
          name="name"
          placeholder="Name"
          :title="error ?? undefined"
        />
        <div>
          <Button :disabled="isSaveDisabled" data-size="small" type="submit"> Save </Button>
        </div>
        <span v-if="error" id="header-username-error">{{ error }}</span>
      </form>
    </div>
  </article>
</template>
