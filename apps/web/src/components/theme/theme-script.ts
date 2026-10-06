/** localStorage key for the appearance preference ("system" | "light" | "dark"). */
export const THEME_STORAGE_KEY = "agentos.theme";

/**
 * Runs in <head> before first paint so a dark-mode user never sees a light
 * flash. Kept dependency-free and tiny; the React provider takes over after
 * hydration. Unknown or missing values mean "follow the system".
 */
export const themeScript = `(function(){try{var p=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});var d=p==="dark"||(p!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var c=document.documentElement.classList;c.toggle("dark",d);c.toggle("light",!d)}catch(e){}})();`;
