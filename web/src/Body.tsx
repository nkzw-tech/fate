import { CodeBlock } from '@nkzw/design/code-block';
import { Markdown } from '@nkzw/design/markdown';

function Examples({ source }: { source: string }) {
  const [first, ...rest] = Array.from(
    source.matchAll(/^```(\w+) \[([^\]]+)\]\n([^]*?)\n^```$/gm),
    ([, language, name, code]) => ({ code, language, name }),
  );
  if (!first) {
    throw new Error('Missing named examples in code group');
  }
  return <CodeBlock files={[first, ...rest]} />;
}

export default function Body({ source }: { source: string }) {
  return source
    .split(
      /((?:^```\w+ \[[^\]]+\]\n[^]*?\n^```$(?:\n\n)?)+|^<p align="center">[^]*?^<\/p>$|^!\[.*?\]\(\/.*?\.svg\)$|^<span id="[^"]+"><\/span>$)/gm,
    )
    .map((part, i) => {
      const text = part.trim();
      if (!text) {
        return null;
      }
      if (/^```\w+ \[/.test(text)) {
        return <Examples key={i} source={text} />;
      }
      if (text.startsWith('<span id=')) {
        return <span id={text.split('"')[1]} key={i} />;
      }
      const image =
        /^<p align="center">\s*<img alt="([^"]+)" src="\/public\/([^#]+)#/.exec(text) ??
        /^!\[(.*?)\]\(\/(.*?\.svg)\)$/.exec(text);
      if (image) {
        const [, alt, file] = image;
        return (
          <picture key={i}>
            <source
              media="(prefers-color-scheme: dark)"
              srcSet={'/' + file.replace(/\.(svg|png)$/, '-dark.$1')}
            />
            <img alt={alt} src={'/' + file} />
          </picture>
        );
      }
      return <Markdown key={i}>{text}</Markdown>;
    });
}
