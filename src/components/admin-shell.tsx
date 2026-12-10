"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Menu, Store } from "lucide-react";
import type { SessionUser } from "@/modules/auth/session";
import { AdminNav } from "@/components/admin-nav";
import { adminNavigationGroups, type AdminNavigationLink } from "@/components/admin-navigation";
import { ToastProvider } from "@/components/toast";

const STORAGE_KEY = "coliseu:admin-menu-collapsed";

const storeLabel = (user: SessionUser) => user.consolidated ? `Todas as lojas (${user.stores.length})` : user.stores.find((store) => store.id === user.activeStoreId)?.name ?? "Sem loja";

export function AdminShell({ user, version, hiddenHrefs = [], children }: { user: SessionUser; version: string; hiddenHrefs?: string[]; children: React.ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => { queueMicrotask(() => setCollapsed(window.localStorage.getItem(STORAGE_KEY) === "true")); }, []);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);

  const toggle = () => setCollapsed((current) => {
    const next = !current;
    window.localStorage.setItem(STORAGE_KEY, String(next));
    return next;
  });

  const links: AdminNavigationLink[] = [];
  for (const group of adminNavigationGroups) links.push(...group.links);
  const currentLabel = links
    .filter(([href]) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b[0].length - a[0].length)[0]?.[1];

  return <ToastProvider>
    <div className={`admin-shell ${collapsed ? "menu-collapsed" : ""}`}>
      <header className="admin-mobile-header">
        <button type="button" onClick={() => setMobileOpen(true)} aria-label="Abrir menu"><Menu size={22}/></button>
        <div><Store size={18}/><strong>{currentLabel ?? "Coliseon Gestão"}</strong></div>
        <span className="admin-avatar">{user.name.slice(0, 1).toUpperCase()}</span>
      </header>
      {mobileOpen && <button className="admin-menu-backdrop" type="button" onClick={() => setMobileOpen(false)} aria-label="Fechar menu"/>}
      <AdminNav user={user} hiddenHrefs={hiddenHrefs} collapsed={collapsed} mobileOpen={mobileOpen} onToggle={toggle} onClose={() => setMobileOpen(false)}/>
      <main className="admin-content">
        {children}
        <footer className="admin-footer"><span>{storeLabel(user)} · Coliseon Gestão PDV</span><span title="Versão do sistema">Versão {version}</span></footer>
      </main>
    </div>
  </ToastProvider>;
}
