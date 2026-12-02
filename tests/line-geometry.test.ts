import { describe, expect, it } from 'vitest';
import { lineEndpoints, moveLineEndpoint, normalizeAngle, resizeLineBox } from '../src/editor/line-geometry';

const horizontal = { x: 100, y: 88, width: 400, height: 24, rotation: 0 };

describe('line geometry', () => {
  it('places the endpoints on the vertical center of the rotated box', () => {
    expect(lineEndpoints(horizontal)).toEqual({ start: { x: 100, y: 100 }, end: { x: 500, y: 100 } });
    const vertical = lineEndpoints({ ...horizontal, rotation: 90 });
    expect(vertical.start.x).toBeCloseTo(300);
    expect(vertical.start.y).toBeCloseTo(-100);
    expect(vertical.end.x).toBeCloseTo(300);
    expect(vertical.end.y).toBeCloseTo(300);
  });

  it('moves the end and keeps the start fixed', () => {
    const next = moveLineEndpoint(horizontal, 'end', { x: 400, y: 400 });
    expect(next.width).toBe(424.3);
    expect(next.rotation).toBe(45);
    expect(next.height).toBe(24);
    const { start, end } = lineEndpoints(next);
    expect(start.x).toBeCloseTo(100, 0);
    expect(start.y).toBeCloseTo(100, 0);
    expect(end.x).toBeCloseTo(400, 0);
    expect(end.y).toBeCloseTo(400, 0);
  });

  it('moves the start and keeps the end fixed', () => {
    const next = moveLineEndpoint(horizontal, 'start', { x: 500, y: 0 });
    expect(next).toMatchObject({ width: 100, rotation: 90 });
    const { start, end } = lineEndpoints(next);
    expect(start.x).toBeCloseTo(500);
    expect(start.y).toBeCloseTo(0);
    expect(end.x).toBeCloseTo(500);
    expect(end.y).toBeCloseTo(100);
  });

  it('snaps the angle to 15° steps and keeps the length along the snapped direction', () => {
    const next = moveLineEndpoint(horizontal, 'end', { x: 500, y: 140 }, { snap: true });
    expect(next.rotation).toBe(0);
    expect(next.width).toBe(400);
    expect(lineEndpoints(next).start).toEqual({ x: 100, y: 100 });
    expect(moveLineEndpoint(horizontal, 'end', { x: 100 + 300, y: 100 + 160 }, { snap: true }).rotation).toBe(30);
  });

  it('keeps a minimum length and the previous direction for a zero-length drag', () => {
    const next = moveLineEndpoint({ ...horizontal, rotation: 30 }, 'end', lineEndpoints({ ...horizontal, rotation: 30 }).start);
    expect(next.width).toBe(4);
    expect(next.rotation).toBe(30);
  });

  it('normalizes angles and resizes the stroke area around the line', () => {
    expect(normalizeAngle(270)).toBe(-90);
    expect(normalizeAngle(-180)).toBe(180);
    expect(moveLineEndpoint(horizontal, 'end', { x: -300, y: 100 }).rotation).toBe(180);
    expect(resizeLineBox(horizontal, 42)).toEqual({ ...horizontal, y: 79, height: 42 });
  });
});
