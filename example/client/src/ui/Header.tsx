import { Button } from '@nkzw/design';
import Stack from '@nkzw/stack';
import { Link, useRouter } from '@void/react';
import { ChevronLeft, LogIn, LogOut, Search } from 'lucide-react';
import AuthClient from '../user/AuthClient.tsx';

export default function Header() {
  const router = useRouter();
  const pathname = router.path;
  const { data: session, isPending } = AuthClient.useSession();

  return (
    <Stack alignCenter as="header" between gap={12}>
      <Link href="/">
        <Stack alignCenter gap={4}>
          {pathname !== '/' && <ChevronLeft aria-hidden size={18} />}
          <img alt="fate" height={36} src="/fate-logo.svg" width={67} />
        </Stack>
      </Link>
      <Stack alignCenter gap={8}>
        <Link className="nkzw-button" href="/search">
          <Search aria-hidden size={16} />
          <span className="compact-label">Search</span>
        </Link>
        {session ? (
          <Button
            action={async () => {
              await AuthClient.signOut();
            }}
            icon={<LogOut />}
          >
            <span className="compact-label">Logout</span>
          </Button>
        ) : (
          !isPending && (
            <Link className="nkzw-button" href="/login">
              <LogIn aria-hidden size={16} />
              <span className="compact-label">Login</span>
            </Link>
          )
        )}
      </Stack>
    </Stack>
  );
}
