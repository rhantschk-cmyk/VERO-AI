// Future Supabase integration; this module does not connect by itself.
// Only pass a public project URL and publishable key, never a secret key.
// Supply createClient from the official @supabase/supabase-js package.
// Conversation history remains local; no database sync is implemented.

export function createSupabaseIntegration({
  createClient,
  projectUrl,
  publishableKey,
} = {}) {
  if (typeof createClient !== 'function' || !projectUrl || !publishableKey) {
    return { connected: false, client: null };
  }
  const url = new URL(projectUrl);
  if (url.protocol !== 'https:') {
    throw new Error('Supabase project URL must use HTTPS.');
  }
  return {
    connected: false, // Credentials configure a client, not proof of connectivity.
    client: createClient(url.href, publishableKey),
  };
}
