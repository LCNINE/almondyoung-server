import * as JSZip from 'jszip';
import { BadRequestError } from '@app/shared';
import { readSiteArchive } from './site-archive';

async function zipOf(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, body] of Object.entries(files)) zip.file(name, body);

  return zip.generateAsync({ type: 'nodebuffer' });
}

async function pathsOf(files: Record<string, string>): Promise<string[]> {
  const result = await readSiteArchive(await zipOf(files));

  return result.map((file) => file.path).sort();
}

describe('readSiteArchive', () => {
  it('벗길 폴더가 하나면 벗긴다', async () => {
    expect(await pathsOf({ 'site/index.html': '<html></html>', 'site/a.js': 'var a=1;' })).toEqual([
      'a.js',
      'index.html',
    ]);
  });

  it('__MACOSX 와 .DS_Store 는 버리고 폴더를 벗긴다', async () => {
    expect(await pathsOf({ 'site/index.html': 'x', '__MACOSX/site/._index.html': 'x', 'site/.DS_Store': 'x' })).toEqual(
      ['index.html'],
    );
  });

  it('윈도우 구분자를 읽는다', async () => {
    expect(await pathsOf({ 'site\\index.html': 'x', 'site\\assets\\x.png': 'x' })).toEqual([
      'assets/x.png',
      'index.html',
    ]);
  });

  it('루트에 index.html 이 없으면 400', async () => {
    await expect(readSiteArchive(await zipOf({ 'a/index.html': 'x', 'b/x.js': 'x' }))).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });

  it('Index.html 은 index 로 치지 않는다', async () => {
    await expect(readSiteArchive(await zipOf({ 'Index.html': 'x' }))).rejects.toBeInstanceOf(BadRequestError);
  });

  it('.. 경로를 거절한다', async () => {
    await expect(readSiteArchive(await zipOf({ 'index.html': 'x', '../evil.js': 'x' }))).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });

  it.each(['/etc/x', 'C:/x'])('절대 경로를 거절한다: %s', async (name) => {
    await expect(readSiteArchive(await zipOf({ 'index.html': 'x', [name]: 'x' }))).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });

  it('파일 수 상한을 넘으면 거절한다', async () => {
    const zip = await zipOf({ 'index.html': 'x', 'a.js': 'x', 'b.js': 'x', 'c.js': 'x' });

    await expect(readSiteArchive(zip, { maxFiles: 3, maxTotalBytes: 1000 })).rejects.toBeInstanceOf(BadRequestError);
  });

  it('합계 상한을 넘으면 거절한다', async () => {
    const zip = await zipOf({ 'index.html': 'x', 'big.bin': 'a'.repeat(101) });

    await expect(readSiteArchive(zip, { maxFiles: 10, maxTotalBytes: 100 })).rejects.toBeInstanceOf(BadRequestError);
  });

  it('html 의 바깥 script 를 거절하고 주소를 알려 준다', async () => {
    const zip = await zipOf({ 'index.html': '<script src="https://cdn.x/a.js"></script>' });

    await expect(readSiteArchive(zip)).rejects.toThrow(/index\.html.*https:\/\/cdn\.x\/a\.js/);
  });

  it('protocol-relative link 를 거절한다', async () => {
    const zip = await zipOf({ 'index.html': '<link rel="stylesheet" href="//cdn.x/a.css">' });

    await expect(readSiteArchive(zip)).rejects.toBeInstanceOf(BadRequestError);
  });

  it('importmap 의 바깥 주소를 거절한다', async () => {
    const html = '<script type="importmap">{"imports":{"three":"https://cdn.x/three.js"}}</script>';

    await expect(readSiteArchive(await zipOf({ 'index.html': html }))).rejects.toBeInstanceOf(BadRequestError);
  });

  it.each([
    ['import from', 'import * as T from "https://cdn.x/t.js";'],
    ['import()', 'const m = await import("https://cdn.x/t.js");'],
    ['fetch', 'fetch("https://cdn.x/data.json");'],
  ])('js 의 %s 바깥 주소를 거절한다', async (_label, code) => {
    await expect(readSiteArchive(await zipOf({ 'index.html': 'x', 'a.js': code }))).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });

  it('주석의 맨 주소와 a href 는 통과한다', async () => {
    const zip = await zipOf({
      'index.html': '<a href="https://x.com">x</a>',
      'a.js':
        "// see https://github.com/x\n/* https://my-cnd-server.com/ */\n// loaded from 'https://my-cnd-server.com/m.bin'\n/* x\n from 'https://c.x/y' */",
    });

    await expect(readSiteArchive(zip)).resolves.toHaveLength(2);
  });

  it('Cloudflare 스크립트를 지운다', async () => {
    const html =
      '<script type="module" src="./tour.js"></script>' +
      "<script>(function(){var s='/cdn-cgi/challenge-platform/scripts/jsd/main.js';})();</script>";
    const [index] = await readSiteArchive(await zipOf({ 'index.html': html }));
    const text = index.body.toString('utf8');

    expect(text).not.toContain('cdn-cgi');
    expect(text).toContain('<script type="module" src="./tour.js"></script>');
  });

  it('index.html 의 head 끝에 글자 선택 막는 스타일을 넣는다', async () => {
    const [index] = await readSiteArchive(
      await zipOf({ 'index.html': '<html><head><title>t</title></HEAD><body></body></html>' }),
    );

    expect(index.body.toString('utf8')).toMatch(/<title>t<\/title><style>[^<]*user-select:none[^<]*<\/style><\/head>/);
  });

  it('head 가 없으면 맨 앞에 스타일을 넣는다', async () => {
    const [index] = await readSiteArchive(await zipOf({ 'index.html': '<canvas></canvas>' }));

    expect(index.body.toString('utf8')).toMatch(/^<style>[^<]*user-select:none[^<]*<\/style><canvas>/);
  });

  it('확장자로 Content-Type 을 정한다', async () => {
    const result = await readSiteArchive(
      await zipOf({ 'index.html': 'x', 'a.js': 'x', 's.glb.gz': 'x', 'x.unknown': 'x' }),
    );
    const typeOf = (path: string) => result.find((file) => file.path === path)?.contentType;

    expect(typeOf('index.html')).toBe('text/html; charset=utf-8');
    expect(typeOf('a.js')).toBe('text/javascript; charset=utf-8');
    expect(typeOf('s.glb.gz')).toBe('application/gzip');
    expect(typeOf('x.unknown')).toBe('application/octet-stream');
  });

  it('알려진 투어 번들은 모바일 렌더링을 최적화하고 다른 스크립트는 그대로 둔다', async () => {
    const script =
      '/* Original tour, Three.js and its loaders, bundled for opening index.html. */\n' +
      'const ratio=Math.min(devicePixelRatio,2,Math.max(1,Math.sqrt(4e6/(innerWidth*innerHeight))));' +
      'const options={antialias:!0,alpha:!1,powerPreference:"high-performance"};';
    const files = await readSiteArchive(
      await zipOf({ 'site/index.html': 'x', 'site/tour.js': script, 'site/vendor.js': script }),
    );

    expect(files.find((file) => file.path === 'tour.js')?.body.toString()).toContain('AY mobile rendering v1');
    expect(files.find((file) => file.path === 'vendor.js')?.body.toString()).toBe(script);
  });

  it('한 파일이 상한을 넘으면 읽기를 멈추고 거절한다', async () => {
    const zip = await zipOf({ 'index.html': 'x', 'big.bin': 'a'.repeat(100000) });

    await expect(readSiteArchive(zip, { maxFiles: 10, maxTotalBytes: 1000 })).rejects.toThrow(/너무 큽니다/);
  });

  it('각각은 상한 아래여도 합이 넘으면 거절한다', async () => {
    const zip = await zipOf({ 'index.html': 'x'.repeat(60), 'a.bin': 'a'.repeat(60), 'b.bin': 'b'.repeat(60) });

    await expect(readSiteArchive(zip, { maxFiles: 10, maxTotalBytes: 150 })).rejects.toThrow(/너무 큽니다/);
  });

  it.each(['site//evil.js', 'site/C:/evil.js'])('벗긴 뒤의 경로가 위험하면 거절한다: %s', async (name) => {
    await expect(readSiteArchive(await zipOf({ 'site/index.html': 'x', [name]: 'x' }))).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });

  it('importmap 의 이스케이프된 바깥 주소를 거절한다', async () => {
    const html = '<script type="importmap">{"imports":{"a":"https:\\/\\/cdn.x/a.js"}}</script>';

    await expect(readSiteArchive(await zipOf({ 'index.html': html }))).rejects.toBeInstanceOf(BadRequestError);
  });

  it('importmap 의 키가 바깥 주소여도 값이 로컬이면 통과한다', async () => {
    const html = '<script type="importmap">{"imports":{"https://cdn.x/a.js":"./a.js"}}</script>';

    await expect(readSiteArchive(await zipOf({ 'index.html': html }))).resolves.toHaveLength(1);
  });

  it('importmap 이 JSON 이 아니면 거절한다', async () => {
    const html = '<script type="importmap">{bad</script>';

    await expect(readSiteArchive(await zipOf({ 'index.html': html }))).rejects.toBeInstanceOf(BadRequestError);
  });

  describe('파일로 여는 묶음', () => {
    const tail =
      "fetch=()=>{return new Response(decode(entry))};img=()=>'data:' + entry.type + ';base64,' + entry.base64;";
    const bundle = (base64: string) =>
      `globalThis.__AY_OFFLINE_FILES={"./source/a.txt":{"type":"text/plain","length":5,"base64":"${base64}"}};${tail}`;
    const bodyOf = async (files: Record<string, string>) => {
      const result = await readSiteArchive(await zipOf({ 'index.html': 'x', ...files }));

      return result.find((file) => file.path === 'offline-data.js')?.body.toString('utf8');
    };

    it('같은 파일이 낱개로 있으면 base64 를 빼고 주소로 받게 한다', async () => {
      const body = await bodyOf({ 'offline-data.js': bundle('aGVsbG8='), 'source/a.txt': 'hello' });

      expect(body).toContain('"./source/a.txt":{"type":"text/plain","length":5,"url":"./source/a.txt"}');
      expect(body).toContain('return nativeFetch(entry.url, options); return new Response(');
      expect(body).toContain('img=()=>entry.url;');
      expect(body).not.toContain('aGVsbG8=');
    });

    it('낱개 파일이 없으면 묶음을 그대로 둔다', async () => {
      expect(await bodyOf({ 'offline-data.js': bundle('aGVsbG8=') })).toBe(bundle('aGVsbG8='));
    });
  });

  it('압축 데이터가 깨졌으면 400', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<html>' + 'hello world '.repeat(200) + '</html>');
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const start = 30 + 'index.html'.length;
    for (let i = start + 5; i < start + 25; i++) buf[i] = buf[i] ^ 0xff;

    await expect(readSiteArchive(buf)).rejects.toBeInstanceOf(BadRequestError);
  });
});
