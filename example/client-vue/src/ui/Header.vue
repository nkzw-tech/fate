<script setup lang="ts">
import { ChevronLeft, LogIn, LogOut, Search } from '@lucide/vue';
import { path, goHomeOrBack, visit } from '../router.ts';
import AuthClient from '../user/AuthClient.ts';
import Button from './Button.vue';

const session = AuthClient.useSession();

const signOut = async () => {
  await AuthClient.signOut();
  await session.value.refetch();
  visit('/');
};
</script>

<template>
  <header class="nkzw-row nkzw-between">
    <a href="/" class="home-link" @click.prevent="goHomeOrBack"
      ><ChevronLeft v-if="path !== '/'" aria-hidden="true" :size="18" /><img
        alt="fate"
        height="36"
        src="/fate-logo.svg"
        width="67"
    /></a>
    <nav class="nkzw-row">
      <Button @click="visit('/search')"
        ><Search :size="16" /><span class="compact-label">Search</span></Button
      >
      <Button v-if="session.data" :action="signOut"
        ><LogOut :size="16" /><span class="compact-label">Logout</span></Button
      >
      <Button v-else-if="!session.isPending" @click="visit('/login')"
        ><LogIn :size="16" /><span class="compact-label">Login</span></Button
      >
    </nav>
  </header>
</template>
