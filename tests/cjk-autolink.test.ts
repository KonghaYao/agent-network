import { describe, expect, test } from 'bun:test';

import type { Link, Root, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import {
  remarkCjkAutolink,
  splitTrailingCjkPunctuation,
} from '../src/web/markdown/cjk-autolink';

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkCjkAutolink);

/** 与 Streamdown 的解析阶段一致：先 GFM autolink，再跑 CJK 拆尾插件。 */
function renderChildren(markdown: string): RootContent[] {
  const tree = processor.runSync(processor.parse(markdown)) as Root;
  const [first] = tree.children;
  if (!first || first.type !== 'paragraph') throw new Error(`不是段落：${markdown}`);
  return first.children;
}

function expectLink(node: RootContent | undefined): Link {
  if (!node || node.type !== 'link') throw new Error('期望 link 节点');
  return node;
}

function linkText(link: Link): string {
  return link.children
    .map((child) => (child.type === 'text' ? child.value : ''))
    .join('');
}

function textValue(node: RootContent | undefined): string {
  if (!node || node.type !== 'text') throw new Error('期望 text 节点');
  return node.value;
}

function makeLink(url: string, label: string): Link {
  return { type: 'link', url, title: null, children: [{ type: 'text', value: label }] };
}

describe('remarkCjkAutolink', () => {
  test('URL 末尾的全角句号移出链接', () => {
    const children = renderChildren('https://kb.hpxing.com.cn/。');
    expect(children).toHaveLength(2);

    const link = expectLink(children[0]);
    expect(link.url).toBe('https://kb.hpxing.com.cn/');
    expect(linkText(link)).toBe('https://kb.hpxing.com.cn/');
    expect(textValue(children[1])).toBe('。');
  });

  test('连续多个全角标点整体移出', () => {
    const children = renderChildren('https://kb.hpxing.com.cn/。，！？…');
    expect(children).toHaveLength(2);

    const link = expectLink(children[0]);
    expect(link.url).toBe('https://kb.hpxing.com.cn/');
    expect(linkText(link)).toBe('https://kb.hpxing.com.cn/');
    expect(textValue(children[1])).toBe('。，！？…');
  });

  test('autolink 在第一个全角标点处截断，后文留在链接外', () => {
    for (const [markdown, url, suffix] of [
      ['https://example.com/a。b', 'https://example.com/a', '。b'],
      ['https://example.com/?q=a，b', 'https://example.com/?q=a', '，b'],
    ] as const) {
      const children = renderChildren(markdown);
      expect(children).toHaveLength(2);
      const link = expectLink(children[0]);
      expect(link.url).toBe(url);
      expect(linkText(link)).toBe(url);
      expect(textValue(children[1])).toBe(suffix);
    }
  });

  test('URL 后紧跟全角括号时按第一个标点截断', () => {
    const markdown =
      '@TiboDots PR 已开：https://github.com/KonghaYao/peri/pull/664（head 50923b58d，base 36384db33，MERGEABLE）。';
    const children = renderChildren(markdown);
    const linkIndex = children.findIndex((child) => child.type === 'link');
    expect(linkIndex).toBeGreaterThan(0);

    const link = expectLink(children[linkIndex]);
    expect(link.url).toBe('https://github.com/KonghaYao/peri/pull/664');
    expect(linkText(link)).toBe('https://github.com/KonghaYao/peri/pull/664');

    const rest = children
      .slice(linkIndex + 1)
      .map((child) => (child.type === 'text' ? child.value : ''))
      .join('');
    expect(rest).toBe('（head 50923b58d，base 36384db33，MERGEABLE）。');
  });

  test('显式链接不按第一个全角标点截断作者写的 URL', () => {
    const children = renderChildren('[文档](https://example.com/a，b。)');
    expect(children).toHaveLength(2);
    const link = expectLink(children[0]);
    expect(link.url).toBe('https://example.com/a，b');
    expect(linkText(link)).toBe('文档');
    expect(textValue(children[1])).toBe('。');
  });

  test('保留正常结尾的斜杠', () => {
    const children = renderChildren('https://example.com/。');
    const link = expectLink(children[0]);
    expect(link.url).toBe('https://example.com/');
    expect(linkText(link)).toBe('https://example.com/');
    expect(textValue(children[1])).toBe('。');
  });

  test('ASCII 标点仍由 GFM 处理，不重复拆出', () => {
    const children = renderChildren('https://example.com/b.');
    expect(children).toHaveLength(2);
    expect(expectLink(children[0]).url).toBe('https://example.com/b');
    expect(textValue(children[1])).toBe('.');
  });

  test('普通链接没有尾随标点时不变', () => {
    const children = renderChildren('[文档](https://example.com/a)');
    expect(children).toHaveLength(1);
    const link = expectLink(children[0]);
    expect(link.url).toBe('https://example.com/a');
    expect(linkText(link)).toBe('文档');
  });

  test('显式链接的可见文本以全角标点结尾时也拆出', () => {
    const children = renderChildren('[文档。](https://example.com/a)');
    expect(children).toHaveLength(2);
    const link = expectLink(children[0]);
    expect(link.url).toBe('https://example.com/a');
    expect(linkText(link)).toBe('文档');
    expect(textValue(children[1])).toBe('。');
  });

  test('嵌套在强调里的 autolink 也能拆分', () => {
    const children = renderChildren('**https://example.com/a。**');
    expect(children).toHaveLength(1);
    const strong = children[0];
    if (!strong || strong.type !== 'strong') throw new Error('期望 strong 节点');
    expect(strong.children).toHaveLength(2);
    expect(expectLink(strong.children[0]).url).toBe('https://example.com/a');
    expect(textValue(strong.children[1])).toBe('。');
  });

  test('非链接文本不受影响（小数与句号）', () => {
    const children = renderChildren('版本 1.2.3，完成。');
    expect(children).toHaveLength(1);
    expect(textValue(children[0])).toBe('版本 1.2.3，完成。');
  });

  test('直接处理 mdast 且重复调用幂等', () => {
    const link = makeLink('https://example.com/a）。', 'https://example.com/a）。');
    const root: Root = {
      type: 'root',
      children: [{ type: 'paragraph', children: [link] }],
    };

    splitTrailingCjkPunctuation(root);
    const paragraph = root.children[0];
    if (!paragraph || paragraph.type !== 'paragraph') throw new Error('期望段落');
    expect(link.url).toBe('https://example.com/a');
    expect(linkText(link)).toBe('https://example.com/a');
    expect(paragraph.children).toHaveLength(2);
    expect(textValue(paragraph.children[1])).toBe('）。');

    splitTrailingCjkPunctuation(root);
    expect(paragraph.children).toHaveLength(2);
    expect(textValue(paragraph.children[1])).toBe('）。');
  });

  test('整段都是标点时保持原链接，不产出空 href', () => {
    const link = makeLink('。', '。');
    const root: Root = {
      type: 'root',
      children: [{ type: 'paragraph', children: [link] }],
    };

    splitTrailingCjkPunctuation(root);
    const paragraph = root.children[0];
    if (!paragraph || paragraph.type !== 'paragraph') throw new Error('期望段落');
    expect(link.url).toBe('。');
    expect(linkText(link)).toBe('。');
    expect(paragraph.children).toHaveLength(1);
  });
});
