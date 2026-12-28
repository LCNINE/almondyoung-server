import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { type ComponentType, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

type Props = { value: string; primaryImageFileId?: string };

const FILE = '018f70fb-8a0f-7d44-9f1b-4d6f563a0001';

function loadLayout(): ComponentType<Props> {
  const [bundle] = buildSync({
    entryPoints: [join(__dirname, 'product-description-layout.tsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom'],
    loader: { '.css': 'empty' },
  }).outputFiles;
  const loaded: {
    exports: { ProductDescriptionLayout?: ComponentType<Props> };
  } = { exports: {} };

  new Function('module', 'exports', 'require', bundle.text)(
    loaded,
    loaded.exports,
    require
  );

  if (!loaded.exports.ProductDescriptionLayout) {
    throw new Error('layout was not bundled');
  }

  return loaded.exports.ProductDescriptionLayout;
}

const Layout = loadLayout();
const render = (value: string, primaryImageFileId?: string) =>
  renderToStaticMarkup(createElement(Layout, { value, primaryImageFileId }));

it.each([
  `https://file.almondyoung.com/files/public/${FILE}`,
  `https://file.almondyoung-next.com/files/${FILE}`,
  `//file.almondyoung.com/files/public/${FILE}`,
])('우리 파일 주소로 넣은 사진을 그린다: %s', (address) => {
  expect(render(`![병](${address})`)).toContain(`<img src="${address}"`);
});

it.each([
  `https://image.example/${FILE}`,
  'https://image.example/a.png',
  'https://file.almondyoung.com/logo.png',
])('다른 주소로 넣은 사진 자리에는 안내를 둔다: %s', (address) => {
  const html = render(`![병](${address})`);

  expect(html).not.toContain('<img');
  expect(html).toContain('raw_url_image_not_supported');
});
