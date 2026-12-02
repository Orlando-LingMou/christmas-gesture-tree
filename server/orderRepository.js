import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { amountsEqual, normalizeAmount } from './a2mProtocol.js';

function mapRow(row) {
  if (!row) return null;
  return {
    outTradeNo: row.out_trade_no,
    tradeNo: row.trade_no,
    amount: row.amount,
    currency: row.currency,
    resourceId: row.resource_id,
    goodsName: row.goods_name,
    payBefore: row.pay_before,
    orderStatus: row.order_status,
    fulfillStatus: row.fulfill_status,
    serviceResult: row.service_result,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteOrderRepository {
  constructor(dbPath) {
    if (!dbPath) {
      throw new Error('SqliteOrderRepository requires a valid dbPath');
    }
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS a2m_orders (
        out_trade_no TEXT PRIMARY KEY,
        trade_no TEXT UNIQUE,
        amount TEXT NOT NULL,
        currency TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        goods_name TEXT NOT NULL,
        pay_before TEXT NOT NULL,
        order_status TEXT NOT NULL,
        fulfill_status TEXT NOT NULL,
        service_result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    this.insertStmt = this.db.prepare(`
      INSERT INTO a2m_orders (
        out_trade_no, trade_no, amount, currency, resource_id, goods_name,
        pay_before, order_status, fulfill_status, service_result, created_at, updated_at
      ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `);
    this.selectByOutTradeNoStmt = this.db.prepare(
      'SELECT * FROM a2m_orders WHERE out_trade_no = ?'
    );
    this.selectByTradeNoStmt = this.db.prepare(
      'SELECT * FROM a2m_orders WHERE trade_no = ?'
    );
    this.updateToPendingConfirmStmt = this.db.prepare(`
      UPDATE a2m_orders
      SET trade_no = ?, order_status = 'PAID', fulfill_status = 'PENDING_CONFIRM',
          service_result = ?, updated_at = ?
      WHERE out_trade_no = ? AND fulfill_status = 'UNFULFILLED'
    `);
    this.updateToFulfilledStmt = this.db.prepare(`
      UPDATE a2m_orders
      SET order_status = 'PAID', fulfill_status = 'FULFILLED', updated_at = ?
      WHERE out_trade_no = ? AND trade_no = ? AND fulfill_status IN ('PENDING_CONFIRM', 'FULFILLED')
    `);
  }

  async createPending(order) {
    const normalizedAmount = normalizeAmount(order.amount);
    if (!normalizedAmount) {
      throw new Error(`Invalid order amount: ${order.amount}`);
    }
    const now = new Date().toISOString();
    this.insertStmt.run(
      order.outTradeNo,
      normalizedAmount,
      order.currency,
      order.resourceId,
      order.goodsName,
      order.payBefore,
      order.orderStatus || 'PENDING_PAYMENT',
      order.fulfillStatus || 'UNFULFILLED',
      now,
      now
    );
    return this.findByOutTradeNo(order.outTradeNo);
  }

  async findByOutTradeNo(outTradeNo) {
    if (!outTradeNo) return null;
    return mapRow(this.selectByOutTradeNoStmt.get(outTradeNo));
  }

  async findByTradeNo(tradeNo) {
    if (!tradeNo) return null;
    return mapRow(this.selectByTradeNoStmt.get(tradeNo));
  }

  async prepareFulfillment({
    outTradeNo,
    tradeNo,
    expectedAmount,
    expectedResourceId,
    createResource,
  }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existingByTradeNo = mapRow(this.selectByTradeNoStmt.get(tradeNo));
      if (existingByTradeNo && existingByTradeNo.outTradeNo !== outTradeNo) {
        this.db.exec('ROLLBACK');
        return { state: 'CONFLICT', reason: 'TRADE_NO_ALREADY_BOUND' };
      }

      const order = mapRow(this.selectByOutTradeNoStmt.get(outTradeNo));
      if (!order) {
        this.db.exec('ROLLBACK');
        return { state: 'INVALID', reason: 'ORDER_NOT_FOUND' };
      }

      if (
        order.currency !== 'CNY' ||
        !amountsEqual(order.amount, expectedAmount) ||
        order.resourceId !== expectedResourceId ||
        !['PENDING_PAYMENT', 'PAID'].includes(order.orderStatus)
      ) {
        this.db.exec('ROLLBACK');
        return { state: 'INVALID', reason: 'ORDER_MISMATCH' };
      }

      if (order.fulfillStatus === 'FULFILLED') {
        if (order.tradeNo !== tradeNo || !order.serviceResult) {
          this.db.exec('ROLLBACK');
          return { state: 'CONFLICT', reason: 'FULFILLED_TRADE_MISMATCH' };
        }
        this.db.exec('COMMIT');
        return { state: 'FULFILLED', serviceResult: order.serviceResult };
      }

      if (order.fulfillStatus === 'PENDING_CONFIRM') {
        if (order.tradeNo !== tradeNo || !order.serviceResult) {
          this.db.exec('ROLLBACK');
          return { state: 'CONFLICT', reason: 'PENDING_CONFIRM_TRADE_MISMATCH' };
        }
        this.db.exec('COMMIT');
        return { state: 'PENDING_CONFIRM', serviceResult: order.serviceResult };
      }

      if (order.fulfillStatus !== 'UNFULFILLED') {
        this.db.exec('ROLLBACK');
        return { state: 'INVALID', reason: 'ORDER_UNFULFILLABLE' };
      }

      if (!(Date.parse(order.payBefore) > Date.now())) {
        this.db.exec('ROLLBACK');
        return { state: 'EXPIRED', reason: 'PAY_BEFORE_EXPIRED' };
      }

      const serviceResult = createResource();
      if (!serviceResult) {
        throw new Error('createResource returned empty service result');
      }
      const now = new Date().toISOString();
      const result = this.updateToPendingConfirmStmt.run(
        tradeNo,
        serviceResult,
        now,
        outTradeNo
      );
      if (result.changes !== 1) {
        this.db.exec('ROLLBACK');
        return { state: 'CONFLICT', reason: 'CONCURRENT_STATE_CHANGE' };
      }

      this.db.exec('COMMIT');
      return { state: 'PENDING_CONFIRM', serviceResult };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if transaction was already closed.
      }
      throw error;
    }
  }

  async markFulfilled(outTradeNo, tradeNo) {
    const now = new Date().toISOString();
    const result = this.updateToFulfilledStmt.run(now, outTradeNo, tradeNo);
    if (result.changes !== 1) {
      throw new Error(`Failed to mark order fulfilled: outTradeNo=${outTradeNo}`);
    }
    return this.findByOutTradeNo(outTradeNo);
  }

  close() {
    this.db.close();
  }
}
