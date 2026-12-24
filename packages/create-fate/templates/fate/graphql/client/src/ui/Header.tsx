import { Button } from '@nkzw/design';
import Stack from '@nkzw/stack';
import { Link, useRouter } from '@void/react';
import { ChevronLeft, LogIn, LogOut, Search } from 'lucide-react';
import AuthClient from '../user/AuthClient.tsx';
import LocaleSwitcher from './LocaleSwitcher.tsx';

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
        <LocaleSwitcher />
        <Link className="nkzw-button" href="/search">
          <Search aria-hidden size={16} />
          <span className="compact-label">
            <fbt desc="Search button">Search</fbt>
          </span>
        </Link>
        {session ? (
          <Button
            action={async () => {
              await AuthClient.signOut();
            }}
            icon={<LogOut />}
          >
            <span className="compact-label">
              <fbt desc="Logout button">Logout</fbt>
            </span>
          </Button>
        ) : (
          !isPending && (
            <Link className="nkzw-button" href="/login">
              <LogIn aria-hidden size={16} />
              <span className="compact-label">
                <fbt desc="Login button">Login</fbt>
              </span>
            </Link>
          )
        )}
      </Stack>
    </Stack>
  );
}
