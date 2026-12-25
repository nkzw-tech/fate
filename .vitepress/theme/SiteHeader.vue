<script setup lang="ts">
import { useData, useRoute } from 'vitepress';
import VPNavMenuGroup from 'vitepress/dist/client/theme-default/components/VPNavMenuGroup.vue';
import VPSwitchAppearance from 'vitepress/dist/client/theme-default/components/VPSwitchAppearance.vue';
import { VPImage, VPNavBarSearch } from 'vitepress/theme-without-fonts';
import { onMounted, onUnmounted, ref, useId, watch } from 'vue';

const { frontmatter, page, theme } = useData();
const route = useRoute();
const id = useId();
const menu = ref<HTMLButtonElement>();
const navigation = ref<HTMLElement>();
const open = ref(false);

function dismiss(event: Event) {
  const path = event.composedPath();
  if (
    open.value &&
    menu.value &&
    navigation.value &&
    !path.includes(menu.value) &&
    !path.includes(navigation.value)
  ) {
    open.value = false;
  }
}

function toggle() {
  menu.value?.focus({ preventScroll: true });
  open.value = !open.value;
}

function close() {
  if (open.value) {
    open.value = false;
    menu.value?.focus();
  }
}

watch(page, () => {
  open.value = false;
});
onMounted(() => {
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', dismiss);
  document.removeEventListener('focusin', dismiss);
});
</script>

<template>
  <header
    v-if="frontmatter.navbar !== false"
    class="nkzw-header"
    data-nkzw-align="center"
    @keydown.esc="close"
  >
    <div class="nkzw-site-row">
      <div class="nkzw-site-brand">
        <a href="/"><VPImage :image="theme.logo" /></a>
      </div>
      <button
        ref="menu"
        :aria-controls="id"
        :aria-expanded="open"
        aria-label="Site menu"
        class="nkzw-site-menu"
        type="button"
        @click="toggle"
      />
      <nav :id="id" ref="navigation" aria-label="Main" class="nkzw-site-links">
        <template v-for="item in theme.nav" :key="item.text">
          <a
            v-if="item.link"
            :aria-current="route.path === item.link ? 'page' : undefined"
            :href="item.link"
            @click="open = false"
            >{{ item.text }}</a
          >
          <template v-else-if="frontmatter.layout !== 'home'">
            <a
              v-for="entry in item.items"
              :key="entry.link"
              class="version-link"
              :href="entry.link"
              @click="open = false"
              >{{ entry.text }}</a
            >
          </template>
        </template>
      </nav>
      <div class="nkzw-site-actions">
        <template v-if="frontmatter.layout !== 'home'">
          <VPNavBarSearch />
          <VPSwitchAppearance />
        </template>
        <template v-for="item in theme.nav" :key="item.text">
          <VPNavMenuGroup v-if="item.items" :item="item" />
        </template>
        <a aria-label="GitHub" class="nkzw-site-github" href="https://github.com/nkzw-tech/fate" />
      </div>
    </div>
  </header>
</template>
