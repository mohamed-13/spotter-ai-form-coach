// Accounts with Supabase Auth (email + password). The browser uses Supabase's public anon key;
// row-level security in the database (supabase/schema.sql) keeps every user to their own rows.
// The Supabase URL and anon key come from the server (/api/health), so they're set in one place
// (Vercel environment variables) and not hard-coded.

import * as store from "./store.js";

const SDK = "https://esm.sh/@supabase/supabase-js@2";

let db = null;
let recovering = false; // true after the user opens a password-reset link
let linkNotice = ""; // shown on the login screen after an email link that couldn't sign in here
const listeners = new Set();

export const authEnabled = () => !!db;
export const isRecovering = () => recovering;
/** One-time message for the login screen (e.g. "email confirmed, log in"). */
export const takeLinkNotice = () => {
  const m = linkNotice;
  linkNotice = "";
  return m;
};
export const onAuthChange = (fn) => listeners.add(fn);
const notify = () => listeners.forEach((fn) => fn());

function toUser(u) {
  const meta = u.user_metadata || {};
  return {
    id: u.id,
    email: u.email,
    name: (meta.name || u.email.split("@")[0]).slice(0, 40),
    disclaimer: meta.disclaimer === true,
    demo: false,
  };
}

async function attach(session) {
  if (!session?.user) {
    store.detachCloudUser();
    return;
  }
  await store.attachCloudUser(toUser(session.user), db);
}

/** Sets up Supabase if the server has it configured. Restores an existing session. */
export async function init(config) {
  if (!config?.url || !config?.anonKey) return false;
  const { createClient } = await import(SDK);
  db = createClient(config.url, config.anonKey, {
    // PKCE puts the code in ?code=…, which doesn't clash with the app's #hash routes.
    auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const fromEmailLink = new URL(location.href).searchParams.has("code");
  const { data } = await db.auth.getSession();
  // Email links sign you in only in the browser you signed up in (PKCE). Opened elsewhere,
  // Supabase has still confirmed the address, so tell the user to log in.
  if (fromEmailLink && !data.session) linkNotice = "Your email is confirmed. Log in to continue.";
  await attach(data.session).catch((e) => console.error(e));
  db.auth.onAuthStateChange((event, session) => {
    // Run outside the callback: Supabase warns against awaiting its own calls in here.
    setTimeout(async () => {
      if (event === "PASSWORD_RECOVERY") recovering = true;
      const prev = store.getCurrentUser();
      const prevId = prev && !prev.demo ? prev.id : null;
      const nextId = session?.user?.id || null;
      // Only re-render when the account actually changed (signed in/out, here or in another tab).
      // Supabase also fires SIGNED_IN on tab focus; re-rendering then would interrupt a recording.
      if (nextId !== prevId) {
        await attach(session).catch((e) => console.error(e));
        notify();
      } else if (session?.user && event === "USER_UPDATED") {
        store.updateCloudUser(toUser(session.user));
      }
      if (event === "PASSWORD_RECOVERY") notify();
    }, 0);
  });
  // Clean the one-time ?code= out of the address bar after an email link.
  if (new URL(location.href).searchParams.has("code")) history.replaceState(null, "", location.pathname + location.hash);
  return true;
}

const friendly = (error) => {
  const m = error?.message || String(error);
  if (/invalid login credentials/i.test(m)) return "Wrong email or password.";
  if (/email not confirmed/i.test(m)) return "Confirm your email first: check your inbox for the link we sent.";
  if (/already registered|already exists/i.test(m)) return "There's already an account with that email. Log in instead.";
  if (/rate limit/i.test(m)) return "Too many attempts. Wait a minute and try again.";
  return m;
};

const redirectTo = () => `${location.origin}${location.pathname}`;

/** Returns { needsConfirmation } when the project requires email confirmation. */
export async function signUp({ name, email, password }) {
  const { data, error } = await db.auth.signUp({
    email,
    password,
    options: { data: { name: name.trim() }, emailRedirectTo: redirectTo() },
  });
  if (error) throw new Error(friendly(error));
  // Supabase returns a user with no identities when the email is already taken (to avoid leaking it).
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error("There's already an account with that email. Log in instead.");
  }
  if (!data.session) return { needsConfirmation: true };
  await attach(data.session);
  return { needsConfirmation: false };
}

export async function signIn({ email, password }) {
  const { data, error } = await db.auth.signInWithPassword({ email, password });
  if (error) throw new Error(friendly(error));
  await attach(data.session);
}

export async function signOut() {
  store.detachCloudUser();
  if (db) await db.auth.signOut().catch(() => {});
}

export async function sendPasswordReset(email) {
  const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: redirectTo() });
  if (error) throw new Error(friendly(error));
}

export async function updatePassword(password) {
  const { error } = await db.auth.updateUser({ password });
  if (error) throw new Error(friendly(error));
  recovering = false;
}

export async function updateName(name) {
  const { data, error } = await db.auth.updateUser({ data: { name: name.trim() } });
  if (error) throw new Error(friendly(error));
  store.updateCloudUser(toUser(data.user));
}
