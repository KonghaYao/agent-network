import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownPreview } from './markdown-preview';

describe('MarkdownPreview', () => {
  it('renders GFM and allows only http(s) links', () => {
    const { container } = render(
      <MarkdownPreview
        source={[
          '# 标题',
          '',
          '| A | B |',
          '| --- | --- |',
          '| 1 | 2 |',
          '',
          '[安全链接](https://example.com/docs)',
          '',
          '[危险链接](javascript:alert(1))',
        ].join('\n')}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: '标题' })).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    const safe = screen.getByRole('link', { name: '安全链接' });
    expect(safe).toHaveAttribute('href', 'https://example.com/docs');
    expect(screen.queryByRole('link', { name: '危险链接' })).not.toBeInTheDocument();
    expect(screen.getByText('危险链接')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
  });

  it('does not render raw HTML or load remote images', () => {
    const { container } = render(
      <MarkdownPreview
        source={[
          '<script>window.__xss = true</script>',
          '<img src="https://tracker.example/pixel.png" onerror="alert(1)" />',
          '![远程图](https://tracker.example/image.png)',
        ].join('\n\n')}
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.innerHTML).not.toContain('tracker.example/pixel.png');
    expect(container.innerHTML).not.toContain('window.__xss');
    expect(screen.getByText(/图片未自动加载：远程图/)).toBeInTheDocument();
  });
});
