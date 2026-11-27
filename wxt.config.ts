import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  imports: false,
  modules: ['@wxt-dev/module-react'],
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
    permissions: ['storage'],
    host_permissions: ['https://canvas.ssu.ac.kr/*'],
  },
});
