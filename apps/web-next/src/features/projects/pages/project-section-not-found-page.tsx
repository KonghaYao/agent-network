import { ArrowLeft, Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useProjectContext } from '@/features/projects/lib/context';
import { projectTabPath } from '@/features/projects/lib/project-rules';

export function ProjectSectionNotFoundPage() {
  const { detail } = useProjectContext();
  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Compass className="size-4" aria-hidden="true" />
          项目分区不存在
        </CardTitle>
        <CardDescription>当前地址不是有效的项目分区，可能来自旧链接或拼写错误。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <Link to={projectTabPath(detail.project.id, 'board')}>
            <ArrowLeft />
            返回 Board
          </Link>
        </Button>
        <Button asChild variant="ghost">
          <Link to="/projects">项目列表</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
