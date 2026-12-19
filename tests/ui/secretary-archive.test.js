const { loadBrowser } = require('../helpers/fake-dom');

// Perfil → "Conversaciones del Secretario": export first, then delete exactly the exported ids after confirming.
describe('Secretary conversation archive in Perfil', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const find = (node, text) => node.textContent === text && node.tagName === 'BUTTON'
    ? node : (node.children || []).map(child => find(child, text)).find(Boolean);

  function setup({ confirm = true } = {}) {
    const calls = { deleted: null, downloads: [] };
    const shown = {};
    const API = {
      secretary: {
        conversations: async () => [{ id: 'c1', startedAt: '2026-12-18T10:00:00Z', first: 'Cargá la casa', feedback: 1 }],
        exportConversations: async () => ({ exportedAt: '2026-12-19T10:00:00Z', ids: ['c1'], jsonl: '{"id":"c1"}' }),
        deleteConversations: async ids => { calls.deleted = ids; return { deleted: ids.length }; }
      }
    };
    const { ProfilePage, context } = loadBrowser(['js/utils/format.js', 'js/pages/profile.js'], ['ProfilePage'], {
      API,
      Modal: { show: (title, body, opts) => Object.assign(shown, { title, body, footer: opts.footer }), hide: () => { shown.hidden = true; } },
      ConfirmDialog: { confirmDelete: async () => confirm },
      URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
      Blob: class { constructor(parts) { calls.downloads.push(parts.join('')); } }
    });
    context.showToast = () => {};
    return { ProfilePage, calls, shown };
  }

  test('export enables deleting the exported conversations', async () => {
    const { ProfilePage, calls, shown } = setup();
    await ProfilePage.showSecretaryArchive();
    expect(shown.title).toBe('Conversaciones del Secretario');
    expect(shown.body.textContent).toContain('Cargá la casa');
    const remove = find(shown.footer, 'Borrar las exportadas');
    expect(remove.attributes.disabled).toBe('');

    find(shown.footer, 'Exportar').click();
    await flush(); await flush();
    expect(calls.downloads).toEqual(['{"id":"c1"}\n']);
    expect(remove.disabled).toBe(false);

    remove.click();
    await flush(); await flush();
    expect(calls.deleted).toEqual(['c1']);
    expect(shown.hidden).toBe(true);
  });

  test('cancelling the confirmation deletes nothing', async () => {
    const { ProfilePage, calls, shown } = setup({ confirm: false });
    await ProfilePage.showSecretaryArchive();
    find(shown.footer, 'Exportar').click();
    await flush(); await flush();
    find(shown.footer, 'Borrar las exportadas').click();
    await flush(); await flush();
    expect(calls.deleted).toBeNull();
  });
});
