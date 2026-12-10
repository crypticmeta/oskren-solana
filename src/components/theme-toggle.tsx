"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Theme = "light" | "dark";
const STORAGE_KEY = "oskren-theme";

function savedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function ThemeToggle({ defaultTheme }: { defaultTheme?: Theme } = {}) {
  const [theme, setTheme] = useState<Theme | null>(null);
  const preference = useRef<Theme | null>(null);

  useEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (value: Theme) => {
      document.documentElement.dataset.theme = value;
      document.documentElement.style.colorScheme = value;
      setTheme(value);
    };
    const usePreference = () =>
      apply(
        preference.current ??
          defaultTheme ??
          (system.matches ? "dark" : "light"),
      );
    preference.current = savedTheme();
    usePreference();
    const onSystemChange = () => {
      if (!preference.current) usePreference();
    };
    const onStorageChange = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      preference.current = savedTheme();
      usePreference();
    };
    system.addEventListener("change", onSystemChange);
    window.addEventListener("storage", onStorageChange);
    return () => {
      system.removeEventListener("change", onSystemChange);
      window.removeEventListener("storage", onStorageChange);
    };
  }, [defaultTheme]);

  function toggle() {
    const next =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    preference.current = next;
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
    setTheme(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // The current page still changes when browser storage is unavailable.
    }
  }

  const label = theme
    ? `Switch to ${theme === "dark" ? "light" : "dark"} mode`
    : "Change color theme";
  return (
    <button
      type="button"
      className="secondary theme-toggle"
      onClick={toggle}
      aria-label={label}
      title={label}
    >
      <Sun className="theme-sun" size={19} aria-hidden="true" />
      <Moon className="theme-moon" size={19} aria-hidden="true" />
    </button>
  );
}
