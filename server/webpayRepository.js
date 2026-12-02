import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const MIN_TRADE_CENTS = 1n; // 0.01 CNY
export const MAX_TRADE_CENTS = 10000000000n; // 100000000.00 CNY

/**
 * Normalize an amount into a fixed-point two-decimal string (Yuan), without floating-point math.
 */
export function normalizeAmountText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const yuan = BigInt(match[1]);
  const frac = (match[2] || '').padEnd(2, '0');
  return `${yuan.toString()}.${frac}`;
}

export function amountToCents(value) {
  const normalized = normalizeAmountText(value);
  if (normalized === null) return null;
  const [yuan, cents] = normalized.split('.');
  return BigInt(yuan) * 100n + BigInt(cents);
}

export function centsToAmount(cents) {
  if (typeof cents !== 'bigint' || cents < 0n) {
    throw new Error('cents must be a non-negative BigInt');
  }
  const yuan = cents / 100n;
  const rem = cents % 100n;
  return `${yuan.toString()}.${rem.toString().padStart(2, '0')}`;
}

export function amountsEqual(left, right) {
  const leftText = normalizeAmountText(left);
  const rightText = normalizeAmountText(right);
  return leftText !== null && leftText === rightText;
}

export function isValidTradeAmount(value) {
  const cents = amountToCents(value);
  return cents !== null && cents >= MIN_TRADE_CENTS && cents <= MAX_TRADE_CENTS;
}

function mapOrderRow(row) {
  if (!row) return null;
  return {
    outTradeNo: row.out_trade_no,
    tradeNo: row.trade_no,
    appId: row.app_id,
    sellerId: row.seller_id,
    subject: row.subject,
    totalAmount: row.total_amount,
    refundedAmount: row.refunded_amount,
    tradeStatus: row.trade_status,
    businessState: row.business_state,
    sessionToken: row.session_token,
    buyerLogonId: row.buyer_logon_id,
    paidAt: row.paid_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRefundRow(row) {
  if (!row) return null;
  return {
    outRequestNo: row.out_request_no,
    outTradeNo: row.out_trade_no,
    tradeNo: row.trade_no,
    refundAmount: row.refund_amount,
    refundReason: row.refund_reason,
    status: row.status,
    fundChange: row.fund_change,
    refundFee: row.refund_fee,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteWebpayRepository {
  constructor(dbPath) {
    if (!dbPath) {
      throw new Error('SqliteWebpayRepository requires a valid dbPath');
    }
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS webpay_orders (
        out_trade_no TEXT PRIMARY KEY,
        trade_no TEXT UNIQUE,
        app_id TEXT NOT NULL,
        seller_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        total_amount TEXT NOT NULL,
        refunded_amount TEXT NOT NULL DEFAULT '0.00',
        trade_status TEXT NOT NULL,
        business_state TEXT NOT NULL,
        session_token TEXT NOT NULL,
        buyer_logon_id TEXT,
        paid_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_webpay_orders_session
        ON webpay_orders(session_token, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_webpay_orders_pending
        ON webpay_orders(business_state, created_at DESC);

      CREATE TABLE IF NOT EXISTS webpay_notify_events (
        event_key TEXT PRIMARY KEY,
        notify_id TEXT,
        out_trade_no TEXT NOT NULL,
        trade_no TEXT,
        trade_status TEXT,
        event_type TEXT NOT NULL,
        raw_params_sanitized TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webpay_refunds (
        out_request_no TEXT PRIMARY KEY,
        out_trade_no TEXT NOT NULL,
        trade_no TEXT,
        refund_amount TEXT NOT NULL,
        refund_reason TEXT,
        status TEXT NOT NULL,
        fund_change TEXT,
        refund_fee TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_webpay_refunds_order
        ON webpay_refunds(out_trade_no, created_at DESC);
    `);

    this.insertOrderStmt = this.db.prepare(`
      INSERT INTO webpay_orders (
        out_trade_no, trade_no, app_id, seller_id, subject, total_amount,
        refunded_amount, trade_status, business_state, session_token,
        buyer_logon_id, paid_at, created_at, updated_at
      ) VALUES (?, NULL, ?, ?, ?, ?, '0.00', 'WAIT_BUYER_PAY', 'PENDING_PAYMENT', ?, NULL, NULL, ?, ?)
    `);
    this.selectOrderByOutTradeNoStmt = this.db.prepare(
      'SELECT * FROM webpay_orders WHERE out_trade_no = ?'
    );
    this.selectOrderByTradeNoStmt = this.db.prepare(
      'SELECT * FROM webpay_orders WHERE trade_no = ?'
    );
    this.selectOrdersBySessionStmt = this.db.prepare(
      'SELECT * FROM webpay_orders WHERE session_token = ? ORDER BY created_at DESC LIMIT ?'
    );
    this.selectPendingOrdersStmt = this.db.prepare(
      `SELECT * FROM webpay_orders
       WHERE business_state = 'PENDING_PAYMENT' AND created_at >= ?
       ORDER BY created_at DESC LIMIT ?`
    );
    this.insertNotifyEventStmt = this.db.prepare(`
      INSERT OR IGNORE INTO webpay_notify_events (
        event_key, notify_id, out_trade_no, trade_no, trade_status,
        event_type, raw_params_sanitized, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.selectRefundByOutRequestNoStmt = this.db.prepare(
      'SELECT * FROM webpay_refunds WHERE out_request_no = ?'
    );
    this.selectRefundsByOrderStmt = this.db.prepare(
      'SELECT * FROM webpay_refunds WHERE out_trade_no = ? ORDER BY created_at DESC'
    );
    this.insertRefundStmt = this.db.prepare(`
      INSERT INTO webpay_refunds (
        out_request_no, out_trade_no, trade_no, refund_amount, refund_reason,
        status, fund_change, refund_fee, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'PROCESSING', NULL, NULL, ?, ?)
    `);
    this.updateRefundProcessingStmt = this.db.prepare(`
      UPDATE webpay_refunds
      SET status = 'PROCESSING', updated_at = ?
      WHERE out_request_no = ? AND status = 'FAILED'
    `);
    this.updateRefundSuccessStmt = this.db.prepare(`
      UPDATE webpay_refunds
      SET status = 'REFUND_SUCCESS',
          trade_no = COALESCE(?, trade_no),
          fund_change = COALESCE(?, fund_change),
          refund_fee = COALESCE(?, refund_fee),
          updated_at = ?
      WHERE out_request_no = ?
    `);
    this.updateRefundFailedStmt = this.db.prepare(`
      UPDATE webpay_refunds
      SET status = 'FAILED', updated_at = ?
      WHERE out_request_no = ? AND status = 'PROCESSING'
    `);
  }

  async createOrder({ outTradeNo, appId, sellerId, subject, totalAmount, sessionToken }) {
    const normalizedAmount = normalizeAmountText(totalAmount);
    if (!normalizedAmount || !isValidTradeAmount(normalizedAmount)) {
      throw new Error(`Invalid total_amount: ${totalAmount}`);
    }
    const now = new Date().toISOString();
    this.insertOrderStmt.run(
      outTradeNo,
      appId,
      sellerId,
      subject,
      normalizedAmount,
      sessionToken,
      now,
      now
    );
    return this.findOrderByOutTradeNo(outTradeNo);
  }

  async findOrderByOutTradeNo(outTradeNo) {
    if (!outTradeNo) return null;
    return mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo));
  }

  async findOrderByTradeNo(tradeNo) {
    if (!tradeNo) return null;
    return mapOrderRow(this.selectOrderByTradeNoStmt.get(tradeNo));
  }

  async listOrdersBySession(sessionToken, limit = 20) {
    if (!sessionToken) return [];
    const rows = this.selectOrdersBySessionStmt.all(sessionToken, limit);
    return rows.map((row) => ({
      ...mapOrderRow(row),
      refunds: this.selectRefundsByOrderStmt.all(row.out_trade_no).map(mapRefundRow),
    }));
  }

  async listPendingOrders(maxAgeMs = 30 * 60 * 1000, limit = 50) {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    return this.selectPendingOrdersStmt.all(cutoff, limit).map(mapOrderRow);
  }

  async markOrderPaidIdempotently({ outTradeNo, tradeNo, tradeStatus = 'TRADE_SUCCESS', buyerLogonId = null }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const order = mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo));
      if (!order) {
        this.db.exec('ROLLBACK');
        return { updated: false, reason: 'ORDER_NOT_FOUND', order: null };
      }
      if (tradeNo) {
        const existingByTrade = mapOrderRow(this.selectOrderByTradeNoStmt.get(tradeNo));
        if (existingByTrade && existingByTrade.outTradeNo !== outTradeNo) {
          this.db.exec('ROLLBACK');
          return { updated: false, reason: 'TRADE_NO_CONFLICT', order };
        }
      }
      const nextTradeStatus =
        order.tradeStatus === 'TRADE_FINISHED'
          ? 'TRADE_FINISHED'
          : tradeStatus === 'TRADE_FINISHED'
            ? 'TRADE_FINISHED'
            : 'TRADE_SUCCESS';
      const now = new Date().toISOString();
      const paidAt = order.paidAt || now;
      this.db
        .prepare(
          `UPDATE webpay_orders
           SET trade_no = COALESCE(?, trade_no),
               trade_status = ?,
               business_state = 'PAID',
               buyer_logon_id = COALESCE(?, buyer_logon_id),
               paid_at = ?,
               updated_at = ?
           WHERE out_trade_no = ?`
        )
        .run(tradeNo || null, nextTradeStatus, buyerLogonId || null, paidAt, now, outTradeNo);
      this.db.exec('COMMIT');
      return {
        updated: order.businessState !== 'PAID',
        order: mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo)),
      };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  async markOrderClosedIdempotently({ outTradeNo, tradeNo = null }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const order = mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo));
      if (!order) {
        this.db.exec('ROLLBACK');
        return { updated: false, reason: 'ORDER_NOT_FOUND', order: null };
      }
      if (order.businessState === 'PAID') {
        this.db.exec('COMMIT');
        return { updated: false, reason: 'ALREADY_PAID', order };
      }
      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE webpay_orders
           SET trade_no = COALESCE(?, trade_no),
               trade_status = 'TRADE_CLOSED',
               business_state = 'CLOSED',
               updated_at = ?
           WHERE out_trade_no = ? AND business_state != 'PAID'`
        )
        .run(tradeNo || null, now, outTradeNo);
      this.db.exec('COMMIT');
      return {
        updated: order.businessState !== 'CLOSED',
        order: mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo)),
      };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  async recordNotifyEventOnce({
    eventKey,
    notifyId,
    outTradeNo,
    tradeNo,
    tradeStatus,
    eventType,
    sanitizedParams,
  }) {
    const now = new Date().toISOString();
    const result = this.insertNotifyEventStmt.run(
      eventKey,
      notifyId || null,
      outTradeNo,
      tradeNo || null,
      tradeStatus || null,
      eventType,
      JSON.stringify(sanitizedParams || {}),
      now
    );
    return { inserted: result.changes === 1 };
  }

  async findRefundByOutRequestNo(outRequestNo) {
    if (!outRequestNo) return null;
    return mapRefundRow(this.selectRefundByOutRequestNoStmt.get(outRequestNo));
  }

  async listRefundsByOrder(outTradeNo) {
    if (!outTradeNo) return [];
    return this.selectRefundsByOrderStmt.all(outTradeNo).map(mapRefundRow);
  }

  /**
   * Atomically validate cumulative fixed-point refund cap and create/reuse a refund attempt.
   */
  async prepareRefundRequest({ outTradeNo, outRequestNo, refundAmount, refundReason = '' }) {
    const normalizedRefundAmount = normalizeAmountText(refundAmount);
    const refundCents = amountToCents(normalizedRefundAmount);
    if (refundCents === null || refundCents <= 0n) {
      return { state: 'INVALID', reason: 'INVALID_REFUND_AMOUNT' };
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const order = mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo));
      if (!order) {
        this.db.exec('ROLLBACK');
        return { state: 'INVALID', reason: 'ORDER_NOT_FOUND' };
      }
      if (order.businessState !== 'PAID') {
        this.db.exec('ROLLBACK');
        return { state: 'INVALID', reason: 'ORDER_NOT_PAID', order };
      }

      const existingRefund = mapRefundRow(this.selectRefundByOutRequestNoStmt.get(outRequestNo));
      if (existingRefund) {
        if (
          existingRefund.outTradeNo !== outTradeNo ||
          !amountsEqual(existingRefund.refundAmount, normalizedRefundAmount)
        ) {
          this.db.exec('ROLLBACK');
          return { state: 'CONFLICT', reason: 'OUT_REQUEST_NO_MISMATCH', refund: existingRefund };
        }
        if (existingRefund.status === 'REFUND_SUCCESS') {
          this.db.exec('COMMIT');
          return { state: 'ALREADY_SUCCEEDED', order, refund: existingRefund };
        }
        if (existingRefund.status === 'FAILED') {
          const totalCents = amountToCents(order.totalAmount);
          const allRefunds = this.selectRefundsByOrderStmt.all(outTradeNo).map(mapRefundRow);
          let committedCents = 0n;
          for (const item of allRefunds) {
            if (item.outRequestNo !== outRequestNo && item.status !== 'FAILED') {
              committedCents += amountToCents(item.refundAmount) || 0n;
            }
          }
          if (committedCents + refundCents > totalCents) {
            this.db.exec('ROLLBACK');
            return {
              state: 'EXCEEDS_TOTAL',
              reason: 'REFUND_EXCEEDS_ORDER_AMOUNT',
              remainingAmount: centsToAmount(totalCents > committedCents ? totalCents - committedCents : 0n),
            };
          }
          this.updateRefundProcessingStmt.run(new Date().toISOString(), outRequestNo);
        }
        this.db.exec('COMMIT');
        return {
          state: 'RETRY',
          order,
          refund: mapRefundRow(this.selectRefundByOutRequestNoStmt.get(outRequestNo)),
        };
      }

      const totalCents = amountToCents(order.totalAmount);
      const existingRefunds = this.selectRefundsByOrderStmt.all(outTradeNo).map(mapRefundRow);
      let committedCents = 0n;
      for (const item of existingRefunds) {
        if (item.status !== 'FAILED') {
          committedCents += amountToCents(item.refundAmount) || 0n;
        }
      }
      if (committedCents + refundCents > totalCents) {
        this.db.exec('ROLLBACK');
        return {
          state: 'EXCEEDS_TOTAL',
          reason: 'REFUND_EXCEEDS_ORDER_AMOUNT',
          remainingAmount: centsToAmount(totalCents > committedCents ? totalCents - committedCents : 0n),
        };
      }

      const now = new Date().toISOString();
      this.insertRefundStmt.run(
        outRequestNo,
        outTradeNo,
        order.tradeNo || null,
        normalizedRefundAmount,
        refundReason || null,
        now,
        now
      );
      const created = mapRefundRow(this.selectRefundByOutRequestNoStmt.get(outRequestNo));
      this.db.exec('COMMIT');
      return { state: 'CREATED', order, refund: created };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  async finalizeRefundSuccess({ outRequestNo, outTradeNo, tradeNo = null, fundChange = null, refundFee = null }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = new Date().toISOString();
      this.updateRefundSuccessStmt.run(
        tradeNo || null,
        fundChange || null,
        refundFee ? normalizeAmountText(refundFee) : null,
        now,
        outRequestNo
      );
      const refunds = this.selectRefundsByOrderStmt.all(outTradeNo).map(mapRefundRow);
      let succeededCents = 0n;
      for (const item of refunds) {
        if (item.status === 'REFUND_SUCCESS') {
          succeededCents += amountToCents(item.refundAmount) || 0n;
        }
      }
      this.db
        .prepare('UPDATE webpay_orders SET refunded_amount = ?, updated_at = ? WHERE out_trade_no = ?')
        .run(centsToAmount(succeededCents), now, outTradeNo);
      const updatedOrder = mapOrderRow(this.selectOrderByOutTradeNoStmt.get(outTradeNo));
      const updatedRefund = mapRefundRow(this.selectRefundByOutRequestNoStmt.get(outRequestNo));
      this.db.exec('COMMIT');
      return { order: updatedOrder, refund: updatedRefund };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  async markRefundFailed(outRequestNo) {
    this.updateRefundFailedStmt.run(new Date().toISOString(), outRequestNo);
    return this.findRefundByOutRequestNo(outRequestNo);
  }

  close() {
    this.db.close();
  }
}
