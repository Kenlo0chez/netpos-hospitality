export const ALL_PROPERTIES_ID = "__all_properties__";

export type StoredStaff = {
  id?: string;
  role?: "owner" | "manager" | "reception" | "housekeeping";
  property_id?: string | null;
};

export function getStoredStaff(): StoredStaff | null {
  if (typeof window === "undefined") return null;

  try {
    const value = sessionStorage.getItem("netpos_staff");
    return value ? (JSON.parse(value) as StoredStaff) : null;
  } catch {
    return null;
  }
}

export function scopeProperties<T extends { id: string }>(rows: T[]): T[] {
  const staff = getStoredStaff();

  if (!staff || staff.role === "owner") return rows;
  if (!staff.property_id) return [];

  return rows.filter((property) => property.id === staff.property_id);
}

export function canViewAllProperties(): boolean {
  return getStoredStaff()?.role === "owner";
}

type WorkspaceProperty = { id: string; name: string };

function workspacePropertyKey(): string | null {
  const staffId = getStoredStaff()?.id;
  return staffId ? `netpos_workspace_property:${staffId}` : null;
}

export function getWorkspaceProperty(properties: WorkspaceProperty[]): string {
  const key = workspacePropertyKey();
  let saved = "";
  try {
    if (key) saved = localStorage.getItem(key) ?? "";
  } catch {
    // The workspace remains usable when persistent storage is unavailable.
  }

  if (saved === ALL_PROPERTIES_ID && canViewAllProperties() && properties.length > 1) {
    return saved;
  }
  if (properties.some((property) => property.id === saved)) return saved;
  return properties[0]?.id ?? "";
}

export function rememberWorkspaceProperty(propertyId: string): void {
  const key = workspacePropertyKey();
  try {
    if (key && propertyId) localStorage.setItem(key, propertyId);
  } catch {
    // The current page can still change properties without persistent storage.
  }
}

export function confirmWorkspaceProperty(
  currentId: string,
  nextId: string,
  properties: WorkspaceProperty[]
): boolean {
  if (nextId === currentId) return false;
  const name = nextId === ALL_PROPERTIES_ID && canViewAllProperties()
    ? "All Properties"
    : properties.find((property) => property.id === nextId)?.name;
  if (!name || !window.confirm(`Switch to ${name}?`)) return false;
  rememberWorkspaceProperty(nextId);
  return true;
}
