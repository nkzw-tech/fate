import { VStack } from '@nkzw/stack';
import { useParams } from '@void/react';
import { useRequest } from 'react-fate';
import CategoryCard, { CategoryView } from '../../src/ui/CategoryCard.tsx';

export default function CategoryPage() {
  const { id } = useParams<'/category/[id]'>();

  if (!id) {
    throw new Error('fate: Category ID is required.');
  }

  const { category } = useRequest(
    { category: { id, view: CategoryView } },
    { mode: 'stale-while-revalidate' },
  );

  return (
    <VStack as="main" gap={32}>
      <CategoryCard category={category} detail />
    </VStack>
  );
}
