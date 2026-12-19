// Android uses persistent notifications. No requests, caching or push subscriptions.
// Open a fresh, authenticated view without project details on the lock screen.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.tag === 'studio-project-updates' ? '/orders' : '/operations'));
});
