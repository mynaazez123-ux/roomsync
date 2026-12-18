const cache = {};
let lang = 'en';
export async function setLang(l) {
  lang = l === 'es' ? 'es' : 'en';
  cache[lang] ??= await (await fetch(new URL(`../i18n/${lang}.json`, import.meta.url))).json();
  document.documentElement.lang = lang;
  try { localStorage.setItem('rs.lang', lang); } catch {}
}
export const t = k => cache[lang]?.[k] ?? k;
export const getLang = () => lang;
