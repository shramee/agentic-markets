import type { Metadata } from 'next';
import { Josefin_Sans, Sen } from 'next/font/google';
import './globals.css';

const josefin = Josefin_Sans({ subsets: ['latin'], weight: ['400', '600', '700'], variable: '--font-josefin' });
const sen = Sen({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-sen' });

export const metadata: Metadata = {
  title: 'MIST Agents · Anonymous treasuries for autonomous agents',
  description: 'Fund unlinkable agent wallets with .eth names from a MIST.cash treasury. Your AI agents spend from them over MCP under hard caps.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${josefin.variable} ${sen.variable}`}>
      <body>{children}</body>
    </html>
  );
}
