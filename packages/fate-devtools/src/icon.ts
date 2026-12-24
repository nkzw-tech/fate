const icon = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <style>
    @media (prefers-color-scheme: dark) {
      #front stop:first-child { stop-color: #62e5ff }
      #back stop:first-child { stop-color: #bcaaff }
      stop:last-child { stop-color: #797bff }
    }
  </style>
  <linearGradient id="front" x1=".15" x2=".8" y2="1">
    <stop stop-color="#389fff"/>
    <stop offset="1" stop-color="#5444fe"/>
  </linearGradient>
  <linearGradient id="back" x1=".8" x2="0" y2="1">
    <stop stop-color="#9777ff"/>
    <stop offset="1" stop-color="#5444fe"/>
  </linearGradient>
  <path fill="url(#front)" d="M17 95C8 95 4 91 4 85C4 80 8 76 13 76C20 76 22 82 20 89C28 87 31 72 34 58L40 31C44 14 56 4 75 4C86 4 92 9 92 16C92 22 88 26 82 26C74 26 72 20 75 10C65 10 61 19 58 32L51 63C47 82 35 95 17 95Z"/>
  <path fill="#1c26a8" opacity=".48" d="M39 36H57L53 53L37 45Z"/>
  <path fill="url(#back)" d="M21 45L24 35H76L73 45Z"/>
</svg>`)}`;

export default icon;
