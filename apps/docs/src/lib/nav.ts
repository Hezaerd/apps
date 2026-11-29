import type { StarlightRouteData } from '@astrojs/starlight/route-data';

export type SidebarEntry = StarlightRouteData['sidebar'][number];
export type SidebarGroup = Extract<SidebarEntry, { type: 'group' }>;
export type SidebarLink = Extract<SidebarEntry, { type: 'link' }>;

export function hasCurrent(entry: SidebarEntry): boolean {
  return entry.type === 'link' ? entry.isCurrent : entry.entries.some(hasCurrent);
}

/** The first page of a group, which a section tab links to. */
export function firstLink(entry: SidebarEntry): SidebarLink | undefined {
  if (entry.type === 'link') return entry;
  for (const child of entry.entries) {
    const link = firstLink(child);
    if (link) return link;
  }
  return undefined;
}

/** The top-level groups, which the site treats as sections. */
export function sections(sidebar: SidebarEntry[]): SidebarGroup[] {
  return sidebar.filter((entry): entry is SidebarGroup => entry.type === 'group');
}

export function currentSection(sidebar: SidebarEntry[]): SidebarGroup | undefined {
  const all = sections(sidebar);
  return all.find(hasCurrent) ?? all[0];
}

/** Labels from the section down to the current page's parent group. */
export function trail(entries: SidebarEntry[]): string[] {
  for (const entry of entries) {
    if (entry.type === 'group' && hasCurrent(entry)) {
      return [entry.label, ...trail(entry.entries)];
    }
  }
  return [];
}
