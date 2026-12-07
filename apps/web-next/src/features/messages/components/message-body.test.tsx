import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeMessage } from '@/test/message-fixtures';
import { MessageBody } from './message-body';

describe('MessageBody', () => {
  it('renders GFM markdown with safe external links', () => {
    const { container } = render(
      <MessageBody
        message={makeMessage({
          bodyFormat: 'markdown',
          body: [
            '# 验收结果',
            '',
            '- typecheck 通过',
            '- lint 通过',
            '',
            '[构建日志](https://example.com/build?id=1)',
            '',
            '```ts',
            'const ok = true;',
            '```',
          ].join('\n'),
        })}
      />,
    );

    expect(screen.getByRole('heading', { name: '验收结果' })).toBeInTheDocument();
    expect(screen.getByText('typecheck 通过')).toBeInTheDocument();
    expect(screen.getByText('const ok = true;')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '构建日志' });
    expect(link).toHaveAttribute('href', 'https://example.com/build?id=1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(container.querySelector('script')).toBeNull();
  });

  it('skips raw HTML and never renders remote images', () => {
    const { container } = render(
      <MessageBody
        message={makeMessage({
          bodyFormat: 'markdown',
          body: [
            '<script>window.__pwned = true</script>',
            '',
            '![远程图](https://tracker.example/pixel.png)',
            '',
            '[危险链接](javascript:alert(1))',
          ].join('\n'),
        })}
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText('window.__pwned = true')).not.toBeInTheDocument();
    const imageLink = screen.getByRole('link', { name: /\[图片\]/ });
    expect(imageLink).toHaveAttribute('href', 'https://tracker.example/pixel.png');
    expect(screen.queryByRole('link', { name: '危险链接' })).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain('javascript:');
  });

  it('highlights only explicitly selected mention names', () => {
    const message = makeMessage({
      bodyFormat: 'markdown',
      body: '你好 @Peri，请看一下。普通 @Orion 文本不提醒。',
      targets: [
        {
          userId: 'agent_peri',
          displayName: 'Peri',
          kind: 'agent',
          mention: true,
          invoke: false,
        },
      ],
    });
    const { container } = render(<MessageBody message={message} />);

    const highlighted = [...container.querySelectorAll('strong')].map(
      (element) => element.textContent,
    );
    expect(highlighted).toContain('@Peri');
    expect(highlighted).not.toContain('@Orion');
  });

  it('renders plain text with whitespace and mention spans', () => {
    const message = makeMessage({
      bodyFormat: 'text',
      body: '第一行\n第二行 @林可',
      targets: [
        {
          userId: 'user_lin',
          displayName: '林可',
          kind: 'human',
          mention: true,
          invoke: false,
        },
      ],
    });
    const { container } = render(<MessageBody message={message} />);

    expect(container.querySelector('p')?.className).toContain('whitespace-pre-wrap');
    expect(screen.getByText('@林可').tagName).toBe('SPAN');
  });

  it('renders recall and empty states', () => {
    const { rerender } = render(
      <MessageBody message={makeMessage({ tombstone: true, body: '' })} />,
    );
    expect(screen.getByText('消息已撤回')).toBeInTheDocument();
    rerender(<MessageBody message={makeMessage({ body: '   ' })} />);
    expect(screen.getByText('（空消息）')).toBeInTheDocument();
  });
});
