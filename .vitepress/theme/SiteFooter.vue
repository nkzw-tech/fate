<script setup lang="ts">
import { useData } from 'vitepress';
import { useLayout } from 'vitepress/theme-without-fonts';

const { frontmatter, theme } = useData();
const { hasSidebar } = useLayout();
</script>

<template>
  <footer
    v-if="frontmatter.footer !== false"
    class="nkzw-footer"
    :class="{ 'has-sidebar': hasSidebar }"
    data-nkzw-layout="inline"
  >
    <div class="nkzw-site-row">
      <div class="nkzw-site-brand">
        <a class="nkzw-nakazawa" href="https://nakazawa.tech">
          <span class="nkzw-holo" data-mode="hover" data-nkzw-holo="opal"
            >Nakazawa Tech<span aria-hidden="true">Nakazawa Tech</span></span
          >
        </a>
      </div>
      <nav aria-label="Footer" class="nkzw-site-links">
        <div>
          <template v-for="item in theme.nav" :key="item.text">
            <a v-if="item.link && item.link !== '/'" :href="item.link">{{ item.text }}</a>
          </template>
          <a href="https://github.com/nkzw-tech/fate/releases">Releases</a>
          <a href="https://twitter.com/cnakazawa">X / Twitter</a>
        </div>
      </nav>
      <a aria-label="GitHub" class="nkzw-site-github" href="https://github.com/nkzw-tech/fate" />
      <div class="nkzw-site-credit">{{ theme.footer.message }} · {{ theme.footer.copyright }}</div>
    </div>
  </footer>
</template>
