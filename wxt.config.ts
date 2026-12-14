import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  imports: false,
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    build: { rolldownOptions: { output: { charset: 'ascii' } } },
    plugins: [{
      name: 'inline-katex-woff2',
      enforce: 'pre',
      transform(css, id) {
        if (!id.endsWith('/katex/dist/katex.min.css')) return;
        // WXT moves @font-face into the host document. Keep font URLs self-contained.
        return css.replace(/src:url\((fonts\/KaTeX_[\w-]+\.woff2)\)[^;}]+/g,
          'src:url($1?inline) format("woff2")');
      },
    }],
  }),
  hooks: {
    'vite:build:extendConfig': (entrypoints, config) => {
      if (entrypoints[0]?.name !== 'memo-mermaid' || !config.build?.lib) return;
      // WXT emits scripts as IIFEs by default. The content script imports this one on demand.
      config.build.lib.formats = ['es'];
      const output = config.build.rolldownOptions?.output;
      if (output && !Array.isArray(output)) output.codeSplitting = false;
    },
  },
  manifest: {
    name: 'SSU LMS Helper',
    description: '숭실대학교 LMS의 학습 일정과 개인 할 일을 한곳에서 관리합니다.',
    action: {
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
    minimum_chrome_version: '120',
    permissions: ['storage', 'alarms'],
    host_permissions: ['https://canvas.ssu.ac.kr/*'],
    optional_host_permissions: ['file:///*'],
    web_accessible_resources: [
      { resources: ['memo-mermaid.js'], matches: ['https://canvas.ssu.ac.kr/*'] },
      { resources: ['icon/32.png', 'icon/library-off.png'], matches: ['https://oasis.ssu.ac.kr/*'] },
    ],
  },
});
