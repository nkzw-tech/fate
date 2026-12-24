import { Button, Notice } from '@nkzw/design';
import { VStack } from '@nkzw/stack';
export default function Error({ error }: { error: unknown }) {
  return (
    <Notice title="Error" tone="danger">
      <VStack gap={12}>
        <code>{String(error)}</code>
        <div>
          <Button action={() => window.location.reload()}>
            <fbt desc="Try again button">Try again</fbt>
          </Button>
        </div>
      </VStack>
    </Notice>
  );
}
