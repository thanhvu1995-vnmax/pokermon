/**
 * utils.js - Tiện ích dùng chung cho client
 */

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

/** Escape dữ liệu do người dùng nhập (tên, chat...) trước khi đưa vào innerHTML (chống XSS) */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"'`]/g, (ch) => HTML_ESCAPES[ch]);
}

/** Chuỗi hex ngẫu nhiên an toàn (dùng cho id / token phiên) */
export function randomHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Thiết bị cảm ứng / màn hình nhỏ */
export function isCompactViewport() {
  return window.matchMedia('(max-width: 760px), (max-height: 520px)').matches;
}

/** Thông báo nhỏ không chặn thao tác (thay cho alert() vốn rất khó chịu trên điện thoại) */
export function showToast(message, kind = 'info', durationMs = 3200) {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-host';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, durationMs);
}
