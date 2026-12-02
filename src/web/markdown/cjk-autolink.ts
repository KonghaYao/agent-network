/**
 * GFM autolink 只把 ASCII 标点视为 URL 终止符，中文全角标点会被并进链接：
 * `https://kb.hpxing.com.cn/。` 的 href 与可见文本都会带上句号；
 * `https://github.com/o/r/pull/664（head` 则会把括号后的说明一并吞进链接。
 *
 * 这里在 GFM 之后遍历 mdast：
 * - autolink（可见文本与 URL 相同）在第一个全角标点处截断，标点及其后的内容
 *   作为紧随链接的普通 text 节点；
 * - 显式链接（可见文本 ≠ URL）只拆末尾标点，保留作者写进 URL 的中间标点。
 * 重复调用是幂等的，整段都是标点时不会产出空 href。
 */

import type { Link, Nodes, Root, Text } from 'mdast';
import type { Plugin } from 'unified';

/** autolink 遇到第一个全角/CJK 标点就截断。 */
const CJK_PUNCTUATION = /[。，、；：！？（）《》「」『』【】“”‘’…]/u;
/** 显式链接允许出现在尾部的全角/CJK 终止标点；可连续出现。 */
const TRAILING_PUNCTUATION = /[。，、；：！？）》」』】”’…]+$/u;

function firstPunctuationIndex(value: string): number {
  const match = CJK_PUNCTUATION.exec(value);
  return match ? match.index : -1;
}

function trailingPunctuation(value: string): string | null {
  const match = TRAILING_PUNCTUATION.exec(value);
  return match ? match[0] : null;
}

/** 链接可见文本（只统计 text 节点，避开代码/图片等字面量节点）。 */
function visibleText(link: Link): string {
  let value = '';
  const visit = (nodes: Nodes[]): void => {
    for (const node of nodes) {
      if (node.type === 'text') value += node.value;
      else if ('children' in node) visit(node.children);
    }
  };
  visit(link.children);
  return value;
}

/** 把链接可见文本截到 keep 个字符，返回被截掉的可见文本。 */
function trimVisibleText(link: Link, keep: number): string {
  let remaining = keep;
  let removed = '';
  const visit = (nodes: Nodes[]): void => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]!;
      if (node.type === 'text') {
        if (remaining >= node.value.length) {
          remaining -= node.value.length;
          continue;
        }
        if (remaining > 0) {
          removed += node.value.slice(remaining);
          node.value = node.value.slice(0, remaining);
          remaining = 0;
          continue;
        }
        removed += node.value;
        nodes.splice(index, 1);
        index -= 1;
        continue;
      }
      if ('children' in node) visit(node.children);
    }
  };
  visit(link.children);
  return removed;
}

/**
 * autolink 的可见文本就是 URL：在第一个全角标点处截断，返回其后的后缀。
 * 第一个标点就在开头时没有可保留的 href，交给末尾拆分兜底。
 */
function splitAutolink(link: Link, text: string): string | null {
  if (text !== link.url) return null;
  const index = firstPunctuationIndex(link.url);
  if (index <= 0) return null;

  const suffix = link.url.slice(index);
  link.url = link.url.slice(0, index);
  trimVisibleText(link, index);
  return suffix;
}

/** 链接可见文本可能被 strong/em 等包裹，取最外层最后一个文本后代。 */
function lastVisibleText(link: Link): Text | null {
  let current: Link['children'][number] | undefined = link.children[link.children.length - 1];
  while (current) {
    if (current.type === 'text') return current;
    // inlineCode/image 是字面量节点，没有 children，不能改动其内容。
    if ('children' in current) {
      if (current.children.length === 0) return null;
      current = current.children[current.children.length - 1];
      continue;
    }
    return null;
  }
  return null;
}

/**
 * 拆分单个链接，返回应放到链接后的标点/后缀；无需拆分时返回 null。
 *
 * autolink 优先按第一个全角标点截断；显式链接仍只处理尾部：href 与可见文本
 * 各自去掉尾随标点，链接后只输出一份，优先使用可见文本的标点，避免显式链接
 * `[文档。](url)` 把不可见字符带到句子里。
 */
function splitLink(link: Link): string | null {
  const autolinkSuffix = splitAutolink(link, visibleText(link));
  if (autolinkSuffix !== null) return autolinkSuffix;

  const hrefSuffix = trailingPunctuation(link.url);
  const text = lastVisibleText(link);
  const labelSuffix = text ? trailingPunctuation(text.value) : null;

  // 整段 URL/文本都是标点时保持原样，避免产出空链接或空标签。
  const hrefTail = hrefSuffix && hrefSuffix.length < link.url.length ? hrefSuffix : null;
  const labelTail =
    labelSuffix && text && labelSuffix.length < text.value.length ? labelSuffix : null;
  if (!hrefTail && !labelTail) return null;

  if (hrefTail) link.url = link.url.slice(0, -hrefTail.length);
  if (labelTail && text) text.value = text.value.slice(0, -labelTail.length);
  return labelTail ?? hrefTail;
}

function splitChildren(parent: { children: Nodes[] }): void {
  for (let index = 0; index < parent.children.length; index += 1) {
    const child = parent.children[index]!;
    if (child.type === 'link') {
      const suffix = splitLink(child);
      if (suffix !== null) {
        parent.children.splice(index + 1, 0, { type: 'text', value: suffix });
        index += 1;
      }
      continue;
    }
    if ('children' in child) splitChildren(child);
  }
}

/** 原地修改 mdast；重复调用是幂等的。 */
export function splitTrailingCjkPunctuation(tree: Root): void {
  splitChildren(tree);
}

/** 注册在 GFM 之后，见 `entry.tsx` 的 remarkPlugins。 */
export const remarkCjkAutolink: Plugin<[], Root> = () => (tree) => {
  splitTrailingCjkPunctuation(tree);
};
