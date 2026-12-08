const c = (name) => `rgb(var(--${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'], mono: ['JetBrains Mono', 'ui-monospace', 'monospace'] },
      colors: {
        background: c('background'),
        foreground: c('foreground'),
        card: c('card'),
        muted: c('muted'),
        'muted-foreground': c('muted-foreground'),
        border: c('border'),
        primary: c('primary'),
        'primary-foreground': c('primary-foreground'),
        accent: c('accent'),
        'accent-foreground': c('accent-foreground'),
        destructive: c('destructive'),
        success: c('success'),
        warning: c('warning'),
        sidebar: c('sidebar'),
        'sidebar-foreground': c('sidebar-foreground'),
      },
      borderRadius: { lg: 'var(--radius)', md: 'calc(var(--radius) - 2px)', sm: 'calc(var(--radius) - 4px)' },
      boxShadow: { card: '0 1px 2px rgb(0 0 0 / 0.04), 0 1px 3px rgb(0 0 0 / 0.06)' },
      keyframes: {
        'fade-in': { from: { opacity: 0, transform: 'translateY(4px)' }, to: { opacity: 1, transform: 'none' } },
        'slide-in': { from: { transform: 'translateX(100%)' }, to: { transform: 'none' } },
      },
      animation: { 'fade-in': 'fade-in .18s ease-out', 'slide-in': 'slide-in .22s ease-out' },
    },
  },
  plugins: [],
};
