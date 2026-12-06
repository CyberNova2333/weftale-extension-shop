(function () {
  var target = 'zh';
  try {
    var saved = localStorage.getItem('weftale-shop-locale');
    if (saved === 'en' || saved === 'zh') {
      target = saved;
    } else if (typeof navigator !== 'undefined' && navigator.language && !/^zh\b/i.test(navigator.language)) {
      target = 'en';
    }
  } catch (_) {
    if (typeof navigator !== 'undefined' && navigator.language && !/^zh\b/i.test(navigator.language)) {
      target = 'en';
    }
  }
  window.location.replace('/' + target + '/');
})();
