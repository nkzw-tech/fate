<script setup lang="ts">
import { ref } from 'vue';
import type { ViewRef } from 'vue-fate';
import { useListView, useRequest } from 'vue-fate';
import { CategoryView, EventView, PostView, UserCardView } from '../fateViews.ts';
import Button from '../ui/Button.vue';
import CategoryCard from '../ui/CategoryCard.vue';
import CreatePost from '../ui/CreatePost.vue';
import EventCard from '../ui/EventCard.vue';
import Link from '../ui/Link.vue';
import PostCard from '../ui/PostCard.vue';
import UserCard from '../ui/UserCard.vue';
import AuthClient from '../user/AuthClient.ts';

const PostConnectionView = {
  args: { first: 3 },
  items: {
    node: PostView,
  },
  pagination: {
    hasNext: true,
  },
};

const session = AuthClient.useSession();
const user = session.value.data?.user;
const showPostEditor = ref(false);
const request = useRequest({
  categories: { list: CategoryView },
  events: { list: EventView },
  posts: { list: PostConnectionView },
  viewer: { view: UserCardView },
});
const { categories, events, posts: postsRef, viewer } = await request.ready();
const [posts, loadNext] = useListView(PostConnectionView, postsRef);
</script>

<template>
  <main class="nkzw-stack" data-nkzw-gap="32">
    <div class="feed">
      <div class="intro nkzw-stack">
        <h1>A modern data client for the web.</h1>
        <div class="nkzw-row" data-nkzw-gap="12">
          <template v-if="!user">
            <Link class="nkzw-button" to="/login">Login</Link>
            <span class="muted">Sign in to post comments.</span>
          </template>
        </div>
      </div>
      <UserCard v-if="viewer" :viewer="viewer" />
    </div>
    <div class="feed">
      <div v-if="posts.length || viewer" class="nkzw-stack" data-nkzw-gap="16">
        <div class="nkzw-row nkzw-between" data-nkzw-gap="16">
          <h2>Latest posts</h2>
          <div>
            <button
              v-if="viewer"
              class="nkzw-button"
              aria-label="Create post"
              :aria-expanded="showPostEditor"
              @click="showPostEditor = !showPostEditor"
            >
              {{ showPostEditor ? '-' : '+' }}
            </button>
          </div>
        </div>
        <div class="nkzw-stack" data-nkzw-gap="32">
          <CreatePost v-if="showPostEditor" :user="viewer as ViewRef<'User'> | null" />
          <PostCard v-for="{ node } in posts" :key="node.id" :post="node" />
          <div v-if="loadNext" class="nkzw-row center">
            <Button data-variant="quiet" :action="loadNext">Load more posts</Button>
          </div>
        </div>
      </div>
      <div class="nkzw-stack" data-nkzw-gap="24">
        <div v-if="categories.length" class="nkzw-stack" data-nkzw-gap="16">
          <h2>Explore by theme</h2>
          <div class="nkzw-stack" data-nkzw-gap="24">
            <CategoryCard v-for="category in categories" :key="category.id" :category="category" />
          </div>
        </div>
        <div v-if="events.length" class="nkzw-stack" data-nkzw-gap="16">
          <h2>Events</h2>
          <div class="nkzw-stack" data-nkzw-gap="24">
            <EventCard v-for="event in events" :key="event.id" :event="event" />
          </div>
        </div>
      </div>
    </div>
  </main>
</template>
