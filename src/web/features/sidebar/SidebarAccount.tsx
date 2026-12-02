import { Tooltip } from '../../app/lenso-tooltip';
import { lazy, Suspense, useState } from 'react';

import { Button } from '../../app/lenso-controls';
import { Link } from '../../app/router';
import { useWebSession } from '../../hooks/useWebSession';
import type { WebIdentity } from '../../lib/identity';
import { openInstallGuide } from '../../pwa/install-guide-store';
import { ActorAvatar } from '../avatar/ActorAvatar';
import { ActorKindBadge } from '../avatar/ActorKindBadge';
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
 * 账号操作入口图标：与归档/退出共用 1.7 描边，命名语义与按钮文案一致。
 */
function NewAgentIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19c.6-3.1 2.9-5 5.5-5s4.9 1.9 5.5 5" />
      <path d="M18.5 8v5M16 10.5h5" />
    </svg>
  );
}

function PairDeviceIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="3" y="5" width="8.5" height="14" rx="2" />
      <rect x="15" y="9" width="6" height="10" rx="1.5" />
      <path d="M11.5 12h3.5" />
    </svg>
  );
}

function MemoryIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="7" y="7" width="10" height="10" rx="2" />
      <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  );
}

function IntroIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <circle cx="8.5" cy="11" r="1.8" />
      <path d="M5.8 16c.4-1.6 1.5-2.4 2.7-2.4s2.3.8 2.7 2.4" />
      <path d="M14.5 10.5h3.5M14.5 13.5h3.5" />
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
 * 侧栏左下角账号卡片。
 *
 * 结构分四层：身份行（头像、名称、类型标签、改名/头像 ghost 按钮）、
 * 独立的「我的看板」行、2×2 的四个文字入口，以及底部归档/退出图标。
 * 登录后才显示名称编辑与操作区；移动端沿用同一套 CSS 放大命中区。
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
  const [moreOpen, setMoreOpen] = useState(false);

  const closeAndReturnFocus = (
    setter: (open: boolean) => void,
    triggerId: string,
  ): ((open: boolean) => void) => {
    return (open) => {
      setter(open);
      if (open) return;
      requestAnimationFrame(() => {
        const trigger = document.getElementById(triggerId);
        // 移动端桌面编辑按钮被隐藏；弹窗关闭后回到当前可见的「更多」入口。
        if (trigger && trigger.getClientRects().length > 0) trigger.focus();
        else document.getElementById('account-more')?.focus();
      });
    };
  };

  return (
    <>
      <div
        className="account"
        id="account"
        data-account-more={moreOpen ? 'open' : 'closed'}
      >
        <div className="account-identity">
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
              {me ? <ActorKindBadge className="account-kind" kind={me.kind} /> : null}
            </div>
          </div>
          {me ? (
            <div className="account-identity-actions">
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
              <Tooltip as={Button}
                className="account-more-toggle"
                id="account-more"
                type="button"
                variant="borderless"
                isIconOnly
                aria-label="更多账号操作"
                hint="更多账号操作"
                aria-expanded={moreOpen}
                aria-controls="account-more-panel"
                onClick={() => setMoreOpen((open) => !open)}
              >
                <MoreIcon />
              </Tooltip>
            </div>
          ) : null}
        </div>
        <FocusEntry me={me} />
        {!me && session.status === 'pairing-required' ? (
          <div className="account-actions account-guest-actions">
            <Link className="account-action" id="account-pair" to="/pair">
              连接已有账号
            </Link>
            <Button
              className="account-action"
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
          <div className="account-actions" id="account-more-panel">
            <div className="account-profile-actions">
              <Button
                className="account-action"
                id="account-rename-mobile"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="me-rename-dialog"
                aria-expanded={renameOpen}
                onClick={() => setRenameOpen(true)}
              >
                <PencilIcon />
                <span>改名称</span>
              </Button>
              <Button
                className="account-action"
                id="account-avatar-mobile"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="avatar-edit-dialog"
                aria-expanded={avatarOpen}
                onClick={() => setAvatarOpen(true)}
              >
                <AvatarEditIcon />
                <span>改头像</span>
              </Button>
            </div>
            <div className="account-grid">
              <Button
                className="account-action"
                id="new-agent"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="new-agent-modal"
                aria-expanded={newAgentOpen}
                onClick={() => setNewAgentOpen(true)}
              >
                <NewAgentIcon />
                <span>新建 Agent</span>
              </Button>
              <Button
                className="account-action"
                id="device-handoff"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="handoff-modal"
                aria-expanded={handoffOpen}
                onClick={() => setHandoffOpen(true)}
              >
                <PairDeviceIcon />
                <span>配对设备</span>
              </Button>
              <Button
                className="account-action"
                id="memory-open"
                type="button"
                variant="borderless"
                aria-haspopup="dialog"
                aria-controls="memory-drawer"
                aria-expanded={memoryOpen}
                onClick={() => setMemoryOpen(true)}
              >
                <MemoryIcon />
                <span>记忆</span>
              </Button>
              <Button
                className="account-action"
                id="account-intro"
                type="button"
                variant="borderless"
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
                <span>我的介绍</span>
              </Button>
            </div>
            <div className="account-footer">
              <Tooltip as={Button}
                className="account-icon account-icon-warning"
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
                className="account-icon account-icon-danger"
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
          </div>
        ) : null}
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
