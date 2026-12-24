<script setup lang="ts">
import { ref } from 'vue';
import { useFateClient, useRequest, useView } from 'vue-fate';
import { WorkspaceView } from '../src/state.ts';

const fate = useFateClient();
const request = useRequest({ workspace: { view: WorkspaceView } });
const state = useView(WorkspaceView, () => request.data.value?.workspace);
const title = ref('');
const pending = ref(false);
const errorMessage = ref('');
await request.ready();
await state.ready();

const run = async (mutate: () => Promise<{ error?: Error }>) => {
  pending.value = true;
  errorMessage.value = '';
  try {
    const result = await mutate();
    if (result.error) {
      errorMessage.value = result.error.message;
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    pending.value = false;
  }
};

const add = () => {
  if (title.value.trim()) {
    void run(async () => {
      const result = await fate.mutations.task.add({ input: { title: title.value } });
      if (!result.error) {
        title.value = '';
      }
      return result;
    });
  }
};
</script>

<template>
  <div class="nkzw-row nkzw-between">
    <h1>Tasks</h1>
    <span class="nkzw-badge">{{ state?.progress }}</span>
  </div>
  <form @submit.prevent="add">
    <input
      class="nkzw-input"
      :disabled="pending"
      placeholder="Add a task"
      v-model="title"
      aria-label="Task title"
      required
    />
    <button class="nkzw-button" :disabled="pending || !title.trim()" type="submit">Add task</button>
  </form>
  <p v-if="errorMessage" role="alert">{{ errorMessage }}</p>
  <ul>
    <li v-for="task in state?.tasks" :key="task.id">
      <label class="nkzw-checkbox">
        <input
          :checked="task.done"
          :disabled="pending"
          type="checkbox"
          @change="run(() => fate.mutations.task.toggle({ input: { id: task.id } }))"
        />
        <span>{{ task.title }}</span>
      </label>
      <button
        class="nkzw-button"
        data-variant="quiet"
        :aria-label="`Remove ${task.title}`"
        :disabled="pending"
        type="button"
        @click="run(() => fate.mutations.task.remove({ input: { id: task.id } }))"
      >
        Remove
      </button>
    </li>
  </ul>
</template>
