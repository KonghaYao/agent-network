import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '@/components/ui/button';

describe('Button', () => {
  it('fires click handlers', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Button onClick={onClick}>保存</Button>);

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('supports asChild links without nesting a button', () => {
    render(
      <Button asChild variant="outline">
        <a href="/projects">返回项目</a>
      </Button>,
    );

    expect(screen.getByRole('link', { name: '返回项目' })).toHaveAttribute('href', '/projects');
  });
});
