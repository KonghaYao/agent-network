import { ArrowLeft, MapPinOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PageCanvas } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function NotFoundPage() {
  return (
    <PageCanvas>
      <Card className="mx-auto mt-10 w-full max-w-md shadow-none">
        <CardHeader>
          <div className="grid size-10 place-items-center rounded-xl border bg-muted text-muted-foreground">
            <MapPinOff className="size-5" aria-hidden="true" />
          </div>
          <CardTitle>页面不存在</CardTitle>
          <CardDescription>
            这个地址还没有对应的模块。主导航中的项目、消息、任务、联系人和设置都可以正常打开。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/projects">
              <ArrowLeft />
              返回项目
            </Link>
          </Button>
        </CardContent>
      </Card>
    </PageCanvas>
  );
}
