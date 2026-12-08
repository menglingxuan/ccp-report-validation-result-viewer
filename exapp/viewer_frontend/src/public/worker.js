/* ============================================================
 * worker.js — 计算 Worker：把健康总览 / 全局搜索等重计算移出主线程。
 * 纯计算、无缓存、无持久化，保证结果与主线程一致。
 *
 * 健康总览按块计算并**回报进度**（`{ id, progress: { phase, done, total } }`）：
 * 进度消息与最终结果共用同一个 id，主线程按 id 分发（见 app.js 的 WORKER_PENDING）。
 * ============================================================ */
import { computeHealthChunked, globalSearchPure } from './core.js';

// 上次收到的 items：主线程只在数据 / 忽略配置 / Worker 实例变化时才重新下发，
// 单纯切报告日期或渠道时复用这份，避免每次把整份数据重新结构化克隆一遍（大数据下很贵）。
let HEALTH_ITEMS = null;

self.onmessage = function (e) {
  const msg = e.data || {};
  const id = msg.id;
  try {
    if (msg.type === 'health') {
      const p = msg.payload || {};
      if (Array.isArray(p.items)) HEALTH_ITEMS = p.items;
      if (!HEALTH_ITEMS) throw new Error('health: items not provided');
      const result = computeHealthChunked(
        HEALTH_ITEMS, p.date, p.channel, p.ignoreConfig || {},
        function (done, total) {
          self.postMessage({ id: id, progress: { phase: 'calc', done: done, total: total } });
        },
        p.chunkSize,
        // 只算界面需要的部分：未开启的统计项（图表/分布/明细）跳过计算
        p.plan,
        // item 级筛选（平台 / 产品分类 / 产品），缺省全部
        p.filters
      );
      self.postMessage({ id: id, ok: true, result: result });
    } else if (msg.type === 'globalSearch') {
      const p = msg.payload || {};
      self.postMessage({ id: id, ok: true, result: globalSearchPure(p.items || [], p.q, p.limit, { tagLabels: p.tagLabels || null }) });
    } else {
      self.postMessage({ id: id, ok: false, error: 'unknown message type: ' + msg.type });
    }
  } catch (err) {
    self.postMessage({ id: id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
