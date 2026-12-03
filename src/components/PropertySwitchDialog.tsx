"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { canViewAllProperties, ALL_PROPERTIES_ID, rememberWorkspaceProperty } from "@/src/lib/propertyAccess";

type Property = { id: string; name: string };

type SwitchRequest = {
  pathname: string;
  name: string;
  resolve: (confirmed: boolean) => void;
};

const PropertySwitchContext = createContext<(name: string) => Promise<boolean>>(
  async () => false
);

export function PropertySwitchProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<SwitchRequest | null>(null);
  const [request, setRequest] = useState<SwitchRequest | null>(null);
  const activeRequest = request?.pathname === pathname ? request : null;

  useEffect(() => {
    return () => {
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, [pathname]);

  useEffect(() => {
    if (activeRequest && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
  }, [activeRequest]);

  function ask(name: string) {
    if (pending.current) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      const next = { pathname, name, resolve };
      pending.current = next;
      setRequest(next);
    });
  }

  function finish(confirmed: boolean) {
    const current = pending.current;
    pending.current = null;
    dialog.current?.close();
    setRequest(null);
    current?.resolve(confirmed);
  }

  return (
    <PropertySwitchContext.Provider value={ask}>
      {children}
      {activeRequest && (
        <dialog
          ref={dialog}
          className="netpos-switch-dialog"
          aria-labelledby="property-switch-title"
          aria-describedby="property-switch-message"
          onCancel={(event) => {
            event.preventDefault();
            finish(false);
          }}
        >
          <h2 id="property-switch-title">Switch property</h2>
          <p id="property-switch-message">Switch to <strong>{activeRequest.name}</strong>?</p>
          <div className="netpos-switch-actions">
            <button type="button" onClick={() => finish(false)} autoFocus>Cancel</button>
            <button type="button" onClick={() => finish(true)}>Switch property</button>
          </div>
        </dialog>
      )}
    </PropertySwitchContext.Provider>
  );
}

export function useConfirmWorkspaceProperty() {
  const ask = useContext(PropertySwitchContext);

  return async (currentId: string, nextId: string, properties: Property[]) => {
    if (nextId === currentId) return false;
    const name = nextId === ALL_PROPERTIES_ID && canViewAllProperties()
      ? "All Properties"
      : properties.find((property) => property.id === nextId)?.name;

    if (!name || !(await ask(name))) return false;
    rememberWorkspaceProperty(nextId);
    return true;
  };
}
