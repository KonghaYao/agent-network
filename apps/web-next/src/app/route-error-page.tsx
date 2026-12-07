import { AlertTriangle, Home, RefreshCcw } from 'lucide-react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom';
import { BrandMark } from '@/components/layout/brand-mark';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function RouteErrorPage() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error)
    ? `${String(error.status)} ${error.statusText}`
    : '页面渲染失败，请刷新后重试。';

  return (
    <div className="grid min-h-dvh place-items-center bg-sidebar px-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="flex items-center gap-2">
            <BrandMark />
            <span className="text-sm font-semibold">WeBots</span>
          </div>
          <div className="mt-3 grid size-10 place-items-center rounded-xl bg-destructive/10 text-destructive">
            <AlertTriangle className="size-5" aria-hidden="true" />
          </div>
          <CardTitle>页面遇到错误</CardTitle>
          <CardDescription>{detail}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => window.location.reload()}>
            <RefreshCcw />
            刷新页面
          </Button>
          <Button asChild variant="ghost">
            <Link to="/projects">
              <Home />
              返回项目
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
