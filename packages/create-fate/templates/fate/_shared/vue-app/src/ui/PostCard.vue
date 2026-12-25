<script setup lang="ts">
import type { ViewRef } from 'vue-fate';
import { useView } from 'vue-fate';
import { PostView, UserView } from '../fateViews.ts';
import Link from './Link.vue';

const props = defineProps<{
  post: ViewRef<'Post'>;
}>();

const post = useView(PostView, () => props.post);
const author = useView(UserView, () => post.value?.author ?? null);
</script>

<template>
  <article class="nkzw-card post" v-if="post">
    <div class="nkzw-stack" data-nkzw-gap="8">
      <Link :href="`/post/${post.id}`">
        <h3>{{ post.title }}</h3>
      </Link>
      <p v-if="author" class="muted">By {{ author.name ?? author.username ?? author.id }}</p>
    </div>
  </article>
</template>
