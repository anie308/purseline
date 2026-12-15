import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/hanken-grotesk';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Purseline', template: '%s · Purseline' },
  robots: { index: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
