/**
 * GFM autolink 只把 ASCII 标点视为 URL 终止符，中文全角标点会被并进链接：
 * `https://kb.hpxing.com.cn/。` 的 href 与可见文本都会带上句号。
 *
 * 这里在 GFM 之后遍历 mdast：链接 URL 或可见文本以全角标点结尾时，把尾随
 * 标点从链接中拆出，并作为紧随其后的普通 text 节点。只处理结尾，不改中间
 * 标点，也不吃掉正常的结尾 `/`。
 */

import type { Link, Nodes, Root, Text } from 'mdast';
import type { Plugin } from 'unified';

/** 允许出现在链接尾部的全角/CJK 终止标点；可连续出现。 */
const TRAILING_PUNCTUATION = /[。，、；：！？）》」』】”’…]+$/u;

function trailingPunctuation(value: string): string | null {
  const match = TRAILING_PUNCTUATION.exec(value);
  return match ? match[0] : null;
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
 * 拆分单个链接，返回应放到链接后的尾随标点；无需拆分时返回 null。
 *
 * href 与可见文本各自去掉尾随标点；链接后只输出一份，优先使用可见文本的
 * 标点，避免显式链接 `[文档。](url)` 把不可见字符带到句子里。
 */
function splitLink(link: Link): string | null {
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
