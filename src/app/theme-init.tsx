// Static code only: run in <head> before paint and before React hydrates.
const THEME_INIT_SCRIPT = `(function(){var t;try{t=localStorage.getItem('oskren-theme')}catch(e){}if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t})()`;

export function ThemeInit() {
  return <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />;
}
