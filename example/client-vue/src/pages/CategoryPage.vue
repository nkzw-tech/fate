<script setup lang="ts">
import { useRequest } from 'vue-fate';
import { CategoryView } from '../fateViews.ts';
import { route } from '../router.ts';
import CategoryCard from '../ui/CategoryCard.vue';

if (route.value.name !== 'category') {
  throw new Error('fate: Category ID is required.');
}

const { category } = await useRequest(
  { category: { id: route.value.params.id, view: CategoryView } },
  { mode: 'stale-while-revalidate' },
).ready();
</script>

<template>
  <main class="nkzw-stack" data-nkzw-gap="16">
    <CategoryCard detail :category="category" />
  </main>
</template>
