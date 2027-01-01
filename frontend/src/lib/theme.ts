export type ThemeChoice = "dark" | "light" | "system";

const KEY = "hookreplay:theme";

export function resolveTheme(choice: ThemeChoice, systemPrefersLight: boolean): "dark" | "light" {
  if (choice === "system") return systemPrefersLight ? "light" : "dark";
  return choice;
}

export function loadTheme(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "system") return saved;
  } catch {
    /* storage blocked: use the default */
  }
  return "dark";
}

const systemLight = () => window.matchMedia("(prefers-color-scheme: light)");

export function applyTheme(choice: ThemeChoice = loadTheme()) {
  document.documentElement.dataset.theme = resolveTheme(choice, systemLight().matches);
}

export function saveTheme(choice: ThemeChoice) {
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* still applies until reload */
  }
  applyTheme(choice);
}

/** Apply the saved theme now, and follow the system while "system" is chosen. */
export function startTheme() {
  applyTheme();
  systemLight().addEventListener("change", () => applyTheme());
}
