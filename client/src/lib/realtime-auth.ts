/**
 * リアルタイム接続のURL構築。
 *
 * 認証は HttpOnly のセッションクッキー（server/auth.ts 参照）で行うため、
 * ブラウザ向けバンドルにトークンを埋め込まない。WebSocket へのリクエストには
 * 同一オリジンのクッキーが自動的に送られる。
 */
export function getRealtimeWebSocketUrl(): string {
  const url = new URL("/realtime", window.location.href);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}
