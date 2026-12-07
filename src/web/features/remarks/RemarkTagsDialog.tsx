import { Button, Checkbox, FieldError, Input, Label, TextArea } from '../../app/lenso-controls';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';

import { LIMITS } from '../../../contracts/limits';
import { useRemarkMutations, useRemarks, useTagList, type RemarkTag } from '../../hooks/useRemarks';
import { actorDisplayName, originalNameHint } from '../../lib/remarks';
import { useUpdateWriteBlocked } from '../../pwa/update-store';
import { Modal } from '../overlays/Modal';

/**
 * 联系人/群成员的私有备注与标签编辑器。
 *
 * 全量替换语义：保存时提交当前备注与标签集合，清空备注后不保留隐藏标签。
 * 备注只对当前 owner 可见；`@` 提及和消息署名仍使用真实名称。
 */
export function RemarkTagsDialog({
  open,
  onOpenChange,
  target,
  token,
  returnFocusRef,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: { actor_id: string; name: string };
  token: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onSaved?: (message: string) => void;
}) {
  const writeBlocked = useUpdateWriteBlocked();
  const remarks = useRemarks([target.actor_id], open);
  const tagList = useTagList(open);
  const { saveRemark } = useRemarkMutations();
  const [remark, setRemark] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [newNames, setNewNames] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const entry = remarks.byActor.get(target.actor_id);
  const knownTags = useMemo(() => {
    const byId = new Map<string, RemarkTag>();
    for (const tag of tagList.tags) byId.set(tag.tag_id, tag);
    for (const tag of entry?.tags ?? []) byId.set(tag.tag_id, tag);
    return [...byId.values()].sort((left, right) =>
      left.name !== right.name ? (left.name < right.name ? -1 : 1) : 0,
    );
  }, [tagList.tags, entry]);

  useEffect(() => {
    if (!open) {
      setInitializedFor(null);
      return;
    }
    if (initializedFor === target.actor_id) return;
    if (remarks.loading) return;
    setRemark(entry?.remark ?? '');
    setSelected((entry?.tags ?? []).map((tag) => tag.tag_id));
    setNewNames([]);
    setNewTagInput('');
    setSubmitError('');
    setInitializedFor(target.actor_id);
  }, [open, initializedFor, target.actor_id, remarks.loading, entry]);

  const toggleTag = (tagId: string, checked: boolean) => {
    setSelected((current) =>
      checked
        ? current.includes(tagId)
          ? current
          : [...current, tagId]
        : current.filter((id) => id !== tagId),
    );
  };

  const addNewTag = () => {
    const name = newTagInput.trim();
    if (!name) return;
    if (Array.from(name).length > LIMITS.tagNameMaxChars) {
      setSubmitError(`标签名最多 ${LIMITS.tagNameMaxChars} 个字符`);
      return;
    }
    if (knownTags.some((tag) => tag.name === name) || newNames.includes(name)) {
      const existing = knownTags.find((tag) => tag.name === name);
      if (existing && !selected.includes(existing.tag_id)) {
        if (selected.length + newNames.length >= LIMITS.tagsPerTargetMax) {
          setSubmitError(`每个联系人最多 ${LIMITS.tagsPerTargetMax} 个标签`);
          return;
        }
        setSelected((current) => [...current, existing.tag_id]);
      }
      setNewTagInput('');
      setSubmitError('');
      return;
    }
    if (selected.length + newNames.length >= LIMITS.tagsPerTargetMax) {
      setSubmitError(`每个联系人最多 ${LIMITS.tagsPerTargetMax} 个标签`);
      return;
    }
    setNewNames((current) => [...current, name]);
    setNewTagInput('');
    setSubmitError('');
  };

  const save = async () => {
    if (writeBlocked) {
      setSubmitError('当前页面与服务器版本不兼容，请先更新后再保存');
      return;
    }
    setSubmitError('');
    try {
      await saveRemark.mutateAsync({
        actor_id: target.actor_id,
        remark,
        tag_ids: selected,
        tag_names: newNames,
      });
      onOpenChange(false);
      onSaved?.('已保存备注与标签');
    } catch (error) {
      setSubmitError((error as Error).message || '保存备注失败');
    }
  };

  const clear = () => {
    setRemark('');
    setSelected([]);
    setNewNames([]);
    setNewTagInput('');
    setSubmitError('');
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const tagCount = selected.length + newNames.length;
  const original = originalNameHint(target.name, remark);
  const display = actorDisplayName(target.name, remark);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="备注与标签"
      titleId="remark-tags-title"
      contentId="remark-tags-dialog"
      closeId="remark-tags-close"
      className="remark-dialog"
      returnFocusRef={returnFocusRef}
      footer={
        <div className="row modal-actions">
          <Button id="remark-tags-clear" type="button" disabled={saveRemark.isPending} onClick={clear}>
            清空
          </Button>
          <Button id="remark-tags-cancel" type="button" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            id="remark-tags-save"
            className="primary"
            type="button"
            disabled={
              saveRemark.isPending ||
              writeBlocked ||
              Boolean(remarks.error) ||
              initializedFor !== target.actor_id
            }
            onClick={() => void save()}
          >
            {saveRemark.isPending ? '正在保存…' : '保存'}
          </Button>
        </div>
      }
    >
      <div className="remark-dialog-body">
        <p className="remark-dialog-target" id="remark-tags-target">
          {display}
          {original ? <span className="remark-original">（原名：{original}）</span> : null}
        </p>
        <p className="remark-dialog-hint">备注和标签只有你自己可见，不会通知对方。</p>
        <div className="field">
          <Label htmlFor="remark-tags-input">备注</Label>
          <TextArea
            ref={inputRef}
            id="remark-tags-input"
            rows={2}
            maxLength={LIMITS.remarkMaxChars}
            placeholder="例如：供应商-张工"
            value={remark}
            aria-describedby="remark-tags-remark-hint"
            onChange={(event) => setRemark(event.target.value)}
          />
          <p className="field-hint" id="remark-tags-remark-hint">
            {remark.length}/{LIMITS.remarkMaxChars} 个字符；留空显示原名。
          </p>
        </div>
        <div className="field">
          <span className="remark-field-label" id="remark-tags-label">
            标签（{tagCount}/{LIMITS.tagsPerTargetMax}）
          </span>
          {knownTags.length > 0 ? (
            <div className="remark-tag-options" role="group" aria-labelledby="remark-tags-label">
              {knownTags.map((tag) => (
                <Checkbox
                  key={tag.tag_id}
                  id={`remark-tag-${tag.tag_id}`}
                  className="remark-tag-option"
                  checked={selected.includes(tag.tag_id)}
                  disabled={
                    !selected.includes(tag.tag_id) &&
                    selected.length + newNames.length >= LIMITS.tagsPerTargetMax
                  }
                  onCheckedChange={(checked) => toggleTag(tag.tag_id, checked)}
                >
                  {tag.name}
                </Checkbox>
              ))}
            </div>
          ) : (
            <p className="remark-empty-hint" id="remark-tags-empty">
              还没有标签，可在下面新建。
            </p>
          )}
          {newNames.length > 0 ? (
            <div className="remark-chips" aria-label="新建的标签">
              {newNames.map((name) => (
                <span className="remark-chip" key={name}>
                  {name}
                  <button
                    type="button"
                    className="remark-chip-remove"
                    aria-label={`移除标签 ${name}`}
                    onClick={() => setNewNames((current) => current.filter((item) => item !== name))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className="remark-new-tag-row">
            <Input
              id="remark-tag-new-input"
              type="text"
              autoComplete="off"
              maxLength={LIMITS.tagNameMaxChars}
              placeholder={`新建标签（最多 ${LIMITS.tagNameMaxChars} 字）`}
              aria-label="新建标签名"
              value={newTagInput}
              onChange={(event) => setNewTagInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                addNewTag();
              }}
            />
            <Button id="remark-tag-new-add" type="button" onClick={addNewTag}>
              添加
            </Button>
          </div>
        </div>
        {remarks.error ? (
          <FieldError id="remark-tags-load-error">备注读取失败：{remarks.error}</FieldError>
        ) : null}
        {tagList.error ? (
          <FieldError id="remark-tags-list-error">标签读取失败：{tagList.error}</FieldError>
        ) : null}
        {submitError ? (
          <FieldError id="remark-tags-error">{submitError}</FieldError>
        ) : null}
      </div>
    </Modal>
  );
}
