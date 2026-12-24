<script setup lang="ts">
export type Project = Readonly<{
  description: string;
  domain: string;
  href: string;
  name: string;
  tone: 'blue' | 'pink' | 'purple';
  type: string;
}>;

defineProps<Project>();
</script>

<template>
  <a class="project-card" :data-nkzw-accent="tone" :href="href">
    <span aria-hidden="true" class="card-surface shader-tile nkzw-card" />
    <div class="card-content nkzw-stack">
      <div class="card-heading nkzw-row nkzw-between">
        <h4 :class="name === 'fate' ? 'fate-name' : undefined">{{ name }}</h4>
        <span aria-hidden="true" class="external-arrow">{{
          href.startsWith('/') ? '→' : '↗'
        }}</span>
      </div>
      <p>{{ description }}</p>
      <div class="card-footer nkzw-row nkzw-between">
        <span>{{ domain }}</span>
        <span class="project-type">{{ type }}</span>
      </div>
    </div>
  </a>
</template>
