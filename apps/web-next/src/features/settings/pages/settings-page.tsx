import { useEffect } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Check, MonitorCog, RotateCcw, Settings, UserRound } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { NextStepList, PageCanvas, PageIntro } from '@/components/layout/page';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { meQueryOptions } from '@/features/auth/api';
import {
  profileFormSchema,
  type ProfileFormValues,
} from '@/features/settings/schemas/settings-schema';
import { getInitials } from '@/lib/utils/initials';

export function SettingsPage() {
  const me = useQuery(meQueryOptions);
  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileFormSchema),
    defaultValues: { displayName: '' },
    mode: 'onBlur',
  });
  const { reset } = form;

  const profileName = me.data?.user.displayName ?? '';
  useEffect(() => {
    if (profileName.length > 0) reset({ displayName: profileName });
  }, [profileName, reset]);

  const watchedName = useWatch({ control: form.control, name: 'displayName' });
  const displayNameError = form.formState.errors.displayName?.message;
  const organizationName = me.data?.organization?.name ?? '个人空间';

  const submitProfile = (values: ProfileFormValues): void => {
    toast.success('示例资料已校验', {
      description: `${values.displayName} · 本阶段不会写入后端。`,
    });
  };

  return (
    <PageCanvas>
      <PageIntro
        icon={Settings}
        eyebrow="账号"
        title="设置"
        description="设置页用于验证 react-hook-form + zod 的工程基线。当前表单只做客户端校验，不会调用写入接口。"
      />

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <UserRound className="size-4" aria-hidden="true" />
              个人资料
            </CardTitle>
            <CardDescription>示例字段：显示名称。提交后只展示 toast，不写入后端。</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-5"
              onSubmit={form.handleSubmit(submitProfile)}
              noValidate
            >
              <div className="flex items-center gap-3">
                <Avatar className="size-11">
                  <AvatarFallback>{getInitials(watchedName || '?')}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{watchedName || '未命名账号'}</p>
                  <p className="text-xs text-muted-foreground">{organizationName}</p>
                </div>
              </div>

              <Separator />

              <div className="grid gap-2">
                <Label htmlFor="display-name">显示名称</Label>
                <Input
                  id="display-name"
                  autoComplete="name"
                  placeholder="输入 2–32 个字符"
                  aria-invalid={displayNameError !== undefined}
                  aria-describedby={
                    displayNameError === undefined ? undefined : 'display-name-error'
                  }
                  {...form.register('displayName')}
                />
                {displayNameError === undefined ? (
                  <p className="text-[11px] text-muted-foreground">
                    显示名称会出现在项目、消息和投递回执中。
                  </p>
                ) : (
                  <p id="display-name-error" className="text-[11px] text-destructive">
                    {displayNameError}
                  </p>
                )}
              </div>

              <div className="grid gap-2">
                <Label htmlFor="organization">当前组织</Label>
                <Input id="organization" value={organizationName} disabled readOnly />
                <p className="text-[11px] text-muted-foreground">
                  组织切换沿用 BFF 的 /api/org/switch，本里程碑不实现切换 UI。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm">
                  <Check />
                  校验示例
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    form.reset({ displayName: profileName });
                  }}
                >
                  <RotateCcw />
                  重置
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <div className="flex flex-col gap-4">
          <Card className="shadow-xs">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <MonitorCog className="size-4" aria-hidden="true" />
                外观
              </CardTitle>
              <CardDescription>浅色和暗色共用一套 CSS 变量。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm">主题</span>
                <Badge variant="muted" className="font-normal">
                  跟随系统
                </Badge>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                使用 <code className="text-[10px]">prefers-color-scheme</code> 自动切换，同时保留{' '}
                <code className="text-[10px]">.dark</code> 类以便后续手动主题。
              </p>
            </CardContent>
          </Card>

          <Card className="border-dashed shadow-none">
            <CardHeader>
              <CardTitle className="text-sm">账号信息</CardTitle>
              <CardDescription>来自真实 /api/me。</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-2 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">账号</dt>
                  <dd className="truncate">{me.data?.user.displayName ?? '加载中'}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">组织</dt>
                  <dd className="truncate">{organizationName}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">Scope</dt>
                  <dd className="tabular-nums">{me.data?.scopes.length ?? '—'}</dd>
                </div>
              </dl>
            </CardContent>
          </Card>
        </div>
      </div>

      <NextStepList
        title="设置模块下一阶段"
        description="设置模块会保持表单 schema 与 API 契约分离，避免页面内手写校验。"
        items={[
          {
            title: '资料写入',
            description: '接入更新接口、CSRF 与乐观更新。',
          },
          {
            title: '组织切换',
            description: '切换组织后刷新 /api/me 与所有组织级查询。',
          },
          {
            title: '通知偏好',
            description: '按会话、任务和 Agent 回执配置提醒。',
          },
          {
            title: '主题与密度',
            description: '手动主题、紧凑模式与字体大小。',
          },
        ]}
      />
    </PageCanvas>
  );
}
