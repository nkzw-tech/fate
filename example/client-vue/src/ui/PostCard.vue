<script setup lang="ts">
import type { Comment as InlineComment } from '@nkzw/fate-server/src/trpc/router.ts';
import { computed, ref } from 'vue';
import type { ViewRef } from 'vue-fate';
import { temporaryId, useFateClient, useLiveListView, useLiveView, useView, view } from 'vue-fate';
import {
  CategorySummaryView,
  CommentConnectionView,
  CommentView,
  PostView,
  UserView,
} from '../fateViews.ts';
import AuthClient from '../user/AuthClient.ts';
import Button from './Button.vue';
import CommentCard from './CommentCard.vue';
import Link from './Link.vue';
import TagBadge from './TagBadge.vue';

const props = defineProps<{
  detail?: boolean;
  post: ViewRef<'Post'>;
}>();

const fate = useFateClient();
const session = AuthClient.useSession();
const post = useLiveView(PostView, () => props.post);
const author = useView(UserView, () => post.value?.author ?? null);
const category = useView(CategorySummaryView, () => post.value?.category ?? null);
const [comments, loadNextComments] = useLiveListView(
  CommentConnectionView,
  () => post.value?.comments,
);
const commentText = ref('');
const commentError = ref<unknown>(null);
const commenting = ref(false);
const liking = ref(false);
const unliking = ref(false);
const likeError = ref<unknown>(null);

const tags = computed(() => post.value?.tags?.items ?? []);
const commentingIsDisabled = computed(
  () => commenting.value || commentText.value.trim().length === 0,
);

// Live updates can already include our like before its response arrives.
const optimisticLikes = (delta: number) => {
  const likes = fate.peekView(PostView, props.post)?.data.likes;
  return likes === undefined ? undefined : { likes: Math.max(0, likes + delta) };
};

const like = async (options?: { error?: 'boundary' | 'callSite'; slow?: boolean }) => {
  if (!post.value) {
    return;
  }

  liking.value = true;
  likeError.value = null;
  try {
    const { error } = await fate.mutations.post.like({
      input: { id: post.value.id, ...options },
      optimistic: optimisticLikes(1),
      view: PostView,
    });
    if (error) {
      likeError.value = error;
      window.setTimeout(() => {
        if (likeError.value === error) {
          likeError.value = null;
        }
      }, 3000);
    }
  } finally {
    liking.value = false;
  }
};

const unlike = async () => {
  if (!post.value) {
    return;
  }

  unliking.value = true;
  try {
    await fate.mutations.post.unlike({
      input: { id: post.value.id },
      optimistic: optimisticLikes(-1),
      view: PostView,
    });
  } finally {
    unliking.value = false;
  }
};

const addComment = async () => {
  if (!post.value || commentingIsDisabled.value) {
    return;
  }

  const content = commentText.value.trim();
  const user = session.value.data?.user;
  commenting.value = true;
  commentError.value = null;

  try {
    const { error } = await fate.mutations.comment.add({
      input: { content, postId: post.value.id },
      insert: { into: post.value.comments, position: 'after' },
      optimistic: {
        author: user ? { id: user.id, name: user.name } : null,
        content,
        id: temporaryId(),
        post: { commentCount: post.value.commentCount + 1, id: post.value.id },
      },
      view: view<InlineComment>()({
        ...CommentView,
        post: { commentCount: true },
      }),
    });

    if (error) {
      commentError.value = error;
    } else {
      commentText.value = '';
    }
  } catch (error) {
    commentError.value = error;
  } finally {
    commenting.value = false;
  }
};

const maybeSubmitComment = (event: KeyboardEvent) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    void addComment();
  }
};
</script>

<template>
  <article class="nkzw-card" v-if="post">
    <div class="nkzw-stack" data-nkzw-gap="16">
      <div class="nkzw-row nkzw-between" data-nkzw-gap="16">
        <div class="nkzw-stack" data-nkzw-gap="8">
          <Link :to="`/post/${post.id}`">
            <h3>{{ post.title }}</h3>
          </Link>
          <div class="nkzw-row" data-nkzw-gap="8">
            <Link v-if="category" :to="`/category/${category.id}`">
              <span class="nkzw-badge">
                {{ category.name }}
              </span>
            </Link>
            <div v-if="tags.length" class="nkzw-row" data-nkzw-gap="8">
              <TagBadge v-for="{ node } in tags" :key="node.id" :tag="node" />
            </div>
          </div>
        </div>
        <div class="nkzw-row" data-nkzw-gap="12">
          <div class="nkzw-row" data-nkzw-gap="8">
            <span>👍</span>
            <span>{{ post.likes }} {{ post.likes === 1 ? 'like' : 'likes' }}</span>
          </div>
          <Button :disabled="liking" data-size="small" :action="() => like()">Like</Button>
          <Button
            v-if="detail"
            :disabled="liking"
            data-size="small"
            :action="() => like({ slow: true })"
          >
            Like (Slow)
          </Button>
          <Button
            v-if="detail"
            :data-tone="likeError ? 'danger' : undefined"
            style="width: 144px"
            :disabled="liking"
            data-size="small"
            :action="() => like({ error: 'callSite' })"
          >
            {{ likeError ? 'Oops, try again!' : 'Like (Error)' }}
          </Button>
          <Button
            v-if="detail"
            :disabled="liking"
            data-size="small"
            :action="() => like({ error: 'boundary' })"
          >
            Like (Network Error)
          </Button>
          <Button
            v-if="detail"
            data-size="small"
            :action="
              () =>
                fate.mutations.post.like({
                  input: { id: post.id },
                  optimistic: optimisticLikes(1),
                  view: PostView,
                })
            "
          >
            Like (Many)
          </Button>
          <Button :disabled="unliking || post.likes === 0" data-size="small" :action="unlike">
            Unlike
          </Button>
        </div>
      </div>
      <p class="post-body">{{ post.content }}</p>
      <p class="muted">- {{ author?.name ?? 'Unknown author' }}</p>
      <div class="nkzw-stack" data-nkzw-gap="16">
        <h4>{{ post.commentCount }} {{ post.commentCount === 1 ? 'Comment' : 'Comments' }}</h4>
        <div v-if="comments.length" class="nkzw-stack" data-nkzw-gap="12">
          <CommentCard
            v-for="{ node } in comments"
            :key="node.id"
            :comment="node"
            :post="{ commentCount: post.commentCount, id: post.id, title: post.title }"
          />
          <Button v-if="loadNextComments" data-variant="quiet" :action="loadNextComments">
            Load more comments
          </Button>
        </div>
        <form class="nkzw-stack" data-nkzw-gap="16" @submit.prevent="addComment">
          <span>Add a comment</span>
          <textarea
            v-model="commentText"
            class="nkzw-input nkzw-textarea"
            :disabled="commenting"
            :placeholder="
              session.data?.user.name
                ? `Share your thoughts, ${session.data.user.name}!`
                : 'Share your thoughts...'
            "
            @keydown="maybeSubmitComment"
          />
          <p v-if="commentError" role="alert">
            {{
              commentError instanceof Error
                ? commentError.message
                : 'Something went wrong. Please try again.'
            }}
          </p>
          <div class="nkzw-row end" data-nkzw-gap="8">
            <Button :disabled="commentingIsDisabled" data-size="small" type="submit">
              Post comment
            </Button>
          </div>
        </form>
      </div>
    </div>
  </article>
</template>
