import daisyui from "daisyui";

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: [
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        grabbo: {
          blue: {
            50: "#eff6ff",
            100: "#dbeafe",
            200: "#bfdbfe",
            300: "#93c5fd",
            400: "#60a5fa",
            500: "#3b82f6",
            600: "#007aff",
            700: "#0062cc",
            800: "#004d99",
            900: "#003d7a",
          },
          gray: {
            50: "#f8fafc",
            100: "#f1f5f9",
            200: "#e2e8f0",
            300: "#cbd5e1",
            400: "#94a3b8",
            500: "#64748b",
            600: "#475569",
            700: "#334155",
            800: "#1e293b",
            900: "#0f172a",
          },
          mac: {
            surface: "#1c1c1e",
            raised: "#2c2c2e",
            overlay: "#3a3a3c",
            border: "#3c3c43",
            borderLight: "#48484a",
            trafficRed: "#ff5f56",
            trafficYellow: "#ffbd2e",
            trafficGreen: "#27c93f",
            content: "#ffffff",
            secondary: "#ebebf599",
            tertiary: "#ebebf54d",
            gray: "#8e8e93",
            gray2: "#636366",
            gray3: "#48484a",
            gray4: "#3a3a3c",
            gray5: "#2c2c2e",
            gray6: "#1c1c1e",
          },
          accent: {
            teal: "#30d158",
            amber: "#ffd60a",
            rose: "#ff453a",
            orange: "#ff9f0a",
            purple: "#bf5af2",
            pink: "#ff375f",
          },
        },
        border: "rgb(var(--border) / <alpha-value>)",
        surface: "rgb(var(--surface) / <alpha-value>)",
        raised: "rgb(var(--raised) / <alpha-value>)",
        content: "rgb(var(--content) / <alpha-value>)",
        "content-muted": "rgb(var(--content-muted) / <alpha-value>)",
      },
      borderRadius: {
        mac: "5px",
        card: "5px",
        btn: "5px",
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          '"SF Pro Text"',
          '"SF Pro Display"',
          "Inter",
          "system-ui",
          "sans-serif",
        ],
      },
      container: {
        center: true,
      },
    },
  },
  plugins: [
    daisyui,
  ],
  daisyui: {
    themes: [
      {
        dark: {
          "primary": "#007aff",
          "secondary": "#2c2c2e",
          "accent": "#007aff",
          "neutral": "#1c1c1e",
          "base-100": "#1c1c1e",
          "base-200": "#2c2c2e",
          "base-300": "#3a3a3c",
          "base-content": "#ffffff",
          "info": "#007aff",
          "success": "#30d158",
          "warning": "#ffd60a",
          "error": "#ff453a",
        },
      },
    ],
  },
};
