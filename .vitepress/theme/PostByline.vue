<template>
  <p class="post-byline">
    <span><slot /></span>
    <span class="author">
      by
      <a href="https://x.com/cnakazawa" target="_blank" rel="noreferrer">
        <img
          alt=""
          src="https://gravatar.com/avatar/77a332a7da779ef594cb6db9970c7b2f?s=128"
          width="20"
          height="20"
        />
        Christoph Nakazawa
      </a>
    </span>
  </p>
</template>

<style scoped>
.post-byline,
.author,
.author a {
  display: flex;
  align-items: center;
  gap: 4px;
}

.post-byline {
  flex-wrap: wrap;
  color: var(--vp-c-text-2);
  font-style: italic;
}

.post-byline img {
  margin: 0;
  border-radius: var(--nkzw-radius);
  corner-shape: var(--nkzw-shape);
}
</style>
