<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ViewRef } from 'vue-fate';
import { temporaryId, useFateClient, useView } from 'vue-fate';
import { PostView, UserCardView } from '../fateViews.ts';
import Button from './Button.vue';
import MarkdownEditor from './MarkdownEditor.vue';

const props = defineProps<{
  user: ViewRef<'User'> | null;
}>();

const fate = useFateClient();
const user = useView(UserCardView, () => props.user);
const contentValue = ref('');
const titleValue = ref('');
const missingOptimisticContent = ref(false);
const missingMutationSelection = ref(false);
const isPending = ref(false);
const error = ref('');

const postingIsDisabled = computed(
  () =>
    isPending.value ||
    titleValue.value.trim().length === 0 ||
    contentValue.value.trim().length === 0,
);

const submit = async () => {
  const content = contentValue.value.trim();
  const title = titleValue.value.trim();

  if (!content || !title || !user.value || postingIsDisabled.value) {
    return;
  }

  isPending.value = true;
  try {
    error.value = '';
    const result = await fate.mutations.post.add({
      input: { content, title },
      insert: 'before',
      optimistic: missingOptimisticContent.value
        ? {
            author: user.value,
            comments: [],
            id: temporaryId(),
            title,
          }
        : {
            author: user.value,
            commentCount: 0,
            comments: [],
            content,
            id: temporaryId(),
            likes: 0,
            title,
          },
      ...(missingMutationSelection.value ? null : { view: PostView }),
    });

    if (result.error) {
      error.value = result.error.message;
      return;
    }
    contentValue.value = '';
    titleValue.value = '';
  } finally {
    isPending.value = false;
  }
};

const maybeSubmitPost = (event: KeyboardEvent) => {
  if (!event.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void submit();
  }
};
</script>

<template>
  <article class="nkzw-card">
    <form class="nkzw-stack" data-nkzw-gap="16" @submit.prevent="submit">
      <h3>Create a post</h3>
      <input
        class="nkzw-input"
        v-model="titleValue"
        :disabled="isPending"
        maxlength="200"
        placeholder="Post Title"
        @keydown="maybeSubmitPost"
      />
      <MarkdownEditor
        v-model="contentValue"
        class="post-editor"
        :disabled="isPending"
        label="Content"
        placeholder="Share your thoughts about fate..."
        @submit="submit"
      />
      <div class="nkzw-row nkzw-between" data-nkzw-gap="16">
        <span>Mutation debug options</span>
        <label class="nkzw-checkbox">
          <input v-model="missingMutationSelection" :disabled="isPending" type="checkbox" /><span
            >Missing mutation selection</span
          ></label
        >
        <label class="nkzw-checkbox">
          <input v-model="missingOptimisticContent" :disabled="isPending" type="checkbox" /><span
            >Missing optimistic content</span
          ></label
        >
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="nkzw-row end" data-nkzw-gap="16">
        <Button :disabled="postingIsDisabled" data-size="small" type="submit"> Create post </Button>
      </div>
    </form>
  </article>
</template>
