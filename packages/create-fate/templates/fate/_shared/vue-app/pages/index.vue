<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useListView, useRequest } from 'vue-fate';
import { PostView, UserView } from '../src/fateViews.ts';
import Button from '../src/ui/Button.vue';
import PostCard from '../src/ui/PostCard.vue';
import UserCard from '../src/ui/UserCard.vue';

const PostConnectionView = {
  args: { first: 10 },
  items: {
    node: PostView,
  },
  pagination: {
    hasNext: true,
  },
};

// The server-rendered feed is visible while this page awaits its first client request.
const mounted = ref(false);
onMounted(() => {
  mounted.value = true;
});

const request = useRequest({
  posts: { list: PostConnectionView },
  viewer: { view: UserView },
});
const { posts: postsRef, viewer } = await request.ready();
const [posts, loadNext] = useListView(PostConnectionView, postsRef);
</script>

<template>
  <main class="nkzw-stack" data-nkzw-gap="32">
    <div class="feed">
      <div class="intro nkzw-stack">
        <h1>A modern data client for the web.</h1>
      </div>
      <UserCard v-if="viewer" :viewer="viewer" />
    </div>
    <div v-if="posts.length" class="nkzw-stack" data-nkzw-gap="16">
      <h2>Latest posts</h2>
      <div class="nkzw-stack" data-nkzw-gap="16">
        <PostCard v-for="{ node } in posts" :key="node.id" :post="node" />
      </div>
      <div v-if="loadNext" class="nkzw-row center">
        <Button :action="loadNext" :disabled="!mounted" data-variant="quiet"
          >Load more posts</Button
        >
      </div>
    </div>
  </main>
</template>
