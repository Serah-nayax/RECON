/** Dark is the default; light is an option, remembered in this browser. */
export type Theme = "light" | "dark";

// New key: the old one stored "light" for everyone (it was saved at each start), which would keep
// people on light after dark became the default.
const KEY = "recon-theme-v2";

export function getTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private mode: the choice lasts for this visit only.
  }
}
