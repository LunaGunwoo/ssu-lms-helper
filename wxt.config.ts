import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  imports: false,
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'SSU LMS Helper',
    description: '숭실대 LMS Helper 실행 환경 진단',
    minimum_chrome_version: '120',
    permissions: ['storage'],
    host_permissions: ['https://canvas.ssu.ac.kr/*'],
  },
});
