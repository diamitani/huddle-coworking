// Email + password accounts on Supabase Auth.
// The file name and exports are kept from the earlier Cognito version so the
// API routes stay unchanged. Env vars are deliberately separate from
// NEXT_PUBLIC_SUPABASE_*, which would also switch lead storage to Supabase.
import { cookies } from "next/headers"

const URL_ = process.env.SUPABASE_AUTH_URL
const KEY = process.env.SUPABASE_AUTH_ANON_KEY

export const isAuthConfigured = () => Boolean(URL_ && KEY)

async function authFetch(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  if (!URL_ || !KEY) throw new Error("Accounts are not configured")
  const res = await fetch(`${URL_}/auth/v1/${path}`, {
    method: init.method || "POST",
    headers: {
      apikey: KEY,
      "Content-Type": "application/json",
      ...(init.token && { Authorization: `Bearer ${init.token}` }),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.msg || data.error_description || data.message || "Authentication failed")
  return data
}

export async function signUp(email: string, password: string, name: string) {
  const data = await authFetch("signup", {
    body: { email, password, data: { name, platform_key: "huddle" } },
  })
  return { userSub: data.user?.id || data.id, userConfirmed: Boolean(data.access_token) }
}

export async function confirmSignUp(email: string, code: string) {
  await authFetch("verify", { body: { type: "signup", email, token: code } })
}

export async function signIn(email: string, password: string) {
  const data = await authFetch("token?grant_type=password", { body: { email, password } })
  return {
    idToken: undefined as string | undefined,
    accessToken: data.access_token as string,
    refreshToken: data.refresh_token as string,
    expiresIn: data.expires_in as number,
  }
}

// Server-side helper: read access_token from cookie and get user
export async function getCurrentUser() {
  try {
    const jar = await cookies()
    const accessToken = jar.get("access_token")?.value
    if (!accessToken) return null
    const user = await authFetch("user", { method: "GET", token: accessToken })
    return { sub: user.id as string, email: user.email as string, name: (user.user_metadata?.name as string) || "" }
  } catch {
    return null
  }
}
