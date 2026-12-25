<script setup lang="ts">
import { X } from '@lucide/vue';
import type { Comment } from '@nkzw/fate-server/src/trpc/views.ts';
import type { ViewRef } from 'vue-fate';
import { useFateClient, useView, view } from 'vue-fate';
import { CommentView } from '../fateViews.ts';
import Button from './Button.vue';
import Link from './Link.vue';
import Markdown from './Markdown.vue';

const props = defineProps<{
  comment: ViewRef<'Comment'>;
  link?: boolean;
  post: { commentCount: number; id: string; title: string };
}>();

const fate = useFateClient();
const comment = useView(CommentView, () => props.comment);

const deleteComment = async () => {
  if (!comment.value) {
    return;
  }

  await fate.mutations.comment.delete({
    delete: true,
    input: { id: comment.value.id },
    optimistic: {
      post: { commentCount: props.post.commentCount - 1, id: props.post.id },
    },
    view: view<Comment>()({
      id: true,
      post: { commentCount: true },
    }),
  });
};
</script>

<template>
  <div v-if="comment" class="nkzw-panel comment">
    <div class="nkzw-row nkzw-between" data-nkzw-gap="16">
      <p>
        {{ comment.author?.name ?? 'Anonymous' }}
      </p>
      <Button
        data-size="small"
        data-variant="quiet"
        aria-label="Delete comment"
        :action="deleteComment"
      >
        <X :size="14" />
      </Button>
    </div>
    <Markdown :content="comment.content" />
    <Link v-if="link" :to="`/post/${post.id}`">
      {{ post.title }}
    </Link>
  </div>
</template>
