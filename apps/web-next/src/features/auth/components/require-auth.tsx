import { useEffect, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, LoaderCircle, RotateCcw } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { BrandMark } from '@/components/layout/brand-mark';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { isUnauthorizedError } from '@/lib/api/types';
import { meQueryOptions } from '@/features/auth/api';
import { redirectToLogin } from '@/features/auth/lib/login';
interface RequireAuthProps {
  readonly children: ReactNode;
}

export function RequireAuth({ children }: RequireAuthProps) {
  const location = useLocation();
  const redirected = useRef(false);
  const me = useQuery(meQueryOptions);
  const unauthorized = isUnauthorizedError(me.error);

  useEffect(() => {
    if (!unauthorized || redirected.current) return;
    redirected.current = true;
    redirectToLogin(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search, unauthorized]);

  if (me.isPending) {
    return <AuthSplash message="正在确认登录状态…" />;
  }

  if (unauthorized) {
    return <AuthSplash message="登录已过期，正在跳转到登录…" />;
  }

  if (me.isError) {
    return <AuthError message={me.error.message} onRetry={() => void me.refetch()} />;
  }

  return children;
}

interface AuthSplashProps {
  readonly message: string;
}

function AuthSplash({ message }: AuthSplashProps) {
  return (
    <div className="grid min-h-dvh place-items-center bg-sidebar px-6">
      <div className="flex flex-col items-center gap-4 text-center">
        <BrandMark className="size-10 rounded-[11px]" />
        <div className="space-y-1">
          <p className="text-sm font-medium">WeBots</p>
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            {message}
          </p>
        </div>
      </div>
    </div>
  );
}

interface AuthErrorProps {
  readonly message: string;
  readonly onRetry: () => void;
}

function AuthError({ message, onRetry }: AuthErrorProps) {
  return (
    <div className="grid min-h-dvh place-items-center bg-sidebar px-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-1 grid size-9 place-items-center rounded-lg bg-destructive/10 text-destructive">
            <AlertTriangle className="size-4" aria-hidden="true" />
          </div>
          <CardTitle>无法加载工作空间</CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={onRetry} variant="outline" className="w-full">
            <RotateCcw className="size-4" aria-hidden="true" />
            重试
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
