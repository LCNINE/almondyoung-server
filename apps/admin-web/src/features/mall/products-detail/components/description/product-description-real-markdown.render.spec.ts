import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { type ComponentType, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PRIMARY_FIXTURES } from '@packages/product-description/testing/fixtures';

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
  `https://file.almondyoung.com:443/files/public/${FILE}`,
  `https://almondyoung-demo.s3.ap-northeast-2.amazonaws.com/products/description-image/2026/05/${FILE}.jpg`,
])('우리 파일 주소로 넣은 사진을 파일 번호로 그린다: %s', (address) => {
  const drawn = render(`::product-image{fileId="${FILE}" alt="병"}`);

  expect(drawn).toMatch(new RegExp(`<img src="[^"]*/files/public/${FILE}"`));
  expect(render(`![병](${address})`)).toBe(
    `<div class="pd-markdown prose max-w-none"><p>${drawn.replace(/^<div[^>]*>|<\/div>$/g, '')}</p></div>`
  );
  expect(render('글', address)).toContain(`/files/public/${FILE}"`);
  expect(render('글', address)).not.toContain(address);
});

it.each([
  `https://image.example/files/public/${FILE}`,
  'HTTPS://image.example/a.png',
  'Http://image.example/a.png',
  '//image.example/a.png',
])('바깥 주소의 대표 사진은 주소 그대로 그린다: %s', (address) => {
  expect(render('글', address)).toContain(`<img src="${address}"`);
});

it.each([
  `https://image.example/${FILE}`,
  `https://image.example/${FILE}.jpg`,
  'http://image.example/a.png',
  'https://file.almondyoung.com/logo.png',
])('바깥 주소로 넣은 사진은 주소 그대로 그린다: %s', (address) => {
  expect(render(`![병](${address})`)).toContain(`<img src="${address}"`);
});

it.each(['/a.png', 'a.png'])(
  '주소가 아닌 사진 자리에는 안내를 둔다: %s',
  (address) => {
    const html = render(`![병](${address})`);

    expect(html).not.toContain('<img');
    expect(html).toContain('raw_url_image_not_supported');
  }
);

it.each(PRIMARY_FIXTURES)('$name', ({ markdown, shown }) => {
  const html = render(markdown, FILE);
  const [text] = html.split('<div class="pd-markdown').slice(1);

  expect(html.match(new RegExp(`<img src="[^"]*${FILE}`, 'g'))).toHaveLength(
    shown
  );
  expect(html.indexOf('<img')).toBeLessThan(html.indexOf(text));

  for (const word of markdown.match(/소개( 하나| 둘)?|사진 옆 글|끝/g) ?? []) {
    expect(html).toContain(word);
  }
});
