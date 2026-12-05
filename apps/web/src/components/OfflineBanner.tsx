import { useEffect, useState } from 'react';

export function OfflineBanner() {
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const [recovered, setRecovered] = useState(false);

  useEffect(() => {
    const goOffline = () => {
      setOffline(true);
      setRecovered(false);
    };
    const goOnline = () => {
      setOffline(false);
      setRecovered(true);
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  useEffect(() => {
    if (!recovered) return;
    const timer = window.setTimeout(() => setRecovered(false), 5000);
    return () => window.clearTimeout(timer);
  }, [recovered]);

  if (!offline && !recovered) return null;

  return (
    <div
      className={`offline-banner ${offline ? 'offline-down' : 'offline-up'}`}
      role="status"
      aria-live="polite"
      data-testid="offline-banner"
    >
      <span aria-hidden="true">{offline ? '◌' : '✓'}</span>
      {offline
        ? '网络已断开。当前页面不会自动重试，恢复连接后请重新加载或点击重试。'
        : '网络已恢复。可以重试刚才的操作。'}
    </div>
  );
}
