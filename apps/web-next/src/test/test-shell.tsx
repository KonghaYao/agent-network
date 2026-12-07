import { Outlet } from 'react-router-dom';
import type { ShellOutletContext } from '@/features/shell/lib/shell-context';

const OUTLET_CONTEXT: ShellOutletContext = { openNav: () => undefined };

export function TestShell() {
  return <Outlet context={OUTLET_CONTEXT} />;
}
