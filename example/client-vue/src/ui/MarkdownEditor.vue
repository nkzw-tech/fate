<script setup lang="ts">
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { watch } from 'vue';

const props = defineProps<{ disabled: boolean; label: string; placeholder: string }>();
const emit = defineEmits<{ submit: [] }>();
const value = defineModel<string>({ required: true });

const editor = useEditor({
  content: value.value,
  contentType: 'markdown',
  editable: !props.disabled,
  editorProps: {
    attributes: {
      'aria-label': props.label,
      'aria-multiline': 'true',
      class: 'nkzw-markdown-content',
      role: 'textbox',
    },
    handleKeyDown(_, event) {
      if (
        !props.disabled &&
        !event.isComposing &&
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey)
      ) {
        emit('submit');
        return true;
      }
      return false;
    },
  },
  extensions: [StarterKit.configure({ link: { openOnClick: false } }), Markdown],
  onUpdate({ editor }) {
    value.value = editor.isEmpty ? '' : editor.getMarkdown();
  },
});

watch(
  () => props.disabled,
  (disabled) => editor.value?.setEditable(!disabled, false),
);
watch(value, (text) => {
  if (editor.value && text !== editor.value.getMarkdown()) {
    editor.value.commands.setContent(text, { contentType: 'markdown', emitUpdate: false });
  }
});
</script>

<template>
  <div class="nkzw-form-field">
    <span class="nkzw-label">{{ label }}</span>
    <EditorContent
      class="nkzw-markdown-editor"
      :editor="editor"
      :data-placeholder="!value ? placeholder : undefined"
    />
  </div>
</template>
