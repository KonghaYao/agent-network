import { useQuery } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { GroupsList } from '@/features/groups/components/groups-list';
import { roomsQueryOptions } from '@/features/messages/api/rooms';
import { useProjectContext } from '@/features/projects/lib/context';

export function GroupsPage() {
  const { detail } = useProjectContext();
  const rooms = useQuery(roomsQueryOptions);

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <MessagesSquare className="size-4" aria-hidden="true" />
          项目群
          <span className="text-sm font-normal text-muted-foreground tabular-nums">
            {detail.rooms.length}
          </span>
        </CardTitle>
        <CardDescription>
          项目关联的群聊。群成员与消息权限仍由消息模块校验；接受项目邀请不会自动加入已关联群聊，
          已有群聊暂不能关联到项目。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <GroupsList
          rooms={detail.rooms}
          summaries={rooms.data?.rooms}
          summariesPending={rooms.isPending}
          summariesFailed={rooms.isError}
        />
      </CardContent>
    </Card>
  );
}
