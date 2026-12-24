import { Badge } from '@nkzw/design';
import { useView, view, ViewRef } from 'react-fate';
import { Tag } from '../fate/server.ts';

export const TagView = view<Tag>()({
  description: true,
  id: true,
  name: true,
});

export default function TagBadge({ tag: tagRef }: { tag: ViewRef<'Tag'> }) {
  const tag = useView(TagView, tagRef);

  if (!tag) {
    return null;
  }

  return <Badge>#{tag.name}</Badge>;
}
