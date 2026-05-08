import { useEffect, useState } from "react";

interface AuthUser {
  id: number;
  email: string | null;
  name: string | null;
  role: string;
}

const TOKEN_KEY = "muhami-auth-token";
export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
export const setToken = (t: string) => { try { localStorage.setItem(TOKEN_KEY, t); } catch {} };
export const clearToken = () => { try { localStorage.removeItem(TOKEN_KEY); } catch {} };

export function useAuth(options?: { redirectOnUnauthenticated?: boolean; redirectPath?: string }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = getToken();
    const headers: any = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    fetch("/api/auth/me", { credentials: "include", headers })
      .then(r => r.json())
      .then(data => {
        setUser(data);
        setLoading(false);
        if (!data && options?.redirectOnUnauthenticated) {
          window.location.href = options.redirectPath || "/login";
        }
      })
      .catch(() => {
        setUser(null);
        setLoading(false);
        if (options?.redirectOnUnauthenticated) {
          window.location.href = options.redirectPath || "/login";
        }
      });
  }, []);

  const logout = async () => {
    const token = getToken();
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "include",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    clearToken();
    setUser(null);
    window.location.href = "/";
  };

  return {
    user,
    loading,
    isAuthenticated: !!user,
    logout,
    refresh: () => {},
  };
}
