/** localStorage key for the appearance preference ("system" | "light" | "dark"). */
export const THEME_STORAGE_KEY = "agentos.theme";

/** The token DoStack for Mac adds to its windows' user agent (apps/desktop `user-agent.ts`). */
export const DESKTOP_USER_AGENT = "DoStackDesktop/";

/**
 * Runs in <head> before first paint so a dark-mode user never sees a light
 * flash. Kept dependency-free and tiny; the React provider takes over after
 * hydration. Unknown or missing values mean "follow the system".
 *
 * In DoStack for Mac it also marks `<html data-desktop="mac">`, so the layout makes room for the window's
 * traffic lights from the very first frame (globals.css, Sidebar).
 */
export const themeScript = `(function(){try{var r=document.documentElement;if(navigator.userAgent.indexOf(${JSON.stringify(DESKTOP_USER_AGENT)})>=0&&/Mac/.test(navigator.userAgent))r.setAttribute("data-desktop","mac");var p=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});var d=p==="dark"||(p!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var c=r.classList;c.toggle("dark",d);c.toggle("light",!d)}catch(e){}})();`;
