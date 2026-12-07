import { ApiError } from '@/lib/api/types';

export interface LibraryErrorDescription {
  readonly title: string;
  readonly message: string;
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
}

export function isStaleRevision(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'STALE_REVISION';
}

export function isLibraryUnavailable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === 'UNAVAILABLE' || error.status === 503 || error.status === 502)
  );
}

export function describeLibraryError(error: unknown): LibraryErrorDescription {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return {
        title: '登录已失效',
        message: '请重新登录后再访问项目资料库。',
        status: error.status,
        code: error.code,
        retryable: false,
      };
    }
    if (error.status === 413) {
      return {
        title: '文件超过大小上限',
        message: '单个文件不能超过 16 MiB。请压缩或拆分后再上传。',
        status: error.status,
        code: error.code,
        retryable: false,
      };
    }
    if (error.status === 403) {
      return {
        title: '没有文件权限',
        message:
          error.code === 'CSRF_MISSING'
            ? '页面会话已过期，请刷新页面后重试。'
            : '当前项目角色不允许这个操作。文件权限由服务端复核，链接本身不会授权。',
        status: error.status,
        code: error.code,
        retryable: false,
      };
    }
    if (error.status === 404) {
      return {
        title: '文件或资料库不存在',
        message: '它可能已被移动，或你已经没有当前项目的访问权限。',
        status: error.status,
        code: error.code,
        retryable: false,
      };
    }
    if (error.code === 'STALE_REVISION') {
      return {
        title: '文件已被更新',
        message: '你看到的不是最新版本。请重新加载最新内容后再保存，避免覆盖他人的修改。',
        status: error.status,
        code: error.code,
        retryable: false,
      };
    }
    if (error.code === 'UNAVAILABLE' || error.status === 503) {
      return {
        title: 'Library 暂时不可用',
        message: '文件服务正在初始化，或暂时不可用。可以稍后重试；重试不会创建第二个空间。',
        status: error.status,
        code: error.code,
        retryable: true,
      };
    }
    if (error.code === 'CONFLICT') {
      return {
        title: '操作冲突',
        message: error.message.toLowerCase().includes('exist')
          ? '目标路径已存在。请换一个文件名或目录。'
          : '文件状态已变化，请刷新后重试。',
        status: error.status,
        code: error.code,
        retryable: true,
      };
    }
    if (error.code === 'INVALID_ARGUMENT' && /exist/i.test(error.message)) {
      return {
        title: '目标路径已存在',
        message: '同名文件或目录已经存在，请换一个文件名。',
        status: error.status,
        code: error.code,
        retryable: false,
      };
    }
    return {
      title: '文件操作失败',
      message: error.message.length > 0 ? error.message : '请稍后重试。',
      status: error.status,
      code: error.code,
      retryable: error.status >= 500,
    };
  }
  if (error instanceof Error && error.message.length > 0) {
    return {
      title: '文件操作失败',
      message: error.message,
      status: 0,
      code: 'UNKNOWN',
      retryable: true,
    };
  }
  return {
    title: '文件操作失败',
    message: '网络请求失败，请检查连接后重试。',
    status: 0,
    code: 'UNKNOWN',
    retryable: true,
  };
}

export function libraryErrorMessage(error: unknown): string {
  const described = describeLibraryError(error);
  return `${described.title}：${described.message}`;
}
