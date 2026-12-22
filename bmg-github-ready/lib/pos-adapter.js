// Replaceable POS Integration Layer (Q-01 & C-14)
// Default source of truth: POS (BMG reads menu, stock/stop-list, and checks)
// Concrete POS vendor is not yet selected (Section 12).

class BasePOSAdapter {
  get name() { return 'BasePOSAdapter'; }
  async syncMenu(store) { throw new Error('Not implemented'); }
  async syncChecks(store) { throw new Error('Not implemented'); }
  async pushAdjustment(check, adjustment) { throw new Error('Not implemented'); }
}

class MockPOSAdapter extends BasePOSAdapter {
  get name() { return 'MockPOSAdapter (заглушка до выбора кассы)'; }

  async syncMenu(store) {
    const count = store.state.menu.length;
    const stopCount = store.state.menu.filter((m) => m.stopList).length;
    const record = {
      id: store.id('pos'),
      at: new Date().toISOString(),
      adapter: this.name,
      status: 'ok',
      summary: `Синхронизация меню завершена: ${count} позиций, ${stopCount} в стоп-листе (источник: ${store.state.settings.posSourceOfTruth})`,
    };
    store.state.posSyncLog.unshift(record);
    if (store.state.posSyncLog.length > 50) store.state.posSyncLog.length = 50;
    store.save();
    return record;
  }

  async syncChecks(store) {
    const openChecks = store.state.checks.filter((c) => c.status === 'open').length;
    const totalRev = store.state.checks.reduce((s, c) => s + Number(c.total || 0), 0);
    const record = {
      id: store.id('pos'),
      at: new Date().toISOString(),
      adapter: this.name,
      status: 'ok',
      summary: `Чеки синхронизированы: открытых ${openChecks}, всего сумма ${totalRev.toFixed(2)} ${store.state.settings.currency}`,
    };
    store.state.posSyncLog.unshift(record);
    store.save();
    return record;
  }

  async pushAdjustment(check, adjustment) {
    return { synced: true, adapter: this.name, checkId: check.id, adjustmentAt: adjustment.at };
  }
}

function createPOSAdapter() {
  return new MockPOSAdapter();
}

module.exports = { createPOSAdapter, BasePOSAdapter, MockPOSAdapter };
