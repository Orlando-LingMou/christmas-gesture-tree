function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

const SHARED_STYLES = `
:root {
  color-scheme: dark;
  --bg: #061024;
  --card: rgba(11, 27, 62, 0.78);
  --line: rgba(88, 200, 255, 0.28);
  --gold: #f0ca7d;
  --ice: #8cf2ff;
  --text: #f4f7ff;
  --muted: #a9bdd8;
  --ok: #5be49b;
  --warn: #ffd166;
  --err: #ff7b8a;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  font-family: "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
  color: var(--text);
  background:
    radial-gradient(ellipse at 20% 15%, rgba(0, 240, 212, 0.16) 0%, transparent 45%),
    radial-gradient(ellipse at 82% 20%, rgba(30, 190, 255, 0.16) 0%, transparent 50%),
    linear-gradient(180deg, #091d4a 0%, #05112f 55%, #02081a 100%);
}
.wrap {
  max-width: 980px;
  margin: 0 auto;
  padding: 28px 20px 64px;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 28px;
}
.brand {
  color: var(--text);
  text-decoration: none;
  font-weight: 600;
  letter-spacing: .12em;
  font-size: 1.05rem;
}
.brand span {
  color: var(--ice);
  margin-right: 6px;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 999px;
  font-size: .78rem;
  border: 1px solid var(--line);
  background: rgba(88, 200, 255, 0.1);
  color: var(--ice);
}
.badge.sandbox {
  border-color: rgba(240, 202, 125, 0.45);
  background: rgba(240, 202, 125, 0.12);
  color: var(--gold);
}
.hero h1 {
  margin: 0 0 8px;
  font-size: clamp(1.6rem, 3.6vw, 2.3rem);
  font-weight: 600;
  background: linear-gradient(180deg, #ffffff 10%, #c8f7ff 70%, #f0ca7d 100%);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}
.hero p {
  margin: 0 0 24px;
  color: var(--muted);
  line-height: 1.6;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 16px;
  margin-bottom: 24px;
}
.card {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 20px;
  box-shadow: 0 14px 36px rgba(2, 10, 28, 0.45);
  backdrop-filter: blur(12px);
}
.pkg-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
  cursor: pointer;
  transition: border-color .2s, transform .2s;
}
.pkg-card:hover {
  border-color: var(--ice);
  transform: translateY(-2px);
}
.pkg-card.selected {
  border-color: var(--gold);
  box-shadow: 0 0 0 1px rgba(240, 202, 125, 0.45), 0 16px 40px rgba(2, 10, 28, 0.6);
}
.pkg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pkg-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
}
.pkg-tag {
  font-size: .72rem;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(240, 202, 125, 0.16);
  color: var(--gold);
}
.pkg-desc {
  margin: 0;
  color: var(--muted);
  font-size: .88rem;
  line-height: 1.55;
}
.pkg-price {
  font-size: 1.6rem;
  font-weight: 700;
  color: var(--gold);
}
.pkg-price small {
  font-size: .85rem;
  font-weight: 400;
  margin-right: 3px;
}
.actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.btn-primary {
  appearance: none;
  border: 0;
  border-radius: 12px;
  padding: 12px 24px;
  font-size: .96rem;
  font-weight: 600;
  color: #081326;
  background: linear-gradient(135deg, #f5d68e 0%, #e5b75f 100%);
  cursor: pointer;
}
.btn-primary:disabled {
  opacity: .6;
  cursor: wait;
}
.btn-outline {
  appearance: none;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 8px 14px;
  font-size: .84rem;
  color: var(--text);
  background: rgba(255, 255, 255, 0.04);
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}
.btn-outline:hover {
  border-color: var(--ice);
}
.notice {
  margin-top: 14px;
  font-size: .85rem;
  color: var(--muted);
}
.status-banner {
  padding: 12px 14px;
  border-radius: 12px;
  margin-top: 14px;
  font-size: .9rem;
  border: 1px solid var(--line);
  background: rgba(88, 200, 255, 0.08);
}
.status-banner.ok {
  border-color: rgba(91, 228, 155, 0.45);
  background: rgba(91, 228, 155, 0.12);
  color: var(--ok);
}
.status-banner.warn {
  border-color: rgba(255, 209, 102, 0.45);
  background: rgba(255, 209, 102, 0.12);
  color: var(--warn);
}
.status-banner.err {
  border-color: rgba(255, 123, 138, 0.45);
  background: rgba(255, 123, 138, 0.12);
  color: var(--err);
}
.section-title {
  margin: 30px 0 12px;
  font-size: 1.08rem;
  font-weight: 600;
  color: var(--ice);
}
.order-item {
  border-top: 1px solid rgba(88, 200, 255, 0.16);
  padding: 14px 0;
  display: grid;
  gap: 8px;
}
.order-item:first-child {
  border-top: 0;
  padding-top: 0;
}
.order-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  font-size: .84rem;
  color: var(--muted);
}
.order-meta strong {
  color: var(--text);
}
.pill {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: .76rem;
  font-weight: 600;
}
.pill-PAID { background: rgba(91, 228, 155, 0.18); color: var(--ok); }
.pill-PENDING_PAYMENT { background: rgba(255, 209, 102, 0.18); color: var(--warn); }
.pill-CLOSED { background: rgba(169, 189, 216, 0.18); color: var(--muted); }
.pill-UNKNOWN { background: rgba(255, 123, 138, 0.18); color: var(--err); }
.kv {
  display: grid;
  grid-template-columns: 120px 1fr;
  gap: 8px 12px;
  font-size: .9rem;
  margin-top: 14px;
}
.kv dt { color: var(--muted); }
.kv dd { margin: 0; word-break: break-all; }
`;

export function renderPayPage({ mode, catalog }) {
  const isSandbox = mode === 'sandbox';
  const catalogJson = safeJsonForScript(catalog);
  const cardsHtml = catalog
    .map(
      (item, idx) => `
      <article class="card pkg-card${idx === 0 ? ' selected' : ''}" data-package-id="${escapeHtml(item.id)}" tabindex="0" role="button" aria-pressed="${idx === 0 ? 'true' : 'false'}">
        <div>
          <div class="pkg-head">
            <h2 class="pkg-title">${escapeHtml(item.title)}</h2>
            <span class="pkg-tag">${escapeHtml(item.badge)}</span>
          </div>
          <p class="pkg-desc">${escapeHtml(item.description)}</p>
        </div>
        <div class="pkg-price"><small>¥</small>${escapeHtml(item.amount)}</div>
      </article>`
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>圣诞星愿 · 支付宝网页收款</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main class="wrap">
    <header class="topbar">
      <a class="brand" href="/pay"><span>✦</span>圣诞星愿 · 网页支付中心</a>
      <span class="badge ${isSandbox ? 'sandbox' : ''}">${isSandbox ? '沙箱联调模式' : '正式收款模式'}</span>
    </header>

    <section class="hero">
      <h1>选择星愿礼遇 · 支付宝收银台付款</h1>
      <p>电脑网页与手机浏览器均支持支付宝统一收单页面支付。下单后将自动跳转至支付宝收银台，付款完成后通过服务端主动查单与异步通知校验最终状态。</p>
    </section>

    <section class="grid" id="package-grid" aria-label="套餐列表">
      ${cardsHtml}
    </section>

    <section class="card">
      <div class="actions">
        <button type="button" class="btn-primary" id="pay-btn">立即使用支付宝支付</button>
        <button type="button" class="btn-outline" id="refresh-orders-btn">刷新我的订单</button>
        <a class="btn-outline" href="/pay/return">查看支付回跳页</a>
      </div>
      <p class="notice">提示：支付结果以支付宝服务端异步通知验签结果或商户服务端主动调用 <code>alipay.trade.query</code> 的结果为准。</p>
      <div class="status-banner" id="action-status" hidden role="status"></div>
    </section>

    <h2 class="section-title">当前会话订单记录</h2>
    <section class="card" id="orders-container">
      <p class="notice" style="margin:0;">正在加载订单记录...</p>
    </section>
  </main>

  <script>
    const CATALOG = ${catalogJson};
    let selectedPackageId = CATALOG[0]?.id || 'sandbox-trial';
    const grid = document.getElementById('package-grid');
    const payBtn = document.getElementById('pay-btn');
    const refreshBtn = document.getElementById('refresh-orders-btn');
    const statusBox = document.getElementById('action-status');
    const ordersContainer = document.getElementById('orders-container');

    function showStatus(text, tone) {
      statusBox.textContent = text;
      statusBox.className = 'status-banner' + (tone ? ' ' + tone : '');
      statusBox.hidden = false;
    }

    function escapeText(v) {
      return String(v ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[ch]));
    }

    function selectPackage(pkgId) {
      selectedPackageId = pkgId;
      grid.querySelectorAll('.pkg-card').forEach((card) => {
        const active = card.dataset.packageId === pkgId;
        card.classList.toggle('selected', active);
        card.setAttribute('aria-pressed', String(active));
      });
    }

    grid.addEventListener('click', (event) => {
      const card = event.target.closest('.pkg-card');
      if (card) selectPackage(card.dataset.packageId);
    });
    grid.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        const card = event.target.closest('.pkg-card');
        if (card) {
          event.preventDefault();
          selectPackage(card.dataset.packageId);
        }
      }
    });

    function submitAlipayForm(paymentHtml) {
      const container = document.createElement('div');
      container.innerHTML = paymentHtml;
      container.style.position = 'fixed';
      container.style.top = '0';
      container.style.left = '0';
      container.style.width = '100%';
      container.style.height = '100%';
      container.style.zIndex = '9999';
      container.style.background = '#ffffff';
      document.body.appendChild(container);
      const form = container.querySelector('form');
      if (form) {
        form.submit();
      } else {
        container.remove();
        showStatus('未收到可提交的支付宝支付表单，请稍后重试。', 'err');
      }
    }

    payBtn.addEventListener('click', async () => {
      payBtn.disabled = true;
      showStatus('正在创建商户订单并生成支付宝收银台表单...', '');
      try {
        const res = await fetch('/api/webpay/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ packageId: selectedPackageId }),
        });
        const data = await res.json();
        if (!res.ok || !data.paymentHtml) {
          showStatus(data.message || '创建支付订单失败', 'err');
          payBtn.disabled = false;
          return;
        }
        showStatus('订单 ' + data.order.outTradeNo + ' 已创建，正在跳转支付宝收银台...', 'ok');
        submitAlipayForm(data.paymentHtml);
      } catch (err) {
        showStatus('网络请求失败，请检查服务是否正常运行。', 'err');
        payBtn.disabled = false;
      }
    });

    const STATE_LABEL = {
      PAID: '已支付',
      PENDING_PAYMENT: '待支付',
      CLOSED: '已关闭',
      UNKNOWN: '状态待确认',
    };

    async function loadOrders() {
      try {
        const res = await fetch('/api/webpay/orders');
        const data = await res.json();
        const orders = data.orders || [];
        if (!orders.length) {
          ordersContainer.innerHTML = '<p class="notice" style="margin:0;">暂无订单记录。请选择上方套餐并点击“立即使用支付宝支付”。</p>';
          return;
        }
        ordersContainer.innerHTML = orders.map((order) => {
          const stateLabel = STATE_LABEL[order.businessState] || order.businessState;
          const refundsHtml = (order.refunds || []).map((r) =>
            '<div class="order-meta"><span>退款号：<strong>' + escapeText(r.outRequestNo) + '</strong></span>' +
            '<span>退款金额：<strong>¥' + escapeText(r.refundAmount) + '</strong></span>' +
            '<span>状态：<strong>' + escapeText(r.status) + '</strong></span>' +
            '<button type="button" class="btn-outline" data-action="refund-query" data-order="' + escapeText(order.outTradeNo) + '" data-req="' + escapeText(r.outRequestNo) + '">查询退款状态</button></div>'
          ).join('');
          return '<div class="order-item">' +
            '<div class="order-meta">' +
              '<span>订单号：<strong>' + escapeText(order.outTradeNo) + '</strong></span>' +
              '<span>商品：<strong>' + escapeText(order.subject) + '</strong></span>' +
              '<span>金额：<strong>¥' + escapeText(order.totalAmount) + '</strong></span>' +
              '<span>已退：<strong>¥' + escapeText(order.refundedAmount || '0.00') + '</strong></span>' +
              '<span class="pill pill-' + escapeText(order.businessState) + '">' + escapeText(stateLabel) + '</span>' +
            '</div>' +
            (order.tradeNo ? '<div class="order-meta"><span>支付宝交易号：<strong>' + escapeText(order.tradeNo) + '</strong></span></div>' : '') +
            '<div class="actions">' +
              '<button type="button" class="btn-outline" data-action="query" data-order="' + escapeText(order.outTradeNo) + '">主动查单</button>' +
              (order.businessState === 'PENDING_PAYMENT'
                ? '<button type="button" class="btn-outline" data-action="close" data-order="' + escapeText(order.outTradeNo) + '">关闭未付订单</button>'
                : '') +
              (order.businessState === 'PAID'
                ? '<button type="button" class="btn-outline" data-action="refund" data-order="' + escapeText(order.outTradeNo) + '" data-amount="' + escapeText(order.totalAmount) + '">申请全额退款</button>'
                : '') +
            '</div>' +
            refundsHtml +
          '</div>';
        }).join('');
      } catch (err) {
        ordersContainer.innerHTML = '<p class="notice" style="margin:0;">订单列表加载失败，请点击刷新重试。</p>';
      }
    }

    ordersContainer.addEventListener('click', async (event) => {
      const btn = event.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const outTradeNo = btn.dataset.order;
      btn.disabled = true;
      try {
        if (action === 'query') {
          const res = await fetch('/api/webpay/orders/' + encodeURIComponent(outTradeNo) + '/query', { method: 'POST' });
          const data = await res.json();
          showStatus(data.message || '查单完成', data.businessState === 'PAID' ? 'ok' : 'warn');
        } else if (action === 'close') {
          const res = await fetch('/api/webpay/orders/' + encodeURIComponent(outTradeNo) + '/close', { method: 'POST' });
          const data = await res.json();
          showStatus(data.message || '关单操作完成', res.ok ? 'ok' : 'err');
        } else if (action === 'refund') {
          const res = await fetch('/api/webpay/orders/' + encodeURIComponent(outTradeNo) + '/refund', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refund_amount: btn.dataset.amount, refund_reason: '商户页面申请退款' }),
          });
          const data = await res.json();
          showStatus(data.message || '退款请求已处理', res.ok ? 'ok' : 'err');
        } else if (action === 'refund-query') {
          const res = await fetch('/api/webpay/orders/' + encodeURIComponent(outTradeNo) + '/refund-query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ out_request_no: btn.dataset.req }),
          });
          const data = await res.json();
          showStatus(data.message || '退款查询完成', data.refundStatus === 'REFUND_SUCCESS' ? 'ok' : 'warn');
        }
        await loadOrders();
      } catch (err) {
        showStatus('操作请求失败，请稍后重试。', 'err');
      } finally {
        btn.disabled = false;
      }
    });

    refreshBtn.addEventListener('click', loadOrders);
    loadOrders();
  </script>
</body>
</html>`;
}

export function renderReturnPage({ mode, verification, confirmToken = '', frontendUrl = '' }) {
  const isSandbox = mode === 'sandbox';
  const vMode = verification?.mode || 'NEUTRAL';
  const outTradeNo = verification?.outTradeNo || '';
  const order = verification?.order || null;

  let heading = '支付结果查询';
  let subtitle = '同步回跳参数仅作为页面返回提示，不作为支付成功依据。';
  let initialTone = '';
  let initialStatusText = '';

  if (vMode === 'NEUTRAL') {
    heading = '支付结果回跳页';
    subtitle = '当前请求未携带支付宝回跳参数。您可以返回支付中心发起体验，或查看当前会话订单状态。';
    initialTone = '';
    initialStatusText = '未检测到支付回跳参数（安全中性状态）。';
  } else if (vMode === 'UNVERIFIED') {
    heading = '回跳参数未通过校验';
    subtitle = '支付宝同步回跳签名校验未通过，或该订单不属于当前浏览器会话。为保证资金安全，页面未信任该回跳结果。';
    initialTone = 'warn';
    initialStatusText = '未验证的回跳请求已拦截，请返回支付中心通过服务端主动查单确认真实状态。';
  } else {
    heading = '正在确认支付结果';
    subtitle = '已收到支付宝同步回跳，系统正在向支付宝服务端主动查询并核验最终支付状态，请稍候...';
    initialTone = 'warn';
    initialStatusText = '正在确认支付结果，同步回跳参数不直接作为付款成功依据...';
  }

  const clientBoot = safeJsonForScript({
    mode: vMode,
    isSandbox,
    outTradeNo,
    confirmToken,
    frontendUrl,
  });

  const orderDetailsHtml =
    vMode === 'CONFIRMING' && order
      ? `<dl class="kv" id="order-kv">
          <dt>商户订单号</dt><dd id="kv-out-trade-no">${escapeHtml(order.outTradeNo)}</dd>
          <dt>商品名称</dt><dd id="kv-subject">${escapeHtml(order.subject)}</dd>
          <dt>订单金额</dt><dd id="kv-amount">¥${escapeHtml(order.totalAmount)}</dd>
          <dt>支付宝交易号</dt><dd id="kv-trade-no">${escapeHtml(order.tradeNo || '确认中')}</dd>
          <dt>当前状态</dt><dd id="kv-state">正在向支付宝确认...</dd>
        </dl>`
      : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>支付结果确认 · 圣诞星愿</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main class="wrap">
    <header class="topbar">
      <a class="brand" href="/pay"><span>✦</span>圣诞星愿 · 支付结果页</a>
      <span class="badge ${isSandbox ? 'sandbox' : ''}">${isSandbox ? '沙箱联调模式' : '正式收款模式'}</span>
    </header>

    <section class="card">
      <div class="hero">
        <h1 id="return-heading">${escapeHtml(heading)}</h1>
        <p id="return-subtitle">${escapeHtml(subtitle)}</p>
      </div>
      <div class="status-banner ${escapeHtml(initialTone)}" id="return-status" role="status">${escapeHtml(initialStatusText)}</div>
      ${orderDetailsHtml}
      <div class="actions" style="margin-top: 20px;">
        <a class="btn-primary" id="enter-app-btn" href="#" hidden>立即进入圣诞星愿（本设备已永久解锁）</a>
        ${vMode === 'CONFIRMING' ? '<button type="button" class="btn-outline" id="requery-btn">重新向服务端查单</button>' : ''}
        <a class="btn-outline" href="/pay">返回支付中心</a>
      </div>
    </section>
  </main>

  <script>
    const RETURN_BOOT = ${clientBoot};
    const headingEl = document.getElementById('return-heading');
    const statusEl = document.getElementById('return-status');
    const stateEl = document.getElementById('kv-state');
    const tradeNoEl = document.getElementById('kv-trade-no');
    const requeryBtn = document.getElementById('requery-btn');
    const enterAppBtn = document.getElementById('enter-app-btn');

    const STATE_TEXT = {
      PAID: '已支付（服务端查询已确认）',
      PENDING_PAYMENT: '待支付（买家尚未完成付款）',
      CLOSED: '已关闭',
      UNKNOWN: '状态待确认，请稍后重试',
    };

    function buildUnlockUrl(devicePassToken) {
      if (!RETURN_BOOT.frontendUrl || !devicePassToken) return '';
      const sep = RETURN_BOOT.frontendUrl.includes('?') ? '&' : '?';
      return RETURN_BOOT.frontendUrl + sep + 'unlock_pass=' + encodeURIComponent(devicePassToken);
    }

    async function confirmOrderStatus() {
      if (RETURN_BOOT.mode !== 'CONFIRMING' || !RETURN_BOOT.outTradeNo) return;
      if (requeryBtn) requeryBtn.disabled = true;
      statusEl.className = 'status-banner warn';
      statusEl.textContent = '正在向服务端查询支付宝最终交易状态...';
      try {
        const res = await fetch('/api/webpay/orders/' + encodeURIComponent(RETURN_BOOT.outTradeNo) + '/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmToken: RETURN_BOOT.confirmToken || undefined }),
        });
        const data = await res.json();
        if (!res.ok) {
          headingEl.textContent = '支付结果暂未确认';
          statusEl.className = 'status-banner err';
          statusEl.textContent = data.message || '服务端查单失败，请稍后重试。';
          return;
        }
        const state = data.businessState || 'UNKNOWN';
        if (stateEl) stateEl.textContent = STATE_TEXT[state] || state;
        if (tradeNoEl && data.order?.tradeNo) tradeNoEl.textContent = data.order.tradeNo;
        if (state === 'PAID') {
          headingEl.textContent = '支付已确认成功';
          statusEl.className = 'status-banner ok';
          const unlockUrl = buildUnlockUrl(data.devicePassToken);
          if (unlockUrl && enterAppBtn) {
            enterAppBtn.href = unlockUrl;
            enterAppBtn.hidden = false;
            statusEl.textContent = '服务端查单已确认付款成功！本设备已获得永久解锁通行证（可保存订单号备用）。';
            if (!RETURN_BOOT.isSandbox) {
              setTimeout(() => {
                window.location.href = unlockUrl;
              }, 1600);
            }
          } else {
            statusEl.textContent = data.message || '服务端查单已确认付款成功。';
          }
        } else if (state === 'CLOSED') {
          headingEl.textContent = '订单已关闭';
          statusEl.className = 'status-banner';
          statusEl.textContent = data.message || '当前订单已关闭。';
        } else {
          headingEl.textContent = '尚未确认付款成功';
          statusEl.className = 'status-banner warn';
          statusEl.textContent = data.message || '订单仍处于待支付或待确认状态，请稍后重试。';
        }
      } catch (err) {
        headingEl.textContent = '网络请求异常';
        statusEl.className = 'status-banner err';
        statusEl.textContent = '无法连接商户服务端确认订单状态，请稍后点击重试。';
      } finally {
        if (requeryBtn) requeryBtn.disabled = false;
      }
    }

    if (requeryBtn) {
      requeryBtn.addEventListener('click', confirmOrderStatus);
    }
    if (RETURN_BOOT.mode === 'CONFIRMING') {
      confirmOrderStatus();
    }
  </script>
</body>
</html>`;
}
