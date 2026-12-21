import { El_Messiri, IBM_Plex_Sans_Arabic } from 'next/font/google';

// Display face: poster-style Arabic + Latin, used for headlines, dates and prices.
export const displayFont = El_Messiri({
  subsets: ['arabic', 'latin'],
  weight: ['500', '600', '700'],
  variable: '--hp-font-display',
  display: 'swap',
});

// Body face: a calm sans that covers Arabic and Latin.
export const bodyFont = IBM_Plex_Sans_Arabic({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600'],
  variable: '--hp-font-body',
  display: 'swap',
});
