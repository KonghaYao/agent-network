import { Tooltip } from '../../app/lenso-tooltip';
import { lazy, Suspense, useState } from 'react';

import { Button } from '../../app/lenso-controls';
import { Link } from '../../app/router';
import { useWebSession } from '../../hooks/useWebSession';
import type { WebIdentity } from '../../lib/identity';
import { openInstallGuide } from '../../pwa/install-guide-store';
import { ActorAvatar } from '../avatar/ActorAvatar';
import { FocusEntry } from '../focus/FocusEntry';
import { openActorIntro } from '../intro/intro-store';
import { AgentAvatarMenu } from '../memory/AgentAvatarMenu';
import { ArchiveAgentsDialog } from '../overlays/ArchiveAgentsDialog';
import { AvatarEditDialog } from '../overlays/AvatarEditDialog';
import { DeviceHandoffDialog } from '../overlays/DeviceHandoffDialog';
import { LogoutDialog } from '../overlays/LogoutDialog';
import { MeRenameDialog } from '../overlays/MeRenameDialog';
import { NewAgentDialog } from '../overlays/NewAgentDialog';
import { ARCHIVE_INNER, LOGOUT_INNER, PENCIL_INNER } from './account-icons';

const MemoryDialog = lazy(() =>
  import('../panels/MemoryDialog').then((module) => ({ default: module.MemoryDialog })),
);

/** 账号区「我的介绍」：身份卡轮廓，跟随账号图标尺寸与配色。 */
function IntroIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8.5" cy="10.5" r="2" />
      <path d="M5.8 16c.6-1.5 1.6-2.2 2.7-2.2s2.1.7 2.7 2.2" />
      <path d="M14 10h4M14 13h4" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 -3 31 31"
      width="14"
      height="14"
      fill="none"
      overflow="visible"
      className="kubai-icon kubai-icon-pencil"
      aria-hidden="true"
      focusable="false"
      data-kubai-icon="account-edit"
      dangerouslySetInnerHTML={{ __html: PENCIL_INNER }}
    />
  );
}

function ArchiveIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 -3 31 31"
      width="16"
      height="16"
      fill="none"
      overflow="visible"
      className="kubai-icon kubai-icon-archive"
      aria-hidden="true"
      focusable="false"
      data-kubai-icon="archived-agents"
      style={{ color: '#c47a00' }}
      dangerouslySetInnerHTML={{ __html: ARCHIVE_INNER }}
    />
  );
}

function LogoutIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 -3 31 31"
      width="16"
      height="16"
      fill="none"
      overflow="visible"
      className="kubai-icon kubai-icon-log-out"
      aria-hidden="true"
      focusable="false"
      data-kubai-icon="logout"
      style={{ color: '#e5484d' }}
      dangerouslySetInnerHTML={{ __html: LOGOUT_INNER }}
    />
  );
}

function AvatarEditIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
      <circle cx="12" cy="13" r="3.2" />
    </svg>
  );
}

/**
 * 账号头像：上传图片优先，其次本地品牌图标，最后名称色首字。
 *
 * 图片加载失败时由 `ActorAvatar` 移除图片并回退首字，不显示破图。
 */
function AccountAvatar({ me }: { me: WebIdentity | null }) {
  return (
    <ActorAvatar
      id="account-avatar"
      className="account-avatar"
      name={me?.name ?? '?'}
      avatarUrl={me?.avatar_url}
      kind={me?.kind}
      brandFallback={Boolean(me)}
    />
  );
}

/**
 * 侧栏左下角账号区（legacy 外观）。
 *
 * 结构固定为「首字头像 + 名称行（改名铅笔、头像、我的介绍）+ 横向操作行」：
 * 新建 Agent、配对设备、记忆三个文字入口，以及已归档与退出两个图标入口。
 * 登录后才显示名称编辑与操作行；移动端列表页沿用同一套 CSS 自动换行。
 *
 * 移动端聊天头部仍使用 `AccountMenu`；两个入口不会在同一页面出现。
 * 凭据只从 session 读取，不写入 DOM 或日志。
 */
export function SidebarAccount({ me }: { me: WebIdentity | null }) {
  const session = useWebSession();
  const token = session.session?.token ?? null;
  const [renameOpen, setRenameOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [newAgentOpen, setNewAgentOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);

  const closeAndReturnFocus = (
    setter: (open: boolean) => void,
    triggerId: string,
  ): ((open: boolean) => void) => {
    return (open) => {
      setter(open);
      if (open) return;
      requestAnimationFrame(() => {
        document.getElementById(triggerId)?.focus();
      });
    };
  };

  return (
    <>
      <div className="account" id="account">
        {me?.kind === 'agent' ? (
          <AgentAvatarMenu
            target={{ actor_id: me.actor_id, name: me.name }}
            label={`${me.name} 的账号头像`}
            menuLabel="查看我的记忆"
          >
            <AccountAvatar me={me} />
          </AgentAvatarMenu>
        ) : (
          <AccountAvatar me={me} />
        )}
        <div className="account-main">
          <div className="account-name-row">
            <span className="account-name" id="account-name">
              {me ? me.name : '未登录'}
            </span>
            {me ? (
              <Tooltip as={Button}
                className="account-edit"
                id="account-rename"
                type="button"
                variant="borderless"
                isIconOnly
                aria-label="编辑姓名"
                hint="编辑姓名"
                aria-haspopup="dialog"
                aria-controls="me-rename-dialog"
                aria-expanded={renameOpen}
                onClick={() => setRenameOpen(true)}
              >
                <PencilIcon />
              </Tooltip>
            ) : null}
            {me ? (
              <Tooltip as={Button}
                className="account-edit"
                id="account-avatar-edit"
                type="button"
                variant="borderless"
                isIconOnly
                aria-label="修改头像"
                hint="修改头像"
                aria-haspopup="dialog"
                aria-controls="avatar-edit-dialog"
                aria-expanded={avatarOpen}
                onClick={() => setAvatarOpen(true)}
              >
                <AvatarEditIcon />
              </Tooltip>
            ) : null}
            {me ? (
              <Tooltip as={Button}
                className="account-edit"
                id="account-intro"
                type="button"
                variant="borderless"
                isIconOnly
                aria-label="我的介绍"
                hint="我的介绍"
                aria-haspopup="dialog"
                aria-controls="actor-intro-dialog"
                onClick={() =>
                  openActorIntro(
                    { actor_id: me.actor_id, name: me.name },
                    { returnFocus: () => document.getElementById('account-intro') },
                  )
                }
              >
                <IntroIcon />
              </Tooltip>
            ) : null}
            <FocusEntry me={me} />
          </div>
          {!me && session.status === 'pairing-required' ? (
            <div className="account-actions account-guest-actions">
              <Link className="account-scan" id="account-pair" to="/pair">
                连接已有账号
              </Link>
              <Button
                className="account-scan"
                id="account-install-guide"
                type="button"
                variant="borderless"
                onClick={openInstallGuide}
              >
                安装 WeBots
              </Button>
            </div>
          ) : null}
          {me ? (
            <div className="account-actions">
              <Button
                className="account-scan"
                id="new-agent"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="new-agent-modal"
                aria-expanded={newAgentOpen}
                onClick={() => setNewAgentOpen(true)}
              >
                新建 Agent
              </Button>
              <Button
                className="account-scan"
                id="device-handoff"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="handoff-modal"
                aria-expanded={handoffOpen}
                onClick={() => setHandoffOpen(true)}
              >
                配对设备
              </Button>
              <Button
                className="account-scan"
                id="memory-open"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="memory-drawer"
                aria-expanded={memoryOpen}
                onClick={() => setMemoryOpen(true)}
              >
                记忆
              </Button>
              <Tooltip as={Button}
                className="account-icon"
                id="archived-agents"
                type="button"
                variant="borderless"
                isIconOnly
                aria-label="已归档 Agents"
                hint="已归档 Agents"
                aria-haspopup="dialog"
                aria-controls="archive-popover"
                aria-expanded={archiveOpen}
                onClick={() => setArchiveOpen(true)}
              >
                <ArchiveIcon />
              </Tooltip>
              <Tooltip as={Button}
                className="account-icon"
                id="logout"
                type="button"
                variant="borderless"
                isIconOnly
                aria-label="退出登录"
                hint="退出登录"
                aria-haspopup="dialog"
                aria-controls="logout-modal"
                aria-expanded={logoutOpen}
                onClick={() => setLogoutOpen(true)}
              >
                <LogoutIcon />
              </Tooltip>
            </div>
          ) : null}
        </div>
      </div>
      {token && me ? (
        <MeRenameDialog
          open={renameOpen}
          onOpenChange={closeAndReturnFocus(setRenameOpen, 'account-rename')}
          currentName={me.name}
          token={token}
        />
      ) : null}
      {token && me ? (
        <AvatarEditDialog
          open={avatarOpen}
          onOpenChange={closeAndReturnFocus(setAvatarOpen, 'account-avatar-edit')}
          identity={me}
          token={token}
        />
      ) : null}
      <NewAgentDialog
        open={newAgentOpen}
        onOpenChange={closeAndReturnFocus(setNewAgentOpen, 'new-agent')}
        identity={me}
        token={token}
      />
      <DeviceHandoffDialog
        open={handoffOpen}
        onOpenChange={closeAndReturnFocus(setHandoffOpen, 'device-handoff')}
        token={token}
      />
      <ArchiveAgentsDialog
        open={archiveOpen}
        onOpenChange={closeAndReturnFocus(setArchiveOpen, 'archived-agents')}
      />
      {memoryOpen ? (
        <Suspense fallback={null}>
          <MemoryDialog
            open={memoryOpen}
            onOpenChange={closeAndReturnFocus(setMemoryOpen, 'memory-open')}
          />
        </Suspense>
      ) : null}
      <LogoutDialog
        open={logoutOpen}
        onOpenChange={closeAndReturnFocus(setLogoutOpen, 'logout')}
      />
    </>
  );
}
