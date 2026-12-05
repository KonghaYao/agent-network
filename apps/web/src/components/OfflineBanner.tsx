import { useEffect, useRef, useState } from 'react';

export function OfflineBanner() {
  const [navigatorOffline, setNavigatorOffline] = useState(() => !navigator.onLine);
  const [networkFailed, setNetworkFailed] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const offline = navigatorOffline || networkFailed;
  const wasOffline = useRef(offline);

  useEffect(() => {
    const sync = () => setNavigatorOffline(!navigator.onLine);
    const networkError = () => setNetworkFailed(true);
    const networkOk = () => setNetworkFailed(false);

    // `navigator.onLine` is unreliable in emulated/partial outages; a failed
    // same-origin API request is the authoritative signal for this banner.
    sync();
    const interval = window.setInterval(sync, 2000);
    window.addEventListener('offline', sync);
    window.addEventListener('online', sync);
    window.addEventListener('webots:network-error', networkError);
    window.addEventListener('webots:network-ok', networkOk);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('offline', sync);
      window.removeEventListener('online', sync);
      window.removeEventListener('webots:network-error', networkError);
      window.removeEventListener('webots:network-ok', networkOk);
    };
  }, []);

  useEffect(() => {
    if (offline) {
      setRecovered(false);
    } else if (wasOffline.current) {
      setRecovered(true);
    }
    wasOffline.current = offline;
  }, [offline]);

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
