import { apiFetch } from './api';

/**
 * Kullanım Kılavuzu PDF'ini yeni sekmede açar. PDF herkese açık değildir (Erdal, 2026-11-30); API'den oturumla
 * alınır (GET help/user-guide). Erişim belirteci süresi dolduysa apiFetch oturumu yeniler.
 */
export async function openUserGuide() {
  // Açılır pencere engeline takılmamak için sekme tıklama anında açılır, PDF gelince içine yüklenir.
  const tab = window.open('', '_blank');
  try {
    const res = await apiFetch('help/user-guide');
    const url = URL.createObjectURL(await res.blob());
    if (tab) tab.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}
