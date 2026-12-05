import '../styles.css';

if (import.meta.env.VITE_ACTOR_WEB_GATEWAY_URL?.trim()) {
  void import('./ignite-headless-host-element');
}
