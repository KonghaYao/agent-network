import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { mockProjects } from '@/lib/mock/fixtures';

describe('projects page', () => {
  it('renders real project cards with role, status and member count', async () => {
    renderProjectAt('/projects');

    const first = mockProjects[0];
    if (first === undefined) throw new Error('Mock project fixture missing');

    const link = await screen.findByRole('link', { name: new RegExp(first.name) });
    expect(link).toHaveAttribute('href', `/projects/${first.id}`);
    expect(within(link).getByText(first.description ?? '')).toBeInTheDocument();
    expect(within(link).getByText('5')).toBeInTheDocument();
    expect(within(link).getByText('所有者')).toBeInTheDocument();
  });
});
