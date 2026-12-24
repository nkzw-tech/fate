<script setup lang="ts">
import { useParams } from '@void/vue';
import { useRequest } from 'vue-fate';
import { PostView } from '../../src/fateViews.ts';
import PostCard from '../../src/ui/PostCard.vue';

const params = useParams<'/post/[id]'>();
const id = params.id;

if (!id) {
  throw new Error('fate: Post ID is required.');
}

const { post } = await useRequest({
  post: { id, view: PostView },
}).ready();
</script>

<template>
  <main class="nkzw-stack" data-nkzw-gap="16">
    <PostCard :post="post" />
  </main>
</template>
