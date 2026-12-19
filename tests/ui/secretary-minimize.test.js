const { loadBrowser } = require('../helpers/fake-dom');

describe('Nuevo bien and the minimizable Secretary window', () => {
  test('"+ Nuevo bien" opens its dialog (no leftover Secretary-only variables)', () => {
    let shown = null;
    const { AssetsPage } = loadBrowser(['js/utils/format.js', 'js/pages/assets.js'], ['AssetsPage'], {
      Modal: { show: title => { shown = title; }, push: () => {}, hide: () => {} },
      window: { matchMedia: () => ({ matches: false }) }
    });
    AssetsPage.showAssetModal();
    expect(shown).toBe('Nuevo bien');
  });

  test('minimizing keeps the chat and the bubble restores it', () => {
    const globals = {
      App: { user: { id: 'u1', secretaryEnabled: true } }, API: {},
      HelpAssistant: { minimize: () => {}, loadSize: () => ({ width: 400, height: 500 }) },
      window: { matchMedia: () => ({ matches: false }) }
    };
    const { SecretaryChat } = loadBrowser(['js/components/secretaryChat.js'], ['SecretaryChat'], globals);
    SecretaryChat.open();
    const { root, bubble } = SecretaryChat;
    SecretaryChat.minimize();
    expect([root.hidden, bubble.hidden]).toEqual([true, false]);
    expect(SecretaryChat.session).not.toBeNull();
    bubble.click();
    expect([root.hidden, bubble.hidden]).toEqual([false, true]);
    SecretaryChat.close(false);
    expect(SecretaryChat.bubble).toBeNull();
  });
});
