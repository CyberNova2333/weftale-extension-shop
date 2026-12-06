(function () {
  var root = document.documentElement;
  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }
  var appearance = read('weftale-shop-appearance');
  var darkMedia = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : false;
  var isDark = appearance === 'dark' ? true : appearance === 'light' ? false : darkMedia;
  root.classList.toggle('dark', isDark);

  var effects = read('weftale-shop-effects');
  root.classList.toggle('serious-mode', effects === 'simple');
  root.classList.add('shop-js');
})();
