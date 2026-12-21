(function () {
  function formatRupiah(amount) {
    return 'Rp ' + Number(amount || 0).toLocaleString('id-ID');
  }

  function showToast(message, type) {
    var existing = document.getElementById('sn-toast-container');
    if (!existing) {
      existing = document.createElement('div');
      existing.id = 'sn-toast-container';
      existing.className = 'fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2 pointer-events-none px-4 w-full max-w-md';
      document.body.appendChild(existing);
    }

    var isError = type === 'error';
    var toast = document.createElement('div');
    toast.setAttribute('role', 'status');
    toast.className =
      'sn-toast pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-xl shadow-xl border ' +
      (isError
        ? 'bg-error-container text-on-error-container border-error/20'
        : 'bg-inverse-surface text-inverse-on-surface border-outline/20');

    var icon = document.createElement('span');
    icon.className = 'material-symbols-outlined text-title-md shrink-0';
    icon.textContent = isError ? 'error' : 'check_circle';

    var text = document.createElement('span');
    text.className = 'font-body text-body-md flex-1';
    text.textContent = message;

    toast.appendChild(icon);
    toast.appendChild(text);
    existing.appendChild(toast);

    setTimeout(function () {
      toast.style.transition = 'opacity 180ms ease-out, transform 180ms ease-out';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 200);
    }, 3400);
  }

  window.SentraUI = {
    formatRupiah: formatRupiah,
    showToast: showToast,
  };
})();
