/**
 * Object groups and locks. Both are layout fields, so grouping or locking an
 * object never touches the slide source; see docs/layout-file.md.
 *
 * - `"group": "group-1"` puts an object in a group. Every object with the same
 *   value is a member. Groups are flat: an object is in at most one group.
 * - `"locked": true` keeps an object from being moved, resized or deleted in
 *   the editor. Only `true` is written.
 *
 * This module is pure so the editor can share it with the project store.
 */
import type { LayoutObject } from './project.js';

/** Letters, digits and hyphens, for example `group-1`. */
const GROUP_ID = /^[A-Za-z0-9-]{1,64}$/u;

export function isGroupId(value: unknown): value is string {
  return typeof value === 'string' && GROUP_ID.test(value);
}

/** The first unused ID of the form `group-<n>`. */
export function nextGroupId(objects: Record<string, LayoutObject>): string {
  const taken = new Set(Object.values(objects).map((object) => object.group));
  let index = 1;
  while (taken.has(`group-${index}`)) index++;
  return `group-${index}`;
}

/** The IDs of the objects in `group`, sorted. */
export function groupMemberIds(objects: Record<string, LayoutObject>, group: string): string[] {
  return Object.keys(objects).filter((id) => objects[id]?.group === group).sort();
}

/**
 * Remove `group` from objects that are the only member left in their group,
 * for example after the other members were deleted. Returns a new map and
 * leaves the input unchanged.
 */
export function dropLoneGroups(objects: Record<string, LayoutObject>): Record<string, LayoutObject> {
  const counts = new Map<string, number>();
  for (const object of Object.values(objects)) {
    if (object.group) counts.set(object.group, (counts.get(object.group) ?? 0) + 1);
  }
  const next: Record<string, LayoutObject> = {};
  for (const [id, object] of Object.entries(objects)) {
    if (object.group && (counts.get(object.group) ?? 0) < 2) {
      const rest = { ...object };
      delete rest.group;
      next[id] = rest;
    } else next[id] = object;
  }
  return next;
}

/**
 * Remove `group` from copied objects whose group was copied only in part. A
 * group is complete when every member that `exists` was copied. Returns a new
 * map and leaves the input unchanged.
 */
export function keepWholeGroups(
  copied: Record<string, LayoutObject>,
  objects: Record<string, LayoutObject>,
  exists: (id: string) => boolean = () => true,
): Record<string, LayoutObject> {
  const next: Record<string, LayoutObject> = {};
  for (const [id, object] of Object.entries(copied)) {
    const group = object.group;
    const whole = group !== undefined && groupMemberIds(objects, group).filter(exists).every((member) => Object.hasOwn(copied, member));
    if (group !== undefined && !whole) {
      const rest = { ...object };
      delete rest.group;
      next[id] = rest;
    } else next[id] = object;
  }
  return next;
}

/**
 * Give pasted objects new groups on the target slide. Pasted objects that
 * share a `group` value form a new group with the first ID of the form
 * `group-<n>` that `existing` does not use; a value shared by fewer than two
 * pasted objects is removed. Returns a new map and leaves the input unchanged.
 */
export function regroupPasted(
  pasted: Record<string, LayoutObject>,
  existing: Record<string, LayoutObject>,
): Record<string, LayoutObject> {
  const counts = new Map<string, number>();
  for (const object of Object.values(pasted)) {
    if (object.group) counts.set(object.group, (counts.get(object.group) ?? 0) + 1);
  }
  const taken = new Set(Object.values(existing).map((object) => object.group));
  const renamed = new Map<string, string>();
  let index = 1;
  const next: Record<string, LayoutObject> = {};
  for (const [id, object] of Object.entries(pasted)) {
    const rest = { ...object };
    delete rest.group;
    if (object.group && (counts.get(object.group) ?? 0) >= 2) {
      let group = renamed.get(object.group);
      if (!group) {
        while (taken.has(`group-${index}`)) index++;
        group = `group-${index}`;
        taken.add(group);
        renamed.set(object.group, group);
      }
      rest.group = group;
    }
    next[id] = rest;
  }
  return next;
}
