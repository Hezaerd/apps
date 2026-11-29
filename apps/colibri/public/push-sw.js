// Loaded by the generated service worker: shows the reminders and nudges the server sends.

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // A push with no readable content still has to show something on iOS.
  }
  event.waitUntil(
    self.registration.showNotification(message.title || 'Colibri', {
      body: message.body || '',
      icon: '/icon-192.png',
      data: { url: message.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows[0];
      if (!open) {
        await self.clients.openWindow(url);
        return;
      }
      await open.focus();
      await open.navigate(url).catch(() => {});
    })(),
  );
});
