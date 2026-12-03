import './style.css';

const DEFAULT_PROD_API_BASE = 'https://christmas-gesture-tree-api-8ho4.onrender.com';
const DEVICE_ID_KEY = 'christmas-tree-device-id-v1';
const DEVICE_PASS_KEY = 'christmas-tree-device-pass-v1';
const PENDING_ORDER_KEY = 'christmas-tree-pending-order-v1';
const PACKAGE_ID = 'device-pass';

function resolveApiBase() {
  const configured = (import.meta.env.VITE_API_BASE || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  const host = window.location.hostname;
  if (host === '127.0.0.1' || host === 'localhost') {
    return 'http://127.0.0.1:3000';
  }
  return DEFAULT_PROD_API_BASE;
}

const API_BASE = resolveApiBase();

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore private browsing storage restrictions.
  }
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore private browsing storage restrictions.
  }
}

function getOrCreateDeviceId() {
  const existing = safeStorageGet(DEVICE_ID_KEY);
  if (existing && /^[a-zA-Z0-9_-]{16,96}$/.test(existing)) {
    return existing;
  }
  const bytes = new Uint8Array(18);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const generated = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  safeStorageSet(DEVICE_ID_KEY, generated);
  return generated;
}

function readSavedPass() {
  const raw = safeStorageGet(DEVICE_PASS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.token === 'string' && parsed.token.includes('.')) {
      return parsed;
    }
  } catch {
    // Corrupted storage entry.
  }
  return null;
}

function saveVerifiedPass({ token, outTradeNo = '', amount = '0.99', paidAt = '' }) {
  safeStorageSet(
    DEVICE_PASS_KEY,
    JSON.stringify({
      token,
      outTradeNo,
      amount,
      paidAt,
      verifiedAt: new Date().toISOString(),
    })
  );
  safeStorageRemove(PENDING_ORDER_KEY);
}

function clearSavedPass() {
  safeStorageRemove(DEVICE_PASS_KEY);
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyPassWithServer(token, timeoutMs = 8000) {
  const { response, data } = await fetchJsonWithTimeout(
    `${API_BASE}/api/webpay/pass/verify`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    },
    timeoutMs
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return data;
}

function detectClientInfo() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isInAppBrowser =
    /MicroMessenger|QQ\/|Weibo|ByteLocale|aweme|BytedanceWebview|DingTalk/i.test(ua);
  const isTouchMac =
    typeof navigator !== 'undefined' &&
    navigator.maxTouchPoints > 1 &&
    /Macintosh/i.test(ua);
  const isMobile =
    /Android|iPhone|iPod|iPad|HarmonyOS|Mobile|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(
      ua
    ) || isTouchMac;
  return { isMobile, isInAppBrowser };
}

function cleanupSubmitForms() {
  document.querySelectorAll('[data-alipay-submit-form="1"]').forEach((el) => el.remove());
}

function submitAlipayForm(paymentHtml) {
  cleanupSubmitForms();
  const container = document.createElement('div');
  container.setAttribute('data-alipay-submit-form', '1');
  container.innerHTML = paymentHtml;
  container.style.position = 'fixed';
  container.style.left = '-9999px';
  container.style.top = '0';
  container.style.width = '1px';
  container.style.height = '1px';
  container.style.overflow = 'hidden';
  container.style.opacity = '0';
  container.style.pointerEvents = 'none';
  document.body.appendChild(container);
  const form = container.querySelector('form');
  if (form) {
    form.submit();
    return true;
  }
  container.remove();
  return false;
}

const gate = document.getElementById('auth-gate');
const card = gate?.querySelector('.gate-card');
const template = document.getElementById('app-template');
const payButton = document.getElementById('gate-pay-btn');
const payDesc = document.getElementById('gate-pay-desc');
const inAppTip = document.getElementById('gate-inapp-tip');
const checkPendingButton = document.getElementById('gate-check-pending');
const statusEl = document.getElementById('gate-status');
const errorEl = document.getElementById('gate-error');
const recoverToggle = document.getElementById('gate-recover-toggle');
const recoverForm = document.getElementById('gate-recover-form');
const orderInput = document.getElementById('gate-order-input');
const recoverSubmit = document.getElementById('gate-recover-submit');

let unlocked = false;
let autoCheckingPending = false;

function showStatus(message) {
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.hidden = !message;
  if (message && errorEl) errorEl.hidden = true;
}

function showError(message) {
  if (!errorEl) return;
  errorEl.textContent = message;
  errorEl.hidden = !message;
  if (message && statusEl) statusEl.hidden = true;
  if (message && card) {
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
  }
}

async function unlockApp({ instant = false } = {}) {
  if (unlocked) return;
  unlocked = true;
  cleanupSubmitForms();

  if (template) {
    document.body.insertBefore(template.content.cloneNode(true), gate);
    template.remove();
  }

  if (instant && gate) {
    gate.remove();
  }

  await import('./main.js');

  if (!instant && gate) {
    gate.classList.add('unlocking');
    const removeGate = () => gate.remove();
    gate.addEventListener('transitionend', removeGate, { once: true });
    setTimeout(removeGate, 420);
  }
}

function refreshPendingButton() {
  const pendingOrder = safeStorageGet(PENDING_ORDER_KEY);
  if (checkPendingButton) {
    checkPendingButton.hidden = !pendingOrder;
  }
}

async function verifyOrderAndUnlock(orderNo, { silent = false } = {}) {
  const cleanOrderNo = String(orderNo || '').trim();
  if (!cleanOrderNo) {
    if (!silent) showError('请输入商户订单号（WP_...）或支付宝交易号。');
    return false;
  }
  if (!silent) showStatus('正在向支付宝核验订单支付状态，请稍候...');
  try {
    const payload = cleanOrderNo.startsWith('WP_')
      ? { outTradeNo: cleanOrderNo }
      : { tradeNo: cleanOrderNo, outTradeNo: cleanOrderNo };
    const { response, data } = await fetchJsonWithTimeout(
      `${API_BASE}/api/webpay/pass/recover`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': getOrCreateDeviceId(),
        },
        body: JSON.stringify(payload),
      },
      silent ? 12000 : 25000
    );
    if (response.ok && data.businessState === 'PAID' && data.devicePassToken) {
      saveVerifiedPass({
        token: data.devicePassToken,
        outTradeNo: data.order?.outTradeNo || cleanOrderNo,
        amount: data.order?.totalAmount || '0.99',
        paidAt: data.order?.paidAt || new Date().toISOString(),
      });
      showStatus('支付已确认！本设备已永久解锁，正在进入圣诞星愿...');
      await unlockApp();
      return true;
    }
    if (!silent) {
      showError(data.message || '暂未查询到该订单的已支付记录，如刚完成付款请稍等几秒后重试。');
    }
    return false;
  } catch {
    if (!silent) {
      showError('暂时无法连接支付验证服务（首次唤醒可能需要 15–30 秒），请稍后再试。');
    }
    return false;
  }
}

async function tryAutoVerifyPendingOrder() {
  if (unlocked || autoCheckingPending) return;
  const pendingOrder = safeStorageGet(PENDING_ORDER_KEY);
  if (!pendingOrder) return;
  autoCheckingPending = true;
  try {
    await verifyOrderAndUnlock(pendingOrder, { silent: true });
  } finally {
    autoCheckingPending = false;
  }
}

async function handleUnlockFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const unlockPass = params.get('unlock_pass');
  if (!unlockPass) return false;

  params.delete('unlock_pass');
  const nextQuery = params.toString();
  const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
  window.history.replaceState({}, '', cleanUrl);

  if (gate) gate.hidden = false;
  showStatus('正在核验支付宝付款凭证，请稍候...');

  try {
    const verified = await verifyPassWithServer(unlockPass, 25000);
    if (verified?.valid) {
      saveVerifiedPass({
        token: unlockPass,
        outTradeNo: verified.outTradeNo || '',
        amount: verified.amount || '0.99',
        paidAt: verified.paidAt || '',
      });
      showStatus('本设备永久通行证已生效，正在开启圣诞星愿...');
      await unlockApp();
      return true;
    }
    showError('支付凭证无效或已退款，请重新支付或使用订单号查询。');
  } catch {
    showError('验证服务正在唤醒，请稍后刷新页面或点击下方「我已完成支付，立即验证解锁」。');
  }
  return false;
}

async function bootGate() {
  // 1. Check freshly returned signed pass from /pay/return
  if (await handleUnlockFromUrl()) {
    return;
  }

  // 2. Check existing single-device permanent pass stored in localStorage
  const savedPass = readSavedPass();
  if (savedPass) {
    try {
      const verified = await verifyPassWithServer(savedPass.token, 4500);
      if (verified?.valid) {
        await unlockApp({ instant: true });
        return;
      }
      clearSavedPass();
    } catch {
      // Backend cold start or offline: allow previously server-verified device pass smoothly.
      if (savedPass.verifiedAt) {
        await unlockApp({ instant: true });
        void verifyPassWithServer(savedPass.token, 20000)
          .then((check) => {
            if (check && check.valid === false) {
              clearSavedPass();
              window.location.reload();
            }
          })
          .catch(() => {});
        return;
      }
    }
  }

  // 3. Show payment unlock gate
  if (!gate) return;
  gate.hidden = false;
  refreshPendingButton();

  const { isMobile, isInAppBrowser } = detectClientInfo();
  if (isInAppBrowser && inAppTip) {
    inAppTip.textContent =
      '提示：当前在微信或 App 内置浏览器中，无法直接拉起支付宝 App。请点击右上角「···」选择「在默认浏览器 / Safari 中打开」后再支付。';
    inAppTip.hidden = false;
  } else if (isMobile) {
    if (payButton) payButton.textContent = '打开支付宝 App 支付 ¥0.99 解锁';
    if (payDesc) payDesc.textContent = '点击自动跳转支付宝 App，付款完成后返回即解锁';
  }

  // Silently warm up Render free-tier backend while user reads the unlock card.
  fetch(`${API_BASE}/health`, { method: 'GET', mode: 'cors' }).catch(() => {});

  // Clean up submitted forms and auto-check pending order when user switches back from Alipay App.
  window.addEventListener('pageshow', (event) => {
    cleanupSubmitForms();
    if (payButton && !unlocked) payButton.disabled = false;
    refreshPendingButton();
    if (event.persisted || safeStorageGet(PENDING_ORDER_KEY)) {
      void tryAutoVerifyPendingOrder();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !unlocked) {
      cleanupSubmitForms();
      if (payButton) payButton.disabled = false;
      refreshPendingButton();
      void tryAutoVerifyPendingOrder();
    }
  });

  async function requestOrderWithRetry() {
    const maxAttempts = 2;
    const quitUrl = `${window.location.origin}${window.location.pathname}`;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (attempt === 1) {
        showStatus(
          isMobile
            ? '正在创建订单并准备跳转支付宝（首次唤醒后端可能需要 15–30 秒）...'
            : '正在创建订单并拉起支付宝收银台（首次唤醒后端可能需要 15–30 秒）...'
        );
      } else {
        showStatus('支付服务刚刚唤醒，正在自动重试创建订单，请稍候...');
      }
      try {
        const result = await fetchJsonWithTimeout(
          `${API_BASE}/api/webpay/orders`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Device-Id': getOrCreateDeviceId(),
            },
            body: JSON.stringify({
              packageId: PACKAGE_ID,
              clientType: isMobile ? 'mobile' : 'pc',
              quitUrl,
            }),
          },
          60000
        );
        if (result.response.status >= 502 && result.response.status <= 504 && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
        return result;
      } catch (err) {
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
        throw err;
      }
    }
    throw new Error('ORDER_REQUEST_EXHAUSTED');
  }

  payButton?.addEventListener('click', async () => {
    if (unlocked) return;
    payButton.disabled = true;
    try {
      const { response, data } = await requestOrderWithRetry();
      if (!response.ok || !data.paymentHtml) {
        showError(data.message || '创建支付订单失败，请稍后重试。');
        payButton.disabled = false;
        return;
      }
      if (data.order?.outTradeNo) {
        safeStorageSet(PENDING_ORDER_KEY, data.order.outTradeNo);
        refreshPendingButton();
      }
      showStatus(
        data.paymentChannel === 'wap'
          ? '订单已创建，正在跳转支付宝 App 收银台...'
          : '订单已创建，正在跳转支付宝收银台...'
      );
      if (!submitAlipayForm(data.paymentHtml)) {
        showError('未能打开支付宝支付表单，请稍后重试。');
        payButton.disabled = false;
      }
    } catch {
      showError('支付服务唤醒较慢或当前网络波动，请稍等几秒后再点一次。');
      payButton.disabled = false;
    }
  });

  checkPendingButton?.addEventListener('click', async () => {
    const pendingOrder = safeStorageGet(PENDING_ORDER_KEY);
    if (!pendingOrder) return;
    checkPendingButton.disabled = true;
    await verifyOrderAndUnlock(pendingOrder);
    checkPendingButton.disabled = false;
  });

  recoverToggle?.addEventListener('click', () => {
    if (!recoverForm) return;
    const opening = recoverForm.hidden;
    recoverForm.hidden = !opening;
    recoverToggle.setAttribute('aria-expanded', String(opening));
    if (opening) {
      const pendingOrder = safeStorageGet(PENDING_ORDER_KEY);
      if (pendingOrder && orderInput && !orderInput.value) {
        orderInput.value = pendingOrder;
      }
      orderInput?.focus();
    }
  });

  recoverForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (unlocked || !recoverSubmit) return;
    recoverSubmit.disabled = true;
    await verifyOrderAndUnlock(orderInput?.value);
    recoverSubmit.disabled = false;
  });
}

void bootGate();
