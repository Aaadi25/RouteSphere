import type { Config } from 'tailwindcss';
// RouteSphere theme: one primary colour (teal) with a matching soft background. Every page inherits it via the shared shell.
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: { extend: {
    colors: { brand: { 50: '#f0fdfa', 100: '#ccfbf1', 200: '#99f6e4', 300: '#5eead4', 400: '#2dd4bf', 500: '#14b8a6', 600: '#0d9488', 700: '#0f766e', 800: '#115e59', 900: '#134e4a' } },
    fontFamily: { sans: ['Inter', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'] },
  } },
  plugins: [],
} satisfies Config;
