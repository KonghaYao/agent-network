/** 卡片进度的领域校验：只接受 0–100 的整数。 */

import { BusinessError } from '../../contracts/errors';

export function focusProgressValue(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new BusinessError('INVALID_ARGUMENT', 'progress 必须是 0–100 的整数');
  }
  return value;
}
