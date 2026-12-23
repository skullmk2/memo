import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
const out = process.argv[2] || 'dist';
// 할일 앱과 같은 사이트·같은 appId 라서, 푸시 토큰을 넣어두는 브라우저 저장소 이름을 메모용으로 따로 둠
// (안 그러면 한 PC 브라우저에서 두 앱의 푸시가 서로를 끊음)
const separateTokenStore = {
  name: 'separate-token-store',
  setup(b) {
    b.onLoad({ filter: /@firebase[\\/]messaging[\\/].*\.js$/ }, async a => {
      const src = await readFile(a.path, 'utf8');
      if (!src.includes("'firebase-messaging-database'")) throw new Error('토큰 저장소 이름을 못 찾음 (firebase 버전 확인)');
      return { contents: src.replaceAll("'firebase-messaging-database'", "'memo-messaging-database'"), loader: 'js' };
    });
  }
};
await build({ entryPoints: ['src/fb.js'], bundle: true, format: 'esm', minify: true, target: ['safari16', 'chrome110'],
  outfile: `${out}/fb.bundle.js`, legalComments: 'none', plugins: [separateTokenStore] });
console.log('built');
