<script setup lang="ts">
import { defineComponent, h, type PropType } from 'vue';
import type { ViewRef } from 'vue-fate';
import { useListView, useView } from 'vue-fate';
import { CategoryPosts, CategoryPostView, CategoryView, UserView } from '../fateViews.ts';
import Button from './Button.vue';
import Link from './Link.vue';
import TagBadge from './TagBadge.vue';

const props = defineProps<{
  category: ViewRef<'Category'>;
}>();

const category = useView(CategoryView, () => props.category);
const [posts, loadNext] = useListView(CategoryPosts, () => category.value?.posts);

const CategoryPost = defineComponent({
  name: 'CategoryPost',
  props: {
    post: {
      required: true,
      type: Object as PropType<ViewRef<'Post'>>,
    },
  },
  setup(props) {
    const post = useView(CategoryPostView, () => props.post);
    const author = useView(UserView, () => post.value?.author ?? null);

    return () =>
      post.value
        ? h('div', { class: 'nkzw-stack', key: post.value.id }, [
            h('div', { class: 'nkzw-row nkzw-between' }, [
              h(
                Link,
                { to: `/post/${post.value.id}` },
                {
                  default: () =>
                    h(
                      'span',
                      {
                        class: 'nkzw-link',
                      },
                      post.value?.title,
                    ),
                },
              ),
              h('span', { class: 'muted' }, `${post.value.likes} likes`),
            ]),
            h('div', { class: 'nkzw-row' }, [
              h(
                'span',
                { class: 'muted' },
                author.value?.name ? `by ${author.value.name}` : 'By an anonymous collaborator',
              ),
              ...(post.value.tags?.items ?? []).map(({ node }) =>
                h(TagBadge, { key: node.id, tag: node }),
              ),
            ]),
          ])
        : null;
  },
});
</script>

<template>
  <article class="nkzw-card" v-if="category" :key="category.id">
    <div class="nkzw-stack" data-nkzw-gap="12">
      <div class="nkzw-row nkzw-between" data-nkzw-gap="12">
        <div>
          <Link :to="`/category/${category.id}`">
            <h3>{{ category.name }}</h3>
          </Link>
          <p class="muted">{{ category.description }}</p>
        </div>
        <span class="nkzw-badge">{{ category.postCount }} posts</span>
      </div>
      <div class="nkzw-stack" data-nkzw-gap="12">
        <CategoryPost v-for="{ node } in posts" :key="node.id" :post="node" />
      </div>
      <Button v-if="loadNext" data-variant="quiet" :action="loadNext">Load more posts</Button>
    </div>
  </article>
</template>
