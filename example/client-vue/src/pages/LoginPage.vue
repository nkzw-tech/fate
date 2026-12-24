<script setup lang="ts">
import { ExternalLinkIcon } from '@lucide/vue';
import { onMounted, ref } from 'vue';
import { visit } from '../router.ts';
import Button from '../ui/Button.vue';
import AuthClient from '../user/AuthClient.ts';

const isDevelopment = import.meta.env.DEV;
const email = ref('');
const password = ref('');
const session = AuthClient.useSession();

const signIn = async () => {
  await AuthClient.signIn.email(
    {
      email: email.value,
      password: password.value,
    },
    {
      onError: () => {},
      onRequest: () => {},
      onSuccess: async () => {
        await session.value.refetch();
        visit('/', { replace: true });
      },
    },
  );
};

onMounted(() => {
  if (session.value.data) {
    visit('/', { replace: true });
  }
});
</script>

<template>
  <main class="nkzw-stack" data-nkzw-gap="16" v-if="!session.data">
    <div class="nkzw-stack" data-nkzw-gap="16">
      <h2>Sign in</h2>
      <div class="nkzw-row" data-nkzw-gap="32">
        <article class="nkzw-card login">
          <form class="nkzw-stack" data-nkzw-gap="12" @submit.prevent="signIn">
            <label class="nkzw-form-field"
              ><span class="nkzw-label">Email</span
              ><input
                class="nkzw-input"
                v-model="email"
                name="email"
                required
                autocomplete="email"
                type="email"
            /></label>
            <label class="nkzw-form-field"
              ><span class="nkzw-label">Password</span
              ><input
                class="nkzw-input"
                v-model="password"
                name="password"
                required
                autocomplete="current-password"
                type="password"
            /></label>
            <div>
              <Button type="submit">Sign in</Button>
            </div>
          </form>
        </article>
        <article v-if="isDevelopment" class="nkzw-card login">
          <p>
            Try one of the
            <a
              class="nkzw-row"
              data-nkzw-gap="4"
              href="https://github.com/nkzw-tech/fate/blob/main/example/seedData.ts#L1"
              rel="noreferrer"
              target="_blank"
            >
              example accounts
              <ExternalLinkIcon :size="16" />
            </a>
            in the seed data.
          </p>
        </article>
      </div>
    </div>
  </main>
</template>
