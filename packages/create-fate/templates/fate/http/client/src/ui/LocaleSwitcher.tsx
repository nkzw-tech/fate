import { Select } from '@nkzw/design';
import { useLocaleContext } from 'fbtee';
import { startTransition } from 'react';
import AvailableLanguages from '../lib/AvailableLanguages.tsx';

export default function LocaleSwitcher() {
  const { locale, localeChangeIsPending, setLocale } = useLocaleContext();
  return (
    <label>
      <span className="visually-hidden">
        <fbt desc="Locale switcher button">Change Language</fbt>
      </span>
      <Select
        disabled={localeChangeIsPending}
        onChange={(nextLocale) => {
          try {
            localStorage.setItem('fbtee:locale', nextLocale);
          } catch {
            // Changing the language still works without browser storage.
          }
          startTransition(() => setLocale(nextLocale));
        }}
        value={locale}
      >
        {[...AvailableLanguages].map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </Select>
    </label>
  );
}
